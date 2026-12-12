import { describe, expect, it } from "vitest";
import { parse, UsageError } from "../src/args";
import { pick, keyValues } from "../src/commands/shared";

const spec = {
  site: { type: "string", short: "s", description: "" },
  preview: { type: "boolean", description: "" },
  var: { type: "string", multiple: true, description: "" },
  hours: { type: "number", description: "" },
  "dry-run": { type: "boolean", description: "" },
} as const;

describe("parse", () => {
  it("reads positionals and every flag form", () => {
    const p = parse(["dist", "--site", "blog", "--preview", "--var=A=1", "--var", "B=2", "--hours", "24", "--dry-run"], spec);
    expect(p.positionals).toEqual(["dist"]);
    expect(p.flags).toEqual({ site: "blog", preview: true, var: ["A=1", "B=2"], hours: 24, dryRun: true });
  });
  it("supports short aliases, --no- and --", () => {
    const p = parse(["-s", "blog", "--no-preview", "--", "--not-a-flag"], spec);
    expect(p.flags).toEqual({ site: "blog", preview: false });
    expect(p.positionals).toEqual(["--not-a-flag"]);
  });
  it("rejects unknown flags, missing values and bad numbers", () => {
    expect(() => parse(["--nope"], spec)).toThrow(UsageError);
    expect(() => parse(["--site"], spec)).toThrow("--site needs a value");
    expect(() => parse(["--hours", "x"], spec)).toThrow("must be a number");
  });
});

describe("pick", () => {
  const items = [{ id: "a1", name: "Blog" }, { id: "b2", name: "docs" }];
  it("finds by id, name or case-insensitive name", () => {
    expect(pick(items, "b2", "site", "x").name).toBe("docs");
    expect(pick(items, "Blog", "site", "x").id).toBe("a1");
    expect(pick(items, "blog", "site", "x").id).toBe("a1");
  });
  it("names the list command when nothing matches", () => {
    expect(() => pick(null, "x", "site", "ordnary sites list")).toThrow("No site named x");
  });
});

describe("keyValues", () => {
  it("splits on the first =", () => {
    expect(keyValues(["A=1", "URL=https://x?a=b"], "var")).toEqual({ A: "1", URL: "https://x?a=b" });
    expect(() => keyValues(["=1"], "var")).toThrow(UsageError);
  });
});
