import { parse, UsageError } from "./args";
import { ApiError, AuthError, setDryRun } from "./api";
import { commandHelp, GLOBAL_FLAGS, groupHelp, isGroup, type Command, type Ctx, type Group } from "./command";
import { banner, c, errorBox, log, setQuiet, VERSION } from "./ui";
import { root } from "./root";
import { complete } from "./complete";
import { setProfileOverride } from "./config";
import { availableUpdate, checkForUpdate } from "./update";

/** Walks argv down the command tree; returns the path, the node, and what is left. */
function resolve(argv: string[]): { path: string[]; node: Command | Group; rest: string[] } {
  let node: Command | Group = root;
  const path = ["ocli"];
  let i = 0;
  for (; i < argv.length && isGroup(node); i++) {
    const word: string = argv[i];
    if (word.startsWith("-")) break;
    const next: Command | Group | undefined = node.commands.find((x) => x.name === word || x.aliases?.includes(word));
    if (!next) throw new UsageError(`Unknown command: ${[...path.slice(1), word].join(" ")}`, { cause: { path } });
    node = next;
    path.push(next.name);
  }
  return { path, node, rest: argv.slice(i) };
}

async function main(argv: string[]) {
  if (argv[0] === "--version" || argv[0] === "-v") {
    process.stdout.write(VERSION + "\n");
    return;
  }
  if (argv[0] === "__complete") {
    const out = await complete(root, argv.slice(1)).catch(() => []);
    if (out.length) process.stdout.write(out.join("\n") + "\n");
    return;
  }
  const update = await availableUpdate();
  const bannerExtra = update ? c.warning(`update available ${update}`) : undefined;
  const { path, node, rest } = resolve(argv);
  const wantsHelp = rest.includes("--help") || rest.includes("-h");

  if (isGroup(node)) {
    banner(bannerExtra);
    process.stderr.write("\n" + groupHelp(path, node) + "\n");
    const unknown = rest.find((r) => !r.startsWith("-"));
    if (unknown) throw new UsageError(`Unknown command: ${[...path.slice(1), unknown].join(" ")}`);
    return;
  }
  if (wantsHelp) {
    banner(bannerExtra);
    process.stderr.write("\n" + commandHelp(path, node) + "\n");
    return;
  }

  const parsed = parse(rest, { ...GLOBAL_FLAGS, ...(node.flags ?? {}) });
  const json = Boolean(parsed.flags.json);
  setQuiet(Boolean(parsed.flags.quiet) || json);
  setDryRun(Boolean(parsed.flags.dryRun));
  // A command's own --profile (netway create) wins; ORDNARY_PROFILE still works there.
  if (!node.flags?.profile) setProfileOverride(parsed.flags.profile as string | undefined);

  const args = node.args ?? [];
  const byName: Record<string, string> = {};
  args.forEach((a, i) => {
    const v = a.rest ? parsed.positionals.slice(i).join(" ") : parsed.positionals[i];
    if (!v && !a.optional) throw new UsageError(`Missing <${a.name}>.`, { cause: { path, node } });
    if (v) byName[a.name] = v;
  });
  if (!args.some((a) => a.rest) && parsed.positionals.length > args.length)
    throw new UsageError(`Unexpected argument: ${parsed.positionals[args.length]}`, { cause: { path, node } });

  const ctx: Ctx = {
    ...parsed,
    json,
    arg: (name) => byName[name],
    flag: <T,>(name: string) => parsed.flags[name] as T | undefined,
  };
  const plain = node.name === "mcp" || node.name === "completion";
  if (!plain) banner(bannerExtra);
  await node.run(ctx);
  if (!json && !plain && process.stderr.isTTY) await checkForUpdate();
}

/** Usage errors raised inside a command point at that command's help. */
async function withHelpPath(argv: string[]) {
  try {
    await main(argv);
  } catch (e) {
    if (e instanceof UsageError && !e.cause) {
      try {
        const { path } = resolve(argv);
        throw new UsageError(e.message, { cause: { path } });
      } catch (inner) {
        throw inner instanceof UsageError && inner.cause ? inner : e;
      }
    }
    throw e;
  }
}

function fail(e: unknown): number {
  if (e instanceof UsageError) {
    const path = (e.cause as { path?: string[] } | undefined)?.path ?? ["ocli"];
    errorBox(e.message, `Run \`${[...path, "--help"].join(" ")}\` for usage.`);
    return 1;
  }
  if (e instanceof AuthError) {
    errorBox(e.message, "Run `ocli login`, or set ORDNARY_API_TOKEN to an API token from Account > API tokens.");
    return 1;
  }
  if (e instanceof ApiError) {
    const title = e.status ? `Error ${e.status}${e.code ? ` ${c.muted(`(${e.code})`)}` : ""}` : "Network error";
    errorBox(e.message, e.hint, title);
    return 1;
  }
  errorBox(e instanceof Error ? e.message : String(e), process.env.ORDNARY_DEBUG && e instanceof Error ? e.stack : undefined);
  return 1;
}

process.on("SIGINT", () => {
  log.blank();
  process.exit(130);
});

withHelpPath(process.argv.slice(2)).then(
  () => {},
  (e) => {
    process.exitCode = fail(e);
  },
);
