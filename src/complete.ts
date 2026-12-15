// Tab completion: `ocli completion zsh|bash|fish` prints a script that calls
// the hidden `ocli __complete <words...>`, which answers with one candidate
// per line: subcommands, flags, and names from the account (cached briefly).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { api } from "./api";
import { UsageError } from "./args";
import { GLOBAL_FLAGS, isGroup, type Command, type Group } from "./command";
import { configDir, readConfig } from "./config";

const FILES = "__files__";
const CACHE_MS = 60_000;

type Lister = () => Promise<string[]>;
const listers: Record<string, Lister> = {
  site: async () => (await api.get<{ sites: { name: string }[] | null }>("/sites")).sites?.map((s) => s.name) ?? [],
  runtime: async () => (await api.get<{ runtimes: { name: string }[] }>("/runtimes")).runtimes.map((r) => r.name),
  database: async () => (await api.get<{ databases: { name: string }[] }>("/sqlite/databases")).databases.map((d) => d.name),
  bucket: async () => (await api.get<{ buckets: { name: string }[] }>("/object-storage/buckets")).buckets.map((b) => b.name + "/"),
  project: async () => (await api.get<{ projects: { name: string }[] }>("/flags/projects")).projects.map((p) => p.name),
  network: async () => (await api.get<{ networks: { network: { name: string } }[] }>("/interconnect/networks")).networks.map((n) => n.network.name),
  tunnel: async () => (await api.get<{ tunnels: { name: string }[] }>("/interconnect/tunnels")).tunnels.map((t) => t.name),
  pop: async () => (await api.get<{ pops: { code: string }[] }>("/interconnect/tunnels")).pops.map((p) => p.code),
  app: async () => (await api.get<{ applications: { hostname: string }[] }>("/netway/applications")).applications.map((a) => a.hostname),
  profile: async () => Object.keys((await readConfig()).profiles),
};

/** What a positional or flag value holds, by its name and the group it is in. */
function kindOf(name: string, group: string): string | undefined {
  if (["dir", "file", "script", "config", "output"].includes(name)) return FILES;
  if (name === "shell") return "shell";
  if (name === "kind") return "kind";
  if (name === "template") return group === "runtimes" ? undefined : "template";
  if (["site", "runtime", "database", "project", "network", "app", "tunnel", "pop"].includes(name)) return name;
  if (group === "storage") return name === "source" || name === "destination" || name === "path" || name === "bucket" ? "bucket" : undefined;
  return undefined;
}

async function cached(kind: string, fn: Lister): Promise<string[]> {
  const file = join(configDir(), "completion-cache.json");
  let cache: Record<string, { at: number; items: string[] }> = {};
  try {
    cache = JSON.parse(await readFile(file, "utf8"));
  } catch {
    /* none yet */
  }
  const hit = cache[kind];
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.items;
  const items = await Promise.race([fn(), new Promise<string[]>((_, no) => setTimeout(() => no(new Error("timeout")), 2000))]).catch(() => hit?.items ?? []);
  cache[kind] = { at: Date.now(), items };
  await mkdir(configDir(), { recursive: true }).catch(() => {});
  await writeFile(file, JSON.stringify(cache), { mode: 0o600 }).catch(() => {});
  return items;
}

async function valuesFor(kind: string | undefined, current: string): Promise<string[]> {
  if (!kind) return [];
  if (kind === FILES) return [FILES];
  if (kind === "shell") return ["zsh", "bash", "fish"];
  if (kind === "template") return ["static", "runtime"];
  if (kind === "kind") return ["sites", "runtimes", "serverlite", "storage", "halyard", "interconnect", "netway", "tokens", "billing", "account"];
  if (kind === "bucket" && current.includes("/")) return [FILES]; // keys: let the shell keep what was typed
  const lister = listers[kind];
  return lister ? cached(kind, lister) : [];
}

export async function complete(root: Group, words: string[]): Promise<string[]> {
  const current = words.length ? words[words.length - 1] : "";
  const done = words.slice(0, -1);
  let node: Command | Group = root;
  let groupName = "";
  let i = 0;
  for (; i < done.length && isGroup(node); i++) {
    const w: string = done[i];
    const next: Command | Group | undefined = node.commands.find((x) => x.name === w || x.aliases?.includes(w));
    if (!next) return [];
    groupName = node.name;
    node = next;
  }
  if (isGroup(node)) {
    return node.commands.filter((x) => !("hidden" in x && x.hidden)).map((x) => x.name).filter((n) => n.startsWith(current));
  }
  const cmd: Command = node;
  const group = isGroup(root) && groupName === "ocli" ? "" : groupName;
  const flags = { ...(cmd.flags ?? {}), ...GLOBAL_FLAGS };

  // The value of a flag that takes one.
  const prev = done[done.length - 1];
  if (prev?.startsWith("--") && i < done.length) {
    const spec = flags[prev.slice(2)];
    if (spec && spec.type !== "boolean") {
      const kind = prev === "--profile" && !cmd.flags?.profile ? "profile" : kindOf(prev.slice(2), group);
      return (await valuesFor(kind, current)).filter((v) => v === FILES || v.startsWith(current));
    }
  }
  if (current.startsWith("-")) return Object.keys(flags).map((f) => `--${f}`).filter((f) => f.startsWith(current));

  // Which positional is being typed: skip flags and their values.
  let pos = 0;
  for (let j = i; j < done.length; j++) {
    const w = done[j];
    if (w.startsWith("--")) {
      const spec = flags[w.slice(2).split("=")[0]];
      if (spec && spec.type !== "boolean" && !w.includes("=")) j++;
    } else if (!w.startsWith("-")) pos++;
  }
  const args = cmd.args ?? [];
  const arg = args[Math.min(pos, args.length - 1)];
  if (!arg || (pos >= args.length && !arg.rest)) return [];
  return (await valuesFor(kindOf(arg.name, group), current)).filter((v) => v === FILES || v.startsWith(current));
}

const SCRIPTS: Record<string, string> = {
  zsh: `#compdef ocli ordnary
# ocli completion for zsh. Add to ~/.zshrc:  eval "$(ocli completion zsh)"
_ocli() {
  local -a out
  out=("\${(@f)$(ocli __complete "\${words[@]:1:$((CURRENT-1))}" 2>/dev/null)}")
  if [[ "\${out[1]}" == "${FILES}" ]]; then _files; else compadd -a out; fi
}
compdef _ocli ocli ordnary
`,
  bash: `# ocli completion for bash. Add to ~/.bashrc:  eval "$(ocli completion bash)"
_ocli() {
  local cur="\${COMP_WORDS[COMP_CWORD]}" IFS=$'\\n'
  local out=($(ocli __complete "\${COMP_WORDS[@]:1:COMP_CWORD}" 2>/dev/null))
  if [[ "\${out[0]}" == "${FILES}" ]]; then COMPREPLY=($(compgen -f -- "$cur")); else COMPREPLY=($(compgen -W "\${out[*]}" -- "$cur")); fi
}
complete -o default -o nospace -F _ocli ocli ordnary
`,
  fish: `# ocli completion for fish. Save as ~/.config/fish/completions/ocli.fish:
#   ocli completion fish > ~/.config/fish/completions/ocli.fish
function __ocli_complete
  set -l tokens (commandline -opc) (commandline -ct)
  set -l out (ocli __complete $tokens[2..-1] 2>/dev/null)
  if test "$out[1]" = "${FILES}"
    __fish_complete_path (commandline -ct)
  else
    printf '%s\\n' $out
  end
end
complete -c ocli -f -a '(__ocli_complete)'
complete -c ordnary -f -a '(__ocli_complete)'
`,
};

export const completion: Command = {
  name: "completion",
  summary: "Print a tab-completion script for your shell",
  description: "It completes commands, flags, and the names of your sites, runtimes, databases, buckets and more.",
  args: [{ name: "shell", description: "zsh, bash or fish" }],
  examples: ['echo \'eval "$(ocli completion zsh)"\' >> ~/.zshrc', "ocli completion fish > ~/.config/fish/completions/ocli.fish"],
  run(ctx) {
    const script = SCRIPTS[ctx.arg("shell")];
    if (!script) throw new UsageError("Use zsh, bash or fish.");
    process.stdout.write(script);
  },
};
