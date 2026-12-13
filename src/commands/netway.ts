import { UsageError } from "../args";
import { api, seg } from "../api";
import type { Command, Group } from "../command";
import { confirm } from "../prompt";
import { ago, c, co, log, printFields, printJSON, printTable, statusColor } from "../ui";
import { pick } from "./shared";

type Application = {
  id: string;
  name: string;
  kind: string;
  hostname: string;
  originHost: string;
  originPort: number;
  securityProfile: string;
  status: string;
  hostnameStatus: string;
  sslStatus: string;
  cnameTarget: string;
  ownershipTxtName: string;
  ownershipTxtValue: string;
  certificateTxtName: string;
  certificateTxtValue: string;
  lastError?: string;
  createdAt: string;
};

export async function findApp(ref: string): Promise<Application> {
  const { applications } = await api.get<{ applications: Application[] }>("/netway/applications");
  const hit = applications.find((a) => a.hostname === ref.toLowerCase());
  return hit ?? pick(applications, ref, "application", "ocli netway list");
}

const statusLabel = (s: string) => (s === "awaiting_dns" ? "awaiting DNS" : s);

function dnsRecords(a: Application): [string, string, string][] {
  const out: [string, string, string][] = [["CNAME", a.hostname, a.cnameTarget]];
  if (a.ownershipTxtName) out.push(["TXT", a.ownershipTxtName, a.ownershipTxtValue]);
  if (a.certificateTxtName) out.push(["TXT", a.certificateTxtName, a.certificateTxtValue]);
  return out;
}

function printDns(a: Application) {
  log.info("Add these DNS records at your DNS provider:");
  for (const [type, name, value] of dnsRecords(a)) log.info(`  ${c.bold(type.padEnd(5))}  ${name}  ${value}`);
}

const list: Command = {
  name: "list",
  aliases: ["ls"],
  summary: "List your applications",
  async run(ctx) {
    const { applications } = await api.get<{ applications: Application[] }>("/netway/applications");
    if (ctx.json) return printJSON(applications);
    printTable(
      applications,
      [
        { header: "Name", value: (a) => a.name, color: (v) => co.bold(v) },
        { header: "Hostname", value: (a) => a.hostname },
        { header: "Origin", value: (a) => `${a.originHost}${a.originPort && a.originPort !== 443 ? `:${a.originPort}` : ""}` },
        { header: "Profile", value: (a) => a.securityProfile },
        { header: "Status", value: (a) => statusLabel(a.status), color: (v) => statusColor(v) },
        { header: "Created", value: (a) => ago(a.createdAt) },
      ],
      "No applications yet. Put one behind Netway with `ocli netway create`.",
    );
  },
};

const create: Command = {
  name: "create",
  summary: "Put a website or API behind Netway",
  args: [{ name: "hostname", description: "The public hostname, e.g. www.example.com" }],
  flags: {
    origin: { type: "string", description: "Where your server is: a hostname or IP", value: "host" },
    name: { type: "string", description: "Display name (default: the hostname)", value: "text" },
    api: { type: "boolean", description: "It is an API rather than a website" },
    profile: { type: "string", description: "Security profile: standard (default), strict, or api", value: "profile" },
  },
  examples: ["ocli netway create www.example.com --origin origin.example.com", "ocli netway create api.example.com --origin 203.0.113.7 --api --profile api"],
  async run(ctx) {
    const origin = ctx.flag<string>("origin");
    if (!origin) throw new UsageError("Missing --origin <host>.");
    const kind = ctx.flag("api") ? "api" : "website";
    const profile = ctx.flag<string>("profile") ?? (kind === "api" ? "api" : "standard");
    const a = await api.post<Application>("/netway/applications", {
      name: ctx.flag("name") ?? ctx.arg("hostname"),
      kind,
      hostname: ctx.arg("hostname"),
      originHost: origin,
      securityProfile: profile,
    });
    if (ctx.json) return printJSON(a);
    log.success(`Created ${c.bold(a.hostname)} ${c.muted(`→ ${a.originHost}`)}`);
    log.blank();
    printDns(a);
    log.blank();
    log.hint(`Check progress with: ocli netway info ${a.hostname}`);
  },
};

const info: Command = {
  name: "info",
  aliases: ["get", "status"],
  summary: "Show an application and its DNS and certificate status",
  args: [{ name: "application", description: "Hostname, name or id" }],
  async run(ctx) {
    const a = await api.get<Application>(`/netway/applications/${seg((await findApp(ctx.arg("application"))).id)}`);
    if (ctx.json) return printJSON(a);
    printFields([
      ["Name", a.name],
      ["Hostname", a.hostname],
      ["Origin", `${a.originHost}:${a.originPort}`],
      ["Kind", a.kind],
      ["Profile", a.securityProfile],
      ["Status", statusColor(statusLabel(a.status))],
      ["Hostname check", a.hostnameStatus],
      ["Certificate", a.sslStatus],
      ["Last error", a.lastError],
      ["Created", a.createdAt],
    ]);
    if (a.status !== "active") {
      log.blank();
      printDns(a);
    }
  },
};

const del: Command = {
  name: "delete",
  aliases: ["rm"],
  summary: "Remove an application from Netway",
  args: [{ name: "application", description: "Hostname, name or id" }],
  flags: { yes: { type: "boolean", short: "y", description: "Do not ask for confirmation" } },
  async run(ctx) {
    const a = await findApp(ctx.arg("application"));
    if (!(await confirm(`Remove ${a.hostname} from Netway? Traffic stops being served for it.`, ctx.flag("yes")))) return log.info("Aborted.");
    await api.del(`/netway/applications/${seg(a.id)}`);
    if (ctx.json) return printJSON({ deleted: a.id });
    log.success(`Removed ${c.bold(a.hostname)}`);
  },
};

export const netway: Group = {
  name: "netway",
  summary: "Protect and accelerate your own websites and APIs",
  commands: [list, create, info, del],
};
