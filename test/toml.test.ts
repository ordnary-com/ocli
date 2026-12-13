import { describe, expect, it } from "vitest";
import { parseToml } from "../src/toml";

describe("parseToml", () => {
  it("reads tables, values and comments", () => {
    const t = parseToml(`
# a project
[site]
name = "blog" # inline
dir = 'dist'
spa = true

[runtime]
name = "api"
compatibility_date = "2026-12-01"
flags = ["a", "b",
  "c"]
limit = 1_000

[runtime.vars]
MODE = "prod"
"QUOTED KEY" = "x\\ty"
`);
    expect(t).toEqual({
      site: { name: "blog", dir: "dist", spa: true },
      runtime: { name: "api", compatibility_date: "2026-12-01", flags: ["a", "b", "c"], limit: 1000, vars: { MODE: "prod", "QUOTED KEY": "x\ty" } },
    });
  });
  it("names the line of an error", () => {
    expect(() => parseToml(`[site]\nname = blog`)).toThrow(/line 2/);
    expect(() => parseToml(`a = 1\na = 2`)).toThrow(/set twice/);
  });
});
