import { UsageError } from "../args";
import { api, request } from "../api";
import type { Command } from "../command";
import { clearConfig, configPath, credentials, DEFAULT_API_URL, readConfig, writeConfig } from "../config";
import { askSecret, interactive, readStdin } from "../prompt";
import { c, log, printFields, printJSON } from "../ui";

type Scope = { product: string; access: "read" | "write" };
type TokenInfo = {
  token: { id: string; name: string; prefix: string; scopes: Scope[]; expiresAt: string | null; createdAt: string };
  accountId: string;
};

const TOKENS_URL = "https://console.cloud.ordnary.com/account/api-tokens";

const PRODUCT_NAMES: Record<string, string> = {
  sites: "Sites",
  runtimes: "Runtimes",
  serverlite: "Serverlite",
  objectstorage: "Object Storage",
  halyard: "Halyard",
  interconnect: "Interconnect",
  netway: "Netway",
};
const scopeList = (scopes: Scope[]) =>
  scopes.map((s) => `${PRODUCT_NAMES[s.product] ?? s.product} (${s.access})`).join(", ");

const login: Command = {
  name: "login",
  summary: "Save an API token on this machine",
  description: `Create a token under Account > API tokens (${TOKENS_URL}), then paste it here. It is kept in ~/.config/ordnary/cli.json, readable only by you. In CI, set ORDNARY_API_TOKEN instead.`,
  flags: {
    token: { type: "string", description: "The token, instead of a prompt (prefer --token-stdin, which keeps it out of your shell history)", value: "oct_..." },
    "token-stdin": { type: "boolean", description: "Read the token from standard input" },
    "api-url": { type: "string", description: "API base URL", value: "url" },
  },
  examples: ["ocli login", "echo $TOKEN | ocli login --token-stdin"],
  async run(ctx) {
    let token = ctx.flag<string>("token");
    if (ctx.flag("tokenStdin")) token = (await readStdin()).trim();
    if (!token) {
      if (!interactive()) throw new UsageError("No terminal to ask for the token. Pass --token-stdin, or set ORDNARY_API_TOKEN.");
      log.info(`Create a token at ${c.info(TOKENS_URL)}`);
      log.blank();
      token = (await askSecret(`${c.brand("?")} API token: `)).trim();
    }
    if (!/^oct_[0-9a-f]{16}_\S{32,}$/.test(token)) throw new UsageError("That does not look like an Ordnary API token (oct_...).");

    const cfg = await readConfig();
    const apiUrl = (ctx.flag<string>("apiUrl") ?? cfg.apiUrl ?? DEFAULT_API_URL).replace(/\/+$/, "");
    await writeConfig({ ...cfg, apiUrl: apiUrl === DEFAULT_API_URL ? undefined : apiUrl });
    const info = await request<TokenInfo>("GET", "/token", undefined, { token });
    await writeConfig({ ...cfg, token, apiUrl: apiUrl === DEFAULT_API_URL ? undefined : apiUrl, account: { id: info.accountId } });

    if (ctx.json) return printJSON({ token: info.token, accountId: info.accountId });
    log.success(`Logged in with ${c.bold(info.token.name)}`);
    log.step(`Access: ${scopeList(info.token.scopes)}`);
    if (process.env.ORDNARY_API_TOKEN) log.warn("ORDNARY_API_TOKEN is set and is used instead of the saved token.");
  },
};

const logout: Command = {
  name: "logout",
  summary: "Remove the saved API token from this machine",
  description: "The token keeps working until you revoke it under Account > API tokens.",
  async run() {
    const cfg = await readConfig();
    if (!cfg.token) {
      log.info("Not logged in.");
      return;
    }
    await clearConfig();
    log.success("Logged out");
    log.hint(`The token still works until you revoke it: ${TOKENS_URL}`);
  },
};

const whoami: Command = {
  name: "whoami",
  summary: "Show which token and account this CLI uses",
  async run(ctx) {
    const creds = await credentials();
    if (!creds.token) throw new UsageError("Not logged in. Run `ocli login`, or set ORDNARY_API_TOKEN.");
    const info = await api.get<TokenInfo>("/token");
    if (ctx.json) return printJSON({ ...info, source: creds.source, apiUrl: creds.apiUrl });
    printFields([
      ["Token", `${info.token.name} (${info.token.prefix}...)`],
      ["Account", info.accountId],
      ["Access", scopeList(info.token.scopes)],
      ["Expires", info.token.expiresAt ? new Date(info.token.expiresAt).toUTCString() : "never"],
      ["From", creds.source === "env" ? "ORDNARY_API_TOKEN" : configPath()],
      ["API", creds.apiUrl === DEFAULT_API_URL ? undefined : creds.apiUrl],
    ]);
  },
};

export const authCommands: Command[] = [login, logout, whoami];
