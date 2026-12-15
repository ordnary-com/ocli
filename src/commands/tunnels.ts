import { chmod, writeFile } from "node:fs/promises";
import { api, seg } from "../api";
import { UsageError } from "../args";
import type { Command, Group } from "../command";
import { confirm } from "../prompt";
import { ago, c, co, formatBytes, log, printJSON, printTable, statusColor } from "../ui";
import { generateKeyPair, validKey, wgQuickConfig } from "../wireguard";
import { pick } from "./shared";

// Ordnary IPv6 Tunnels: a routed /64 of public IPv6 over WireGuard from one of
// Ordnary's edge routers. Its own product, at /v1/tunnels.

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

const tunnelListing = () => api.get<TunnelListing>("/tunnels");

export async function findTunnel(ref: string): Promise<Tunnel> {
  const { tunnels: all } = await tunnelListing();
  return pick(all, ref, "tunnel", "ocli tunnels list");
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
    log.warn(`The ${t.pop} router has not reported its key yet, so [Peer] PublicKey is missing. Run \`ocli tunnels config ${t.id}\` again in a minute.`);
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
      "No tunnels yet. Create one with `ocli tunnels create --pop <code>`.",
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
    pop: { type: "string", description: "Location code, e.g. fra (see `ocli tunnels pops`)", value: "code" },
    name: { type: "string", description: "Tunnel name (default: after the location)", value: "text" },
    "public-key": { type: "string", description: "Your WireGuard public key, if you made the key pair yourself", value: "key" },
    output: outputFlag,
  },
  examples: [
    "ocli tunnels create --pop fra -o ordnary6.conf && sudo wg-quick up ./ordnary6.conf",
    "ocli tunnels create --pop lon --name office --public-key \"$(wg pubkey < private.key)\"",
  ],
  async run(ctx) {
    const pop = ctx.flag<string>("pop")?.trim().toLowerCase();
    if (!pop) throw new UsageError("Missing --pop. Run `ocli tunnels pops` to see the locations.");
    let publicKey = ctx.flag<string>("publicKey")?.trim();
    let privateKey: string | undefined;
    if (publicKey === undefined) ({ publicKey, privateKey } = generateKeyPair());
    else if (!validKey(publicKey)) throw new UsageError("--public-key must be a WireGuard public key: 44 characters of base64 ending in =, as `wg pubkey` prints it.");

    const body: Record<string, unknown> = { pop, publicKey };
    if (ctx.flag("name")) body.name = ctx.flag("name");
    const res = await api.post<{ tunnel: Tunnel }>("/tunnels", body);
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
  examples: ["ocli tunnels config home -o /etc/wireguard/ordnary6.conf"],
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
    const res = await api.patch<{ tunnel: Tunnel }>(`/tunnels/${seg(t.id)}`, { name: ctx.arg("name") });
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
    await api.del(`/tunnels/${seg(t.id)}`);
    if (ctx.json) return printJSON({ deleted: t.id });
    log.success(`Deleted tunnel ${c.bold(t.name)}`);
  },
};

export const tunnels: Group = {
  name: "tunnels",
  aliases: ["tunnel"],
  summary: "IPv6 tunnels: a routed /64 over WireGuard",
  commands: [tunnelsList, tunnelsCreate, tunnelsConfig, tunnelsRename, tunnelsDelete, tunnelsPops],
};
