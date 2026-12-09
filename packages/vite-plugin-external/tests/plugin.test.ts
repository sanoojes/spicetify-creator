import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { build as viteBuild, type ConfigEnv, type Rolldown, type UserConfig } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";

import vitePluginExternal from "../src";
import { Resolver } from "../src/common/Resolver";
import { createGlobalsFn } from "../src/lib/handleGlobals";
import { METADATA_PLUGIN_NAME, setOptimizeDeps } from "../src/lib/handleOptimizeDeps";
import { buildOptions } from "../src/lib/handleOptions";
import type { PluginContext } from "../src/types/_context";

const createdDirs: string[] = [];

function makeTempDir(prefix = "vpe-test-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("vite-plugin-external (v8)", () => {
  it("emits no console banner when initialized", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    const plugins = vitePluginExternal({ externals: { react: "React" } });

    expect(plugins).toHaveLength(2);
    expect(logSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it("merges per-mode externals objects and resolves cacheDir relative to cwd", () => {
    const resolved = buildOptions(
      {
        cwd: "/tmp/project",
        cacheDir: "custom-cache",
        externals: { react: "React", vue: "Vue" },
        development: { externals: { react: "$react" } },
      },
      { command: "serve", mode: "development" },
    );

    expect(resolved.cacheDir).toBe("/tmp/project/custom-cache");
    expect(resolved.logLevel).toBe("silent");
    expect(resolved.rawExternals).toEqual({ react: "$react", vue: "Vue" });
  });

  it("uses stash resolution instead of native external when interop is auto", () => {
    const cacheDir = makeTempDir();
    const [, configPlugin] = vitePluginExternal({
      cacheDir,
      interop: "auto",
      externals: { react: "Spicetify.React" },
    });
    if (!configPlugin) throw new Error("Expected configPlugin");

    const userConfig: UserConfig = {
      build: { rolldownOptions: { external: ["lodash"] } },
    };
    const env: ConfigEnv = { command: "build", mode: "production" };
    const patch = (configPlugin.config as (c: UserConfig, e: ConfigEnv) => UserConfig)(
      userConfig,
      env,
    );

    // Original user config must remain untouched
    expect(userConfig.build?.rolldownOptions?.external).toEqual(["lodash"]);

    const pred = patch.build?.rolldownOptions?.external as (id: string) => boolean;
    expect(pred("react")).toBe(false);
    expect(pred("https://esm.sh/react")).toBe(true);
  });

  it("uses native external + globals fallback for iife/umd when interop is none", () => {
    const cacheDir = makeTempDir();
    const [, configPlugin] = vitePluginExternal({
      cacheDir,
      interop: "none",
      externals: { react: "React" },
    });
    if (!configPlugin) throw new Error("Expected configPlugin");

    const patch = (configPlugin.config as (c: UserConfig, e: ConfigEnv) => UserConfig)(
      {},
      { command: "build", mode: "production" },
    );

    const pred = patch.build?.rolldownOptions?.external as (id: string) => boolean;
    expect(pred("react")).toBe(true);
    expect(pred("lodash")).toBe(false);

    const out = (
      configPlugin.outputOptions as (opts: Rolldown.OutputOptions) => Rolldown.OutputOptions
    )({ format: "iife", globals: { lodash: "_" } });
    const globals = out.globals as (id: string) => string | undefined;
    expect(globals("react")).toBe("React");
    expect(globals("lodash")).toBe("_");
  });

  it("createGlobalsFn preserves caller inputs and falls back cleanly", () => {
    const table = { react: "React" };
    const fallback = { lodash: "_" };
    const fn = createGlobalsFn(table, fallback);

    expect(fn("react")).toBe("React");
    expect(fn("lodash")).toBe("_");
    expect(fn("missing")).toBeUndefined();
    expect(table).toEqual({ react: "React" });
    expect(fallback).toEqual({ lodash: "_" });
  });

  it("flushes debounced metadata in DepsOptimizer metadata plugin buildEnd", () => {
    const cacheDir = makeTempDir();
    const resolver = new Resolver(cacheDir);
    resolver.useHook((id) => (id === "react" ? "React" : undefined));
    resolver.resolve("react");

    expect(existsSync(resolver.getMetadataPath())).toBe(false);

    const ctx = {} as PluginContext;
    const plugins = setOptimizeDeps(resolver, ctx);
    const metaPlugin = plugins.find((p) => p.name === METADATA_PLUGIN_NAME);
    if (!metaPlugin) throw new Error(`Expected ${METADATA_PLUGIN_NAME}`);

    (metaPlugin.buildEnd as () => void)();
    expect(existsSync(resolver.getMetadataPath())).toBe(true);
  });

  it("bundles an IIFE build cleanly via viteBuild with interop auto and zero console noise", async () => {
    const root = makeTempDir("vpe-vite-");
    writeFileSync(
      path.join(root, "entry.js"),
      'import React from "react";\nexport const v = React;\n',
    );

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const cacheDir = path.join(root, ".vite_external");

    await viteBuild({
      root,
      logLevel: "silent",
      plugins: [
        vitePluginExternal({
          cwd: root,
          cacheDir,
          interop: "auto",
          externals: { react: "Spicetify.React" },
        }),
      ],
      build: {
        outDir: path.join(root, "dist"),
        write: true,
        lib: {
          entry: path.join(root, "entry.js"),
          formats: ["iife"],
          name: "TestBundle",
          fileName: () => "bundle.js",
        },
      },
    });

    const bundled = readFileSync(path.join(root, "dist", "bundle.js"), "utf8");
    expect(bundled).toContain("Spicetify.React");
    expect(logSpy).not.toHaveBeenCalled();
  });
});
