// Bundles the CLI into one file with no runtime dependencies:
// dist/ocli.mjs, also served as https://console.cloud.ordnary.com/cli/ocli.mjs.
import { build } from "esbuild";
import { readFile, chmod } from "node:fs/promises";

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
