// Commands and groups, and the help text for them, laid out like wrangler's:
// a usage line, a summary, then COMMANDS / POSITIONALS / OPTIONS / GLOBAL FLAGS.
import type { Flags, Parsed } from "./args";
import { c } from "./ui";

export type Ctx = Parsed & {
  json: boolean;
  /** Positional by name, as declared in `args`. */
  arg(name: string): string;
  flag<T = string>(name: string): T | undefined;
};

export type Command = {
  name: string;
  aliases?: string[];
  summary: string;
  /** Extra paragraph under the summary. */
  description?: string;
  /** Positionals in order; a trailing ? marks one optional, ... marks the rest. */
  args?: { name: string; description: string; optional?: boolean; rest?: boolean }[];
  flags?: Flags;
  examples?: string[];
  /** Left out of help and completion. */
  hidden?: boolean;
  run(ctx: Ctx): Promise<void> | void;
};

export type Group = {
  name: string;
  aliases?: string[];
  summary: string;
  commands: (Command | Group)[];
};

export const isGroup = (x: Command | Group): x is Group => "commands" in x;

export const GLOBAL_FLAGS: Flags = {
  json: { type: "boolean", description: "Print the result as JSON" },
  quiet: { type: "boolean", short: "q", description: "Only print the result, no status lines" },
  "dry-run": { type: "boolean", description: "Print the requests that would change something, and send none" },
  profile: { type: "string", description: "Use this signed-in account (see `ocli profiles`)", value: "name" },
  help: { type: "boolean", short: "h", description: "Show help" },
  version: { type: "boolean", short: "v", description: "Show the version number" },
};

const section = (title: string) => c.bold(title);

function rows(entries: [string, string][], indent = 2): string {
  const width = Math.max(...entries.map(([l]) => l.length));
  return entries.map(([l, d]) => `${" ".repeat(indent)}${l.padEnd(width)}  ${c.muted(d)}`).join("\n");
}

function flagRows(flags: Flags): [string, string][] {
  return Object.entries(flags).map(([name, s]) => {
    const short = s.short ? `-${s.short}, ` : "    ";
    const value = s.type === "boolean" ? "" : ` <${s.value ?? (s.type === "number" ? "n" : name)}>`;
    return [`${short}--${name}${value}`, s.description + (s.multiple ? " (repeatable)" : "")];
  });
}

export function groupHelp(path: string[], g: Group): string {
  const out = [`${c.brand(path.join(" "))} <command>`, "", g.summary, "", section("COMMANDS")];
  out.push(
    rows(
      g.commands.filter((cmd) => !("hidden" in cmd && cmd.hidden)).map((cmd) => {
        const args = isGroup(cmd) ? "" : (cmd.args ?? []).map(argLabel).join(" ");
        return [`${path.join(" ")} ${cmd.name}${args ? " " + args : ""}`, cmd.summary];
      }),
    ),
  );
  out.push("", section("GLOBAL FLAGS"), rows(flagRows(GLOBAL_FLAGS)));
  return out.join("\n");
}

const argLabel = (a: NonNullable<Command["args"]>[number]) =>
  a.optional ? `[${a.name}${a.rest ? "..." : ""}]` : `<${a.name}${a.rest ? "..." : ""}>`;

export function commandHelp(path: string[], cmd: Command): string {
  const usage = [path.join(" "), ...(cmd.args ?? []).map(argLabel)].join(" ");
  const out = [c.brand(usage), "", cmd.summary];
  if (cmd.description) out.push("", cmd.description);
  if (cmd.args?.length) out.push("", section("POSITIONALS"), rows(cmd.args.map((a) => [a.name, a.description])));
  if (cmd.flags && Object.keys(cmd.flags).length) out.push("", section("OPTIONS"), rows(flagRows(cmd.flags)));
  out.push("", section("GLOBAL FLAGS"), rows(flagRows(GLOBAL_FLAGS)));
  if (cmd.examples?.length) out.push("", section("EXAMPLES"), cmd.examples.map((e) => `  ${c.muted("$")} ${e}`).join("\n"));
  return out.join("\n");
}
