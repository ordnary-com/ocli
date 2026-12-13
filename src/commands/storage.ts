import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, open, readdir, rename, rm as removeFile, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { UsageError } from "../args";
import { api, ApiError, download, seg } from "../api";
import type { Command, Group } from "../command";
import { confirm } from "../prompt";
import { ago, c, co, formatBytes, formatDuration, log, printJSON, printTable, spinner } from "../ui";

type Bucket = { name: string; createdAt: string; locationHint?: string; jurisdiction?: string; storageClass?: string };
type Obj = { key: string; isFolder: boolean; size: number; storageClass?: string; lastModified: string; etag?: string };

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

/** Uploads one file, in parts when it is large. */
async function uploadFile(bucket: string, key: string, file: string, size: number, contentType: string, onProgress: (sent: number) => void = () => {}) {
  if (size > DIRECT_LIMIT) return uploadLarge(bucket, key, file, size, onProgress);
  const fh = await open(file, "r");
  const data = await fh.readFile().finally(() => fh.close());
  const form = new FormData();
  form.set("key", key);
  form.set("file", new Blob([data], { type: contentType }), basename(file));
  await api.post(`/object-storage/buckets/${seg(bucket)}/objects`, form);
  onProgress(size);
}

const objectPath = (bucket: string, key: string) => `/object-storage/buckets/${seg(bucket)}/objects/${key.split("/").map(seg).join("/")}`;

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
      await uploadFile(bucket, key, file, st.size, ctx.flag<string>("contentType") ?? contentTypeOf(key), (sent) =>
        spin.update(`Uploading ${key} ${Math.floor((sent / st.size) * 100)}% of ${formatBytes(st.size)}`),
      );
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
    await api.del(objectPath(bucket, key));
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

/** Writes a download to a file (atomically, through a .part file) or to stdout. */
async function saveTo(res: Response, dest: string | "-", onProgress: (n: number) => void = () => {}) {
  const body = Readable.fromWeb(res.body as any);
  let n = 0;
  body.on("data", (chunk: Buffer) => onProgress((n += chunk.length)));
  if (dest === "-") return pipeline(body, process.stdout);
  await mkdir(dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  await pipeline(body, createWriteStream(part));
  await rename(part, dest);
}

const get: Command = {
  name: "get",
  aliases: ["download"],
  summary: "Download an object",
  args: [
    { name: "path", description: "bucket/key" },
    { name: "destination", description: "File or folder to write to (default: the key's file name here); - for standard output", optional: true },
  ],
  examples: ["ocli storage get backups/db.sql.gz", "ocli storage get assets/logo.png ./public/", "ocli storage get logs/today.json - | jq ."],
  async run(ctx) {
    const [bucket, key] = splitPath(ctx.arg("path"));
    if (!key || key.endsWith("/")) throw new UsageError("Give bucket/key of one object. To download a folder, use `ocli storage sync`.");
    let dest = ctx.arg("destination") ?? basename(key);
    if (dest !== "-" && (dest.endsWith("/") || (await stat(dest).catch(() => undefined))?.isDirectory())) dest = join(dest, basename(key));
    const started = Date.now();
    const res = await download(objectPath(bucket, key));
    const size = Number(res.headers.get("content-length") ?? 0);
    const spin = dest === "-" ? spinner("") : spinner(`Downloading ${key}${size ? ` (${formatBytes(size)})` : ""}`);
    try {
      await saveTo(res, dest, (n) => size && spin.update(`Downloading ${key} ${Math.floor((n / size) * 100)}% of ${formatBytes(size)}`));
    } finally {
      spin.stop();
    }
    if (dest === "-") return;
    if (ctx.json) return printJSON({ bucket, key, file: dest, size });
    log.success(`Downloaded ${c.bold(`${bucket}/${key}`)} to ${c.bold(dest)} ${c.muted(`${formatBytes(size)} in ${formatDuration(Date.now() - started)}`)}`);
  },
};

// ---- sync -----------------------------------------------------------------

type LocalEntry = { key: string; abs: string; size: number };
const SYNC_SKIPPED = /(^|\/)(\.git|\.DS_Store|node_modules|Thumbs\.db)(\/|$)|\.part$/;

async function walkLocal(dir: string): Promise<LocalEntry[]> {
  const out: LocalEntry[] = [];
  const visit = async (abs: string) => {
    for (const e of await readdir(abs, { withFileTypes: true })) {
      const full = join(abs, e.name);
      const key = relative(dir, full).split(sep).join("/");
      if (SYNC_SKIPPED.test(key)) continue;
      if (e.isDirectory()) await visit(full);
      else if (e.isFile()) out.push({ key, abs: full, size: (await stat(full)).size });
    }
  };
  await visit(dir);
  return out;
}

async function md5(file: string): Promise<string> {
  const h = createHash("md5");
  await pipeline(createReadStream(file), h);
  return h.digest("hex");
}

/** Same content: equal size, and equal MD5 where the remote ETag is one (single-part uploads). */
async function same(local: LocalEntry, remote: Obj): Promise<boolean> {
  if (local.size !== remote.size) return false;
  const etag = remote.etag?.replace(/"/g, "");
  if (!etag || !/^[0-9a-f]{32}$/.test(etag)) return true;
  return (await md5(local.abs)) === etag;
}

async function runPool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}

const sync: Command = {
  name: "sync",
  summary: "Make a bucket folder match a local folder, or the other way round",
  description:
    "Whichever side is a local folder is the source when it comes first: `sync ./dir bucket/prefix` uploads, `sync bucket/prefix ./dir` downloads. Only new and changed files are copied. --delete also removes files the source does not have. With --dry-run it lists what it would do.",
  args: [
    { name: "source", description: "Local folder, or bucket[/prefix]" },
    { name: "destination", description: "bucket[/prefix], or local folder" },
  ],
  flags: {
    delete: { type: "boolean", description: "Also delete files that are not in the source" },
    yes: { type: "boolean", short: "y", description: "Do not ask before deleting" },
  },
  examples: ["ocli storage sync ./public assets/site", "ocli storage sync backups/2026 ./restore", "ocli storage sync ./dist assets --delete --dry-run"],
  async run(ctx) {
    const src = ctx.arg("source");
    const dst = ctx.arg("destination");
    const srcIsDir = (await stat(src).catch(() => undefined))?.isDirectory();
    const upload = Boolean(srcIsDir);
    const localDir = resolve(upload ? src : dst);
    const [bucket, rawPrefix] = splitPath(upload ? dst : src);
    const prefix = rawPrefix && !rawPrefix.endsWith("/") ? rawPrefix + "/" : rawPrefix;

    const { objects } = await api.get<{ objects: Obj[] }>(`/object-storage/buckets/${seg(bucket)}/objects`, { prefix: prefix || undefined, flat: "true" });
    const remote = new Map(objects.filter((o) => !o.isFolder).map((o) => [o.key.slice(prefix.length), o]));
    const local = new Map((existsSync(localDir) ? await walkLocal(localDir) : []).map((l) => [l.key, l]));

    const copy: string[] = [];
    const remove: string[] = [];
    const spin = spinner("Comparing files");
    try {
      if (upload) {
        for (const [k, l] of local) if (!remote.has(k) || !(await same(l, remote.get(k)!))) copy.push(k);
        if (ctx.flag("delete")) for (const k of remote.keys()) if (!local.has(k)) remove.push(k);
      } else {
        for (const [k, r] of remote) if (!local.has(k) || !(await same(local.get(k)!, r))) copy.push(k);
        if (ctx.flag("delete")) for (const k of local.keys()) if (!remote.has(k)) remove.push(k);
      }
    } finally {
      spin.stop();
    }
    const where = (k: string) => (upload ? `${bucket}/${prefix}${k}` : join(localDir, k));
    if (ctx.flag("dryRun")) return printJSON({ direction: upload ? "upload" : "download", copy: copy.map(where), delete: remove.map(where) });
    const unchanged = (upload ? local.size : remote.size) - copy.length;
    if (!copy.length && !remove.length) {
      if (ctx.json) return printJSON({ copied: [], deleted: [], unchanged });
      return log.success(`Already in sync ${c.muted(`(${unchanged} file${unchanged === 1 ? "" : "s"})`)}`);
    }
    if (remove.length && !(await confirm(`Delete ${remove.length} file${remove.length === 1 ? "" : "s"} from ${upload ? `${bucket}/${prefix}` : localDir}?`, ctx.flag("yes"))))
      return log.info("Aborted.");

    const started = Date.now();
    let done = 0;
    let bytes = 0;
    const bar = spinner(`${upload ? "Uploading" : "Downloading"} 0/${copy.length}`);
    try {
      await runPool(copy, 4, async (k) => {
        if (upload) {
          const l = local.get(k)!;
          await uploadFile(bucket, prefix + k, l.abs, l.size, contentTypeOf(k));
          bytes += l.size;
        } else {
          await saveTo(await download(objectPath(bucket, prefix + k)), join(localDir, k));
          bytes += remote.get(k)!.size;
        }
        bar.update(`${upload ? "Uploading" : "Downloading"} ${++done}/${copy.length}`);
      });
      for (const k of remove) {
        if (upload) await api.del(objectPath(bucket, prefix + k));
        else await removeFile(join(localDir, k));
      }
    } finally {
      bar.stop();
    }
    if (ctx.json) return printJSON({ copied: copy.map(where), deleted: remove.map(where), unchanged });
    log.success(
      `${upload ? "Uploaded" : "Downloaded"} ${copy.length} file${copy.length === 1 ? "" : "s"} ${c.muted(`(${formatBytes(bytes)}, ${unchanged} unchanged) ${formatDuration(Date.now() - started)}`)}`,
    );
    if (remove.length) log.success(`Deleted ${remove.length} file${remove.length === 1 ? "" : "s"}`);
  },
};

export const storage: Group = {
  name: "storage",
  aliases: ["object-storage", "os"],
  summary: "Object Storage buckets and files",
  commands: [list, create, put, get, sync, rm, deleteBucket],
};
