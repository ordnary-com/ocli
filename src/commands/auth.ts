import { hostname } from "node:os";
import { UsageError } from "../args";
import { api, ApiError, request } from "../api";
import type { Command } from "../command";
import { activeProfileName, configPath, credentials, DEFAULT_API_URL, readConfig, writeConfig } from "../config";
import { interactive, readStdin } from "../prompt";
import { c, co, log, printFields, printJSON, printTable, spinner } from "../ui";
import { logo } from "./fun";
import { openBrowser } from "../browser";
import { sleep } from "./shared";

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

type LoginStart = { deviceCode: string; userCode: string; verificationUrl: string; expiresAt: string; interval: number };
type LoginDone = { token?: string; accountId?: string; status?: string };

/**
 * The browser login, like `wrangler login` and `cf auth login`: start a login,
 * have the person approve its code in the console, and collect the API token
 * it creates. The browser can be on another device, so this works over SSH.
 */
async function browserLogin(noBrowser: boolean): Promise<{ token: string; accountId: string }> {
  const start = await request<LoginStart>("POST", "/cli/login", { client: "ocli", hostname: hostname() }, { anonymous: true });
  const url = start.verificationUrl;
  log.info("Approve this login in your browser, signed in to Ordnary Cloud.");
  log.blank();
  log.info(`  ${c.bold(start.userCode)}  ${c.muted("check that the browser shows this code")}`);
  log.blank();
  if (!noBrowser && interactive() && openBrowser(url)) log.step(`Opened ${c.info(url)}`);
  else log.info(`Open this link to continue:\n  ${c.info(url)}`);
  if (!process.stderr.isTTY) log.info("Waiting for approval...");

  const deadline = Date.parse(start.expiresAt) || Date.now() + 10 * 60_000;
  const spin = spinner("Waiting for approval in the browser");
  try {
    while (Date.now() < deadline) {
      await sleep(Math.max(1, start.interval || 2) * 1000);
      let res: LoginDone;
      try {
        res = await request<LoginDone>("POST", "/cli/login/token", { deviceCode: start.deviceCode }, { anonymous: true });
      } catch (e) {
        if (e instanceof ApiError && e.code === "access_denied") throw new ApiError("The login was denied in the browser.", 403, "access_denied");
        if (e instanceof ApiError && e.code === "expired") break;
        if (e instanceof ApiError && (e.status === 0 || e.status >= 500)) continue; // a blip: keep waiting
        throw e;
      }
      if (res?.token && res.accountId) return { token: res.token, accountId: res.accountId };
    }
  } finally {
    spin.stop();
  }
  throw new ApiError("The login expired before it was approved.", 410, "expired", "Run `ocli login` again.");
}

const login: Command = {
  name: "login",
  summary: "Sign in to Ordnary Cloud",
  description:
    "Opens the console in your browser to approve this machine; that creates an API token, valid for 90 days, kept in ~/.config/ordnary/cli.json and readable only by you. With --token or --token-stdin it saves an API token you already have instead. To sign in to a second account, add --profile <name>. In CI, set ORDNARY_API_TOKEN and skip login.",
  flags: {
    "no-browser": { type: "boolean", description: "Only print the link, for when the browser is on another device" },
    token: { type: "string", description: "Save this API token instead (prefer --token-stdin, which keeps it out of your shell history)", value: "oct_..." },
    "token-stdin": { type: "boolean", description: "Read an API token from standard input instead" },
    "api-url": { type: "string", description: "API base URL", value: "url" },
  },
  examples: ["ocli login", "ocli login --no-browser", "ocli login --profile work", "echo $TOKEN | ocli login --token-stdin"],
  async run(ctx) {
    const cfg = await readConfig();
    const name = activeProfileName(cfg);
    const apiUrl = (ctx.flag<string>("apiUrl") ?? process.env.ORDNARY_API_URL ?? cfg.profiles[name]?.apiUrl ?? DEFAULT_API_URL).replace(/\/+$/, "");
    process.env.ORDNARY_API_URL = apiUrl;

    let token = ctx.flag<string>("token");
    if (ctx.flag("tokenStdin")) token = (await readStdin()).trim();
    let accountId: string | undefined;
    if (token) {
      if (!/^oct_[0-9a-f]{16}_\S{32,}$/.test(token)) throw new UsageError("That does not look like an Ordnary API token (oct_...).");
    } else {
      ({ token, accountId } = await browserLogin(Boolean(ctx.flag("noBrowser"))));
    }

    const info = await request<TokenInfo>("GET", "/token", undefined, { token });
    cfg.profiles[name] = {
      token,
      apiUrl: apiUrl === DEFAULT_API_URL ? undefined : apiUrl,
      account: { id: info.accountId ?? accountId },
      tokenName: info.token.name,
    };
    cfg.current = name;
    await writeConfig(cfg);

    if (ctx.json) return printJSON({ profile: name, token: info.token, accountId: info.accountId });
    log.success(`Logged in as ${c.bold(info.token.name)}${Object.keys(cfg.profiles).length > 1 ? ` ${c.muted(`(profile ${name})`)}` : ""}`);
    log.step(`Access: ${scopeList(info.token.scopes)}`);
    if (info.token.expiresAt) log.step(`Expires: ${new Date(info.token.expiresAt).toUTCString()}`);
    if (process.env.ORDNARY_API_TOKEN) log.warn("ORDNARY_API_TOKEN is set and is used instead of the saved token.");
  },
};

const logout: Command = {
  name: "logout",
  summary: "Sign out and revoke the saved token",
  description: "Revokes the saved API token and removes it from this machine. Pass --keep-token to only remove it here.",
  flags: { "keep-token": { type: "boolean", description: "Remove the token from this machine but leave it working" } },
  async run(ctx) {
    const cfg = await readConfig();
    const name = activeProfileName(cfg);
    const profile = cfg.profiles[name];
    if (!profile?.token) {
      log.info("Not logged in.");
      return;
    }
    let revoked = false;
    if (!ctx.flag("keepToken")) {
      try {
        await request("DELETE", "/token", undefined, { token: profile.token });
        revoked = true;
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 401)) log.warn(`Could not revoke the token: ${(e as Error).message}`);
      }
    }
    delete cfg.profiles[name];
    if (cfg.current === name) cfg.current = Object.keys(cfg.profiles)[0];
    await writeConfig(cfg);
    log.success(revoked ? "Logged out and revoked the token" : "Logged out");
    if (cfg.current) log.step(`Now using profile ${c.bold(cfg.current)}`);
    if (!revoked) log.hint(`The token may still work. Revoke it at ${TOKENS_URL}`);
  },
};

const whoami: Command = {
  name: "whoami",
  summary: "Show which token and account this CLI uses",
  async run(ctx) {
    const creds = await credentials();
    if (!creds.token)
      throw new UsageError(
        creds.profile && creds.profile !== "default"
          ? `Not logged in with profile ${creds.profile}. Run \`ocli login --profile ${creds.profile}\`, or see \`ocli profiles\`.`
          : "Not logged in. Run `ocli login`, or set ORDNARY_API_TOKEN.",
      );
    const info = await api.get<TokenInfo>("/token");
    if (ctx.json) return printJSON({ ...info, profile: creds.profile, source: creds.source, apiUrl: creds.apiUrl });
    logo();
    printFields([
      ["Profile", creds.profile],
      ["Token", `${info.token.name} (${info.token.prefix}...)`],
      ["Account", info.accountId],
      ["Access", scopeList(info.token.scopes)],
      ["Expires", info.token.expiresAt ? new Date(info.token.expiresAt).toUTCString() : "never"],
      ["From", creds.source === "env" ? "ORDNARY_API_TOKEN" : configPath()],
      ["API", creds.apiUrl === DEFAULT_API_URL ? undefined : creds.apiUrl],
    ]);
  },
};

const profiles: Command = {
  name: "profiles",
  aliases: ["accounts"],
  summary: "List the accounts you are signed in to",
  description: "Each `ocli login --profile <name>` adds a profile. Switch with `ocli switch <name>`, or use one for a single command with --profile <name> or ORDNARY_PROFILE.",
  async run(ctx) {
    const cfg = await readConfig();
    const current = activeProfileName(cfg);
    const rows = Object.entries(cfg.profiles).map(([name, p]) => ({ name, current: name === current, account: p.account?.id, token: p.tokenName, api: p.apiUrl }));
    if (ctx.json) return printJSON(rows);
    printTable(
      rows,
      [
        { header: "", value: (r) => (r.current ? "*" : " "), color: (v) => co.brand(v) },
        { header: "Profile", value: (r) => r.name, color: (v, r) => (r.current ? co.bold(v) : v) },
        { header: "Account", value: (r) => r.account },
        { header: "Token", value: (r) => r.token },
        { header: "API", value: (r) => r.api },
      ],
      "Not signed in. Run `ocli login`.",
    );
  },
};

const switchProfile: Command = {
  name: "switch",
  summary: "Switch to another signed-in account",
  args: [{ name: "profile", description: "Profile name (see `ocli profiles`)" }],
  examples: ["ocli switch work"],
  async run(ctx) {
    const cfg = await readConfig();
    const name = ctx.arg("profile");
    if (!cfg.profiles[name]) throw new UsageError(`No profile named ${name}. Run \`ocli profiles\` to see them, or \`ocli login --profile ${name}\` to add it.`);
    cfg.current = name;
    await writeConfig(cfg);
    if (ctx.json) return printJSON({ current: name });
    log.success(`Switched to ${c.bold(name)}${cfg.profiles[name].tokenName ? ` ${c.muted(`(${cfg.profiles[name].tokenName})`)}` : ""}`);
  },
};

export const authCommands: Command[] = [login, logout, whoami, profiles, switchProfile];
