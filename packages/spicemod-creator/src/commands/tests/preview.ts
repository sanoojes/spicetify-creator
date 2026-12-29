import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  userdataDir: "",
  extensions: [] as string[],
  customApps: [] as string[],
  currentTheme: "",
  colorScheme: "",
  injectThemeJs: "1",
  injectCss: "1",
  runCalls: [] as string[][],
  applyCount: 0,
}));

vi.mock("@/env", () => ({
  env: {
    spicetifyBin: "spicetify",
    skipSpicetify: false,
    CI: false,
    isDev: false,
    noClear: false,
    quiet: false,
  },
}));

function updateList(list: string[], entry: string): string[] {
  if (entry.endsWith("-")) {
    const target = entry.slice(0, -1);
    return list.filter((item) => item !== target);
  }
  return list.includes(entry) ? list : [...list, entry];
}

vi.mock("@/utils/spicetify", () => {
  const listFields = {
    extensions: "extensions",
    custom_apps: "customApps",
  } as const;
  const scalarFields = {
    current_theme: "currentTheme",
    color_scheme: "colorScheme",
    inject_theme_js: "injectThemeJs",
    inject_css: "injectCss",
  } as const;

  return {
    getExtensionDir: () => join(state.userdataDir, "Extensions"),
    getThemesDir: () => join(state.userdataDir, "Themes"),
    getCustomAppsDir: () => join(state.userdataDir, "CustomApps"),
    getSpicetifyConfig: async () => ({
      Setting: {
        spotify_path: "/opt/spotify",
        prefs_path: "/opt/spotify/prefs",
        inject_theme_js: state.injectThemeJs,
        inject_css: state.injectCss,
        current_theme: state.currentTheme,
        color_scheme: state.colorScheme,
        always_enable_devtools: "0",
      },
      AdditionalOptions: {
        experimental_features: "0",
        extensions: [...state.extensions],
        custom_apps: [...state.customApps],
      },
      Backup: {
        version: "1.0.0",
        with: "2.0.0",
      },
    }),
    runSpice: (args: string[]) => {
      state.runCalls.push(args);
      const ok = { status: 0, stdout: "", stderr: "" };
      const [command, key, value] = args;

      if (command === "apply") {
        state.applyCount += 1;
        return ok;
      }
      if (command !== "config" || key === undefined || value === undefined) return ok;

      if (Object.hasOwn(listFields, key) && value) {
        const field = listFields[key as keyof typeof listFields];
        state[field] = updateList(state[field], value);
      } else if (Object.hasOwn(scalarFields, key)) {
        const field = scalarFields[key as keyof typeof scalarFields];
        state[field] = value;
      }
      return ok;
    },
  };
});

import { previewProject } from "@/commands/preview";
import { resolveSpicetifyConfig } from "@/config";
import { HMR_MARKER_FILE } from "@/utils/hmr";
import { HMR_LOADER_MARKER } from "@/utils/path";
import { collectBuiltSpicetifyArtifacts } from "@/utils/spicetify/apply";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function setupMockSpicetify() {
  const userdata = createTempDir("sc-preview-spice-");
  mkdirSync(join(userdata, "Extensions"), { recursive: true });
  mkdirSync(join(userdata, "Themes"), { recursive: true });
  mkdirSync(join(userdata, "CustomApps"), { recursive: true });
  state.userdataDir = userdata;
  state.extensions = [];
  state.customApps = [];
  state.currentTheme = "";
  state.colorScheme = "";
  state.injectThemeJs = "1";
  state.injectCss = "1";
  state.runCalls = [];
  state.applyCount = 0;
  return userdata;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("commands/preview", () => {
  it("collects built extension artifacts and rejects missing dist directory", () => {
    const extRoot = createTempDir("sc-collect-ext-");
    mkdirSync(join(extRoot, "src"), { recursive: true });
    mkdirSync(join(extRoot, "dist"), { recursive: true });
    writeFileSync(join(extRoot, "package.json"), JSON.stringify({ name: "my-ext" }));
    writeFileSync(join(extRoot, "src/app.ts"), "export {};");
    writeFileSync(join(extRoot, "dist/my-ext.mjs"), "// ext");
    writeFileSync(join(extRoot, "dist/manifest.json"), "{}");

    const extCfg = resolveSpicetifyConfig(extRoot, { type: "extension" });
    const extArtifacts = collectBuiltSpicetifyArtifacts(extCfg, join(extRoot, "dist"));
    expect(extArtifacts.identifier).toBe("my-ext.mjs");
    expect(extArtifacts.entries.map((e) => e.fileName)).toEqual(["my-ext.mjs"]);

    expect(() => collectBuiltSpicetifyArtifacts(extCfg, join(extRoot, "missing-dist"))).toThrow(
      /Run "vite build" first or pass "sc preview --build"/,
    );
  });

  it("previews extension, preserves pre-preview backup across re-runs, and restores on --clear", async () => {
    const userdata = setupMockSpicetify();
    vi.spyOn(console, "log").mockImplementation(() => {});

    const projectRoot = createTempDir("sc-preview-ext-");
    mkdirSync(join(projectRoot, "src"), { recursive: true });
    mkdirSync(join(projectRoot, "dist"), { recursive: true });
    writeFileSync(join(projectRoot, "package.json"), JSON.stringify({ name: "demo-ext" }));
    writeFileSync(join(projectRoot, "src/app.ts"), "console.log('demo');");
    writeFileSync(
      join(projectRoot, "vite.config.mjs"),
      `import { spicetify } from ${JSON.stringify(join(process.cwd(), "dist/vite.mjs"))};
export default { plugins: [spicetify({ type: "extension", copy: false, apply: false })] };`,
    );
    writeFileSync(join(projectRoot, "dist/demo-ext.mjs"), "// built preview bundle v1");

    // Simulate stale HMR helper (marked) and unrelated user sc-* extension (unmarked)
    const staleHmrPath = join(userdata, "Extensions", "sc-demo-ext.js");
    const unmarkedUserPath = join(userdata, "Extensions", "sc-user.js");
    writeFileSync(staleHmrPath, `${HMR_LOADER_MARKER}\n// stale hmr`);
    writeFileSync(unmarkedUserPath, "// user extension");
    state.extensions = ["sc-demo-ext.js", "sc-user.js"];

    await previewProject({ root: projectRoot });

    expect(existsSync(staleHmrPath)).toBe(false);
    expect(existsSync(unmarkedUserPath)).toBe(true);
    expect(readFileSync(join(userdata, "Extensions", "demo-ext.mjs"), "utf8")).toBe(
      "// built preview bundle v1",
    );
    expect(state.extensions).toEqual(["sc-user.js", "demo-ext.mjs"]);
    expect(state.applyCount).toBe(1);

    // Re-running preview updates bundle without overwriting pre-preview backup
    writeFileSync(join(projectRoot, "dist/demo-ext.mjs"), "// built preview bundle v2");
    await previewProject({ root: projectRoot });
    expect(readFileSync(join(userdata, "Extensions", "demo-ext.mjs"), "utf8")).toBe(
      "// built preview bundle v2",
    );
    expect(state.applyCount).toBe(2);

    // Clear removes fresh preview extension & disables config
    await previewProject({ root: projectRoot, clear: true });
    expect(existsSync(join(userdata, "Extensions", "demo-ext.mjs"))).toBe(false);
    expect(state.extensions).toEqual(["sc-user.js"]);
    expect(state.applyCount).toBe(3);

    // Repeating --clear / --remove is a safe no-op
    await previewProject({ root: projectRoot, remove: true });
    expect(state.applyCount).toBe(3);
  });

  it("supports --build and --color-scheme for theme projects and restores previous theme on --clear", async () => {
    const userdata = setupMockSpicetify();
    vi.spyOn(console, "log").mockImplementation(() => {});

    const themeRoot = createTempDir("sc-preview-theme-");
    mkdirSync(join(themeRoot, "src"), { recursive: true });
    writeFileSync(join(themeRoot, "package.json"), JSON.stringify({ name: "ocean-theme" }));
    writeFileSync(join(themeRoot, "src/app.ts"), "console.log('ocean');");
    writeFileSync(join(themeRoot, "src/app.css"), "body { color: teal; }");
    writeFileSync(join(themeRoot, "src/color.ini"), "[Ocean]\ntext = FFFFFF\n");
    writeFileSync(
      join(themeRoot, "vite.config.mjs"),
      `import { spicetify } from ${JSON.stringify(join(process.cwd(), "dist/vite.mjs"))};
export default { plugins: [spicetify({ type: "theme", copy: false, apply: false })] };`,
    );

    // Simulate stale HMR theme loader (with backup) and legacy extension helper
    const themeDest = join(userdata, "Themes", "ocean-theme");
    const themeBackupDir = join(userdata, ".sc-hmr-theme-backups", "ocean-theme");
    const legacyExtPath = join(userdata, "Extensions", "sc-ocean-theme.js");
    mkdirSync(themeDest, { recursive: true });
    mkdirSync(themeBackupDir, { recursive: true });
    writeFileSync(join(themeDest, HMR_MARKER_FILE), "{}");
    writeFileSync(
      join(themeBackupDir, "metadata.json"),
      JSON.stringify({
        themeId: "ocean-theme",
        hadExistingDir: false,
        previousTheme: "Comfy",
        previousColorScheme: "Comfy-Dark",
        previousInjectThemeJs: "0",
        previousInjectCss: "0",
      }),
    );
    writeFileSync(legacyExtPath, `${HMR_LOADER_MARKER}\n// stale legacy theme hmr`);
    state.currentTheme = "ocean-theme";
    state.injectThemeJs = "0";
    state.injectCss = "0";
    state.extensions = ["sc-ocean-theme.js"];

    await previewProject({
      root: themeRoot,
      build: true,
      colorScheme: "Ocean",
    });

    expect(existsSync(join(themeDest, HMR_MARKER_FILE))).toBe(false);
    expect(existsSync(themeBackupDir)).toBe(false);
    expect(existsSync(legacyExtPath)).toBe(false);
    expect(state.extensions).toEqual([]);
    expect(existsSync(join(themeDest, "theme.mjs"))).toBe(true);
    expect(existsSync(join(themeDest, "user.css"))).toBe(true);
    expect(existsSync(join(themeDest, "color.ini"))).toBe(true);
    expect(state.currentTheme).toBe("ocean-theme");
    expect(state.colorScheme).toBe("Ocean");
    expect(state.injectThemeJs).toBe("1");
    expect(state.injectCss).toBe("1");
    expect(state.applyCount).toBe(1);

    await previewProject({ root: themeRoot, clear: true });

    expect(existsSync(themeDest)).toBe(false);
    expect(state.currentTheme).toBe("Comfy");
    expect(state.colorScheme).toBe("Comfy-Dark");
    expect(state.injectThemeJs).toBe("0");
    expect(state.injectCss).toBe("0");
    expect(state.applyCount).toBe(2);
  });

  it("restores existing custom-app and extension files cleanly via --clear --all", async () => {
    const userdata = setupMockSpicetify();
    vi.spyOn(console, "log").mockImplementation(() => {});

    // Pre-existing installed custom app
    const existingAppDir = join(userdata, "CustomApps", "my-app");
    mkdirSync(existingAppDir, { recursive: true });
    writeFileSync(join(existingAppDir, "index.js"), "// original-app");
    writeFileSync(join(existingAppDir, "manifest.json"), '{"name":"Original"}');
    state.customApps = ["my-app"];

    const appRoot = createTempDir("sc-preview-app-");
    mkdirSync(join(appRoot, "src"), { recursive: true });
    mkdirSync(join(appRoot, "dist"), { recursive: true });
    writeFileSync(join(appRoot, "package.json"), JSON.stringify({ name: "my-app" }));
    writeFileSync(join(appRoot, "src/app.tsx"), "export default function App() { return null; }");
    writeFileSync(join(appRoot, "src/icon.svg"), "<svg />");
    writeFileSync(
      join(appRoot, "vite.config.mjs"),
      `import { spicetify } from ${JSON.stringify(join(process.cwd(), "dist/vite.mjs"))};
export default { plugins: [spicetify({ type: "custom-app", copy: false, apply: false })] };`,
    );
    writeFileSync(join(appRoot, "dist/index.js"), "// preview-app");
    writeFileSync(join(appRoot, "dist/manifest.json"), '{"name":"Preview"}');

    const extRoot = createTempDir("sc-preview-ext2-");
    mkdirSync(join(extRoot, "src"), { recursive: true });
    mkdirSync(join(extRoot, "dist"), { recursive: true });
    writeFileSync(join(extRoot, "package.json"), JSON.stringify({ name: "extra-ext" }));
    writeFileSync(join(extRoot, "src/app.ts"), "export {};");
    writeFileSync(join(extRoot, "dist/extra-ext.mjs"), "// extra-ext");

    await previewProject({ root: appRoot });
    await previewProject({ root: extRoot });

    expect(readFileSync(join(existingAppDir, "index.js"), "utf8")).toBe("// preview-app");
    expect(existsSync(join(userdata, "Extensions", "extra-ext.mjs"))).toBe(true);
    expect(state.applyCount).toBe(2);

    await previewProject({ clear: true, all: true });

    expect(readFileSync(join(existingAppDir, "index.js"), "utf8")).toBe("// original-app");
    expect(state.customApps).toEqual(["my-app"]);
    expect(existsSync(join(userdata, "Extensions", "extra-ext.mjs"))).toBe(false);
    expect(state.extensions).toEqual([]);
    expect(state.applyCount).toBe(3);
  });
});
