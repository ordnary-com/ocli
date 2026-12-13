// Credentials and settings live in ~/.config/ordnary/cli.json (mode 0600),
// or $XDG_CONFIG_HOME/ordnary. One file holds several profiles, one per
// account you sign in to; `ocli switch` picks the current one, and
// --profile or ORDNARY_PROFILE pick one for a single command.
// ORDNARY_API_TOKEN and ORDNARY_API_URL win over the file, so CI never needs a login.
import { mkdir, readFile, rm, writeFile, chmod } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_API_URL = "https://api.ordnary.com";
export const DEFAULT_PROFILE = "default";

export type Profile = {
  token?: string;
  apiUrl?: string;
  /** Account the token was created in, kept for listings without a request. */
  account?: { id?: string; name?: string };
  /** The token's name, e.g. "ocli on MacBook". */
  tokenName?: string;
};

export type Config = {
  current?: string;
  profiles: Record<string, Profile>;
};

export function configDir(): string {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "ordnary");
}
export const configPath = () => join(configDir(), "cli.json");

let profileOverride: string | undefined;
/** --profile for this one command. */
export function setProfileOverride(name: string | undefined) {
  profileOverride = name;
}

export async function readConfig(): Promise<Config> {
  let raw: any = {};
  try {
    raw = JSON.parse(await readFile(configPath(), "utf8"));
  } catch {
    /* no file yet */
  }
  // Files from 0.2 and earlier held one token at the top level.
  if (!raw.profiles) {
    const { token, apiUrl, account } = raw;
    return token ? { current: DEFAULT_PROFILE, profiles: { [DEFAULT_PROFILE]: { token, apiUrl, account } } } : { profiles: {} };
  }
  return raw as Config;
}

export async function writeConfig(cfg: Config): Promise<void> {
  await mkdir(configDir(), { recursive: true, mode: 0o700 });
  await writeFile(configPath(), JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
  await chmod(configPath(), 0o600);
}

export async function clearConfig(): Promise<void> {
  await rm(configPath(), { force: true });
}

/** The profile a command uses: --profile, then ORDNARY_PROFILE, then the current one. */
export function activeProfileName(cfg: Config): string {
  return profileOverride || process.env.ORDNARY_PROFILE || cfg.current || Object.keys(cfg.profiles)[0] || DEFAULT_PROFILE;
}

export type Credentials = { token?: string; apiUrl: string; source: "env" | "config" | "none"; profile?: string };

export async function credentials(): Promise<Credentials> {
  const cfg = await readConfig();
  const name = activeProfileName(cfg);
  const p = cfg.profiles[name];
  const apiUrl = (process.env.ORDNARY_API_URL || p?.apiUrl || DEFAULT_API_URL).replace(/\/+$/, "");
  if (process.env.ORDNARY_API_TOKEN) return { token: process.env.ORDNARY_API_TOKEN, apiUrl, source: "env" };
  if (p?.token) return { token: p.token, apiUrl, source: "config", profile: name };
  return { apiUrl, source: "none", profile: name };
}
