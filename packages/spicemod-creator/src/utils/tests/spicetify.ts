import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  userdataDir: "",
  currentTheme: "",
  colorScheme: "",
  extensions: [] as string[],
  customApps: [] as string[],
}));

vi.mock("@/utils/spicetify", () => ({
  getExtensionDir: () => join(state.userdataDir, "Extensions"),
  getThemesDir: () => join(state.userdataDir, "Themes"),
  getCustomAppsDir: () => join(state.userdataDir, "CustomApps"),
  getSpicetifyConfig: async () => ({
    Setting: {
      spotify_path: "/opt/spotify",
      prefs_path: "/opt/spotify/prefs",
      inject_theme_js: "1",
      inject_css: "1",
      current_theme: state.currentTheme,
      color_scheme: state.colorScheme,
      always_enable_devtools: "1",
    },
    AdditionalOptions: {
      experimental_features: "0",
      extensions: [...state.extensions],
      custom_apps: [...state.customApps],
    },
    Backup: {},
  }),
  runSpice: (args: string[]) => {
    const [cmd, key, value] = args;
    if (cmd === "config" && value === undefined && key === "current_theme") {
      return { status: 0, stdout: `${state.currentTheme}\n`, stderr: "" };
    }
    if (cmd === "config" && key === "current_theme" && value !== undefined) {
      state.currentTheme = value;
    }
    if (cmd === "config" && key === "color_scheme" && value !== undefined) {
      state.colorScheme = value;
    }
    return { status: 0, stdout: "", stderr: "" };
  },
}));

import {
  resolveCustomAppExtensionOutputs,
  resolveCustomAppSubfileOutputs,
  resolveSpicetifyConfig,
} from "@/config";
import type { ResolvedSpicetifyConfig } from "@/config/schema";
import { createLogger } from "@/utils/logger";
import { collectBuiltSpicetifyArtifacts, copyEntriesToSpicetifyDir } from "@/utils/spicetify/apply";
import {
  deletePreviewBackup,
  restorePreviewByKindAndId,
  savePreviewBackup,
} from "@/utils/spicetify/preview";
import { stripViteCssMarkers } from "@/vite/plugins/spicetifyOutput";
import {
  isSpicetifySideEffectsDisabled,
  runWithoutSpicetifySideEffects,
} from "@/vite/sideEffectGuard";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("config & spicetify hardening", () => {
  it("rejects empty/punctuation/non-ASCII-only slugs, invalid ports, and duplicate custom-app entries", () => {
    const root = makeTempDir("sc-cfg-guard-");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "valid" }));
    writeFileSync(join(root, "src/app.tsx"), "export default () => null;");
    writeFileSync(join(root, "src/icon.svg"), "<svg/>");

    for (const badName of ["   ", "!!!", "音乐", "---"]) {
      expect(() => resolveSpicetifyConfig(root, { type: "extension", name: badName })).toThrow(
        /Invalid Spicetify configuration/,
      );
    }

    for (const badPort of [0, 65536, 1.5, -1]) {
      expect(() =>
        resolveSpicetifyConfig(root, { type: "extension", serverConfig: { port: badPort } }),
      ).toThrow(/Invalid Spicetify configuration/);
    }

    expect(() =>
      resolveSpicetifyConfig(root, {
        type: "theme",
        entry: { js: "src/app.tsx", css: "src/app.css" },
        colorScheme: "-bad",
      }),
    ).toThrow(/Invalid Spicetify configuration/);

    expect(() =>
      resolveSpicetifyConfig(root, {
        type: "custom-app",
        entry: { app: "src/app.tsx", subfiles: ["src/app.tsx"] },
      }),
    ).toThrow(/Duplicate custom-app entry/);
  });

  it("handles ..foo subfiles inside root, case collisions, and single vs array extensions", () => {
    const root = makeTempDir("sc-subfile-names-");
    const baseCfg: Extract<ResolvedSpicetifyConfig, { type: "custom-app" }> = {
      type: "custom-app",
      name: "demo-app",
      format: "esm",
      entry: {
        app: join(root, "src/app.tsx"),
        subfiles: [join(root, "..helper.ts"), join(root, "src/Item.ts"), join(root, "src/item.ts")],
        extension: [join(root, "src/ext.ts")],
      },
      icon: { default: join(root, "src/icon.svg") },
      react: true,
      externals: {},
      copy: false,
      apply: false,
      serverConfig: {},
    };

    expect(resolveCustomAppExtensionOutputs(baseCfg)).toEqual([
      { entry: join(root, "src/ext.ts"), fileName: "ext.mjs" },
    ]);
    expect(
      resolveCustomAppExtensionOutputs({
        ...baseCfg,
        entry: { ...baseCfg.entry, extension: join(root, "src/ext.ts") },
      }),
    ).toEqual([{ entry: join(root, "src/ext.ts"), fileName: "extension.mjs" }]);

    expect(resolveCustomAppSubfileOutputs(baseCfg, root).map((o) => o.fileName)).toEqual([
      "..helper.js",
      "src/Item.js",
      "src/item-2.js",
    ]);
  });

  it("validates manifest.json strictly, blocks traversal/symlinks, and allows ..foo files", async () => {
    const outDir = makeTempDir("sc-out-");
    const outsideDir = makeTempDir("sc-outside-");
    writeFileSync(join(outsideDir, "secret.js"), "secret");
    writeFileSync(join(outDir, "index.js"), "var render=()=>null;");
    writeFileSync(join(outDir, "..foo.js"), "console.log('dotdot');");

    const cfg: ResolvedSpicetifyConfig = {
      type: "custom-app",
      name: "demo-app",
      format: "esm",
      entry: { app: "src/app.tsx" },
      icon: { default: "src/icon.svg" },
      react: true,
      externals: {},
      copy: false,
      apply: false,
      serverConfig: {},
    };

    writeFileSync(join(outDir, "manifest.json"), "{bad json");
    expect(() => collectBuiltSpicetifyArtifacts(cfg, outDir)).toThrow(/Invalid JSON/);

    writeFileSync(
      join(outDir, "manifest.json"),
      JSON.stringify({ subfiles: ["../escape.js"], subfiles_extension: [] }),
    );
    expect(() => collectBuiltSpicetifyArtifacts(cfg, outDir)).toThrow(/outside output directory/);

    writeFileSync(
      join(outDir, "manifest.json"),
      JSON.stringify({ subfiles: ["missing.js"], subfiles_extension: [] }),
    );
    expect(() => collectBuiltSpicetifyArtifacts(cfg, outDir)).toThrow(/missing file "missing\.js"/);

    symlinkSync(join(outsideDir, "secret.js"), join(outDir, "link.js"));
    writeFileSync(
      join(outDir, "manifest.json"),
      JSON.stringify({ subfiles: ["link.js"], subfiles_extension: [] }),
    );
    expect(() => collectBuiltSpicetifyArtifacts(cfg, outDir)).toThrow(/symlinked built artifact/);

    writeFileSync(
      join(outDir, "manifest.json"),
      JSON.stringify({ subfiles: ["..foo.js"], subfiles_extension: [] }),
    );
    const ok = collectBuiltSpicetifyArtifacts(cfg, outDir);
    expect(ok.entries.map((e) => e.fileName)).toEqual(["index.js", "manifest.json", "..foo.js"]);

    const destDir = makeTempDir("sc-dest-");
    const logger = createLogger("test");
    expect(
      await copyEntriesToSpicetifyDir([{ fileName: "..foo.js", source: "ok" }], destDir, logger),
    ).toBe(true);
    expect(existsSync(join(destDir, "..foo.js"))).toBe(true);
    expect(
      await copyEntriesToSpicetifyDir(
        [{ fileName: "../escape.js", source: "no" }],
        destDir,
        logger,
      ),
    ).toBe(false);

    symlinkSync(join(outsideDir, "secret.js"), join(destDir, "sym.js"));
    expect(
      await copyEntriesToSpicetifyDir(
        [{ fileName: "sym.js", source: "overwrite" }],
        destDir,
        logger,
      ),
    ).toBe(false);
    expect(readFileSync(join(outsideDir, "secret.js"), "utf8")).toBe("secret");
  });

  it("strips real Vite CSS markers without corrupting CSS string literals or trailing newlines", () => {
    expect(stripViteCssMarkers(".a{color:red}\n/*$vite$:1*/")).toBe(".a{color:red}");
    expect(stripViteCssMarkers('.a {\n  content: "/*$vite$:1*/";\n}\n/*$vite$:2*/\n')).toBe(
      '.a {\n  content: "/*$vite$:1*/";\n}\n',
    );
    expect(stripViteCssMarkers("/*$vite$:0*/.b{content:'/*$vite$:3*/'}")).toBe(
      ".b{content:'/*$vite$:3*/'}",
    );
  });

  it("isolates side-effect guard via AsyncLocalStorage and defers preview backup deletion", async () => {
    expect(isSpicetifySideEffectsDisabled()).toBe(false);
    await runWithoutSpicetifySideEffects(async () => {
      expect(isSpicetifySideEffectsDisabled()).toBe(true);
    });
    expect(isSpicetifySideEffectsDisabled()).toBe(false);

    state.userdataDir = makeTempDir("sc-prev-unit-");
    mkdirSync(join(state.userdataDir, "Extensions"), { recursive: true });
    mkdirSync(join(state.userdataDir, "Themes"), { recursive: true });
    mkdirSync(join(state.userdataDir, "CustomApps"), { recursive: true });

    const extPath = join(state.userdataDir, "Extensions", "demo.mjs");
    writeFileSync(extPath, "// original");
    const cfg: ResolvedSpicetifyConfig = {
      type: "extension",
      name: "demo",
      format: "esm",
      entry: "src/app.ts",
      react: false,
      externals: {},
      copy: false,
      apply: false,
      serverConfig: {},
    };

    savePreviewBackup(
      {
        Setting: {
          spotify_path: "",
          prefs_path: "",
          inject_theme_js: "1",
          inject_css: "1",
          current_theme: "",
          color_scheme: "",
          always_enable_devtools: "1",
        },
        AdditionalOptions: {
          experimental_features: "0",
          extensions: ["demo.mjs"],
          custom_apps: [],
        },
        Backup: { version: "", with: "" },
      },
      cfg,
      "demo.mjs",
    );

    writeFileSync(extPath, "// preview");
    const backupMetaPath = join(
      state.userdataDir,
      ".sc-preview-backups",
      "extensions",
      "demo.mjs",
      "metadata.json",
    );
    expect(restorePreviewByKindAndId("extensions", "demo.mjs", { deleteBackup: false })).toBe(true);
    expect(readFileSync(extPath, "utf8")).toBe("// original");
    expect(existsSync(backupMetaPath)).toBe(true);

    deletePreviewBackup("extensions", "demo.mjs");
    expect(existsSync(backupMetaPath)).toBe(false);
  });
});
