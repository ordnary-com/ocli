import { UsageError } from "../args";
import { api, seg } from "../api";
import type { Command, Group } from "../command";
import { confirm } from "../prompt";
import { ago, c, co, log, printFields, printJSON, printTable, statusColor } from "../ui";
import { pick } from "./shared";

type Environment = { id: string; key: string; name: string; sdkKey: string };
type Project = { id: string; name: string; createdAt: string; environments: Environment[]; flagCount: number };
type Serve = { variation?: number; rollout?: { variations: { variation: number; weight: number }[]; bucketBy?: string } };
type Settings = { enabled: boolean; offVariation: number; default: Serve; rules: unknown[]; version: number };
type Flag = {
  id: string;
  key: string;
  name: string;
  description: string;
  kind: string;
  variations: unknown[];
  createdAt: string;
  updatedAt: string;
  settings: Record<string, Settings>;
};

export async function findProject(ref: string): Promise<Project> {
  const { projects } = await api.get<{ projects: Project[] }>("/flags/projects");
  return pick(projects, ref, "project", "ocli halyard projects");
}

const projects: Command = {
  name: "projects",
  summary: "List your projects",
  async run(ctx) {
    const { projects: all } = await api.get<{ projects: Project[] }>("/flags/projects");
    if (ctx.json) return printJSON(all);
    printTable(
      all,
      [
        { header: "Name", value: (p) => p.name, color: (v) => co.bold(v) },
        { header: "ID", value: (p) => p.id },
        { header: "Flags", value: (p) => p.flagCount, align: "right" },
        { header: "Environments", value: (p) => p.environments.map((e) => e.key) },
      ],
      "No projects yet. Create one with `ocli halyard create-project <name>`.",
    );
  },
};

const createProject: Command = {
  name: "create-project",
  summary: "Create a project with production, staging and development environments",
  args: [{ name: "name", description: "Project name", rest: true }],
  async run(ctx) {
    const { project } = await api.post<{ project: Project }>("/flags/projects", { name: ctx.arg("name") });
    if (ctx.json) return printJSON(project);
    log.success(`Created project ${c.bold(project.name)}`);
    for (const e of project.environments) log.step(`${e.key.padEnd(12)} SDK key ${c.muted(e.sdkKey)}`);
  },
};

const enabledIn = (f: Flag, env: string) => f.settings?.[env]?.enabled;

const list: Command = {
  name: "list",
  aliases: ["ls"],
  summary: "List a project's flags and where they are on",
  args: [{ name: "project", description: "Project name or id" }],
  async run(ctx) {
    const p = await findProject(ctx.arg("project"));
    const { project, flags } = await api.get<{ project: Project; flags: Flag[] }>(`/flags/projects/${seg(p.id)}`);
    if (ctx.json) return printJSON(flags);
    printTable(
      flags,
      [
        { header: "Key", value: (f) => f.key, color: (v) => co.bold(v) },
        { header: "Kind", value: (f) => f.kind },
        ...project.environments.map((e) => ({
          header: e.key,
          value: (f: Flag) => (enabledIn(f, e.key) ? "on" : "off"),
          color: (v: string) => (v === "on" ? co.success(v) : co.muted(v)),
        })),
        { header: "Updated", value: (f) => ago(f.updatedAt) },
      ],
      `No flags yet. Create one with \`ocli halyard create ${project.name} <key>\`.`,
    );
  },
};

function parseVariation(raw: string, kind: string): unknown {
  if (kind === "string") return raw;
  if (kind === "number") {
    const n = Number(raw);
    if (!Number.isFinite(n)) throw new UsageError(`${raw} is not a number.`);
    return n;
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new UsageError(`${raw} is not valid JSON.`);
  }
}

const create: Command = {
  name: "create",
  summary: "Create a flag",
  args: [
    { name: "project", description: "Project name or id" },
    { name: "key", description: "Flag key, e.g. new-checkout" },
  ],
  flags: {
    name: { type: "string", description: "Display name (default: the key)", value: "text" },
    description: { type: "string", short: "d", description: "What the flag is for", value: "text" },
    kind: { type: "string", description: "boolean (default), string, number or json", value: "kind" },
    variation: { type: "string", multiple: true, description: "A possible value, for non-boolean flags", value: "value" },
  },
  examples: ["ocli halyard create web new-checkout", "ocli halyard create web theme --kind string --variation light --variation dark"],
  async run(ctx) {
    const p = await findProject(ctx.arg("project"));
    const kind = ctx.flag<string>("kind") ?? "boolean";
    if (!["boolean", "string", "number", "json"].includes(kind)) throw new UsageError("--kind must be boolean, string, number or json.");
    const variations = (ctx.flag<string[]>("variation") ?? []).map((v) => parseVariation(v, kind));
    if (kind !== "boolean" && variations.length < 2) throw new UsageError("Give at least two --variation values.");
    const { flag } = await api.post<{ flag: Flag }>(`/flags/projects/${seg(p.id)}/flags`, {
      key: ctx.arg("key"),
      name: ctx.flag("name") ?? ctx.arg("key"),
      description: ctx.flag("description") ?? "",
      kind,
      ...(kind !== "boolean" && { variations }),
    });
    if (ctx.json) return printJSON(flag);
    log.success(`Created flag ${c.bold(flag.key)} in ${c.bold(p.name)} ${c.muted("(off everywhere)")}`);
    log.hint(`Turn it on with: ocli halyard on ${p.name} ${flag.key} --env production`);
  },
};

const info: Command = {
  name: "info",
  aliases: ["get"],
  summary: "Show a flag",
  args: [
    { name: "project", description: "Project name or id" },
    { name: "key", description: "Flag key" },
  ],
  async run(ctx) {
    const p = await findProject(ctx.arg("project"));
    const { project, flag } = await api.get<{ project: Project; flag: Flag }>(`/flags/projects/${seg(p.id)}/flags/${seg(ctx.arg("key"))}`);
    if (ctx.json) return printJSON(flag);
    printFields([
      ["Key", flag.key],
      ["Name", flag.name],
      ["Description", flag.description],
      ["Kind", flag.kind],
      ["Variations", flag.variations.map((v, i) => `${i}: ${JSON.stringify(v)}`)],
      ...project.environments.map((e): [string, unknown] => {
        const s = flag.settings?.[e.key];
        if (!s) return [e.key, "off"];
        const rules = s.rules?.length ? `, ${s.rules.length} rule${s.rules.length === 1 ? "" : "s"}` : "";
        const serve = s.default?.rollout ? "rollout" : JSON.stringify(flag.variations[s.default?.variation ?? 0]);
        return [e.key, s.enabled ? `${statusColor("on")} serving ${serve}${rules}` : co.muted("off")];
      }),
      ["Updated", flag.updatedAt],
    ]);
  },
};

function toggle(on: boolean): Command {
  return {
    name: on ? "on" : "off",
    summary: on ? "Turn a flag on in an environment" : "Turn a flag off in an environment",
    args: [
      { name: "project", description: "Project name or id" },
      { name: "key", description: "Flag key" },
    ],
    flags: { env: { type: "string", short: "e", description: "Environment key (default: production)", value: "env" } },
    async run(ctx) {
      const p = await findProject(ctx.arg("project"));
      const env = ctx.flag<string>("env") ?? "production";
      if (!p.environments.some((e) => e.key === env))
        throw new UsageError(`${p.name} has no environment ${env}. It has: ${p.environments.map((e) => e.key).join(", ")}.`);
      const key = ctx.arg("key");
      const { flag } = await api.get<{ flag: Flag }>(`/flags/projects/${seg(p.id)}/flags/${seg(key)}`);
      const current: Settings = flag.settings?.[env] ?? { enabled: false, offVariation: flag.kind === "boolean" ? 1 : 0, default: { variation: 0 }, rules: [], version: 0 };
      const res = await api.put<{ settings: Settings }>(`/flags/projects/${seg(p.id)}/flags/${seg(key)}/environments/${seg(env)}`, {
        settings: { ...current, enabled: on },
        summary: `Turned ${on ? "on" : "off"} from the CLI`,
      });
      if (ctx.json) return printJSON(res.settings);
      log.success(`${c.bold(key)} is ${on ? c.success("on") : "off"} in ${c.bold(env)}`);
    },
  };
}

const del: Command = {
  name: "delete",
  aliases: ["rm"],
  summary: "Delete a flag",
  args: [
    { name: "project", description: "Project name or id" },
    { name: "key", description: "Flag key" },
  ],
  flags: { yes: { type: "boolean", short: "y", description: "Do not ask for confirmation" } },
  async run(ctx) {
    const p = await findProject(ctx.arg("project"));
    const key = ctx.arg("key");
    if (!(await confirm(`Delete flag ${key} from ${p.name}? SDKs then get their fallback value.`, ctx.flag("yes")))) return log.info("Aborted.");
    await api.del(`/flags/projects/${seg(p.id)}/flags/${seg(key)}`);
    if (ctx.json) return printJSON({ deleted: key });
    log.success(`Deleted flag ${c.bold(key)}`);
  },
};

export const halyard: Group = {
  name: "halyard",
  aliases: ["flags"],
  summary: "Feature flags",
  commands: [projects, createProject, list, create, info, toggle(true), toggle(false), del],
};
