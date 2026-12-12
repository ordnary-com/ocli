import { open, stat } from "node:fs/promises";
import { basename } from "node:path";
import { UsageError } from "../args";
import { api, ApiError, seg } from "../api";
import type { Command, Group } from "../command";
import { confirm } from "../prompt";
import { ago, c, co, formatBytes, formatDuration, log, printJSON, printTable, spinner } from "../ui";

type Bucket = { name: string; createdAt: string; locationHint?: string; jurisdiction?: string; storageClass?: string };
type Obj = { key: string; isFolder: boolean; size: number; storageClass?: string; lastModified: string };

const DIRECT_LIMIT = 100 * 1024 * 1024;

/** bucket/key/path -> [bucket, key]; the key may be empty. */
function splitPath(ref: string): [string, string] {
  const i = ref.indexOf("/");
  return i === -1 ? [ref, ""] : [ref.slice(0, i), ref.slice(i + 1)];
}

const mime: Record<string, string> = {
  html: "text/html", css: "text/css", js: "text/javascript", mjs: "text/javascript", json: "application/json", txt: "text/plain",
  svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif",
  ico: "image/x-icon", pdf: "application/pdf", zip: "application/zip", gz: "application/gzip", tar: "application/x-tar",
  mp4: "video/mp4", webm: "video/webm", mp3: "audio/mpeg", wav: "audio/wav", woff: "font/woff", woff2: "font/woff2", xml: "application/xml", csv: "text/csv",
};
const contentTypeOf = (name: string) => mime[name.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";

const list: Command = {
  name: "list",
  aliases: ["ls"],
  summary: "List buckets, or the objects in a bucket",
  args: [{ name: "path", description: "bucket or bucket/prefix; leave out to list buckets", optional: true }],
  flags: { recursive: { type: "boolean", short: "r", description: "List every key under the prefix, not folder by folder" } },
  examples: ["ocli storage list", "ocli storage list assets/images/"],
  async run(ctx) {
    const ref = ctx.arg("path");
    if (!ref) {
      const { buckets } = await api.get<{ buckets: Bucket[] }>("/object-storage/buckets");
      if (ctx.json) return printJSON(buckets);
      return printTable(
        buckets,
        [
          { header: "Name", value: (b) => b.name, color: (v) => co.bold(v) },
          { header: "Location", value: (b) => b.jurisdiction || b.locationHint },
          { header: "Class", value: (b) => b.storageClass },
          { header: "Created", value: (b) => ago(b.createdAt) },
        ],
        "No buckets yet. Create one with `ocli storage create <name>`.",
      );
    }
    const [bucket, prefix] = splitPath(ref);
    const { objects } = await api.get<{ objects: Obj[] }>(`/object-storage/buckets/${seg(bucket)}/objects`, {
      prefix: prefix || undefined,
      flat: ctx.flag("recursive") ? "true" : undefined,
    });
    if (ctx.json) return printJSON(objects);
    printTable(
      objects,
      [
        { header: "Key", value: (o) => o.key, color: (v, o) => (o.isFolder ? co.info(v) : v) },
        { header: "Size", value: (o) => (o.isFolder ? "" : formatBytes(o.size)), align: "right" },
        { header: "Modified", value: (o) => (o.isFolder ? "" : ago(o.lastModified)) },
      ],
      "No objects.",
    );
    if (objects.length >= 1000) log.warn("Showing the first 1000 entries. Narrow it down with a prefix.");
  },
};

const create: Command = {
  name: "create",
  summary: "Create a bucket",
  args: [{ name: "name", description: "Bucket name" }],
  flags: {
    location: { type: "string", description: "Location hint: weur, eeur, wnam, enam, apac, oc", value: "hint" },
    jurisdiction: { type: "string", description: "Keep the data in a jurisdiction: eu or fedramp", value: "eu" },
    "infrequent-access": { type: "boolean", description: "Default to the Infrequent Access storage class" },
  },
  async run(ctx) {
    const body: Record<string, string> = { name: ctx.arg("name") };
    if (ctx.flag("location")) body.locationHint = ctx.flag<string>("location")!;
    if (ctx.flag("jurisdiction")) body.jurisdiction = ctx.flag<string>("jurisdiction")!;
    if (ctx.flag("infrequentAccess")) body.storageClass = "InfrequentAccess";
    const b = await api.post<Bucket>("/object-storage/buckets", body);
    if (ctx.json) return printJSON(b);
    log.success(`Created bucket ${c.bold(b.name)}`);
  },
};

async function uploadLarge(bucket: string, key: string, file: string, size: number, onProgress: (sent: number) => void) {
  const base = `/object-storage/buckets/${seg(bucket)}/multipart`;
  const { uploadId, partSize, partCount } = await api.post<{ uploadId: string; partSize: number; partCount: number }>(base, {
    key,
    contentType: contentTypeOf(key),
    size,
  });
  const fh = await open(file, "r");
  const parts: { partNumber: number; etag: string }[] = [];
  let sent = 0;
  try {
    let next = 1;
    const worker = async () => {
      for (let n = next++; n <= partCount; n = next++) {
        const offset = (n - 1) * partSize;
        const len = Math.min(partSize, size - offset);
        const buf = Buffer.alloc(len);
        await fh.read(buf, 0, len, offset);
        const { url } = await api.get<{ url: string }>(`${base}/${seg(uploadId)}/parts/${n}`, { key });
        let etag = "";
        for (let attempt = 0; ; attempt++) {
          const res = await fetch(url, { method: "PUT", body: buf }).catch(() => undefined);
          if (res?.ok) {
            etag = res.headers.get("etag") ?? "";
            break;
          }
          if (attempt >= 2) throw new ApiError(`Uploading part ${n} failed${res ? ` (${res.status})` : ""}.`, res?.status ?? 0);
        }
        parts.push({ partNumber: n, etag });
        onProgress((sent += len));
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, partCount) }, worker));
    parts.sort((a, b) => a.partNumber - b.partNumber);
    await api.post(`${base}/${seg(uploadId)}/complete`, { key, parts });
  } catch (e) {
    await api.del(`${base}/${seg(uploadId)}?key=${seg(key)}`).catch(() => {});
    throw e;
  } finally {
    await fh.close();
  }
}

const put: Command = {
  name: "put",
  aliases: ["upload", "cp"],
  summary: "Upload a file",
  args: [
    { name: "file", description: "Local file" },
    { name: "destination", description: "bucket, bucket/key, or bucket/folder/ (the file name is added)" },
  ],
  flags: { "content-type": { type: "string", description: "Content type (default: from the file extension)", value: "type" } },
  examples: ["ocli storage put logo.png assets/img/", "ocli storage put backup.tar.gz backups/2026-12-13.tar.gz"],
  async run(ctx) {
    const file = ctx.arg("file");
    const st = await stat(file).catch(() => undefined);
    if (!st?.isFile()) throw new UsageError(`No file at ${file}.`);
    const [bucket, dest] = splitPath(ctx.arg("destination"));
    const key = !dest || dest.endsWith("/") ? `${dest}${basename(file)}` : dest;
    const started = Date.now();
    const spin = spinner(`Uploading ${key} (${formatBytes(st.size)})`);
    try {
      if (st.size > DIRECT_LIMIT) {
        await uploadLarge(bucket, key, file, st.size, (sent) =>
          spin.update(`Uploading ${key} ${Math.floor((sent / st.size) * 100)}% of ${formatBytes(st.size)}`),
        );
      } else {
        const fh = await open(file, "r");
        const data = await fh.readFile().finally(() => fh.close());
        const form = new FormData();
        form.set("key", key);
        form.set("file", new Blob([data], { type: ctx.flag<string>("contentType") ?? contentTypeOf(key) }), basename(file));
        await api.post(`/object-storage/buckets/${seg(bucket)}/objects`, form);
      }
    } finally {
      spin.stop();
    }
    if (ctx.json) return printJSON({ bucket, key, size: st.size });
    log.success(`Uploaded ${c.bold(`${bucket}/${key}`)} ${c.muted(`${formatBytes(st.size)} in ${formatDuration(Date.now() - started)}`)}`);
  },
};

const rm: Command = {
  name: "rm",
  aliases: ["delete"],
  summary: "Delete an object",
  args: [{ name: "path", description: "bucket/key" }],
  flags: { yes: { type: "boolean", short: "y", description: "Do not ask for confirmation" } },
  async run(ctx) {
    const [bucket, key] = splitPath(ctx.arg("path"));
    if (!key) throw new UsageError("Give bucket/key. To delete a bucket, use `ocli storage delete-bucket`.");
    if (!(await confirm(`Delete ${bucket}/${key}?`, ctx.flag("yes")))) return log.info("Aborted.");
    await api.del(`/object-storage/buckets/${seg(bucket)}/objects/${key.split("/").map(seg).join("/")}`);
    if (ctx.json) return printJSON({ deleted: `${bucket}/${key}` });
    log.success(`Deleted ${c.bold(`${bucket}/${key}`)}`);
  },
};

const deleteBucket: Command = {
  name: "delete-bucket",
  aliases: ["rb"],
  summary: "Delete an empty bucket",
  args: [{ name: "bucket", description: "Bucket name" }],
  flags: { yes: { type: "boolean", short: "y", description: "Do not ask for confirmation" } },
  async run(ctx) {
    const bucket = ctx.arg("bucket");
    if (!(await confirm(`Delete bucket ${bucket}?`, ctx.flag("yes")))) return log.info("Aborted.");
    await api.del(`/object-storage/buckets/${seg(bucket)}`);
    if (ctx.json) return printJSON({ deleted: bucket });
    log.success(`Deleted bucket ${c.bold(bucket)}`);
  },
};

export const storage: Group = {
  name: "storage",
  aliases: ["object-storage", "os"],
  summary: "Object Storage buckets and files",
  commands: [list, create, put, rm, deleteBucket],
};
