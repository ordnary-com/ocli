import { ApiError } from "../api";
import { UsageError } from "../args";

/**
 * Find a resource by id or name in a list, so every command accepts either.
 * Throws a 404-style error that names the list command to run.
 */
export function pick<T extends { id?: string; name?: string }>(items: T[] | null | undefined, ref: string, kind: string, listCmd: string): T {
  const all = items ?? [];
  const hit = all.find((x) => x.id === ref) ?? all.find((x) => x.name === ref) ?? all.find((x) => x.name?.toLowerCase() === ref.toLowerCase());
  if (!hit) throw new ApiError(`No ${kind} named ${ref} in this account.`, 404, "not_found", `Run \`${listCmd}\` to see them.`);
  return hit;
}

/** Parse KEY=VALUE pairs from repeated --var flags. */
export function keyValues(pairs: string[] | undefined, flag: string): Record<string, string> | undefined {
  if (!pairs?.length) return undefined;
  const out: Record<string, string> = {};
  for (const p of pairs) {
    const eq = p.indexOf("=");
    if (eq < 1) throw new UsageError(`--${flag} takes KEY=VALUE, got ${p}`);
    out[p.slice(0, eq)] = p.slice(eq + 1);
  }
  return out;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const shortId = (id: string | undefined) => (id ? id.slice(0, 8) : "");
