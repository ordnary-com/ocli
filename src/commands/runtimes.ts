import { readFile } from "node:fs/promises";
import { UsageError } from "../args";
import { api, seg } from "../api";
import type { Command, Group } from "../command";
import { askSecret, confirm, interactive, readStdin } from "../prompt";
import { ago, c, co, log, printFields, printJSON, printTable, statusColor } from "../ui";
import { keyValues, pick, sleep } from "./shared";

type Settings = { compatibilityDate: string; compatibilityFlags: string[]; smartPlacement: boolean; cpuMs: number; subrequests: number };
export type Runtime = {
  id: string;
  name: string;
  hostname: string;
  source?: string;
  vars: Record<string, string>;
  secrets: string[];
  template: string;
  createdAt: string;
  updatedAt: string;
  deployedAt?: string;
  settings: Settings;
};
type Listing = { runtimes: Runtime[]; templates: { id: string; label: string; description: string; category: string }[]; defaultCompatibilityDate: string };

export async function findRuntime(ref: string): Promise<Runtime> {
  const { runtimes: all } = await api.get<Listing>("/runtimes");
  return pick(all, ref, "runtime", "ocli runtimes list");
}

export async function readSource(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (e) {
    throw new UsageError((e as NodeJS.ErrnoException).code === "ENOENT" ? `No file at ${path}.` : (e as Error).message);
  }
}

const list: Command = {
  name: "list",
  aliases: ["ls"],
  summary: "List your runtimes",
  async run(ctx) {
    const { runtimes: all } = await api.get<Listing>("/runtimes");
    if (ctx.json) return printJSON(all);
    printTable(
      all,
      [
        { header: "Name", value: (r) => r.name, color: (v) => co.bold(v) },
        { header: "URL", value: (r) => `https://${r.hostname}` },
        { header: "Template", value: (r) => r.template },
        { header: "Vars", value: (r) => Object.keys(r.vars ?? {}).length, align: "right" },
        { header: "Secrets", value: (r) => r.secrets?.length ?? 0, align: "right" },
        { header: "Deployed", value: (r) => ago(r.deployedAt ?? r.updatedAt) },
      ],
      "No runtimes yet. Create one with `ocli runtimes create <name> --script worker.js`.",
    );
  },
};

const templates: Command = {
  name: "templates",
  summary: "List the templates a runtime can start from",
  async run(ctx) {
    const { templates: all } = await api.get<Listing>("/runtimes");
    if (ctx.json) return printJSON(all.map(({ id, label, category, description }) => ({ id, label, category, description })));
    printTable(all, [
      { header: "ID", value: (t) => t.id, color: (v) => co.bold(v) },
      { header: "Category", value: (t) => t.category },
      { header: "Description", value: (t) => t.description },
    ]);
  },
};

const settingsFlags = {
  "compatibility-date": { type: "string", description: "Runtime compatibility date", value: "YYYY-MM-DD" },
  "compatibility-flag": { type: "string", multiple: true, description: "Compatibility flag", value: "flag" },
  "cpu-ms": { type: "number", description: "CPU time limit per request in ms (0: the plan's limit)" },
} as const;

function settingsFrom(ctx: Parameters<Command["run"]>[0], base?: Settings): Settings | undefined {
  const date = ctx.flag<string>("compatibilityDate");
  const flags = ctx.flag<string[]>("compatibilityFlag");
  const cpu = ctx.flag<number>("cpuMs");
  if (date === undefined && flags === undefined && cpu === undefined) return undefined;
  return {
    compatibilityDate: date ?? base?.compatibilityDate ?? "",
    compatibilityFlags: flags ?? base?.compatibilityFlags ?? [],
    smartPlacement: base?.smartPlacement ?? false,
    cpuMs: cpu ?? base?.cpuMs ?? 0,
    subrequests: base?.subrequests ?? 0,
  };
}

const create: Command = {
  name: "create",
  summary: "Create a runtime from a script or a template",
  args: [{ name: "name", description: "Lowercase letters, digits and dashes, starting with a letter" }],
  flags: {
    script: { type: "string", description: "A JavaScript module to deploy", value: "file" },
    template: { type: "string", short: "t", description: "Start from a template instead (see `ocli runtimes templates`)", value: "id" },
    var: { type: "string", multiple: true, description: "Plain-text variable", value: "KEY=VALUE" },
    ...settingsFlags,
  },
  examples: ["ocli runtimes create api --script dist/worker.js --var MODE=prod", "ocli runtimes create hello --template hello-world"],
  async run(ctx) {
    const script = ctx.flag<string>("script");
    const body: Record<string, unknown> = { name: ctx.arg("name") };
    if (script) body.source = await readSource(script);
    if (ctx.flag("template")) body.template = ctx.flag("template");
    const vars = keyValues(ctx.flag<string[]>("var"), "var");
    if (vars) body.vars = vars;
    const settings = settingsFrom(ctx);
    if (settings) body.settings = settings;
    const rt = await api.post<Runtime>("/runtimes", body);
    if (ctx.json) return printJSON({ ...rt, source: undefined });
    log.success(`Created runtime ${c.bold(rt.name)}`);
    log.step(c.info(`https://${rt.hostname}`));
  },
};

const deploy: Command = {
  name: "deploy",
  summary: "Deploy a new script, variables or settings to a runtime",
  description: "Only what you pass changes. --var replaces all variables at once.",
  args: [{ name: "runtime", description: "Runtime name or id" }],
  flags: {
    script: { type: "string", description: "A JavaScript module to deploy", value: "file" },
    var: { type: "string", multiple: true, description: "Plain-text variable; replaces the current set", value: "KEY=VALUE" },
    ...settingsFlags,
  },
  examples: ["ocli runtimes deploy api --script dist/worker.js"],
  async run(ctx) {
    const rt = await findRuntime(ctx.arg("runtime"));
    const body: Record<string, unknown> = {};
    const script = ctx.flag<string>("script");
    if (script) body.source = await readSource(script);
    const vars = keyValues(ctx.flag<string[]>("var"), "var");
    if (vars) body.vars = vars;
    const settings = settingsFrom(ctx, rt.settings);
    if (settings) body.settings = settings;
    if (!Object.keys(body).length) throw new UsageError("Nothing to deploy: pass --script, --var or a setting.");
    const started = Date.now();
    const out = await api.put<Runtime>(`/runtimes/${seg(rt.id)}`, body);
    if (ctx.json) return printJSON({ ...out, source: undefined });
    log.success(`Deployed ${c.bold(out.name)} ${c.muted(`${((Date.now() - started) / 1000).toFixed(2)} sec`)}`);
    log.step(c.info(`https://${out.hostname}`));
  },
};

const info: Command = {
  name: "info",
  aliases: ["get"],
  summary: "Show a runtime",
  args: [{ name: "runtime", description: "Runtime name or id" }],
  flags: { source: { type: "boolean", description: "Print the deployed script instead" } },
  async run(ctx) {
    const rt = await api.get<Runtime>(`/runtimes/${seg((await findRuntime(ctx.arg("runtime"))).id)}`);
    if (ctx.flag("source")) return void process.stdout.write(rt.source ?? "");
    if (ctx.json) return printJSON({ ...rt, source: undefined });
    printFields([
      ["Name", rt.name],
      ["ID", rt.id],
      ["URL", `https://${rt.hostname}`],
      ["Template", rt.template],
      ["Variables", Object.entries(rt.vars ?? {}).map(([k, v]) => `${k}=${v}`)],
      ["Secrets", rt.secrets],
      ["Compatibility", `${rt.settings.compatibilityDate}${rt.settings.compatibilityFlags.length ? ` (${rt.settings.compatibilityFlags.join(", ")})` : ""}`],
      ["CPU limit", rt.settings.cpuMs ? `${rt.settings.cpuMs} ms` : "plan default"],
      ["Deployed", rt.deployedAt ? ago(rt.deployedAt) : undefined],
      ["Created", rt.createdAt],
    ]);
  },
};

const del: Command = {
  name: "delete",
  aliases: ["rm"],
  summary: "Delete a runtime",
  args: [{ name: "runtime", description: "Runtime name or id" }],
  flags: { yes: { type: "boolean", short: "y", description: "Do not ask for confirmation" } },
  async run(ctx) {
    const rt = await findRuntime(ctx.arg("runtime"));
    if (!(await confirm(`Delete runtime ${rt.name}? It stops serving immediately.`, ctx.flag("yes")))) return log.info("Aborted.");
    await api.del(`/runtimes/${seg(rt.id)}`);
    if (ctx.json) return printJSON({ deleted: rt.id });
    log.success(`Deleted runtime ${c.bold(rt.name)}`);
  },
};

const metrics: Command = {
  name: "metrics",
  summary: "Show requests, errors and CPU time",
  args: [{ name: "runtime", description: "Runtime name or id" }],
  flags: { hours: { type: "number", description: "Window: 24, 168 or 720 hours (default 24)" } },
  async run(ctx) {
    const rt = await findRuntime(ctx.arg("runtime"));
    const hours = ctx.flag<number>("hours") ?? 24;
    if (![24, 168, 720].includes(hours)) throw new UsageError("--hours must be 24, 168 or 720.");
    const m = await api.get<{ requests: number; errors: number; cpuTimeMs: number; cpuP50: number }>(`/runtimes/${seg(rt.id)}/metrics`, { hours });
    if (ctx.json) return printJSON(m);
    const label = hours === 24 ? "last 24 hours" : hours === 168 ? "last 7 days" : "last 30 days";
    log.info(`${c.bold(rt.name)} ${c.muted(label)}`);
    printFields([
      ["Requests", m.requests.toLocaleString("en-US")],
      ["Errors", `${m.errors.toLocaleString("en-US")}${m.requests ? ` (${((m.errors / m.requests) * 100).toFixed(2)}%)` : ""}`],
      ["CPU time", `${m.cpuTimeMs.toLocaleString("en-US", { maximumFractionDigits: 0 })} ms`],
      ["CPU p50", `${m.cpuP50.toFixed(2)} ms`],
    ]);
  },
};

const secretPut: Command = {
  name: "put",
  aliases: ["set"],
  summary: "Set a secret; asks for the value, or reads it from standard input",
  args: [
    { name: "runtime", description: "Runtime name or id" },
    { name: "name", description: "Secret name, e.g. API_KEY" },
  ],
  examples: ["ocli runtimes secret put api STRIPE_KEY", "op read op://vault/stripe | ocli runtimes secret put api STRIPE_KEY"],
  async run(ctx) {
    const rt = await findRuntime(ctx.arg("runtime"));
    const name = ctx.arg("name");
    const value = interactive() ? await askSecret(`${c.brand("?")} Value for ${name}: `) : (await readStdin()).replace(/\r?\n$/, "");
    if (!value) throw new UsageError("The secret is empty.");
    const out = await api.put<Runtime>(`/runtimes/${seg(rt.id)}/secrets/${seg(name)}`, { value });
    if (ctx.json) return printJSON({ secrets: out.secrets });
    log.success(`Set secret ${c.bold(name)} on ${c.bold(rt.name)}`);
  },
};

const secretDelete: Command = {
  name: "delete",
  aliases: ["rm"],
  summary: "Delete a secret",
  args: [
    { name: "runtime", description: "Runtime name or id" },
    { name: "name", description: "Secret name" },
  ],
  flags: { yes: { type: "boolean", short: "y", description: "Do not ask for confirmation" } },
  async run(ctx) {
    const rt = await findRuntime(ctx.arg("runtime"));
    const name = ctx.arg("name");
    if (!(await confirm(`Delete secret ${name} from ${rt.name}?`, ctx.flag("yes")))) return log.info("Aborted.");
    const out = await api.del<Runtime>(`/runtimes/${seg(rt.id)}/secrets/${seg(name)}`);
    if (ctx.json) return printJSON({ secrets: out?.secrets ?? [] });
    log.success(`Deleted secret ${c.bold(name)} from ${c.bold(rt.name)}`);
  },
};

const secretList: Command = {
  name: "list",
  aliases: ["ls"],
  summary: "List secret names (values are never shown)",
  args: [{ name: "runtime", description: "Runtime name or id" }],
  async run(ctx) {
    const rt = await findRuntime(ctx.arg("runtime"));
    if (ctx.json) return printJSON(rt.secrets ?? []);
    printTable((rt.secrets ?? []).map((name) => ({ name })), [{ header: "Name", value: (s) => s.name }], "No secrets.");
  },
};

const secret: Group = { name: "secret", aliases: ["secrets"], summary: "Manage a runtime's secrets", commands: [secretList, secretPut, secretDelete] };

type LogEvent = {
  time: number;
  level: string;
  message: string;
  outcome?: string;
  request?: { method: string; path: string; status?: number };
  exception?: string;
};

function printEvent(e: LogEvent) {
  const t = new Date(e.time).toLocaleTimeString(undefined, { hour12: false });
  const level = e.level === "error" ? co.error("error") : e.level === "warn" ? co.warning("warn ") : co.muted((e.level || "log").padEnd(5));
  let line: string;
  if (e.request) {
    const st = e.request.status;
    const status = st === undefined ? "" : st >= 500 ? co.error(String(st)) : st >= 400 ? co.warning(String(st)) : co.success(String(st));
    const outcome = e.outcome && e.outcome !== "ok" ? ` ${co.error(e.outcome)}` : "";
    line = `${co.bold(e.request.method)} ${e.request.path} ${status}${outcome}`;
  } else line = e.message;
  process.stdout.write(`${co.muted(t)} ${level} ${line}\n`);
  if (e.exception) process.stdout.write(`${" ".repeat(t.length + 7)}${co.error(e.exception)}\n`);
}

const tail: Command = {
  name: "tail",
  aliases: ["logs"],
  summary: "Follow a runtime's logs as they come in",
  description:
    "Shows requests and console output from the last minute, then keeps following until you press Ctrl+C. Logging is on for every runtime deployed since this feature arrived; deploy an older runtime once to turn it on. With --json, each event is one JSON line.",
  args: [{ name: "runtime", description: "Runtime name or id" }],
  flags: {
    since: { type: "number", description: "Start this many minutes back (default 1, at most 60)", value: "minutes" },
    status: { type: "string", description: "Only show error (errors and failed requests) or ok", value: "error|ok" },
    search: { type: "string", description: "Only show events whose text contains this", value: "text" },
    once: { type: "boolean", description: "Print what is there and stop, instead of following" },
  },
  examples: ["ocli runtimes tail api", "ocli runtimes tail api --status error", "ocli runtimes tail api --json | jq .message"],
  async run(ctx) {
    const rt = await findRuntime(ctx.arg("runtime"));
    const minutes = Math.min(60, Math.max(0, ctx.flag<number>("since") ?? 1));
    const filter = ctx.flag<string>("status");
    const search = ctx.flag<string>("search")?.toLowerCase();
    if (filter && filter !== "error" && filter !== "ok") throw new UsageError("--status takes error or ok.");
    const keep = (e: LogEvent) => {
      const bad = e.level === "error" || (e.outcome && e.outcome !== "ok") || (e.request?.status ?? 0) >= 500;
      if (filter === "error" && !bad) return false;
      if (filter === "ok" && bad) return false;
      if (search && !`${e.message} ${e.request?.path ?? ""} ${e.exception ?? ""}`.toLowerCase().includes(search)) return false;
      return true;
    };
    log.info(`Following ${c.bold(rt.name)} ${c.muted(`(https://${rt.hostname})`)}. Press Ctrl+C to stop.`);
    log.blank();

    let since = Date.now() - minutes * 60_000;
    const seen = new Set<string>();
    let failures = 0;
    for (;;) {
      let res: { now: number; events: LogEvent[] };
      try {
        res = await api.get(`/runtimes/${seg(rt.id)}/logs`, { since });
        failures = 0;
      } catch (e) {
        if (++failures >= 5 || ctx.flag("once")) throw e;
        await sleep(3000);
        continue;
      }
      for (const e of res.events) {
        const id = `${e.time}|${e.level}|${e.message}|${e.request?.path ?? ""}`;
        if (seen.has(id)) continue;
        seen.add(id);
        if (!keep(e)) continue;
        if (ctx.json) process.stdout.write(JSON.stringify(e) + "\n");
        else printEvent(e);
      }
      // Logs reach the store a few seconds late: look back a little each time.
      since = Math.max(since, (res.now ?? Date.now()) - 30_000);
      if (seen.size > 5000) seen.clear();
      if (ctx.flag("once")) return;
      await sleep(2000);
    }
  },
};

// ---- domains --------------------------------------------------------------

interface RuntimeDomain {
  hostname: string;
  status: string;
  cnameTarget: string;
  addresses?: string[];
  createdAt: string;
}

const domainsList: Command = {
  name: "list",
  aliases: ["ls"],
  summary: "List a runtime's custom domains",
  args: [{ name: "runtime", description: "Runtime name or id" }],
  async run(ctx) {
    const rt = await findRuntime(ctx.arg("runtime"));
    const res = await api.get<{ domains: RuntimeDomain[] | null; cnameTarget: string }>(`/runtimes/${seg(rt.id)}/domains`);
    if (ctx.json) return printJSON(res.domains ?? []);
    printTable(res.domains ?? [], [
      { header: "Hostname", value: (d) => d.hostname, color: (v) => co.bold(v) },
      { header: "Status", value: (d) => d.status, color: (v) => statusColor(v) },
      { header: "CNAME to", value: (d) => d.cnameTarget || res.cnameTarget },
      { header: "Added", value: (d) => ago(d.createdAt) },
    ], `No custom domains. Add one with \`ocli runtimes domains add ${rt.name} <hostname>\`.`);
  },
};

const domainsAdd: Command = {
  name: "add",
  summary: "Add a custom domain to a runtime",
  args: [
    { name: "runtime", description: "Runtime name or id" },
    { name: "hostname", description: "e.g. api.example.com" },
  ],
  async run(ctx) {
    const rt = await findRuntime(ctx.arg("runtime"));
    const d = await api.post<RuntimeDomain>(`/runtimes/${seg(rt.id)}/domains`, { hostname: ctx.arg("hostname") });
    if (ctx.json) return printJSON(d);
    log.success(`Added ${c.bold(d.hostname)} to ${c.bold(rt.name)}`);
    log.blank();
    log.info("Point it at the runtime with this DNS record:");
    log.info(`  ${c.bold("CNAME")}  ${d.hostname}  ${d.cnameTarget}`);
    if (d.addresses?.length) log.hint(`  For an apex domain without CNAME flattening, use A records: ${d.addresses.join(", ")}`);
    log.blank();
    log.hint(`Check its status with: ocli runtimes domains list ${rt.name}`);
  },
};

const domainsRemove: Command = {
  name: "remove",
  aliases: ["rm"],
  summary: "Remove a custom domain from a runtime",
  args: [
    { name: "runtime", description: "Runtime name or id" },
    { name: "hostname", description: "The domain to remove" },
  ],
  flags: { yes: { type: "boolean", short: "y", description: "Do not ask for confirmation" } },
  async run(ctx) {
    const rt = await findRuntime(ctx.arg("runtime"));
    const host = ctx.arg("hostname").toLowerCase();
    if (!(await confirm(`Remove ${host} from ${rt.name}?`, ctx.flag("yes")))) return log.info("Aborted.");
    await api.del(`/runtimes/${seg(rt.id)}/domains/${seg(host)}`);
    if (ctx.json) return printJSON({ removed: host });
    log.success(`Removed ${c.bold(host)} from ${c.bold(rt.name)}`);
  },
};

const domains: Group = { name: "domains", summary: "Manage a runtime's custom domains", commands: [domainsList, domainsAdd, domainsRemove] };

export const runtimes: Group = {
  name: "runtimes",
  aliases: ["runtime", "rt"],
  summary: "Serverless JavaScript on <name>-<label>.runtime.ordnary.com",
  commands: [list, create, deploy, info, tail, metrics, secret, domains, templates, del],
};
