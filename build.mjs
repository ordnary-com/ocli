// Bundles the CLI into one file with no runtime dependencies:
// dist/ocli.mjs, also served as https://console.cloud.ordnary.com/cli/ocli.mjs.
import { build } from "esbuild";
import { readFile, chmod, mkdir, writeFile } from "node:fs/promises";

const { version } = JSON.parse(await readFile(new URL("./package.json", import.meta.url), "utf8"));
await build({
  entryPoints: ["src/index.ts"],
  outfile: "dist/ocli.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  banner: { js: "#!/usr/bin/env node" },
  define: { __VERSION__: JSON.stringify(version) },
  legalComments: "none",
});
await chmod("dist/ocli.mjs", 0o755);

// skills/ocli/SKILL.md: the agent guide (AGENTS.md up to "Working on this
// repository") as a skill, so coding agents know ocli in any project.
const agents = await readFile(new URL("./AGENTS.md", import.meta.url), "utf8");
const usage = agents.split(/^## Working on this repository$/m)[0].trimEnd();
const frontmatter = [
  "---",
  "name: ocli",
  `description: ${JSON.stringify("Ordnary Cloud's CLI, ocli. Use for any task on Ordnary Cloud resources from a terminal: signing in, deploying Sites and Runtimes, Serverlite SQL, Object Storage uploads, Halyard feature flags, Interconnect networks and IPv6 tunnels, and Netway applications.")}`,
  "---",
  "",
  "<!-- Generated from AGENTS.md by build.mjs. Edit AGENTS.md instead. -->",
  "",
].join("\n");
await mkdir(new URL("./skills/ocli/", import.meta.url), { recursive: true });
await writeFile(new URL("./skills/ocli/SKILL.md", import.meta.url), frontmatter + usage + "\n");
