// A small argv parser: positionals, --flag value, --flag=value, boolean
// flags, and -x short aliases. Flags a command does not declare are errors,
// so a typo never silently does the default thing.

export type FlagSpec = {
  type: "string" | "boolean" | "number";
  short?: string;
  description: string;
  /** Shown as the value placeholder in help, e.g. <name>. */
  value?: string;
  multiple?: boolean;
};
export type Flags = Record<string, FlagSpec>;

export type Parsed = {
  positionals: string[];
  flags: Record<string, string | boolean | number | string[] | undefined>;
};

export class UsageError extends Error {}

export function parse(argv: string[], spec: Flags): Parsed {
  const positionals: string[] = [];
  const flags: Parsed["flags"] = {};
  const byShort = new Map(Object.entries(spec).flatMap(([name, s]) => (s.short ? [[s.short, name]] : [])));
  const toCamel = (s: string) => s.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    let name: string | undefined;
    let inline: string | undefined;
    if (a.startsWith("--") && a.length > 2) {
      const eq = a.indexOf("=");
      name = eq === -1 ? a.slice(2) : a.slice(2, eq);
      inline = eq === -1 ? undefined : a.slice(eq + 1);
      if (!spec[name] && name.startsWith("no-") && spec[name.slice(3)]?.type === "boolean") {
        flags[toCamel(name.slice(3))] = false;
        continue;
      }
    } else if (/^-[a-zA-Z]$/.test(a)) {
      name = byShort.get(a.slice(1));
      if (!name) throw new UsageError(`Unknown option ${a}`);
    } else {
      positionals.push(a);
      continue;
    }
    const s = spec[name];
    if (!s) throw new UsageError(`Unknown option --${name}`);
    const key = toCamel(name);
    if (s.type === "boolean") {
      flags[key] = inline === undefined ? true : !/^(false|0|no)$/i.test(inline);
      continue;
    }
    const raw = inline ?? argv[++i];
    if (raw === undefined) throw new UsageError(`--${name} needs a value`);
    let value: string | number = raw;
    if (s.type === "number") {
      value = Number(raw);
      if (!Number.isFinite(value)) throw new UsageError(`--${name} must be a number, got ${raw}`);
    }
    if (s.multiple) flags[key] = [...((flags[key] as string[]) ?? []), String(value)];
    else flags[key] = value;
  }
  return { positionals, flags };
}
