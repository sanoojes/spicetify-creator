import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ExternalError } from "../src/common/ExternalError";
import { Resolver } from "../src/common/Resolver";

const createdDirs: string[] = [];

function makeTempDir(prefix = "vpe-resolver-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("Resolver", () => {
  it("writes a CJS shim for IIFE globals and records metadata on flush", async () => {
    const cacheDir = makeTempDir();
    const resolver = new Resolver(cacheDir);
    resolver.useHook((id) => (id === "react" ? "Spicetify.React" : undefined));

    const resolved = resolver.resolve("react");
    expect(resolved).toBe(path.join(cacheDir, "react.js"));
    expect(readFileSync(resolved as string, "utf8")).toBe("module.exports = Spicetify.React;\n");
    expect(existsSync(resolver.getMetadataPath())).toBe(false);

    resolver.flushMetadata();
    const meta = await resolver.loadMetadata();
    expect(meta).toEqual({
      externalized: {
        react: {
          format: "iife",
          moduleId: "react",
          stashPath: path.join(cacheDir, "react.js"),
          globalName: "Spicetify.React",
        },
      },
    });
  });

  it("writes ESM shims for ES URLs across export modes and resolves relative URLs", () => {
    const projectDir = makeTempDir("vpe-proj-");
    const cacheDir = path.join(projectDir, "node_modules", ".vite_external");
    const resolver = new Resolver(cacheDir, projectDir);

    const esAuto = resolver.stash("pkg-auto", {
      format: "es",
      url: "https://esm.sh/pkg-auto",
    });
    expect(readFileSync(esAuto, "utf8")).toContain('export * from "https://esm.sh/pkg-auto";');
    expect(readFileSync(esAuto, "utf8")).toContain("export default");

    const esNamed = resolver.stash("pkg-named", {
      format: "es",
      url: "https://esm.sh/pkg-named",
      exports: "named",
    });
    expect(readFileSync(esNamed, "utf8")).toBe('export * from "https://esm.sh/pkg-named";\n');

    const esRel = resolver.stash("local-lib", {
      format: "es",
      url: "./vendor/local.mjs",
      exports: "default",
    });
    expect(readFileSync(esRel, "utf8")).toBe('export { default } from "../../vendor/local.mjs";\n');
  });

  it("preserves existing metadata when flushing a resolver with no new stashes", async () => {
    const cacheDir = makeTempDir();
    const first = new Resolver(cacheDir);
    first.useHook((id) => (id === "react" ? "React" : undefined));
    first.resolve("react");
    first.flushMetadata();

    const second = new Resolver(cacheDir);
    second.flushMetadata();
    const meta = await second.loadMetadata();
    expect(Object.keys(meta?.externalized ?? {})).toEqual(["react"]);
  });

  it("throws ExternalError for invalid external targets", () => {
    const cacheDir = makeTempDir();
    const resolver = new Resolver(cacheDir);

    expect(() => resolver.stash("bad-es", { format: "es", url: "not a valid url" })).toThrow(
      ExternalError,
    );
  });
});
