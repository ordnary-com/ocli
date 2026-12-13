import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { configDir } from "../config";
import { UsageError } from "../args";
import { api, ApiError, seg } from "../api";
import type { Command, Group } from "../command";
import { confirm, interactive, readStdin } from "../prompt";
import { ago, c, co, errorBox, formatBytes, log, printFields, printJSON, printTable } from "../ui";
import { pick } from "./shared";

type Database = { id: string; name: string; locationHint?: string; jurisdiction?: string; createdAt: string; sizeBytes?: number; tables?: number; region?: string };
type Result = {
  columns: string[];
  rows: unknown[][];
  meta: { duration: number; changes: number; lastRowId: number; rowsRead: number; rowsWritten: number };
};

export async function findDb(ref: string): Promise<Database> {
  const { databases } = await api.get<{ databases: Database[] }>("/sqlite/databases");
  return pick(databases, ref, "database", "ocli serverlite list");
}

const list: Command = {
  name: "list",
  aliases: ["ls"],
  summary: "List your databases",
  async run(ctx) {
    const { databases } = await api.get<{ databases: Database[] }>("/sqlite/databases");
    if (ctx.json) return printJSON(databases);
    printTable(
      databases,
      [
        { header: "Name", value: (d) => d.name, color: (v) => co.bold(v) },
        { header: "ID", value: (d) => d.id },
        { header: "Location", value: (d) => d.jurisdiction || d.locationHint },
        { header: "Created", value: (d) => ago(d.createdAt) },
      ],
      "No databases yet. Create one with `ocli serverlite create <name>`.",
    );
  },
};

const create: Command = {
  name: "create",
  summary: "Create a database",
  args: [{ name: "name", description: "Lowercase letters, digits, - and _" }],
  flags: {
    location: { type: "string", description: "Location hint: weur, eeur, wnam, enam, apac, oc", value: "hint" },
    jurisdiction: { type: "string", description: "Keep the data in a jurisdiction: eu or fedramp", value: "eu" },
  },
  async run(ctx) {
    const body: Record<string, string> = { name: ctx.arg("name") };
    if (ctx.flag("location")) body.locationHint = ctx.flag<string>("location")!;
    if (ctx.flag("jurisdiction")) body.jurisdiction = ctx.flag<string>("jurisdiction")!;
    const db = await api.post<Database>("/sqlite/databases", body);
    if (ctx.json) return printJSON(db);
    log.success(`Created database ${c.bold(db.name)}`);
    log.hint(`Run SQL with: ocli serverlite query ${db.name} "select 1"`);
  },
};

const info: Command = {
  name: "info",
  aliases: ["get"],
  summary: "Show a database",
  args: [{ name: "database", description: "Database name or id" }],
  async run(ctx) {
    const db = await api.get<Database>(`/sqlite/databases/${seg(ctx.arg("database"))}`);
    if (ctx.json) return printJSON(db);
    printFields([
      ["Name", db.name],
      ["ID", db.id],
      ["Size", db.sizeBytes !== undefined ? formatBytes(db.sizeBytes) : undefined],
      ["Tables", db.tables],
      ["Region", db.region],
      ["Jurisdiction", db.jurisdiction],
      ["Created", db.createdAt],
    ]);
  },
};

const tables: Command = {
  name: "tables",
  summary: "List a database's tables and views",
  args: [{ name: "database", description: "Database name or id" }],
  flags: { schema: { type: "boolean", description: "Print the CREATE statements" } },
  async run(ctx) {
    const db = await findDb(ctx.arg("database"));
    const { tables: all } = await api.get<{ tables: { name: string; type: string; sql: string }[] }>(`/sqlite/databases/${seg(db.id)}/tables`);
    if (ctx.json) return printJSON(all);
    if (ctx.flag("schema")) return void process.stdout.write(all.map((t) => t.sql.trim() + ";").join("\n\n") + "\n");
    printTable(all, [
      { header: "Name", value: (t) => t.name, color: (v) => co.bold(v) },
      { header: "Type", value: (t) => t.type },
    ], "No tables.");
  },
};

function printResult(r: Result) {
  if (!r.columns?.length) return;
  printTable(
    r.rows.map((row) => row),
    r.columns.map((col, i) => ({
      header: col,
      value: (row: unknown[]) => {
        const v = row[i];
        return v === null ? "NULL" : typeof v === "object" ? JSON.stringify(v) : (v as string);
      },
      color: (v: string) => (v === "NULL" ? co.muted(v) : v),
    })),
    "(no rows)",
  );
}

const query: Command = {
  name: "query",
  aliases: ["sql", "execute"],
  summary: "Run SQL against a database",
  description: "Pass the SQL as an argument, with --file, or on standard input. Statements in one call run in order.",
  args: [
    { name: "database", description: "Database name or id" },
    { name: "sql", description: "The SQL to run", optional: true, rest: true },
  ],
  flags: {
    file: { type: "string", short: "f", description: "Read SQL from a file", value: "path" },
    param: { type: "string", short: "p", multiple: true, description: "Bind a ? parameter, in order", value: "value" },
  },
  examples: [
    'ocli serverlite query app "select * from users limit 10"',
    'ocli serverlite query app "select * from users where email = ?" -p a@b.c',
    "ocli serverlite query app --file schema.sql",
  ],
  async run(ctx) {
    const db = await findDb(ctx.arg("database"));
    let sql = ctx.arg("sql");
    const file = ctx.flag<string>("file");
    if (file) sql = await readFile(file, "utf8");
    else if (!sql && !interactive()) sql = await readStdin();
    if (!sql?.trim()) throw new UsageError("No SQL given. Pass it as an argument, with --file, or on standard input.");
    const params = ctx.flag<string[]>("param");
    const res = await api.post<{ results: Result[]; durationMs: number }>(`/sqlite/databases/${seg(db.id)}/query`, {
      sql,
      ...(params?.length && { params: params.map((p) => (/^-?\d+(\.\d+)?$/.test(p) ? Number(p) : p === "null" ? null : p)) }),
    });
    if (ctx.json) return printJSON(res.results);
    res.results.forEach((r, i) => {
      if (i) process.stdout.write("\n");
      printResult(r);
    });
    const read = res.results.reduce((n, r) => n + (r.meta?.rowsRead ?? 0), 0);
    const written = res.results.reduce((n, r) => n + (r.meta?.rowsWritten ?? 0), 0);
    log.blank();
    log.success(
      `Executed ${res.results.length} statement${res.results.length === 1 ? "" : "s"} in ${res.durationMs} ms ${c.muted(`(${read} rows read, ${written} rows written)`)}`,
    );
  },
};

const del: Command = {
  name: "delete",
  aliases: ["rm"],
  summary: "Delete a database and all its data",
  args: [{ name: "database", description: "Database name or id" }],
  flags: { yes: { type: "boolean", short: "y", description: "Do not ask for confirmation" } },
  async run(ctx) {
    const db = await findDb(ctx.arg("database"));
    if (!(await confirm(`Delete database ${db.name} and all its data? This cannot be undone.`, ctx.flag("yes")))) return log.info("Aborted.");
    await api.del(`/sqlite/databases/${seg(db.id)}`);
    if (ctx.json) return printJSON({ deleted: db.id });
    log.success(`Deleted database ${c.bold(db.name)}`);
  },
};

// ---- shell ----------------------------------------------------------------

const SHELL_HELP = `.tables            List tables and views
.schema [table]    Print CREATE statements
.mode table|json   How results are printed
.timer on|off      Show how long each statement took
.clear             Discard a half-typed statement
.quit              Leave (or Ctrl+D)

End a statement with ; to run it. Up and down walk the history.`;

const shell: Command = {
  name: "shell",
  aliases: ["repl"],
  summary: "Open an interactive SQL prompt on a database",
  description: "Like the sqlite3 prompt: type SQL ending in ;, and dot-commands such as .tables and .schema. History is kept between sessions.",
  args: [{ name: "database", description: "Database name or id" }],
  examples: ["ocli serverlite shell app"],
  async run(ctx) {
    if (!interactive()) throw new UsageError("The shell needs a terminal. Use `ocli serverlite query` in scripts.");
    const db = await findDb(ctx.arg("database"));
    const historyFile = join(configDir(), "serverlite_history");
    const history = (await readFile(historyFile, "utf8").catch(() => "")).split("\n").filter(Boolean).reverse().slice(0, 500);
    let mode: "table" | "json" = ctx.json ? "json" : "table";
    let timer = true;
    let buffer = "";
    let closed = false;

    log.info(`Connected to ${c.bold(db.name)}. Type ${c.bold(".help")} for commands, ${c.bold(".quit")} to leave.`);
    const rl = createInterface({ input: process.stdin, output: process.stderr, history, historySize: 500, terminal: true });
    const prompt = () => {
      if (closed) return;
      rl.setPrompt(buffer ? c.muted(`${" ".repeat(db.name.length - 1)}...> `) : `${c.brand(db.name)}> `);
      rl.prompt();
    };
    const remember = async (entry: string) => {
      await mkdir(configDir(), { recursive: true });
      await appendFile(historyFile, entry.replace(/\n/g, " ") + "\n", { mode: 0o600 });
    };
    const tablesOf = async () =>
      (await api.get<{ tables: { name: string; type: string; sql: string }[] }>(`/sqlite/databases/${seg(db.id)}/tables`)).tables;

    const runSql = async (sql: string) => {
      const res = await api.post<{ results: Result[]; durationMs: number }>(`/sqlite/databases/${seg(db.id)}/query`, { sql });
      if (mode === "json") printJSON(res.results.map((r) => r.rows.map((row) => Object.fromEntries(r.columns.map((col, i) => [col, row[i]])))));
      else
        res.results.forEach((r, i) => {
          if (i) process.stdout.write("\n");
          if (r.columns?.length) printResult(r);
          else log.success(`${r.meta?.changes ?? 0} row${r.meta?.changes === 1 ? "" : "s"} changed`);
        });
      if (timer) log.hint(`${res.durationMs} ms`);
    };

    const dot = async (line: string) => {
      const [cmd, arg] = line.split(/\s+/, 2);
      switch (cmd) {
        case ".quit":
        case ".exit":
          return rl.close();
        case ".help":
          return log.info(SHELL_HELP);
        case ".tables":
          return printTable(await tablesOf(), [{ header: "Name", value: (t) => t.name, color: (v) => co.bold(v) }, { header: "Type", value: (t) => t.type }], "No tables.");
        case ".schema": {
          const all = (await tablesOf()).filter((t) => !arg || t.name === arg);
          return void process.stdout.write(all.map((t) => t.sql.trim() + ";").join("\n\n") + "\n");
        }
        case ".mode":
          if (arg !== "table" && arg !== "json") return log.warn("Use .mode table or .mode json");
          mode = arg;
          return;
        case ".timer":
          timer = arg !== "off";
          return;
        case ".clear":
          buffer = "";
          return;
        default:
          log.warn(`Unknown command ${cmd}. Type .help`);
      }
    };

    await new Promise<void>((done) => {
      rl.on("close", () => {
        closed = true;
        log.blank();
        done();
      });
      rl.on("SIGINT", () => {
        if (buffer) {
          buffer = "";
          process.stderr.write("\n");
          prompt();
        } else rl.close();
      });
      rl.on("line", async (line) => {
        const trimmed = line.trim();
        if (!buffer && trimmed.startsWith(".")) {
          rl.pause();
          try {
            await dot(trimmed);
            await remember(trimmed);
          } catch (e) {
            errorBox((e as Error).message, (e as ApiError).hint);
          }
          if (!closed) rl.resume();
          return prompt();
        }
        buffer += (buffer ? "\n" : "") + line;
        if (!/;\s*$/.test(buffer)) return prompt();
        const sql = buffer;
        buffer = "";
        rl.pause();
        try {
          await runSql(sql);
          await remember(sql);
        } catch (e) {
          errorBox((e as Error).message, (e as ApiError).hint, e instanceof ApiError && e.status ? `Error ${e.status}` : "Error");
        }
        rl.resume();
        prompt();
      });
      prompt();
    });
  },
};

export const serverlite: Group = {
  name: "serverlite",
  aliases: ["sqlite", "db"],
  summary: "Serverless SQLite databases",
  commands: [list, create, info, query, shell, tables, del],
};
