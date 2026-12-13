// Just enough TOML for ordnary.toml: [tables] and [dotted.tables], key = value
// with strings, numbers, booleans and one-line arrays, and # comments.
export class TomlError extends Error {}

type Value = string | number | boolean | Value[] | { [k: string]: Value };
export type Table = { [k: string]: Value };

function parseString(src: string, i: number): [string, number] {
  const q = src[i];
  let out = "";
  for (let j = i + 1; j < src.length; j++) {
    const ch = src[j];
    if (ch === q) return [out, j + 1];
    if (q === '"' && ch === "\\") {
      const esc = src[++j];
      const map: Record<string, string> = { n: "\n", t: "\t", r: "\r", '"': '"', "\\": "\\" };
      if (esc === "u") {
        out += String.fromCharCode(parseInt(src.slice(j + 1, j + 5), 16));
        j += 4;
      } else if (esc in map) out += map[esc];
      else throw new TomlError(`unknown escape \\${esc}`);
    } else out += ch;
  }
  throw new TomlError("unterminated string");
}

function parseValue(src: string, i: number): [Value, number] {
  while (src[i] === " " || src[i] === "\t") i++;
  const ch = src[i];
  if (ch === '"' || ch === "'") return parseString(src, i);
  if (ch === "[") {
    const arr: Value[] = [];
    i++;
    for (;;) {
      while (/[\s,]/.test(src[i] ?? "")) i++;
      if (src[i] === "]") return [arr, i + 1];
      if (i >= src.length) throw new TomlError("unterminated array");
      const [v, next] = parseValue(src, i);
      arr.push(v);
      i = next;
    }
  }
  if (ch === "{") {
    const obj: Table = {};
    i++;
    for (;;) {
      while (/[\s,]/.test(src[i] ?? "")) i++;
      if (src[i] === "}") return [obj, i + 1];
      const m = /^([A-Za-z0-9_-]+|"[^"]*")\s*=\s*/.exec(src.slice(i));
      if (!m) throw new TomlError("bad inline table");
      const [v, next] = parseValue(src, i + m[0].length);
      obj[m[1].replace(/^"|"$/g, "")] = v;
      i = next;
    }
  }
  const m = /^(true|false|[+-]?\d[\d_]*(\.\d+)?)/.exec(src.slice(i));
  if (!m) throw new TomlError(`cannot read the value ${src.slice(i).split("\n")[0]}`);
  const v = m[1] === "true" ? true : m[1] === "false" ? false : Number(m[1].replace(/_/g, ""));
  return [v, i + m[0].length];
}

function tableAt(root: Table, path: string[]): Table {
  let t = root;
  for (const k of path) {
    const next = t[k];
    if (next === undefined) t = t[k] = {};
    else if (typeof next === "object" && !Array.isArray(next)) t = next as Table;
    else throw new TomlError(`${path.join(".")} is not a table`);
  }
  return t;
}

const splitKey = (k: string) => k.split(".").map((p) => p.trim().replace(/^"(.*)"$/, "$1"));

export function parseToml(src: string): Table {
  const root: Table = {};
  let current = root;
  const lines = src.split(/\r?\n/);
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n].trim();
    try {
      if (!line || line.startsWith("#")) continue;
      const header = /^\[([^\]]+)\]\s*(#.*)?$/.exec(line);
      if (header) {
        current = tableAt(root, splitKey(header[1]));
        continue;
      }
      const kv = /^([A-Za-z0-9_.\-" ]+?)\s*=\s*/.exec(line);
      if (!kv) throw new TomlError("expected key = value");
      // Arrays may span lines: join until the brackets balance.
      let rest = line.slice(kv[0].length);
      while (rest.startsWith("[") && (rest.match(/\[/g)?.length ?? 0) > (rest.match(/\]/g)?.length ?? 0) && n + 1 < lines.length) rest += "\n" + lines[++n];
      const [value, end] = parseValue(rest, 0);
      const tail = rest.slice(end).trim();
      if (tail && !tail.startsWith("#")) throw new TomlError(`unexpected ${tail}`);
      const keys = splitKey(kv[1]);
      const t = tableAt(current, keys.slice(0, -1));
      const key = keys[keys.length - 1];
      if (key in t) throw new TomlError(`${key} is set twice`);
      t[key] = value;
    } catch (e) {
      throw new TomlError(`line ${n + 1}: ${(e as Error).message}`);
    }
  }
  return root;
}
