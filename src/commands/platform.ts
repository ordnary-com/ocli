// Commands about Ordnary Cloud itself rather than one product: status, ping, open.
import { ApiError } from "../api";
import { UsageError } from "../args";
import { openBrowser } from "../browser";
import type { Command } from "../command";
import { credentials } from "../config";
import { interactive } from "../prompt";
import { ago, c, co, log, printJSON, sym } from "../ui";
import { sleep } from "./shared";
import { findSite } from "./sites";
import { findRuntime } from "./runtimes";
import { findDb } from "./serverlite";
import { findProject } from "./halyard";
import { findNetwork } from "./interconnect";
import { findTunnel } from "./tunnels";
import { findApp } from "./netway";

const STATUS_URL = process.env.ORDNARY_STATUS_URL || "https://api.airplane.ordnary.com/api/v1/status";
export const CONSOLE_URL = process.env.ORDNARY_CONSOLE_URL || "https://console.cloud.ordnary.com";

type Monitor = { name: string; state: string; uptime: number; kind?: string; history?: { date: string; uptime: number; state: string }[] };
type Text = string | Record<string, string>;
type Incident = { title: Text; state: string; impact: string; components?: { name: string }[]; startedAt: string; resolvedAt?: string | null; updates?: { state: string; at: string; text: Text }[] };
const en = (t: Text | undefined) => (typeof t === "string" ? t : (t?.en ?? Object.values(t ?? {})[0] ?? ""));

function dayColor(uptime: number) {
  return uptime >= 99.9 ? co.success : uptime >= 99 ? co.warning : co.error;
}

const status: Command = {
  name: "status",
  summary: "Show whether Ordnary Cloud is up",
  description: "The same data as https://ordnary.com/status: every service, its uptime over the last 90 days, and incidents.",
  flags: { history: { type: "boolean", description: "Also list the incidents of the last 30 days" } },
  async run(ctx) {
    const res = await fetch(STATUS_URL, { headers: { accept: "application/json" } }).catch(() => undefined);
    if (!res?.ok) throw new ApiError("Could not load the status page.", res?.status ?? 0, "network", "See https://ordnary.com/status");
    const data = (await res.json()) as { groups: { name: string; monitors: Monitor[] }[]; incidents: Incident[] };
    if (ctx.json) return printJSON(data);

    const open = data.incidents.filter((i) => i.state !== "resolved");
    const monitors = data.groups.flatMap((g) => g.monitors);
    const down = monitors.filter((m) => m.state !== "operational");
    if (!open.length && !down.length) log.success(c.bold("All systems operational"));
    else log.warn(`${open.length || down.length} active issue${(open.length || down.length) === 1 ? "" : "s"}`);
    log.blank();

    const width = Math.max(...monitors.map((m) => m.name.length));
    const days = Math.max(0, Math.min(30, ((process.stdout.columns ?? 80) - width - 16) | 0));
    for (const m of monitors) {
      const ok = m.state === "operational";
      const dot = ok ? co.success("●") : m.state === "degraded" ? co.warning("●") : co.error("●");
      const bar = (m.history ?? []).slice(-days).map((h) => dayColor(h.uptime)("▮")).join("");
      process.stdout.write(`${dot} ${m.name.padEnd(width)}  ${co.muted(`${m.uptime.toFixed(2).padStart(6)}%`)}  ${bar}\n`);
    }

    const recent = ctx.flag("history") ? data.incidents.filter((i) => Date.now() - Date.parse(i.startedAt) < 30 * 864e5) : open;
    for (const i of recent) {
      log.blank();
      const color = i.state === "resolved" ? c.success : i.impact === "minor" ? c.warning : c.error;
      log.info(`${color(i.state === "resolved" ? sym.success : sym.warning)} ${c.bold(en(i.title))} ${c.muted(`${i.impact} ${sym.dot} ${ago(i.startedAt)}`)}`);
      const last = i.updates?.[0];
      if (last) log.step(en(last.text));
    }
    log.blank();
    log.hint("https://ordnary.com/status");
  },
};

// IATA codes of the edge locations people are most likely to land on.
const PLACES: Record<string, string> = {
  AMS: "Amsterdam", FRA: "Frankfurt", LHR: "London", CDG: "Paris", ZRH: "Zürich", BRU: "Brussels", DUS: "Düsseldorf", HAM: "Hamburg",
  MUC: "Munich", BER: "Berlin", TXL: "Berlin", CPH: "Copenhagen", ARN: "Stockholm", OSL: "Oslo", HEL: "Helsinki", DUB: "Dublin",
  MAN: "Manchester", MAD: "Madrid", BCN: "Barcelona", LIS: "Lisbon", MXP: "Milan", FCO: "Rome", VIE: "Vienna", PRG: "Prague",
  WAW: "Warsaw", BUD: "Budapest", OTP: "Bucharest", ATH: "Athens", IST: "Istanbul", LUX: "Luxembourg", MRS: "Marseille",
  IAD: "Ashburn", EWR: "Newark", JFK: "New York", ORD: "Chicago", DFW: "Dallas", ATL: "Atlanta", MIA: "Miami", LAX: "Los Angeles",
  SJC: "San Jose", SEA: "Seattle", YYZ: "Toronto", GRU: "São Paulo", NRT: "Tokyo", HKG: "Hong Kong", SIN: "Singapore", SYD: "Sydney",
  BOM: "Mumbai", DXB: "Dubai", JNB: "Johannesburg",
};

const ping: Command = {
  name: "ping",
  summary: "Measure the latency to Ordnary Cloud from here",
  flags: { count: { type: "number", short: "c", description: "Number of requests (default 5)", value: "n" } },
  async run(ctx) {
    const { apiUrl } = await credentials();
    const count = Math.max(1, Math.min(50, ctx.flag<number>("count") ?? 5));
    const times: number[] = [];
    let edge = "";
    for (let i = 0; i < count; i++) {
      const t0 = performance.now();
      const res = await fetch(`${apiUrl}/cdn-cgi/trace`).catch(() => undefined);
      if (!res?.ok) throw new ApiError(`Could not reach ${new URL(apiUrl).host}.`, res?.status ?? 0, "network", "Check your connection and try again.");
      const body = await res.text();
      const ms = performance.now() - t0;
      times.push(ms);
      edge ||= /^colo=(\w+)$/m.exec(body)?.[1] ?? "";
      if (!ctx.json) log.info(`${c.muted(`#${i + 1}`)} ${ms.toFixed(1)} ms${i === 0 ? c.muted("  (includes connection setup)") : ""}`);
      if (i < count - 1) await sleep(200);
    }
    const warm = times.length > 1 ? times.slice(1) : times;
    const sorted = [...warm].sort((a, b) => a - b);
    const stats = { edge, place: PLACES[edge] ?? null, min: sorted[0], median: sorted[Math.floor(sorted.length / 2)], max: sorted[sorted.length - 1], first: times[0] };
    if (ctx.json) return printJSON(stats);
    log.blank();
    log.success(`${c.bold(new URL(apiUrl).host)} via ${c.bold(stats.place ? `${stats.place} (${edge})` : edge || "the nearest edge")}`);
    log.step(`min ${stats.min.toFixed(1)} ms ${sym.dot} median ${stats.median.toFixed(1)} ms ${sym.dot} max ${stats.max.toFixed(1)} ms`);
  },
};

const PAGES: Record<string, (id: string) => string> = {
  site: (id) => `/compute/sites/${id}`,
  runtime: (id) => `/compute/runtimes/${id}`,
  database: (id) => `/serverlite/databases/${id}`,
  bucket: (id) => `/object-storage/buckets/${id}`,
  halyard: (id) => `/halyard/projects/${id}`,
  network: (id) => `/interconnect/${id}`,
  tunnel: (id) => `/tunnels/${id}`,
  netway: (id) => `/netway/applications/${id}`,
};
const LISTS: Record<string, string> = {
  sites: "/compute/sites", runtimes: "/compute/runtimes", serverlite: "/serverlite/databases", storage: "/object-storage/buckets",
  halyard: "/halyard/projects", interconnect: "/interconnect/networks", tunnels: "/tunnels", netway: "/netway/applications", tokens: "/account/api-tokens",
  billing: "/billing", account: "/account/profile",
};
const ALIASES: Record<string, string> = { sites: "site", runtimes: "runtime", serverlite: "database", db: "database", storage: "bucket", interconnect: "network", tunnels: "tunnel" };

const openCmd: Command = {
  name: "open",
  summary: "Open the console, or a resource in it, in your browser",
  description: `Kinds: ${Object.keys(LISTS).join(", ")}. With a name, it opens that resource.`,
  args: [
    { name: "kind", description: "What to open, e.g. sites or billing", optional: true },
    { name: "name", description: "A resource name or id", optional: true },
  ],
  examples: ["ocli open", "ocli open billing", "ocli open sites blog", "ocli open serverlite app"],
  async run(ctx) {
    const kind = ctx.arg("kind");
    const name = ctx.arg("name");
    let path = "/";
    if (kind && !LISTS[kind] && !PAGES[kind]) throw new UsageError(`Unknown kind ${kind}. Use one of: ${Object.keys(LISTS).join(", ")}.`);
    if (kind && !name) path = LISTS[kind] ?? LISTS[`${kind}s`];
    if (kind && name) path = PAGES[ALIASES[kind] ?? kind]?.(encodeURIComponent(await resolveId(kind, name))) ?? LISTS[kind];
    const url = CONSOLE_URL + path;
    if (ctx.json) return printJSON({ url });
    if (interactive() && openBrowser(url)) log.success(`Opened ${c.info(url)}`);
    else process.stdout.write(url + "\n");
  },
};

/** Console pages use ids, except buckets, which go by name. */
async function resolveId(kind: string, ref: string): Promise<string> {
  const k = ALIASES[kind] ?? kind;
  if (k === "bucket") return ref;
  const find: Record<string, (r: string) => Promise<{ id: string }>> = {
    site: findSite, runtime: findRuntime, database: findDb, halyard: findProject, network: findNetwork, tunnel: findTunnel, netway: findApp,
  };
  return (await find[k](ref)).id;
}

export const platformCommands: Command[] = [status, ping, openCmd];
