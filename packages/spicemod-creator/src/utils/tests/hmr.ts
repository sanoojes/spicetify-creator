import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ResolvedSpicetifyConfig } from "@/config/schema";

const spiceState = vi.hoisted(() => ({
  userdataDir: "",
  extensions: [] as string[],
  customApps: [] as string[],
  currentTheme: "",
  colorScheme: "",
  injectThemeJs: "1",
  injectCss: "1",
  runCalls: [] as string[][],
}));

vi.mock("@/utils/spicetify", () => ({
  getCustomAppsDir: () => join(spiceState.userdataDir, "CustomApps"),
  getExtensionDir: () => join(spiceState.userdataDir, "Extensions"),
  getThemesDir: () => join(spiceState.userdataDir, "Themes"),
  getSpicetifyConfig: async () => ({
    Setting: {
      spotify_path: "/opt/spotify",
      prefs_path: "/opt/spotify/prefs",
      current_theme: spiceState.currentTheme,
      color_scheme: spiceState.colorScheme,
      inject_theme_js: spiceState.injectThemeJs,
      inject_css: spiceState.injectCss,
      replace_colors: "1",
      overwrite_assets: "0",
    },
    Preprocesses: {},
    AdditionalOptions: {
      extensions: [...spiceState.extensions],
      custom_apps: [...spiceState.customApps],
      sidebar_config: "0",
      home_config: "1",
      experimental_features: "1",
    },
    Backup: {},
  }),
  runSpice: (args: string[]) => {
    spiceState.runCalls.push(args);
    if (args[0] !== "config") {
      return { status: 0, stdout: "", stderr: "" };
    }

    const [, key, value] = args;
    if (value === undefined) {
      if (key === "current_theme") {
        return { status: 0, stdout: `${spiceState.currentTheme}\n`, stderr: "" };
      }
      if (key === "color_scheme") {
        return { status: 0, stdout: `${spiceState.colorScheme}\n`, stderr: "" };
      }
      return { status: 0, stdout: "", stderr: "" };
    }

    const toggleList = (list: string[]): string[] => {
      if (!value) return list;
      if (value.endsWith("-")) {
        const target = value.slice(0, -1);
        return list.filter((item) => item !== target);
      }
      return list.includes(value) ? list : [...list, value];
    };

    if (key === "extensions") spiceState.extensions = toggleList(spiceState.extensions);
    else if (key === "custom_apps") spiceState.customApps = toggleList(spiceState.customApps);
    else if (key === "current_theme") spiceState.currentTheme = value;
    else if (key === "color_scheme") spiceState.colorScheme = value;
    else if (key === "inject_theme_js") spiceState.injectThemeJs = value;
    else if (key === "inject_css") spiceState.injectCss = value;

    return { status: 0, stdout: "", stderr: "" };
  },
}));

import {
  cleanupHmrCustomApp,
  cleanupHmrExtension,
  cleanupHmrTheme,
  deferHmrRestart,
  findHmrExtensions,
  findMarkedHmrCustomApps,
  findMarkedHmrThemes,
  flushPendingHmrRestart,
  getHmrExtensionName,
  getHmrThemeId,
  getPendingHmrToken,
  HMR_MARKER_FILE,
  injectHMRCustomApp,
  injectHMRExtension,
  injectHMRTheme,
  reconcileHmrInjection,
  ThemeDevConflictError,
} from "@/utils/hmr";
import { HMR_LOADER_MARKER } from "@/utils/path";

const tempDirs: string[] = [];
let prevSpicetifySkip: string | undefined;
let prevCI: string | undefined;

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

beforeEach(() => {
  prevSpicetifySkip = process.env.SPICETIFY_SKIP;
  prevCI = process.env.CI;
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  spiceState.userdataDir = makeTempDir("sc-spice-userdata-");
  spiceState.extensions = [];
  spiceState.customApps = [];
  spiceState.currentTheme = "";
  spiceState.colorScheme = "";
  spiceState.injectThemeJs = "1";
  spiceState.injectCss = "1";
  spiceState.runCalls = [];
  delete process.env.SPICETIFY_SKIP;
  delete process.env.CI;
});

afterEach(() => {
  vi.restoreAllMocks();
  if (prevSpicetifySkip === undefined) delete process.env.SPICETIFY_SKIP;
  else process.env.SPICETIFY_SKIP = prevSpicetifySkip;
  if (prevCI === undefined) delete process.env.CI;
  else process.env.CI = prevCI;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createCustomAppTestFixture(prefix: string): {
  projectRoot: string;
  config: ResolvedSpicetifyConfig;
} {
  const projectRoot = makeTempDir(prefix);
  const srcDir = join(projectRoot, "src");
  mkdirSync(srcDir, { recursive: true });
  const appEntry = join(srcDir, "app.tsx");
  const iconPath = join(srcDir, "icon.svg");
  writeFileSync(appEntry, "export default function App() { return null; }");
  writeFileSync(iconPath, "<svg />");

  return {
    projectRoot,
    config: {
      type: "custom-app",
      name: "My App",
      format: "esm",
      entry: { app: appEntry },
      icon: { default: iconPath },
      react: true,
      externals: {},
      copy: true,
      apply: false,
      serverConfig: {},
    },
  };
}

function createThemeTestFixture(
  prefix: string,
  options: {
    js?: string;
    css?: string;
    colorIni?: string;
    colorScheme?: string;
  } = {},
): {
  projectRoot: string;
  config: ResolvedSpicetifyConfig;
} {
  const projectRoot = makeTempDir(prefix);
  const srcDir = join(projectRoot, "src");
  mkdirSync(srcDir, { recursive: true });
  const jsEntry = join(srcDir, "app.ts");
  const cssEntry = join(srcDir, "app.css");
  writeFileSync(jsEntry, options.js ?? "console.log('theme');");
  writeFileSync(cssEntry, options.css ?? "body {}");

  let schemes: string | undefined;
  if (options.colorIni !== undefined) {
    schemes = join(srcDir, "color.ini");
    writeFileSync(schemes, options.colorIni);
  }

  return {
    projectRoot,
    config: {
      type: "theme",
      name: "My Theme",
      format: "esm",
      entry: { js: jsEntry, css: cssEntry },
      ...(schemes !== undefined ? { schemes } : {}),
      ...(options.colorScheme !== undefined ? { colorScheme: options.colorScheme } : {}),
      react: false,
      externals: {},
      copy: true,
      apply: false,
      serverConfig: {},
    },
  };
}

function getApplyCallCount(): number {
  return spiceState.runCalls.filter((args) => args[0] === "apply").length;
}

async function assertHmrRestartLifecycle(params: {
  projectRoot: string;
  config: ResolvedSpicetifyConfig;
  baseDir: string;
  expectedKind?: string;
  initialId: string;
  switchedId: string;
  onSwitched?: () => void;
  onFlushed?: () => void;
}): Promise<void> {
  const {
    projectRoot,
    config,
    baseDir,
    expectedKind,
    initialId,
    switchedId,
    onSwitched,
    onFlushed,
  } = params;
  const session1 = await reconcileHmrInjection(
    "http://localhost:54321",
    config,
    54321,
    projectRoot,
  );
  if (expectedKind) expect(session1.kind).toBe(expectedKind);
  expect(session1.id).toBe(initialId);
  expect(getApplyCallCount()).toBe(1);

  // Unchanged config restart: defer old session, reconcile new server -> zero extra spicetify apply
  deferHmrRestart(projectRoot, session1);
  const session2 = await reconcileHmrInjection(
    "http://localhost:54321",
    config,
    54321,
    projectRoot,
  );
  expect(session2).toBe(session1);
  expect(getApplyCallCount()).toBe(1);

  // Restart with changed port/id: cleans old id without extra apply, injects new id with one apply
  deferHmrRestart(projectRoot, session2);
  const session3 = await reconcileHmrInjection(
    "http://localhost:54322",
    config,
    54322,
    projectRoot,
  );
  expect(session3.id).toBe(switchedId);
  expect(existsSync(join(baseDir, initialId))).toBe(false);
  expect(existsSync(join(baseDir, switchedId))).toBe(true);
  onSwitched?.();
  expect(getApplyCallCount()).toBe(2);

  // Deferred session flushed on failed restart / server close
  deferHmrRestart(projectRoot, session3);
  flushPendingHmrRestart(projectRoot);
  expect(existsSync(join(baseDir, switchedId))).toBe(false);
  onFlushed?.();
}

describe("utils/hmr", () => {
  it("injects and cleans up extension loader including disk file removal", async () => {
    const projectRoot = makeTempDir("sc-ext-proj-");
    const entry = join(projectRoot, "src/app.ts");
    mkdirSync(join(projectRoot, "src"), { recursive: true });
    writeFileSync(entry, "console.log('ext');");

    const config: ResolvedSpicetifyConfig = {
      type: "extension",
      name: "my-ext",
      format: "esm",
      entry,
      react: false,
      externals: {},
      copy: true,
      apply: false,
      serverConfig: {},
    };

    const cleanup = await injectHMRExtension("http://localhost:54321", config, 54321, projectRoot);
    const helperPath = join(spiceState.userdataDir, "Extensions", "sc-my-ext.js");
    expect(existsSync(helperPath)).toBe(true);
    expect(spiceState.extensions).toContain("sc-my-ext.js");

    cleanup();
    expect(existsSync(helperPath)).toBe(false);
    expect(spiceState.extensions).not.toContain("sc-my-ext.js");
  });

  it("formats and matches sc-<appname>[-<port>].js helpers and custom-app HMR entries across ports", () => {
    expect(getHmrExtensionName("my-ext", 54321)).toBe("sc-my-ext.js");
    expect(getHmrExtensionName("my-ext", 54322)).toBe("sc-my-ext-54322.js");

    const extDir = join(spiceState.userdataDir, "Extensions");
    mkdirSync(extDir, { recursive: true });
    writeFileSync(join(extDir, "sc-my-ext.js"), `${HMR_LOADER_MARKER}\n// ext`);
    writeFileSync(join(extDir, "sc-my-ext-54322.js"), `${HMR_LOADER_MARKER}\n// ext port`);
    writeFileSync(join(extDir, "sc-other.js"), `${HMR_LOADER_MARKER}\n// other`);
    writeFileSync(join(extDir, "sc-user-custom.js"), "// user extension without marker");
    writeFileSync(join(extDir, "unrelated.js"), "");

    expect(
      findHmrExtensions(new Set(["sc-my-ext.js", "sc-user-custom.js"]), "my-ext").toSorted(),
    ).toEqual(["sc-my-ext-54322.js", "sc-my-ext.js"]);
    expect(findHmrExtensions(new Set(["sc-user-custom.js"]), undefined).toSorted()).toEqual([
      "sc-my-ext-54322.js",
      "sc-my-ext.js",
      "sc-other.js",
    ]);

    // cleanupHmrExtension must never delete unrelated sc-*.js files lacking the marker
    cleanupHmrExtension("sc-user-custom.js", { apply: false, removeConfig: true });
    expect(existsSync(join(extDir, "sc-user-custom.js"))).toBe(true);

    const appsDir = join(spiceState.userdataDir, "CustomApps");
    mkdirSync(join(appsDir, "my-app"), { recursive: true });
    mkdirSync(join(appsDir, "my-app-54322"), { recursive: true });
    mkdirSync(join(appsDir, "other-app"), { recursive: true });
    writeFileSync(join(appsDir, "my-app", HMR_MARKER_FILE), "1");
    writeFileSync(join(appsDir, "my-app-54322", HMR_MARKER_FILE), "1");
    writeFileSync(join(appsDir, "other-app", HMR_MARKER_FILE), "1");

    expect(findMarkedHmrCustomApps("my-app").toSorted()).toEqual(["my-app", "my-app-54322"]);
    expect(findMarkedHmrCustomApps().toSorted()).toEqual(["my-app", "my-app-54322", "other-app"]);
  });

  it("writes thin custom-app loader without globals and cleans up fresh installs", async () => {
    const { projectRoot, config } = createCustomAppTestFixture("sc-app-proj-");

    const cleanup = await injectHMRCustomApp("http://localhost:54321", config, 54321, projectRoot);
    const appDir = join(spiceState.userdataDir, "CustomApps", "my-app");
    const indexJs = readFileSync(join(appDir, "index.js"), "utf8");

    expect(indexJs).toContain("/@spicemod/custom-app.js");
    expect(indexJs).not.toContain("__SC_HMR_UPDATE_CUSTOM_APP__");
    expect(existsSync(join(appDir, HMR_MARKER_FILE))).toBe(true);
    expect(findMarkedHmrCustomApps()).toEqual(["my-app"]);
    expect(spiceState.customApps).toEqual(["my-app"]);

    cleanup();
    expect(existsSync(appDir)).toBe(false);
    expect(findMarkedHmrCustomApps()).toEqual([]);
    expect(spiceState.customApps).toEqual([]);
  });

  it("backs up existing production custom app and restores it on cleanup without disabling config", async () => {
    const { projectRoot, config } = createCustomAppTestFixture("sc-app-backup-");

    const appDir = join(spiceState.userdataDir, "CustomApps", "my-app");
    mkdirSync(appDir, { recursive: true });
    writeFileSync(join(appDir, "index.js"), "// prod-index");
    writeFileSync(join(appDir, "style.css"), ".prod { color: red; }");
    writeFileSync(join(appDir, "manifest.json"), '{"name":"prod"}');
    spiceState.customApps = ["my-app"];

    const cleanup1 = await injectHMRCustomApp("http://localhost:54321", config, 54321, projectRoot);
    expect(existsSync(join(appDir, "style.css"))).toBe(false);
    expect(existsSync(join(appDir, HMR_MARKER_FILE))).toBe(true);

    // Simulate a second dev start after an ungraceful exit (marker already present)
    const cleanup2 = await injectHMRCustomApp("http://localhost:54321", config, 54321, projectRoot);
    cleanup2();
    cleanup1();

    expect(readFileSync(join(appDir, "index.js"), "utf8")).toBe("// prod-index");
    expect(readFileSync(join(appDir, "style.css"), "utf8")).toBe(".prod { color: red; }");
    expect(existsSync(join(appDir, HMR_MARKER_FILE))).toBe(false);
    expect(spiceState.customApps).toEqual(["my-app"]);
  });

  it("keeps active custom-app loader across unchanged config restarts and swaps cleanly when id changes", async () => {
    const { projectRoot, config: baseConfig } = createCustomAppTestFixture("sc-app-restart-");

    await assertHmrRestartLifecycle({
      projectRoot,
      config: baseConfig,
      baseDir: join(spiceState.userdataDir, "CustomApps"),
      initialId: "my-app",
      switchedId: "my-app-54322",
      onSwitched: () => {
        expect(spiceState.customApps).toEqual(["my-app-54322"]);
      },
      onFlushed: () => {
        expect(spiceState.customApps).toEqual([]);
      },
    });
  });

  it("injects a dev theme loader for themes instead of an extension and restores previous theme settings on cleanup", async () => {
    const { projectRoot, config } = createThemeTestFixture("sc-theme-proj-", {
      css: "body { color: pink; }",
      colorIni: "[Base]\ntext = ffffff\nmain = 112233\n",
      colorScheme: "Base",
    });

    spiceState.currentTheme = "Comfy";
    spiceState.colorScheme = "Comfy-Dark";
    spiceState.injectThemeJs = "0";
    spiceState.injectCss = "0";

    const cleanup = await injectHMRTheme("http://localhost:54321", config, 54321, projectRoot);
    const themeDir = join(spiceState.userdataDir, "Themes", "my-theme");

    expect(getHmrThemeId("my-theme", 54321)).toBe("my-theme");
    expect(getHmrThemeId("my-theme", 54322)).toBe("my-theme-54322");
    expect(existsSync(join(themeDir, "theme.js"))).toBe(true);
    expect(existsSync(join(themeDir, "user.css"))).toBe(true);
    const appliedColorIni = readFileSync(join(themeDir, "color.ini"), "utf8");
    expect(appliedColorIni).toContain("[Base]");
    expect(appliedColorIni).toContain("main               = 121212");
    expect(appliedColorIni).not.toContain("112233");
    expect(existsSync(join(themeDir, HMR_MARKER_FILE))).toBe(true);
    expect(spiceState.extensions).toEqual([]);
    expect(spiceState.currentTheme).toBe("my-theme");
    expect(spiceState.colorScheme).toBe("Base");
    expect(spiceState.injectThemeJs).toBe("1");
    expect(spiceState.injectCss).toBe("1");
    expect(findMarkedHmrThemes("my-theme")).toEqual(["my-theme"]);

    cleanup();

    expect(existsSync(themeDir)).toBe(false);
    expect(findMarkedHmrThemes("my-theme")).toEqual([]);
    expect(spiceState.currentTheme).toBe("Comfy");
    expect(spiceState.colorScheme).toBe("Comfy-Dark");
    expect(spiceState.injectThemeJs).toBe("0");
    expect(spiceState.injectCss).toBe("0");
  });

  it("backs up an existing production theme, tolerates restarts, and restores files on cleanup", async () => {
    const { projectRoot, config } = createThemeTestFixture("sc-theme-backup-", {
      js: "console.log('theme dev');",
      css: "body { color: cyan; }",
    });

    const themeDir = join(spiceState.userdataDir, "Themes", "my-theme");
    mkdirSync(themeDir, { recursive: true });
    writeFileSync(join(themeDir, "theme.js"), "// prod-theme-js");
    writeFileSync(join(themeDir, "user.css"), ".prod-theme { color: gold; }");
    writeFileSync(join(themeDir, "color.ini"), "[Ocean]\ntext = FFFFFF\n");
    spiceState.currentTheme = "my-theme";
    spiceState.colorScheme = "Ocean";

    const cleanup1 = await injectHMRTheme("http://localhost:54321", config, 54321, projectRoot);
    expect(readFileSync(join(themeDir, "user.css"), "utf8")).toContain("Dev HMR Theme");
    expect(readFileSync(join(themeDir, "color.ini"), "utf8")).toContain("[Base]");
    expect(spiceState.currentTheme).toBe("my-theme");
    expect(spiceState.colorScheme).toBe("");

    // Simulate crash leaving marker and stale lock from a dead process (keep original production backup)
    const lockPath = join(spiceState.userdataDir, ".sc-hmr-theme-backups", "active-theme.lock");
    writeFileSync(
      lockPath,
      JSON.stringify({
        themeId: "my-theme",
        port: 54321,
        pid: 999999,
        token: "dead-token",
        root: projectRoot,
        startedAt: new Date().toISOString(),
      }),
    );

    const cleanup2 = await injectHMRTheme("http://localhost:54321", config, 54321, projectRoot);
    cleanup2();
    cleanup1();

    expect(readFileSync(join(themeDir, "theme.js"), "utf8")).toBe("// prod-theme-js");
    expect(readFileSync(join(themeDir, "user.css"), "utf8")).toBe(".prod-theme { color: gold; }");
    expect(existsSync(join(themeDir, HMR_MARKER_FILE))).toBe(false);
    expect(spiceState.currentTheme).toBe("my-theme");
    expect(spiceState.colorScheme).toBe("Ocean");
  });

  it("reconciles theme HMR sessions across unchanged restarts and port switches", async () => {
    const { projectRoot, config } = createThemeTestFixture("sc-theme-restart-", {
      colorScheme: "Base",
    });

    spiceState.currentTheme = "Sleek";
    spiceState.colorScheme = "Wealthy";

    await assertHmrRestartLifecycle({
      projectRoot,
      config,
      baseDir: join(spiceState.userdataDir, "Themes"),
      expectedKind: "theme",
      initialId: "my-theme",
      switchedId: "my-theme-54322",
      onSwitched: () => {
        expect(spiceState.currentTheme).toBe("my-theme-54322");
      },
      onFlushed: () => {
        expect(spiceState.currentTheme).toBe("Sleek");
        expect(spiceState.colorScheme).toBe("Wealthy");
      },
    });
  });

  it("refuses to wipe destDir when backup files directory is missing during restore", () => {
    const appDir = join(spiceState.userdataDir, "CustomApps", "my-app");
    const backupDir = join(spiceState.userdataDir, ".sc-hmr-backups", "my-app");
    mkdirSync(appDir, { recursive: true });
    mkdirSync(backupDir, { recursive: true });
    writeFileSync(join(appDir, "index.js"), "// keep-me");
    writeFileSync(join(appDir, HMR_MARKER_FILE), "1");
    writeFileSync(
      join(backupDir, "metadata.json"),
      JSON.stringify({ customAppId: "my-app", wasEnabled: true, hadExistingDir: true }),
    );

    expect(() => cleanupHmrCustomApp("my-app", { apply: false })).toThrow(
      /Backup files directory is missing/,
    );
    expect(readFileSync(join(appDir, "index.js"), "utf8")).toBe("// keep-me");
  });

  it("writes nested subfiles and multiple flat subfiles_extension loaders for custom-app HMR", async () => {
    const projectRoot = makeTempDir("sc-app-multi-hmr-");
    mkdirSync(join(projectRoot, "src/components"), { recursive: true });
    mkdirSync(join(projectRoot, "src/ext-a"), { recursive: true });
    mkdirSync(join(projectRoot, "src/ext-b"), { recursive: true });
    const appEntry = join(projectRoot, "src/app.tsx");
    const subEntry = join(projectRoot, "src/components/Helper.ts");
    const extA = join(projectRoot, "src/ext-a/startup.ts");
    const extB = join(projectRoot, "src/ext-b/startup.ts");
    const icon = join(projectRoot, "src/icon.svg");
    writeFileSync(appEntry, "export default () => null;");
    writeFileSync(subEntry, "globalThis.__sub = true;");
    writeFileSync(extA, "console.log('a');");
    writeFileSync(extB, "console.log('b');");
    writeFileSync(icon, "<svg />");

    const config: ResolvedSpicetifyConfig = {
      type: "custom-app",
      name: "multi-hmr-app",
      format: "esm",
      entry: {
        app: appEntry,
        subfiles: [subEntry],
        extension: [extA, extB],
      },
      icon: { default: icon },
      react: true,
      externals: {},
      copy: true,
      apply: false,
      serverConfig: {},
    };

    const session = await reconcileHmrInjection(
      "http://localhost:54321",
      config,
      54321,
      projectRoot,
    );
    const appDir = join(spiceState.userdataDir, "CustomApps", "multi-hmr-app");
    const manifest = JSON.parse(readFileSync(join(appDir, "manifest.json"), "utf8"));
    expect(manifest.subfiles).toEqual(["src/components/Helper.js"]);
    expect(manifest.subfiles_extension).toEqual(["startup.js", "startup-2.js"]);
    expect(existsSync(join(appDir, "src/components/Helper.js"))).toBe(true);
    expect(existsSync(join(appDir, "startup.js"))).toBe(true);
    expect(existsSync(join(appDir, "startup-2.js"))).toBe(true);
    expect(readFileSync(join(appDir, "src/components/Helper.js"), "utf8")).toContain(
      "http://localhost:54321/src/components/Helper.ts",
    );
    expect(readFileSync(join(appDir, "startup.js"), "utf8")).toContain(
      "http://localhost:54321/src/ext-a/startup.ts",
    );
    expect(readFileSync(join(appDir, "startup-2.js"), "utf8")).toContain(
      "http://localhost:54321/src/ext-b/startup.ts",
    );

    session.cleanup();
    expect(existsSync(appDir)).toBe(false);
  });

  it("does not overwrite current_theme if user switched themes mid-session", async () => {
    const { projectRoot, config } = createThemeTestFixture("sc-theme-switch-", {
      colorScheme: "Base",
    });
    spiceState.currentTheme = "Comfy";
    spiceState.colorScheme = "Comfy-Dark";

    const cleanup = await injectHMRTheme("http://localhost:54321", config, 54321, projectRoot);
    expect(spiceState.currentTheme).toBe("my-theme");

    // Simulate user switching themes while dev server is active
    spiceState.currentTheme = "Catppuccin";
    spiceState.colorScheme = "Mocha";

    cleanup();
    expect(spiceState.currentTheme).toBe("Catppuccin");
    expect(spiceState.colorScheme).toBe("Mocha");
  });

  it("preserves session token across deferred restarts and guards traversal IDs", async () => {
    const { projectRoot, config } = createCustomAppTestFixture("sc-app-token-");
    const session1 = await reconcileHmrInjection(
      "http://localhost:54321",
      config,
      54321,
      projectRoot,
      "0123456789abcdef0123456789abcdef",
    );
    expect(session1.token).toBe("0123456789abcdef0123456789abcdef");

    deferHmrRestart(projectRoot, session1);
    expect(getPendingHmrToken(projectRoot)).toBe("0123456789abcdef0123456789abcdef");

    const session2 = await reconcileHmrInjection(
      "http://localhost:54321",
      config,
      54321,
      projectRoot,
    );
    expect(session2).toBe(session1);
    session2.cleanup();

    expect(() => cleanupHmrCustomApp("../evil", { apply: false })).toThrow(
      /Invalid directory name/,
    );
    expect(() => cleanupHmrTheme("../evil", { apply: false })).toThrow(/Invalid directory name/);
    expect(() => cleanupHmrExtension("../evil.js", { apply: false })).toThrow(
      /Invalid directory name/,
    );
  });

  it("allows only one theme dev session at a time while permitting multiple extensions and custom apps", async () => {
    const themeA = createThemeTestFixture("sc-theme-a-");
    themeA.config.name = "Theme A";
    const themeB = createThemeTestFixture("sc-theme-b-");
    themeB.config.name = "Theme B";
    const appA = createCustomAppTestFixture("sc-app-a-");
    appA.config.name = "App A";
    const appB = createCustomAppTestFixture("sc-app-b-");
    appB.config.name = "App B";

    const extARoot = makeTempDir("sc-ext-a-");
    mkdirSync(join(extARoot, "src"), { recursive: true });
    writeFileSync(join(extARoot, "src/app.ts"), "console.log('a');");
    const extAConfig: ResolvedSpicetifyConfig = {
      type: "extension",
      name: "ext-a",
      format: "esm",
      entry: join(extARoot, "src/app.ts"),
      react: false,
      externals: {},
      copy: true,
      apply: false,
      serverConfig: {},
    };

    const extBRoot = makeTempDir("sc-ext-b-");
    mkdirSync(join(extBRoot, "src"), { recursive: true });
    writeFileSync(join(extBRoot, "src/app.ts"), "console.log('b');");
    const extBConfig: ResolvedSpicetifyConfig = {
      type: "extension",
      name: "ext-b",
      format: "esm",
      entry: join(extBRoot, "src/app.ts"),
      react: false,
      externals: {},
      copy: true,
      apply: false,
      serverConfig: {},
    };

    spiceState.currentTheme = "Comfy";

    const cleanupThemeA = await injectHMRTheme(
      "http://localhost:54321",
      themeA.config,
      54321,
      themeA.projectRoot,
    );

    // Concurrent extensions and custom apps succeed alongside the active theme
    const cleanupExtA = await injectHMRExtension(
      "http://localhost:54322",
      extAConfig,
      54322,
      extARoot,
    );
    const cleanupExtB = await injectHMRExtension(
      "http://localhost:54323",
      extBConfig,
      54323,
      extBRoot,
    );
    const cleanupAppA = await injectHMRCustomApp(
      "http://localhost:54324",
      appA.config,
      54324,
      appA.projectRoot,
    );
    const cleanupAppB = await injectHMRCustomApp(
      "http://localhost:54325",
      appB.config,
      54325,
      appB.projectRoot,
    );

    expect(spiceState.extensions.toSorted()).toEqual(["sc-ext-a-54322.js", "sc-ext-b-54323.js"]);
    expect(spiceState.customApps.toSorted()).toEqual(["app-a-54324", "app-b-54325"]);

    // Starting a second theme (different or same) must fail without touching theme A
    await expect(
      injectHMRTheme("http://localhost:54326", themeB.config, 54326, themeB.projectRoot),
    ).rejects.toThrow(ThemeDevConflictError);
    await expect(
      injectHMRTheme("http://localhost:54327", themeA.config, 54327, themeA.projectRoot),
    ).rejects.toThrow(ThemeDevConflictError);

    expect(spiceState.currentTheme).toBe("theme-a");
    expect(existsSync(join(spiceState.userdataDir, "Themes", "theme-a"))).toBe(true);
    expect(existsSync(join(spiceState.userdataDir, "Themes", "theme-b-54326"))).toBe(false);

    cleanupAppB();
    cleanupAppA();
    cleanupExtB();
    cleanupExtA();
    cleanupThemeA();
    expect(spiceState.currentTheme).toBe("Comfy");

    // Once the first theme stops, starting theme B succeeds
    const cleanupThemeB = await injectHMRTheme(
      "http://localhost:54326",
      themeB.config,
      54326,
      themeB.projectRoot,
    );
    expect(spiceState.currentTheme).toBe("theme-b-54326");
    cleanupThemeB();
    expect(spiceState.currentTheme).toBe("Comfy");
  });

  it("cleans up a stale lock from a dead process and blocks a live legacy marker without lock", async () => {
    const themeA = createThemeTestFixture("sc-theme-stale-a-");
    themeA.config.name = "Stale Theme";
    const themeB = createThemeTestFixture("sc-theme-stale-b-");
    themeB.config.name = "Fresh Theme";

    const staleDir = join(spiceState.userdataDir, "Themes", "stale-theme");
    const backupDir = join(spiceState.userdataDir, ".sc-hmr-theme-backups", "stale-theme");
    const lockPath = join(spiceState.userdataDir, ".sc-hmr-theme-backups", "active-theme.lock");
    mkdirSync(staleDir, { recursive: true });
    mkdirSync(backupDir, { recursive: true });
    writeFileSync(
      join(staleDir, HMR_MARKER_FILE),
      JSON.stringify({ themeId: "stale-theme", port: 54321, pid: 999999 }),
    );
    writeFileSync(
      join(backupDir, "metadata.json"),
      JSON.stringify({
        themeId: "stale-theme",
        hadExistingDir: false,
        previousTheme: "Nord",
        previousColorScheme: "",
        previousInjectThemeJs: "1",
        previousInjectCss: "1",
      }),
    );
    writeFileSync(
      lockPath,
      JSON.stringify({
        themeId: "stale-theme",
        port: 54321,
        pid: 999999,
        token: "stale-token",
        root: themeA.projectRoot,
        startedAt: new Date().toISOString(),
      }),
    );
    spiceState.currentTheme = "stale-theme";

    const cleanupB = await injectHMRTheme(
      "http://localhost:54322",
      themeB.config,
      54322,
      themeB.projectRoot,
    );
    expect(existsSync(staleDir)).toBe(false);
    expect(spiceState.currentTheme).toBe("fresh-theme-54322");
    cleanupB();
    expect(spiceState.currentTheme).toBe("Nord");

    // Legacy marker with live PID (no lock file) must also block a second theme
    const liveMarkerDir = join(spiceState.userdataDir, "Themes", "legacy-live");
    mkdirSync(liveMarkerDir, { recursive: true });
    writeFileSync(
      join(liveMarkerDir, HMR_MARKER_FILE),
      JSON.stringify({ themeId: "legacy-live", port: 54321, pid: process.pid }),
    );

    await expect(
      injectHMRTheme("http://localhost:54323", themeB.config, 54323, themeB.projectRoot),
    ).rejects.toThrow(ThemeDevConflictError);
  });

  it("refreshes the active theme lock when restarting with updated config and same token", async () => {
    const { projectRoot, config } = createThemeTestFixture("sc-theme-refresh-", {
      colorScheme: "Base",
    });
    spiceState.currentTheme = "Sleek";

    const session1 = await reconcileHmrInjection(
      "http://localhost:54321",
      config,
      54321,
      projectRoot,
    );
    expect(spiceState.colorScheme).toBe("Base");

    deferHmrRestart(projectRoot, session1);
    const updatedConfig: ResolvedSpicetifyConfig = {
      ...(config as Extract<ResolvedSpicetifyConfig, { type: "theme" }>),
      colorScheme: "Dark",
    };
    const session2 = await reconcileHmrInjection(
      "http://localhost:54321",
      updatedConfig,
      54321,
      projectRoot,
    );
    expect(session2.token).toBe(session1.token);
    expect(spiceState.currentTheme).toBe("my-theme");
    expect(spiceState.colorScheme).toBe("Dark");

    session2.cleanup();
    expect(spiceState.currentTheme).toBe("Sleek");
  });
});
