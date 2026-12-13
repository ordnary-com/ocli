import { api, seg } from "../api";
import type { Command, Group } from "../command";
import { confirm } from "../prompt";
import { ago, c, co, log, printJSON, printTable } from "../ui";
import { pick } from "./shared";

type NetworkInfo = { id: string; name: string; cidr: string; maxMachines: number; createdAt: string };
type Machine = { id: string; name: string; hostname: string; os: string; ip: string; lastSeen: string | null; online: boolean };
type EnrollKey = { id: string; name: string; reusable: boolean; uses: number; expiresAt: string | null; createdAt: string };
type Listing = { networks: { network: NetworkInfo; machines: number; online: number }[] };

export async function findNetwork(ref: string): Promise<NetworkInfo> {
  const { networks } = await api.get<Listing>("/interconnect/networks");
  return pick(networks.map((n) => n.network), ref, "network", "ocli interconnect list");
}

const list: Command = {
  name: "list",
  aliases: ["ls"],
  summary: "List your private networks",
  async run(ctx) {
    const { networks } = await api.get<Listing>("/interconnect/networks");
    if (ctx.json) return printJSON(networks);
    printTable(
      networks,
      [
        { header: "Name", value: (n) => n.network.name, color: (v) => co.bold(v) },
        { header: "ID", value: (n) => n.network.id },
        { header: "Range", value: (n) => n.network.cidr },
        { header: "Machines", value: (n) => `${n.online}/${n.machines} online`, align: "right" },
        { header: "Created", value: (n) => ago(n.network.createdAt) },
      ],
      "No networks yet. Create one with `ocli interconnect create <name>`.",
    );
  },
};

const create: Command = {
  name: "create",
  summary: "Create a private network",
  args: [{ name: "name", description: "Network name" }],
  async run(ctx) {
    const { network } = await api.post<{ network: NetworkInfo }>("/interconnect/networks", { name: ctx.arg("name") });
    if (ctx.json) return printJSON(network);
    log.success(`Created network ${c.bold(network.name)} ${c.muted(network.cidr)}`);
    log.hint(`Add machines with a key from: ocli interconnect keys create ${network.name}`);
  },
};

const machines: Command = {
  name: "machines",
  summary: "List the machines in a network",
  args: [{ name: "network", description: "Network name or id" }],
  async run(ctx) {
    const n = await findNetwork(ctx.arg("network"));
    const res = await api.get<{ machines: Machine[] }>(`/interconnect/networks/${seg(n.id)}`);
    if (ctx.json) return printJSON(res.machines);
    printTable(
      res.machines,
      [
        { header: "Name", value: (m) => m.name || m.hostname, color: (v) => co.bold(v) },
        { header: "IP", value: (m) => m.ip },
        { header: "OS", value: (m) => m.os },
        { header: "Status", value: (m) => (m.online ? "online" : "offline"), color: (v) => (v === "online" ? co.success(v) : co.muted(v)) },
        { header: "Last seen", value: (m) => (m.online ? "now" : ago(m.lastSeen)) },
      ],
      "No machines yet.",
    );
  },
};

const keysList: Command = {
  name: "list",
  aliases: ["ls"],
  summary: "List a network's enrollment keys",
  args: [{ name: "network", description: "Network name or id" }],
  async run(ctx) {
    const n = await findNetwork(ctx.arg("network"));
    const res = await api.get<{ keys: EnrollKey[] }>(`/interconnect/networks/${seg(n.id)}`);
    if (ctx.json) return printJSON(res.keys);
    printTable(res.keys, [
      { header: "Name", value: (k) => k.name, color: (v) => co.bold(v) },
      { header: "ID", value: (k) => k.id },
      { header: "Reusable", value: (k) => k.reusable },
      { header: "Uses", value: (k) => k.uses, align: "right" },
      { header: "Expires", value: (k) => (k.expiresAt ? new Date(k.expiresAt).toISOString().slice(0, 16).replace("T", " ") : "never") },
    ], "No keys.");
  },
};

const keysCreate: Command = {
  name: "create",
  summary: "Create a key that lets machines join a network",
  args: [{ name: "network", description: "Network name or id" }],
  flags: {
    name: { type: "string", description: "Key name", value: "text" },
    reusable: { type: "boolean", description: "Allow more than one machine to join with it" },
    "expires-in": { type: "number", description: "Hours until it expires (max 8760)", value: "hours" },
  },
  async run(ctx) {
    const n = await findNetwork(ctx.arg("network"));
    const body: Record<string, unknown> = { reusable: Boolean(ctx.flag("reusable")) };
    if (ctx.flag("name")) body.name = ctx.flag("name");
    if (ctx.flag("expiresIn") !== undefined) body.expiresInHours = ctx.flag("expiresIn");
    const res = await api.post<{ key: EnrollKey; secret: string }>(`/interconnect/networks/${seg(n.id)}/keys`, body);
    if (ctx.json) return printJSON(res);
    log.success(`Created key ${c.bold(res.key.name)} for ${c.bold(n.name)}`);
    log.warn("Copy the key now. It is not shown again.");
    process.stdout.write(res.secret + "\n");
  },
};

const keys: Group = { name: "keys", summary: "Manage enrollment keys", commands: [keysList, keysCreate] };

const del: Command = {
  name: "delete",
  aliases: ["rm"],
  summary: "Delete a network; its machines are disconnected",
  args: [{ name: "network", description: "Network name or id" }],
  flags: { yes: { type: "boolean", short: "y", description: "Do not ask for confirmation" } },
  async run(ctx) {
    const n = await findNetwork(ctx.arg("network"));
    if (!(await confirm(`Delete network ${n.name}? Every machine in it is disconnected.`, ctx.flag("yes")))) return log.info("Aborted.");
    await api.del(`/interconnect/networks/${seg(n.id)}`);
    if (ctx.json) return printJSON({ deleted: n.id });
    log.success(`Deleted network ${c.bold(n.name)}`);
  },
};

export const interconnect: Group = {
  name: "interconnect",
  aliases: ["ic"],
  summary: "Private networks between your machines",
  commands: [list, create, machines, keys, del],
};
