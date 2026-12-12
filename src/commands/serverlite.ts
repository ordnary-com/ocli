import { readFile } from "node:fs/promises";
import { UsageError } from "../args";
import { api, seg } from "../api";
import type { Command, Group } from "../command";
import { confirm, interactive, readStdin } from "../prompt";
import { ago, c, co, formatBytes, log, printFields, printJSON, printTable } from "../ui";
import { pick } from "./shared";

type Database = { id: string; name: string; locationHint?: string; jurisdiction?: string; createdAt: string; sizeBytes?: number; tables?: number; region?: string };
type Result = {
  columns: string[];
  rows: unknown[][];
  meta: { duration: number; changes: number; lastRowId: number; rowsRead: number; rowsWritten: number };
};

async function findDb(ref: string): Promise<Database> {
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

export const serverlite: Group = {
  name: "serverlite",
  aliases: ["sqlite", "db"],
  summary: "Serverless SQLite databases",
  commands: [list, create, info, query, tables, del],
};
