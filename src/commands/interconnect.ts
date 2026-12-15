import { chmod, writeFile } from "node:fs/promises";
import { api, seg } from "../api";
import { UsageError } from "../args";
import type { Command, Group } from "../command";
import { confirm } from "../prompt";
import { ago, c, co, formatBytes, log, printJSON, printTable, statusColor } from "../ui";
import { generateKeyPair, validKey, wgQuickConfig } from "../wireguard";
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

// ---- IPv6 tunnels -----------------------------------------------------------

type Tunnel = {
  id: string;
  name: string;
  pop: string;
  prefix: string;
  address: string;
  publicKey: string;
  endpoint: string;
  serverPublicKey: string;
  createdAt: string;
  lastHandshake: string | null;
  online: boolean;
  rxBytes: number;
  txBytes: number;
};
type Pop = { code: string; city: string; available: boolean };
type TunnelListing = { tunnels: Tunnel[]; pops: Pop[]; limits?: { tunnels: number } };

const tunnelListing = () => api.get<TunnelListing>("/interconnect/tunnels");

export async function findTunnel(ref: string): Promise<Tunnel> {
  const { tunnels: all } = await tunnelListing();
  return pick(all, ref, "tunnel", "ocli interconnect tunnels list");
}

const outputFlag = { type: "string", short: "o", description: "Write the config to this file (readable only by you) instead of standard output", value: "file" } as const;

/** Writes a config only its owner can read, also when the file was there before. */
async function writeConfig(file: string, config: string) {
  await writeFile(file, config, { mode: 0o600 });
  await chmod(file, 0o600);
}

/** Warns when the PoP has not reported its key yet, which leaves the config incomplete. */
function warnServerKey(t: Tunnel) {
  if (!t.serverPublicKey)
    log.warn(`The ${t.pop} router has not reported its key yet, so [Peer] PublicKey is missing. Run \`ocli interconnect tunnels config ${t.id}\` again in a minute.`);
}

const tunnelsList: Command = {
  name: "list",
  aliases: ["ls"],
  summary: "List your IPv6 tunnels",
  async run(ctx) {
    const { tunnels: all } = await tunnelListing();
    if (ctx.json) return printJSON(all);
    printTable(
      all,
      [
        { header: "Name", value: (t) => t.name, color: (v) => co.bold(v) },
        { header: "ID", value: (t) => t.id },
        { header: "PoP", value: (t) => t.pop },
        { header: "Prefix", value: (t) => t.prefix },
        { header: "Status", value: (t) => (t.online ? "online" : "offline"), color: (v) => statusColor(v) },
        { header: "Last handshake", value: (t) => (t.lastHandshake ? ago(t.lastHandshake) : "never") },
        { header: "Traffic", value: (t) => `${formatBytes(t.rxBytes)} in, ${formatBytes(t.txBytes)} out`, align: "right" },
      ],
      "No tunnels yet. Create one with `ocli interconnect tunnels create --pop <code>`.",
    );
  },
};

const tunnelsPops: Command = {
  name: "pops",
  summary: "List the locations a tunnel can be created at",
  async run(ctx) {
    const { pops } = await tunnelListing();
    if (ctx.json) return printJSON(pops);
    printTable(pops, [
      { header: "Code", value: (p) => p.code, color: (v) => co.bold(v) },
      { header: "City", value: (p) => p.city },
      { header: "Status", value: (p) => (p.available ? "available" : "unavailable"), color: (v) => (v === "available" ? co.success(v) : co.muted(v)) },
    ], "No locations.");
  },
};

const tunnelsCreate: Command = {
  name: "create",
  summary: "Create an IPv6 tunnel: a routed /64 over WireGuard",
  description:
    "Without --public-key, a WireGuard key pair is generated on this machine and the private key is printed once, in the config. Ordnary only receives the public key and cannot show the private key again. With --public-key, bring your own pair (`wg genkey | tee private.key | wg pubkey`) and fill in the private key yourself.",
  flags: {
    pop: { type: "string", description: "Location code, e.g. fra (see `ocli interconnect tunnels pops`)", value: "code" },
    name: { type: "string", description: "Tunnel name (default: after the location)", value: "text" },
    "public-key": { type: "string", description: "Your WireGuard public key, if you made the key pair yourself", value: "key" },
    output: outputFlag,
  },
  examples: [
    "ocli interconnect tunnels create --pop fra -o ordnary6.conf && sudo wg-quick up ./ordnary6.conf",
    "ocli interconnect tunnels create --pop lon --name office --public-key \"$(wg pubkey < private.key)\"",
  ],
  async run(ctx) {
    const pop = ctx.flag<string>("pop")?.trim().toLowerCase();
    if (!pop) throw new UsageError("Missing --pop. Run `ocli interconnect tunnels pops` to see the locations.");
    let publicKey = ctx.flag<string>("publicKey")?.trim();
    let privateKey: string | undefined;
    if (publicKey === undefined) ({ publicKey, privateKey } = generateKeyPair());
    else if (!validKey(publicKey)) throw new UsageError("--public-key must be a WireGuard public key: 44 characters of base64 ending in =, as `wg pubkey` prints it.");

    const body: Record<string, unknown> = { pop, publicKey };
    if (ctx.flag("name")) body.name = ctx.flag("name");
    const res = await api.post<{ tunnel: Tunnel }>("/interconnect/tunnels", body);
    if (!res?.tunnel) return; // --dry-run
    const t = res.tunnel;
    const config = wgQuickConfig(t, privateKey);

    const file = ctx.flag<string>("output");
    let written = false;
    if (file) {
      try {
        await writeConfig(file, config);
        written = true;
      } catch (e) {
        // The tunnel exists now; never lose a private key nobody else has.
        log.warn(`Could not write ${file}: ${e instanceof Error ? e.message : String(e)}. The config follows on standard output instead.`);
      }
    }
    if (ctx.json) return printJSON(written ? { tunnel: t, file } : { tunnel: t, ...(privateKey && { privateKey }), config });

    log.success(`Created tunnel ${c.bold(t.name)} ${c.muted(t.prefix)} at ${c.bold(t.pop)}`);
    warnServerKey(t);
    if (privateKey) log.warn("The config holds your new private key. Ordnary does not keep it and cannot show it again: save the config now.");
    else log.hint("Put your private key in place of <your private key>.");
    if (written && file) log.step(`Wrote ${file}. Bring it up with: sudo wg-quick up ${file.includes("/") ? file : "./" + file}`);
    else process.stdout.write(config);
  },
};

const tunnelsConfig: Command = {
  name: "config",
  summary: "Print a tunnel's wg-quick config, with a placeholder for the private key",
  args: [{ name: "tunnel", description: "Tunnel name or id" }],
  flags: { output: outputFlag },
  examples: ["ocli interconnect tunnels config home -o /etc/wireguard/ordnary6.conf"],
  async run(ctx) {
    const t = await findTunnel(ctx.arg("tunnel"));
    const config = wgQuickConfig(t);
    const file = ctx.flag<string>("output");
    if (file) await writeConfig(file, config);
    if (ctx.json) return printJSON(file ? { tunnel: t, file } : { tunnel: t, config });
    warnServerKey(t);
    log.hint("Put your private key in place of <your private key>.");
    if (file) log.success(`Wrote ${file}`);
    else process.stdout.write(config);
  },
};

const tunnelsRename: Command = {
  name: "rename",
  summary: "Rename a tunnel",
  args: [
    { name: "tunnel", description: "Tunnel name or id" },
    { name: "name", description: "The new name", rest: true },
  ],
  async run(ctx) {
    const t = await findTunnel(ctx.arg("tunnel"));
    const res = await api.patch<{ tunnel: Tunnel }>(`/interconnect/tunnels/${seg(t.id)}`, { name: ctx.arg("name") });
    if (!res?.tunnel) return; // --dry-run
    if (ctx.json) return printJSON(res.tunnel);
    log.success(`Renamed tunnel ${c.bold(t.name)} to ${c.bold(res.tunnel.name)}`);
  },
};

const tunnelsDelete: Command = {
  name: "delete",
  aliases: ["rm"],
  summary: "Delete a tunnel; its /64 stops being routed to you",
  args: [{ name: "tunnel", description: "Tunnel name or id" }],
  flags: { yes: { type: "boolean", short: "y", description: "Do not ask for confirmation" } },
  async run(ctx) {
    const t = await findTunnel(ctx.arg("tunnel"));
    if (!(await confirm(`Delete tunnel ${t.name}? ${t.prefix} stops being routed to you and is not kept for you.`, ctx.flag("yes")))) return log.info("Aborted.");
    await api.del(`/interconnect/tunnels/${seg(t.id)}`);
    if (ctx.json) return printJSON({ deleted: t.id });
    log.success(`Deleted tunnel ${c.bold(t.name)}`);
  },
};

const tunnels: Group = {
  name: "tunnels",
  aliases: ["tunnel"],
  summary: "IPv6 tunnels: a routed /64 over WireGuard",
  commands: [tunnelsList, tunnelsCreate, tunnelsConfig, tunnelsRename, tunnelsDelete, tunnelsPops],
};

export const interconnect: Group = {
  name: "interconnect",
  aliases: ["ic"],
  summary: "Private networks between your machines, and IPv6 tunnels",
  commands: [list, create, machines, keys, tunnels, del],
};
