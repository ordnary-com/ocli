import { createPrivateKey, createPublicKey } from "node:crypto";
import { describe, expect, it } from "vitest";
import { generateKeyPair, PRIVATE_KEY_PLACEHOLDER, validKey, wgQuickConfig } from "../src/wireguard";

/** The public key for a raw base64 private key, as `wg pubkey` derives it. */
function publicKeyOf(privateKey: string): string {
  const der = Buffer.concat([Buffer.from("302e020100300506032b656e04220420", "hex"), Buffer.from(privateKey, "base64")]);
  const jwk = createPublicKey(createPrivateKey({ key: der, format: "der", type: "pkcs8" })).export({ format: "jwk" });
  return Buffer.from(jwk.x!, "base64url").toString("base64");
}

const hex64 = (hex: string) => Buffer.from(hex, "hex").toString("base64");

describe("generateKeyPair", () => {
  it("makes raw 32-byte keys in base64, the public one belonging to the private one", () => {
    const { privateKey, publicKey } = generateKeyPair();
    expect(privateKey).toHaveLength(44);
    expect(publicKey).toHaveLength(44);
    expect(Buffer.from(privateKey, "base64")).toHaveLength(32);
    expect(validKey(privateKey) && validKey(publicKey)).toBe(true);
    expect(publicKeyOf(privateKey)).toBe(publicKey);
    expect(generateKeyPair().privateKey).not.toBe(privateKey);
  });
  it("derives keys the way WireGuard does (RFC 7748 test vector)", () => {
    const alicePrivate = hex64("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a");
    expect(publicKeyOf(alicePrivate)).toBe(hex64("8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a"));
  });
});

describe("validKey", () => {
  it("takes 32 bytes of standard base64 only", () => {
    expect(validKey("xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=")).toBe(true);
    expect(validKey("xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg")).toBe(false);
    expect(validKey("xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dh=")).toBe(false); // stray bits
    expect(validKey("xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8D_=")).toBe(false); // URL alphabet
    expect(validKey("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")).toBe(false);
    expect(validKey("")).toBe(false);
  });
});

describe("wgQuickConfig", () => {
  const tunnel = { address: "2a06:9801:f90:1000::1/64", endpoint: "118.91.186.86:51900", serverPublicKey: "c2VydmVyc2VydmVyc2VydmVyc2VydmVyc2VydmVyc2U=" };
  it("is a complete wg-quick config with the private key", () => {
    expect(wgQuickConfig(tunnel, "cHJpdmF0ZXByaXZhdGVwcml2YXRlcHJpdmF0ZXByaXY=")).toBe(
      [
        "[Interface]",
        "PrivateKey = cHJpdmF0ZXByaXZhdGVwcml2YXRlcHJpdmF0ZXByaXY=",
        "Address = 2a06:9801:f90:1000::1/64",
        "MTU = 1420",
        "",
        "[Peer]",
        "PublicKey = c2VydmVyc2VydmVyc2VydmVyc2VydmVyc2VydmVyc2U=",
        "Endpoint = 118.91.186.86:51900",
        "AllowedIPs = ::/0",
        "PersistentKeepalive = 25",
        "",
      ].join("\n"),
    );
  });
  it("has a placeholder without it", () => {
    expect(wgQuickConfig(tunnel)).toContain(`PrivateKey = ${PRIVATE_KEY_PLACEHOLDER}\n`);
  });
});
