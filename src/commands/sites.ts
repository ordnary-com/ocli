import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { UsageError } from "../args";
import { api, seg } from "../api";
import type { Command, Group } from "../command";
import { confirm } from "../prompt";
import { ago, c, co, formatBytes, formatDuration, log, printFields, printJSON, printTable, spinner, statusColor } from "../ui";
import { pick, shortId, sleep } from "./shared";
import { deploySummary, qr } from "./fun";

export type Deployment = {
  id: string;
  url: string;
  aliasUrl: string;
  createdAt: string;
  files: number;
  sizeBytes: number;
  message: string;
  environment: string;
  branch: string;
  source: string;
  commit: { sha: string; message: string } | null;
  status: string;
  missing?: string[];
};
export type Site = {
  id: string;
  name: string;
  hostname: string;
  spa: boolean;
  createdAt: string;
  production?: Deployment;
  deployments: number;
  productionBranch: string;
  build: { repoUrl: string; buildCommand: string; outputDir: string; github?: { repo: string } } | null;
  previews: { branch: string; url: string }[];
};
type Domain = { hostname: string; status: string; cnameTarget: string; addresses?: string[]; txtRecordName?: string; txtRecordValue?: string; createdAt: string };
type Build = {
  id: string;
  status: string;
  branch: string;
  environment: string;
  error: string;
  deploymentId: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  log?: string[];
};

export async function findSite(ref: string): Promise<Site> {
  const { sites } = await api.get<{ sites: Site[] | null }>("/sites");
  return pick(sites, ref, "site", "ocli sites list");
}

const list: Command = {
  name: "list",
  aliases: ["ls"],
  summary: "List your sites",
  async run(ctx) {
    const { sites } = await api.get<{ sites: Site[] | null }>("/sites");
    if (ctx.json) return printJSON(sites ?? []);
    printTable(
      sites ?? [],
      [
        { header: "Name", value: (s) => s.name, color: (v) => co.bold(v) },
        { header: "URL", value: (s) => `https://${s.hostname}` },
        { header: "Deployments", value: (s) => s.deployments, align: "right" },
        { header: "Source", value: (s) => s.build?.github?.repo ?? (s.build ? "git" : "upload") },
        { header: "Last deploy", value: (s) => ago(s.production?.createdAt) },
      ],
      "No sites yet. Create one with `ocli sites create <name>`.",
    );
  },
};

const create: Command = {
  name: "create",
  summary: "Create a site",
  args: [{ name: "name", description: "Lowercase name, used in <name>.site.ordnary.com" }],
  flags: { spa: { type: "boolean", description: "Serve index.html for unknown paths (single-page apps)" } },
  async run(ctx) {
    const site = await api.post<Site>("/sites", { name: ctx.arg("name"), spa: Boolean(ctx.flag("spa")) });
    if (ctx.json) return printJSON(site);
    log.success(`Created site ${c.bold(site.name)}`);
    log.step(`https://${site.hostname}`);
    log.hint(`Deploy a folder with: ocli sites deploy ./dist --site ${site.name}`);
  },
};

const info: Command = {
  name: "info",
  aliases: ["get"],
  summary: "Show a site",
  args: [{ name: "site", description: "Site name or id" }],
  async run(ctx) {
    const site = await api.get<Site>(`/sites/${seg((await findSite(ctx.arg("site"))).id)}`);
    if (ctx.json) return printJSON(site);
    printFields([
      ["Name", site.name],
      ["ID", site.id],
      ["URL", `https://${site.hostname}`],
      ["Single-page app", site.spa],
      ["Live deployment", site.production ? `${shortId(site.production.id)} (${ago(site.production.createdAt)})` : "none"],
      ["Deployments", site.deployments],
      ["Repository", site.build?.github?.repo ?? site.build?.repoUrl],
      ["Production branch", site.build ? site.productionBranch : undefined],
      ["Previews", site.previews?.map((p) => `${p.branch} ${p.url}`)],
      ["Created", site.createdAt],
    ]);
  },
};

const del: Command = {
  name: "delete",
  aliases: ["rm"],
  summary: "Delete a site, its deployments and its custom domains",
  args: [{ name: "site", description: "Site name or id" }],
  flags: { yes: { type: "boolean", short: "y", description: "Do not ask for confirmation" } },
  async run(ctx) {
    const site = await findSite(ctx.arg("site"));
    if (!(await confirm(`Delete site ${site.name} and everything deployed to it?`, ctx.flag("yes")))) return log.info("Aborted.");
    await api.del(`/sites/${seg(site.id)}`);
    if (ctx.json) return printJSON({ deleted: site.id });
    log.success(`Deleted site ${c.bold(site.name)}`);
  },
};

// ---- deploy ---------------------------------------------------------------

const LIMITS = { files: 20_000, fileBytes: 25 * 1024 * 1024, totalBytes: 1024 * 1024 * 1024 };
const SKIPPED = /(^|\/)(\.[^/]*|node_modules|__MACOSX|Thumbs\.db)(\/|$)/;
type LocalFile = { path: string; abs: string; size: number; hash?: string };

async function walk(dir: string): Promise<LocalFile[]> {
  const out: LocalFile[] = [];
  const visit = async (abs: string) => {
    for (const entry of await readdir(abs, { withFileTypes: true })) {
      const full = join(abs, entry.name);
      const path = relative(dir, full).split(sep).join("/");
      if (SKIPPED.test(path)) continue;
      if (entry.isDirectory()) await visit(full);
      else if (entry.isFile()) out.push({ path, abs: full, size: (await stat(full)).size });
    }
  };
  await visit(dir);
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function checkLimits(files: LocalFile[]): string {
  if (!files.length) return "The folder is empty.";
  if (!files.some((f) => f.path === "index.html")) return "The folder has no index.html at its top level.";
  if (files.length > LIMITS.files) return `${files.length} files; a deployment holds at most ${LIMITS.files}.`;
  const big = files.find((f) => f.size > LIMITS.fileBytes);
  if (big) return `${big.path} is larger than 25 MB.`;
  if (files.reduce((n, f) => n + f.size, 0) > LIMITS.totalBytes) return "The folder is larger than 1 GB.";
  return "";
}

export type DeployOptions = { branch?: string; preview?: boolean; message?: string };
export type DeployResult = { deployment: Deployment; files: number; uploaded: number; bytes: number; ms: number };

/** Uploads a folder as a new deployment of a site; only files the site lacks are sent. */
export async function deployFolder(site: Site, dirArg: string, opts: DeployOptions): Promise<DeployResult> {
  const dir = resolve(dirArg);
  const started = Date.now();
  const files = await walk(dir).catch((e: NodeJS.ErrnoException) => {
    throw new UsageError(e.code === "ENOENT" ? `No folder at ${dir}.` : e.message);
  });
  const problem = checkLimits(files);
  if (problem) throw new UsageError(problem);
  for (const f of files) f.hash = createHash("sha256").update(await readFile(f.abs)).digest("hex");
  const total = files.reduce((n, f) => n + f.size, 0);
  log.info(`Deploying ${c.bold(String(files.length))} file${files.length === 1 ? "" : "s"} (${formatBytes(total)}) to ${c.bold(site.name)}`);

  const base = `/sites/${seg(site.id)}/deployments`;
  const body: Record<string, unknown> = { files: files.map(({ path, size, hash }) => ({ path, size, hash })), message: opts.message ?? "" };
  if (opts.branch) body.branch = opts.branch;
  if (opts.preview) body.production = false;
  const dep = await api.post<Deployment>(base, body);
  const missing = new Set(dep.missing ?? []);
  const queue: LocalFile[] = [];
  const seen = new Set<string>();
  for (const f of files) if (f.hash && missing.has(f.hash) && !seen.has(f.hash)) seen.add(f.hash), queue.push(f);

  const spin = spinner(`Uploading 0/${queue.length}`);
  let done = 0;
  const worker = async () => {
    for (let f = queue.shift(); f; f = queue.shift()) {
      const content = await readFile(f.abs);
      for (let attempt = 0; ; attempt++) {
        try {
          await api.put(`${base}/${seg(dep.id)}/blobs/${f.hash}`, content);
          break;
        } catch (e) {
          if (attempt >= 2) throw e;
          await sleep(500 * (attempt + 1));
        }
      }
      spin.update(`Uploading ${++done}/${seen.size}`);
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(6, queue.length) }, worker));
  } finally {
    spin.stop();
  }
  log.success(`Uploaded ${seen.size} file${seen.size === 1 ? "" : "s"} ${c.muted(`(${files.length - seen.size} already uploaded) ${formatDuration(Date.now() - started)}`)}`);

  const fin = await api.post<Deployment>(`${base}/${seg(dep.id)}/finish`);
  return { deployment: fin, files: files.length, uploaded: seen.size, bytes: total, ms: Date.now() - started };
}

/** The closing lines: a summary when live, the URLs and a QR code for a preview. */
export function reportDeploy(site: Site, r: DeployResult) {
  const fin = r.deployment;
  if (fin.status === "live") {
    deploySummary({ title: `${site.name} is live`, urls: [`https://${site.hostname}`], files: r.files, uploaded: r.uploaded, bytes: r.bytes, ms: r.ms });
  } else {
    log.success(`Preview ready ${c.muted(formatDuration(r.ms))}`);
    log.step(c.info(fin.url));
    if (fin.aliasUrl) log.step(`${c.info(fin.aliasUrl)} ${c.muted("(branch alias)")}`);
    qr(fin.url);
  }
  log.hint(`Deployment ID: ${fin.id}`);
}

const deploy: Command = {
  name: "deploy",
  summary: "Deploy a folder to a site",
  description: "Only files the site does not have yet are uploaded. Dotfiles and node_modules are skipped. In a folder with ordnary.toml, `ocli deploy` does this without flags.",
  args: [{ name: "dir", description: "The built folder (dist, build, out, ...)" }],
  flags: {
    site: { type: "string", short: "s", description: "Site name or id", value: "name" },
    branch: { type: "string", short: "b", description: "Name the deployment after a branch; other than the production branch it is a preview", value: "branch" },
    preview: { type: "boolean", description: "Deploy as a preview: it gets its own URL and does not go live" },
    message: { type: "string", short: "m", description: "A note shown with the deployment", value: "text" },
  },
  examples: ["ocli sites deploy ./dist --site blog", "ocli sites deploy build -s blog --branch feature-x -m \"New header\""],
  async run(ctx) {
    const siteRef = ctx.flag<string>("site");
    if (!siteRef) throw new UsageError("Missing --site <name>.");
    const site = await findSite(siteRef);
    const r = await deployFolder(site, ctx.arg("dir"), { branch: ctx.flag("branch"), preview: ctx.flag("preview"), message: ctx.flag("message") });
    if (ctx.json) return printJSON(r.deployment);
    reportDeploy(site, r);
  },
};

const deployments: Command = {
  name: "deployments",
  summary: "List a site's deployments",
  args: [{ name: "site", description: "Site name or id" }],
  async run(ctx) {
    const site = await findSite(ctx.arg("site"));
    const { deployments: deps } = await api.get<{ deployments: Deployment[] }>(`/sites/${seg(site.id)}/deployments`);
    if (ctx.json) return printJSON(deps);
    printTable(deps, [
      { header: "ID", value: (d) => d.id },
      { header: "Status", value: (d) => d.status, color: (v) => statusColor(v) },
      { header: "Branch", value: (d) => d.branch || d.environment },
      { header: "Source", value: (d) => d.source },
      { header: "Files", value: (d) => d.files, align: "right" },
      { header: "Size", value: (d) => formatBytes(d.sizeBytes), align: "right" },
      { header: "Message", value: (d) => (d.commit?.message ?? d.message).split("\n")[0].slice(0, 48) },
      { header: "Created", value: (d) => ago(d.createdAt) },
    ]);
  },
};

const promote: Command = {
  name: "promote",
  aliases: ["rollback"],
  summary: "Make an earlier or preview deployment live",
  args: [
    { name: "site", description: "Site name or id" },
    { name: "deployment", description: "Deployment id (see `ocli sites deployments`)" },
  ],
  async run(ctx) {
    const site = await findSite(ctx.arg("site"));
    const ref = ctx.arg("deployment");
    let id = ref;
    if (ref.length < 32) {
      const { deployments: deps } = await api.get<{ deployments: Deployment[] }>(`/sites/${seg(site.id)}/deployments`);
      const hits = deps.filter((d) => d.id.startsWith(ref));
      if (hits.length !== 1) throw new UsageError(hits.length ? `${ref} matches ${hits.length} deployments; give more of the id.` : `No deployment ${ref} on ${site.name}.`);
      id = hits[0].id;
    }
    const d = await api.post<Deployment>(`/sites/${seg(site.id)}/deployments/${seg(id)}/promote`);
    if (ctx.json) return printJSON(d);
    log.success(`Deployment ${c.bold(shortId(d.id))} is live on ${c.bold(site.name)}`);
    log.step(c.info(`https://${site.hostname}`));
  },
};

// ---- builds ---------------------------------------------------------------

const build: Command = {
  name: "build",
  summary: "Build and deploy a site from its connected repository",
  args: [{ name: "site", description: "Site name or id" }],
  flags: {
    branch: { type: "string", short: "b", description: "Branch to build (default: the production branch)", value: "branch" },
    "no-wait": { type: "boolean", description: "Start the build and return without following it" },
  },
  async run(ctx) {
    const site = await findSite(ctx.arg("site"));
    let b = await api.post<Build>(`/sites/${seg(site.id)}/builds`, ctx.flag("branch") ? { branch: ctx.flag("branch") } : {});
    log.info(`Build ${c.bold(shortId(b.id))} started for ${c.bold(site.name)} on ${b.branch}`);
    if (ctx.flag("noWait")) return ctx.json ? printJSON(b) : undefined;

    let printed = 0;
    for (;;) {
      b = await api.get<Build>(`/sites/${seg(site.id)}/builds/${seg(b.id)}`);
      const lines = b.log ?? [];
      if (!ctx.json) for (; printed < lines.length; printed++) process.stderr.write(`${c.muted("│")} ${lines[printed]}\n`);
      if (!["queued", "running"].includes(b.status)) break;
      await sleep(2000);
    }
    if (ctx.json) return printJSON(b);
    if (b.status === "success") {
      log.success(`Build ${shortId(b.id)} succeeded`);
      log.step(c.info(`https://${site.hostname}`));
      return;
    }
    throw new Error(`Build ${shortId(b.id)} ${b.status}${b.error ? `: ${b.error}` : "."}`);
  },
};

// ---- domains --------------------------------------------------------------

const domainsList: Command = {
  name: "list",
  aliases: ["ls"],
  summary: "List a site's custom domains",
  args: [{ name: "site", description: "Site name or id" }],
  async run(ctx) {
    const site = await findSite(ctx.arg("site"));
    const res = await api.get<{ domains: Domain[] | null; cnameTarget: string }>(`/sites/${seg(site.id)}/domains`);
    if (ctx.json) return printJSON(res.domains ?? []);
    printTable(res.domains ?? [], [
      { header: "Hostname", value: (d) => d.hostname, color: (v) => co.bold(v) },
      { header: "Status", value: (d) => d.status, color: (v) => statusColor(v) },
      { header: "CNAME to", value: (d) => d.cnameTarget || res.cnameTarget },
      { header: "Added", value: (d) => ago(d.createdAt) },
    ], `No custom domains. Add one with \`ocli sites domains add ${site.name} <hostname>\`.`);
  },
};

const domainsAdd: Command = {
  name: "add",
  summary: "Add a custom domain to a site",
  args: [
    { name: "site", description: "Site name or id" },
    { name: "hostname", description: "e.g. www.example.com" },
  ],
  async run(ctx) {
    const site = await findSite(ctx.arg("site"));
    const d = await api.post<Domain>(`/sites/${seg(site.id)}/domains`, { hostname: ctx.arg("hostname") });
    if (ctx.json) return printJSON(d);
    log.success(`Added ${c.bold(d.hostname)} to ${c.bold(site.name)}`);
    log.blank();
    log.info("Point it at the site with this DNS record:");
    log.info(`  ${c.bold("CNAME")}  ${d.hostname}  ${d.cnameTarget}`);
    if (d.addresses?.length) log.hint(`  For an apex domain without CNAME flattening, use A records: ${d.addresses.join(", ")}`);
    if (d.txtRecordName) log.info(`  ${c.bold("TXT")}    ${d.txtRecordName}  ${d.txtRecordValue}`);
    log.blank();
    log.hint(`Check its status with: ocli sites domains list ${site.name}`);
  },
};

const domainsRemove: Command = {
  name: "remove",
  aliases: ["rm"],
  summary: "Remove a custom domain from a site",
  args: [
    { name: "site", description: "Site name or id" },
    { name: "hostname", description: "The domain to remove" },
  ],
  flags: { yes: { type: "boolean", short: "y", description: "Do not ask for confirmation" } },
  async run(ctx) {
    const site = await findSite(ctx.arg("site"));
    const host = ctx.arg("hostname").toLowerCase();
    if (!(await confirm(`Remove ${host} from ${site.name}?`, ctx.flag("yes")))) return log.info("Aborted.");
    await api.del(`/sites/${seg(site.id)}/domains/${seg(host)}`);
    if (ctx.json) return printJSON({ removed: host });
    log.success(`Removed ${c.bold(host)} from ${c.bold(site.name)}`);
  },
};

const domains: Group = { name: "domains", summary: "Manage a site's custom domains", commands: [domainsList, domainsAdd, domainsRemove] };

export const sites: Group = {
  name: "sites",
  summary: "Static sites on <name>.site.ordnary.com",
  commands: [list, create, info, deploy, deployments, promote, build, domains, del],
};
