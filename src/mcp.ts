// `ocli mcp`: ocli as a Model Context Protocol server over stdio, so agents
// get its commands as tools. Each tool runs this same CLI with --json in a
// child process, without a terminal: deletions still need confirm: true.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { stripVTControlCharacters } from "node:util";
import { isGroup, type Command, type Group } from "./command";
import { VERSION } from "./ui";

type Tool = { name: string; path: string[]; cmd: Command };

const SKIP = new Set(["login", "logout", "switch", "completion", "mcp", "init", "open", "shell", "hoist"]);
const READ_ONLY = /^(list|info|tables|deployments|metrics|whoami|status|ping|templates|projects|machines|profiles|tail|get|pops|config)$/;
const DESTRUCTIVE = /^(delete|rm|remove|delete-bucket|off)$/;

function collect(g: Group, path: string[] = []): Tool[] {
  return g.commands.flatMap((x) => {
    if (isGroup(x)) return collect(x, [...path, x.name]);
    if (x.hidden || SKIP.has(x.name)) return [];
    const p = [...path, x.name];
    return [{ name: p.join("_").replace(/-/g, "_"), path: p, cmd: x }];
  });
}

const camel = (s: string) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

function schema(cmd: Command) {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const a of cmd.args ?? []) {
    properties[a.name] = { type: "string", description: a.description };
    if (!a.optional) required.push(a.name);
  }
  for (const [name, f] of Object.entries(cmd.flags ?? {})) {
    if (name === "yes") {
      properties.confirm = { type: "boolean", description: "Confirm a deletion. Set it only when the user asked for this exact deletion; it cannot be undone." };
      continue;
    }
    const type = f.type === "boolean" ? "boolean" : f.type === "number" ? "number" : "string";
    properties[camel(name)] = f.multiple ? { type: "array", items: { type }, description: f.description } : { type, description: f.description };
  }
  properties.dryRun = { type: "boolean", description: "Show the requests that would change something, and send none" };
  return { type: "object", properties, required };
}

function argv(tool: Tool, input: Record<string, unknown>): string[] {
  const out = [...tool.path];
  for (const a of tool.cmd.args ?? []) if (input[a.name] !== undefined && input[a.name] !== "") out.push(String(input[a.name]));
  for (const [name, f] of Object.entries(tool.cmd.flags ?? {})) {
    const v = name === "yes" ? input.confirm : input[camel(name)];
    if (v === undefined || v === null) continue;
    if (f.type === "boolean") out.push(v ? `--${name}` : `--no-${name}`);
    else if (Array.isArray(v)) for (const x of v) out.push(`--${name}`, String(x));
    else out.push(`--${name}`, String(v));
  }
  if (input.dryRun) out.push("--dry-run");
  if (tool.cmd.name === "tail") out.push("--once");
  out.push("--json");
  return out;
}

function run(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [process.argv[1], ...args], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ORDNARY_HIDE_BANNER: "1", NO_COLOR: "1", CI: "1", ORDNARY_NO_UPDATE_CHECK: "1" },
      timeout: 15 * 60_000,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => done({ code: code ?? 1, stdout, stderr: stripVTControlCharacters(stderr) }));
  });
}

const clip = (s: string) => (s.length > 100_000 ? s.slice(0, 100_000) + "\n[truncated]" : s);

export async function serveMcp(root: Group) {
  const tools = collect(root);
  const byName = new Map(tools.map((t) => [t.name, t]));
  const send = (msg: unknown) => process.stdout.write(JSON.stringify(msg) + "\n");
  const rl = createInterface({ input: process.stdin });

  for await (const line of rl) {
    if (!line.trim()) continue;
    let msg: { id?: number | string; method?: string; params?: any };
    try {
      msg = JSON.parse(line);
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      continue;
    }
    const reply = (result: unknown) => send({ jsonrpc: "2.0", id: msg.id, result });
    const fail = (code: number, message: string) => send({ jsonrpc: "2.0", id: msg.id, error: { code, message } });
    if (msg.id === undefined) continue; // notifications
    switch (msg.method) {
      case "initialize":
        reply({
          protocolVersion: msg.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "ocli", title: "Ordnary Cloud", version: VERSION },
          instructions:
            "Tools for Ordnary Cloud (Sites, Runtimes, Serverlite, Object Storage, Halyard, Interconnect, Netway). Results are JSON. Deletions need confirm: true, which you set only when the user asked for that exact deletion. If a tool says you are not logged in, ask the user to run `ocli login` in a terminal.",
        });
        break;
      case "ping":
        reply({});
        break;
      case "tools/list":
        reply({
          tools: tools.map((t) => ({
            name: t.name,
            title: `ocli ${t.path.join(" ")}`,
            description: [t.cmd.summary, t.cmd.description].filter(Boolean).join(". "),
            inputSchema: schema(t.cmd),
            annotations: { readOnlyHint: READ_ONLY.test(t.cmd.name), destructiveHint: DESTRUCTIVE.test(t.cmd.name), openWorldHint: true },
          })),
        });
        break;
      case "tools/call": {
        const tool = byName.get(msg.params?.name);
        if (!tool) {
          fail(-32602, `Unknown tool ${msg.params?.name}`);
          break;
        }
        const res = await run(argv(tool, msg.params?.arguments ?? {}));
        const errText = res.stderr
          .replace(/^[┌│└] ?/gm, "")
          .replace(/Pass --yes to confirm when running without a\s+terminal\./, "Call again with confirm: true, but only if the user asked for this exact deletion.")
          .replace(/\n?Run `ocli [^`]+ --help` for usage\./, "")
          .trim();
        const text = res.code === 0 ? res.stdout || res.stderr.trim() || "Done." : errText || res.stdout || `Exit status ${res.code}`;
        reply({ content: [{ type: "text", text: clip(text) }], isError: res.code !== 0 });
        break;
      }
      default:
        fail(-32601, `Method not found: ${msg.method}`);
    }
  }
}

export const mcp: Command = {
  name: "mcp",
  summary: "Run ocli as an MCP server, for AI agents",
  description:
    "Speaks the Model Context Protocol on standard input and output, and offers ocli's commands as tools. Add it to Claude Code with `claude mcp add ordnary -- ocli mcp`. It uses the account you are signed in to (or ORDNARY_API_TOKEN).",
  examples: ["claude mcp add ordnary -- ocli mcp"],
  async run() {
    const { root } = await import("./root");
    await serveMcp(root);
  },
};
