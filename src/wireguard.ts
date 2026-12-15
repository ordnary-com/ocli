// WireGuard keys and wg-quick configs for Interconnect's IPv6 tunnels. The
// key pair is made here, on the customer's machine: only the public key is
// ever sent to Ordnary.
import { generateKeyPairSync } from "node:crypto";

export type KeyPair = { privateKey: string; publicKey: string };

/** A WireGuard key: 32 bytes in standard base64, 44 characters ending in "=". */
export function validKey(key: string): boolean {
  if (!/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/.test(key)) return false;
  return Buffer.from(key, "base64").some((b) => b !== 0);
}

const b64 = (b64url: string | undefined) => Buffer.from(b64url ?? "", "base64url").toString("base64");

/** A new X25519 key pair, both halves as raw 32-byte keys in base64, as `wg genkey | wg pubkey` makes them. */
export function generateKeyPair(): KeyPair {
  const { privateKey, publicKey } = generateKeyPairSync("x25519");
  return { privateKey: b64(privateKey.export({ format: "jwk" }).d), publicKey: b64(publicKey.export({ format: "jwk" }).x) };
}

/** What goes in `PrivateKey =` when the CLI does not have the private key. */
export const PRIVATE_KEY_PLACEHOLDER = "<your private key>";

export type TunnelConfig = { address: string; endpoint: string; serverPublicKey: string };

/** A wg-quick config for a tunnel. Without privateKey it has a placeholder to fill in. */
export function wgQuickConfig(t: TunnelConfig, privateKey?: string): string {
  return [
    "[Interface]",
    `PrivateKey = ${privateKey || PRIVATE_KEY_PLACEHOLDER}`,
    `Address = ${t.address}`,
    "MTU = 1420",
    "",
    "[Peer]",
    `PublicKey = ${t.serverPublicKey || "<not known yet, run this command again in a minute>"}`,
    `Endpoint = ${t.endpoint}`,
    "AllowedIPs = ::/0",
    "PersistentKeepalive = 25",
    "",
  ].join("\n");
}
