// Once a day, ask npm for the latest version and say so in the banner, the
// way wrangler does. The check never slows a command down by more than a
// moment, and CI, --json and ORDNARY_NO_UPDATE_CHECK turn it off.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { configDir } from "./config";
import { VERSION } from "./ui";

const DAY = 24 * 60 * 60 * 1000;
const file = () => join(configDir(), "update-check.json");

export const updatesEnabled = () => !process.env.CI && !process.env.ORDNARY_NO_UPDATE_CHECK && !VERSION.includes("dev");

/** -1, 0 or 1, comparing x.y.z versions. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  const pb = b.split(/[.-]/).map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  return 0;
}

type Cache = { checkedAt: number; latest?: string };
async function read(): Promise<Cache> {
  try {
    return JSON.parse(await readFile(file(), "utf8"));
  } catch {
    return { checkedAt: 0 };
  }
}

/** The newer version to mention, from the last check. */
export async function availableUpdate(): Promise<string | undefined> {
  if (!updatesEnabled()) return undefined;
  const { latest } = await read();
  return latest && compareVersions(latest, VERSION) > 0 ? latest : undefined;
}

/** Refreshes the cache when it is a day old; gives up after a second and a half. */
export async function checkForUpdate(): Promise<void> {
  if (!updatesEnabled()) return;
  const cache = await read();
  if (Date.now() - cache.checkedAt < DAY) return;
  try {
    const res = await fetch("https://registry.npmjs.org/@ordnary/ocli/latest", { signal: AbortSignal.timeout(1500), headers: { accept: "application/json" } });
    const latest = res.ok ? ((await res.json()) as { version?: string }).version : undefined;
    await mkdir(configDir(), { recursive: true });
    await writeFile(file(), JSON.stringify({ checkedAt: Date.now(), latest: latest ?? cache.latest }));
  } catch {
    /* offline: try again next time */
  }
}
