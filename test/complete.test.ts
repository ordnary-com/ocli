import { describe, expect, it } from "vitest";
import { complete } from "../src/complete";
import { root } from "../src/root";
import { compareVersions } from "../src/update";

describe("complete", () => {
  it("offers subcommands, without hidden ones", async () => {
    expect(await complete(root, ["sto"])).toEqual(["storage"]);
    expect(await complete(root, ["ho"])).toEqual([]);
    expect(await complete(root, ["storage", ""])).toContain("sync");
  });
  it("offers flags and fixed values", async () => {
    expect(await complete(root, ["sites", "deploy", "--pre"])).toEqual(["--preview"]);
    expect(await complete(root, ["completion", ""])).toEqual(["zsh", "bash", "fish"]);
    expect(await complete(root, ["init", "--template", ""])).toEqual(["static", "runtime"]);
  });
  it("offers the tunnel commands and their flags", async () => {
    expect(await complete(root, ["interconnect", "tunnels", ""])).toEqual(["list", "create", "config", "rename", "delete", "pops"]);
    expect(await complete(root, ["interconnect", "tunnels", "create", "--p"])).toEqual(["--pop", "--public-key", "--profile"]);
  });
  it("leaves paths to the shell", async () => {
    expect(await complete(root, ["sites", "deploy", ""])).toEqual(["__files__"]);
    expect(await complete(root, ["interconnect", "tunnels", "config", "home", "--output", "./w"])).toEqual(["__files__"]);
    expect(await complete(root, ["sites", "deploy", "--site", "blog", "./di"])).toEqual(["__files__"]);
  });
});

describe("compareVersions", () => {
  it("orders x.y.z", () => {
    expect(compareVersions("0.10.0", "0.9.9")).toBe(1);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("0.2.0", "0.3.0")).toBe(-1);
  });
});
