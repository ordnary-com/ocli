// Credentials and settings live in ~/.config/ordnary/cli.json (mode 0600),
// or $XDG_CONFIG_HOME/ordnary. ORDNARY_API_TOKEN and ORDNARY_API_URL win over
// the file, so CI never needs a login.
import { mkdir, readFile, rm, writeFile, chmod } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_API_URL = "https://api.ordnary.com";

export type Config = {
  token?: string;
  apiUrl?: string;
  /** Account the token was created in, kept for whoami without a request. */
  account?: { id?: string; name?: string };
};

export function configDir(): string {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "ordnary");
}
export const configPath = () => join(configDir(), "cli.json");

export async function readConfig(): Promise<Config> {
  try {
    return JSON.parse(await readFile(configPath(), "utf8")) as Config;
  } catch {
    return {};
  }
}

export async function writeConfig(cfg: Config): Promise<void> {
  await mkdir(configDir(), { recursive: true, mode: 0o700 });
  await writeFile(configPath(), JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
  await chmod(configPath(), 0o600);
}

export async function clearConfig(): Promise<void> {
  await rm(configPath(), { force: true });
}

export type Credentials = { token?: string; apiUrl: string; source: "env" | "config" | "none" };

export async function credentials(): Promise<Credentials> {
  const cfg = await readConfig();
  const apiUrl = (process.env.ORDNARY_API_URL || cfg.apiUrl || DEFAULT_API_URL).replace(/\/+$/, "");
  if (process.env.ORDNARY_API_TOKEN) return { token: process.env.ORDNARY_API_TOKEN, apiUrl, source: "env" };
  if (cfg.token) return { token: cfg.token, apiUrl, source: "config" };
  return { apiUrl, source: "none" };
}
