// Projects: an ordnary.toml says what a folder deploys to, so `ocli deploy`
// needs no flags, the way wrangler.toml works for wrangler.
import { spawn, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { ApiError, api } from "../api";
import { UsageError } from "../args";
import type { Command } from "../command";
import { ask, interactive } from "../prompt";
import { parseToml, TomlError } from "../toml";
import { c, formatDuration, log, printJSON } from "../ui";
import { findRuntime, readSource, type Runtime } from "./runtimes";
import { deployFolder, findSite, reportDeploy, type Site } from "./sites";

export const PROJECT_FILE = "ordnary.toml";

export type ProjectConfig = {
  root: string;
  file: string;
  site?: { name: string; dir: string; build?: string; spa?: boolean };
  runtime?: { name: string; script: string; build?: string; vars?: Record<string, string>; compatibility_date?: string };
};

/** Finds ordnary.toml in this folder or the nearest one above it. */
export async function loadProject(start = process.cwd(), explicit?: string): Promise<ProjectConfig | undefined> {
  let file = explicit ? resolve(explicit) : "";
  if (!file) {
    for (let dir = resolve(start); ; dir = dirname(dir)) {
      if (existsSync(join(dir, PROJECT_FILE))) {
        file = join(dir, PROJECT_FILE);
        break;
      }
      if (dirname(dir) === dir) return undefined;
    }
  }
  let raw;
  try {
    raw = parseToml(await readFile(file, "utf8")) as any;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new UsageError(`No ${file}.`);
    throw new UsageError(`${relative(process.cwd(), file) || file}: ${e instanceof TomlError ? e.message : (e as Error).message}`);
  }
  const cfg: ProjectConfig = { root: dirname(file), file };
  const need = (t: string, k: string, v: unknown) => {
    if (typeof v !== "string" || !v) throw new UsageError(`${PROJECT_FILE}: [${t}] needs ${k} = "...".`);
    return v;
  };
  if (raw.site) cfg.site = { name: need("site", "name", raw.site.name), dir: need("site", "dir", raw.site.dir), build: raw.site.build, spa: raw.site.spa === true };
  if (raw.runtime)
    cfg.runtime = {
      name: need("runtime", "name", raw.runtime.name),
      script: need("runtime", "script", raw.runtime.script),
      build: raw.runtime.build,
      vars: raw.runtime.vars,
      compatibility_date: raw.runtime.compatibility_date,
    };
  if (!cfg.site && !cfg.runtime) throw new UsageError(`${PROJECT_FILE} has neither a [site] nor a [runtime] table.`);
  return cfg;
}

/** Runs a build command; its output goes to stderr so stdout keeps only the result. */
function runBuild(command: string, cwd: string): Promise<void> {
  log.info(`${c.muted("$")} ${command}`);
  return new Promise((ok, fail) => {
    const child = spawn(command, { cwd, shell: true, stdio: ["inherit", process.stderr, process.stderr] });
    child.on("error", fail);
    child.on("exit", (code) => (code === 0 ? ok() : fail(new UsageError(`The build failed (exit status ${code}): ${command}`))));
  });
}

function gitMessage(cwd: string): string | undefined {
  try {
    return execFileSync("git", ["log", "-1", "--format=%h %s"], { cwd, stdio: ["ignore", "pipe", "ignore"] }).toString().trim().slice(0, 200) || undefined;
  } catch {
    return undefined;
  }
}

const isNotFound = (e: unknown) => e instanceof ApiError && e.status === 404;

const deploy: Command = {
  name: "deploy",
  summary: "Build and deploy the project in this folder (ordnary.toml)",
  description: `Reads ${PROJECT_FILE} here or in a folder above, runs its build commands, and deploys the [site] and [runtime] in it. A site or runtime that does not exist yet is created. Without a message, the last git commit is used. Run \`ocli init\` to create ${PROJECT_FILE}.`,
  flags: {
    config: { type: "string", short: "c", description: `Path to the project file (default: ${PROJECT_FILE})`, value: "file" },
    preview: { type: "boolean", description: "Deploy the site as a preview; the runtime is skipped" },
    branch: { type: "string", short: "b", description: "Name the site deployment after a branch", value: "branch" },
    message: { type: "string", short: "m", description: "A note shown with the site deployment", value: "text" },
    build: { type: "boolean", description: "Run the build commands (default: yes; --no-build skips them)" },
  },
  examples: ["ocli deploy", "ocli deploy --preview", "ocli deploy --no-build -m \"Fix typo\""],
  async run(ctx) {
    const project = await loadProject(process.cwd(), ctx.flag("config"));
    if (!project) throw new UsageError(`No ${PROJECT_FILE} in this folder or above it. Run \`ocli init\`, or deploy directly with \`ocli sites deploy <dir> --site <name>\`.`);
    const started = Date.now();
    const out: Record<string, unknown> = {};

    if (ctx.flag<boolean>("build") !== false) {
      const commands = [...new Set([project.site?.build, project.runtime?.build].filter((x): x is string => Boolean(x)))];
      for (const cmd of commands) await runBuild(cmd, project.root);
    }

    if (project.site) {
      const s = project.site;
      let site: Site;
      try {
        site = await findSite(s.name);
      } catch (e) {
        if (!isNotFound(e)) throw e;
        site = await api.post<Site>("/sites", { name: s.name, spa: Boolean(s.spa) });
        log.success(`Created site ${c.bold(site.name)}`);
      }
      const r = await deployFolder(site, join(project.root, s.dir), {
        branch: ctx.flag("branch"),
        preview: ctx.flag("preview"),
        message: ctx.flag("message") ?? gitMessage(project.root),
      });
      out.site = r.deployment;
      if (!ctx.json) reportDeploy(site, r);
    }

    if (project.runtime && !ctx.flag("preview")) {
      const rtc = project.runtime;
      const source = await readSource(join(project.root, rtc.script));
      const body: Record<string, unknown> = { source };
      if (rtc.vars) body.vars = Object.fromEntries(Object.entries(rtc.vars).map(([k, v]) => [k, String(v)]));
      const t0 = Date.now();
      let rt: Runtime;
      try {
        const existing = await findRuntime(rtc.name);
        if (rtc.compatibility_date) body.settings = { ...existing.settings, compatibilityDate: rtc.compatibility_date };
        rt = await api.put<Runtime>(`/runtimes/${encodeURIComponent(existing.id)}`, body);
      } catch (e) {
        if (!isNotFound(e)) throw e;
        rt = await api.post<Runtime>("/runtimes", { name: rtc.name, ...body });
        log.success(`Created runtime ${c.bold(rt.name)}`);
      }
      out.runtime = { ...rt, source: undefined };
      if (!ctx.json) {
        if (project.site) log.blank();
        log.success(`Deployed runtime ${c.bold(rt.name)} ${c.muted(formatDuration(Date.now() - t0))}`);
        log.step(c.info(`https://${rt.hostname}`));
      }
    } else if (project.runtime && !ctx.json) log.hint("The runtime has no previews; it was not deployed.");

    if (ctx.json) return printJSON(out);
    if (project.site && project.runtime) log.hint(`Done in ${formatDuration(Date.now() - started)}`);
  },
};

// ---- init -----------------------------------------------------------------

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/^@[^/]+\//, "")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^[^a-z]+|-+$/g, "")
    .slice(0, 50) || "my-site";

const STATIC_INDEX = (name: string) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${name}</title>
    <style>
      body { font: 16px/1.6 system-ui, sans-serif; max-width: 40rem; margin: 6rem auto; padding: 0 1.5rem; color: #1a1a1a; }
      code { background: #f2f2f2; padding: 0.1rem 0.35rem; border-radius: 4px; }
    </style>
  </head>
  <body>
    <h1>${name}</h1>
    <p>Deployed with <code>ocli deploy</code> on Ordnary Cloud. Edit <code>public/index.html</code> and deploy again.</p>
  </body>
</html>
`;

const RUNTIME_INDEX = `// A runtime: every request to the runtime's URL calls fetch().
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health") return new Response("ok");
    return Response.json({ hello: "from Ordnary Cloud", path: url.pathname, mode: env.MODE });
  },
};
`;

/** Guesses the build command and output folder of an existing JS project. */
async function detect(dir: string): Promise<{ build?: string; out: string; spa: boolean; name?: string } | undefined> {
  let pkg: any;
  try {
    pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
  } catch {
    return undefined;
  }
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const pm = existsSync(join(dir, "pnpm-lock.yaml")) ? "pnpm" : existsSync(join(dir, "yarn.lock")) ? "yarn" : existsSync(join(dir, "bun.lockb")) || existsSync(join(dir, "bun.lock")) ? "bun" : "npm";
  const build = pkg.scripts?.build ? `${pm} run build` : undefined;
  let out = "dist";
  if (deps["react-scripts"] || deps["@sveltejs/adapter-static"]) out = "build";
  else if (deps.next) out = "out";
  else if (deps["@angular/core"]) out = `dist/${pkg.name ?? basename(dir)}/browser`;
  else if (deps.gatsby) out = "public";
  else if (deps["@11ty/eleventy"]) out = "_site";
  const spa = Boolean(deps.react || deps.vue || deps["@angular/core"] || deps["solid-js"]) && !deps.next && !deps.astro && !deps.gatsby;
  return { build, out, spa, name: pkg.name };
}

const init: Command = {
  name: "init",
  summary: `Start a project, or add ${PROJECT_FILE} to an existing one`,
  description: `In a folder with a package.json, it writes only ${PROJECT_FILE}, with the build command and output folder it detects. Otherwise it creates a small project from a template: static (a website) or runtime (code that answers requests).`,
  args: [{ name: "dir", description: "Folder to create or set up (default: this folder)", optional: true }],
  flags: {
    template: { type: "string", short: "t", description: "static or runtime", value: "name" },
    name: { type: "string", description: "Site or runtime name (default: from the folder)", value: "name" },
  },
  examples: ["ocli init blog", "ocli init api --template runtime", "ocli init   # in an existing Vite, Astro, Next.js... project"],
  async run(ctx) {
    const dir = resolve(ctx.arg("dir") ?? ".");
    const file = join(dir, PROJECT_FILE);
    if (existsSync(file)) throw new UsageError(`${relative(process.cwd(), file) || PROJECT_FILE} already exists.`);

    const created: string[] = [];
    const write = async (path: string, content: string) => {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), content, { flag: "wx" });
      created.push(path);
    };

    const existing = ctx.flag("template") ? undefined : await detect(dir);
    const name = slug(ctx.flag<string>("name") ?? existing?.name ?? basename(dir));
    let template = ctx.flag<string>("template");
    if (existing) {
      await write(
        PROJECT_FILE,
        `# Deploy with \`ocli deploy\`.\n\n[site]\nname = "${name}"\ndir = "${existing.out}"\n${existing.build ? `build = "${existing.build}"\n` : ""}${existing.spa ? "spa = true # serve index.html for unknown paths\n" : ""}`,
      );
    } else {
      const empty = !existsSync(dir) || (await readdir(dir)).filter((f) => !f.startsWith(".")).length === 0;
      if (!template && interactive()) template = (await ask(`${c.brand("?")} Template ${c.muted("(static, runtime)")} [static]: `)).trim() || "static";
      template ??= "static";
      if (template !== "static" && template !== "runtime") throw new UsageError(`Unknown template ${template}. Use static or runtime.`);
      if (!empty && !ctx.arg("dir")) log.warn("This folder is not empty; existing files are left alone.");
      if (template === "static") {
        await write("public/index.html", STATIC_INDEX(name));
        await write(PROJECT_FILE, `# Deploy with \`ocli deploy\`.\n\n[site]\nname = "${name}"\ndir = "public"\n`);
      } else {
        await write("src/index.js", RUNTIME_INDEX);
        await write(PROJECT_FILE, `# Deploy with \`ocli deploy\`.\n\n[runtime]\nname = "${name}"\nscript = "src/index.js"\n\n[runtime.vars]\nMODE = "production"\n`);
      }
      if (!existsSync(join(dir, ".gitignore"))) await write(".gitignore", "node_modules\n.DS_Store\n");
    }

    if (ctx.json) return printJSON({ dir, name, files: created });
    log.success(`${existing ? "Set up" : "Created"} ${c.bold(name)}`);
    for (const f of created) log.step(f);
    log.blank();
    const cd = relative(process.cwd(), dir);
    log.info(`Next: ${c.bold(`${cd ? `cd ${cd} && ` : ""}ocli deploy`)}`);
    if (existing) log.hint(`Check the output folder in ${PROJECT_FILE} if your build writes elsewhere.`);
  },
};

export const projectCommands: Command[] = [init, deploy];
