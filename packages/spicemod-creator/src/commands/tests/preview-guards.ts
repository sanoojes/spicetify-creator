import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const callOrder = vi.hoisted(() => [] as string[]);
const mocks = vi.hoisted(() => ({
  viteBuild: vi.fn(),
  resolveConfig: vi.fn(),
  getResolvedSpicetifyMetadata: vi.fn(),
  savePreviewBackup: vi.fn(),
  findProjectPreviewTarget: vi.fn(),
  findActivePreviewEntries: vi.fn(),
  cleanupStaleHmrForProject: vi.fn(),
  applyPreviewSpicetifyConfig: vi.fn(),
  restorePreviewByKindAndId: vi.fn(),
  deletePreviewBackup: vi.fn(),
  collectBuiltSpicetifyArtifacts: vi.fn(),
  copyEntriesToSpicetifyDir: vi.fn(),
  resolveDestinationDir: vi.fn(),
  resolveSpicetifyIdentifier: vi.fn(),
  applySpicetifyChanges: vi.fn(),
  getSpicetifyConfig: vi.fn(),
  sideEffectGuardActive: false,
}));

vi.mock("@/env", () => ({
  env: {
    spicetifyBin: "spicetify",
    skipSpicetify: false,
    CI: false,
    isDev: false,
    noClear: false,
    quiet: true,
  },
}));

vi.mock("vite", () => ({
  build: (...args: unknown[]) => mocks.viteBuild(...args),
  resolveConfig: (...args: unknown[]) => mocks.resolveConfig(...args),
}));

vi.mock("@/vite", () => ({
  getResolvedSpicetifyMetadata: (...args: unknown[]) => mocks.getResolvedSpicetifyMetadata(...args),
}));

vi.mock("@/vite/sideEffectGuard", () => ({
  runWithoutSpicetifySideEffects: async <T>(fn: () => Promise<T>): Promise<T> => {
    callOrder.push("guard:enter");
    mocks.sideEffectGuardActive = true;
    try {
      return await fn();
    } finally {
      mocks.sideEffectGuardActive = false;
      callOrder.push("guard:exit");
    }
  },
}));

vi.mock("@/utils/spicetify", () => ({
  getSpicetifyConfig: (...args: unknown[]) => mocks.getSpicetifyConfig(...args),
}));

vi.mock("@/utils/spicetify/apply", () => ({
  applySpicetifyChanges: (...args: unknown[]) => mocks.applySpicetifyChanges(...args),
  collectBuiltSpicetifyArtifacts: (...args: unknown[]) =>
    mocks.collectBuiltSpicetifyArtifacts(...args),
  copyEntriesToSpicetifyDir: (...args: unknown[]) => mocks.copyEntriesToSpicetifyDir(...args),
  resolveDestinationDir: (...args: unknown[]) => mocks.resolveDestinationDir(...args),
  resolveSpicetifyIdentifier: (...args: unknown[]) => mocks.resolveSpicetifyIdentifier(...args),
}));

vi.mock("@/utils/spicetify/preview", () => ({
  applyPreviewSpicetifyConfig: (...args: unknown[]) => mocks.applyPreviewSpicetifyConfig(...args),
  cleanupStaleHmrForProject: (...args: unknown[]) => mocks.cleanupStaleHmrForProject(...args),
  deletePreviewBackup: (...args: unknown[]) => mocks.deletePreviewBackup(...args),
  findActivePreviewEntries: (...args: unknown[]) => mocks.findActivePreviewEntries(...args),
  findProjectPreviewTarget: (...args: unknown[]) => mocks.findProjectPreviewTarget(...args),
  restorePreviewByKindAndId: (...args: unknown[]) => mocks.restorePreviewByKindAndId(...args),
  savePreviewBackup: (...args: unknown[]) => mocks.savePreviewBackup(...args),
}));

import { previewProject } from "@/commands/preview";

const ROOT = resolve("/tmp/sc-preview-guards-fixture");

const themeMeta = {
  type: "theme" as const,
  name: "ocean-theme",
  entry: { js: "src/app.ts", css: "src/app.css" },
  format: "esm" as const,
  react: false,
  externals: {},
  copy: true,
  apply: true,
  serverConfig: {},
};

beforeEach(() => {
  callOrder.length = 0;
  mocks.sideEffectGuardActive = false;
  vi.clearAllMocks();

  mocks.getSpicetifyConfig.mockResolvedValue({
    Setting: { current_theme: "", color_scheme: "", inject_theme_js: "1", inject_css: "1" },
    AdditionalOptions: { extensions: [], custom_apps: [] },
  });
  mocks.getResolvedSpicetifyMetadata.mockReturnValue(themeMeta);
  mocks.resolveSpicetifyIdentifier.mockReturnValue({
    slug: "ocean-theme",
    identifier: "ocean-theme",
  });
  mocks.collectBuiltSpicetifyArtifacts.mockReturnValue({
    identifier: "ocean-theme",
    entries: [{ fileName: "user.css", source: "body{}" }],
  });
  mocks.resolveDestinationDir.mockReturnValue("/spice/Themes/ocean-theme");
  mocks.copyEntriesToSpicetifyDir.mockResolvedValue(true);
  mocks.applySpicetifyChanges.mockReturnValue(true);
  mocks.findProjectPreviewTarget.mockReturnValue(undefined);
  mocks.viteBuild.mockImplementation(
    async (config: { plugins?: Array<{ configResolved?: (c: unknown) => void }> }) => {
      callOrder.push(`viteBuild:guard=${mocks.sideEffectGuardActive}`);
      for (const plugin of config.plugins ?? []) {
        plugin.configResolved?.({ root: ROOT, build: { outDir: "dist" } });
      }
    },
  );
  mocks.savePreviewBackup.mockImplementation(() => {
    callOrder.push("savePreviewBackup");
  });
  mocks.applyPreviewSpicetifyConfig.mockImplementation(() => {
    callOrder.push("applyPreviewSpicetifyConfig");
  });
  mocks.restorePreviewByKindAndId.mockImplementation((kind: string, id: string, opts?: unknown) => {
    callOrder.push(`restore:${kind}:${id}:${JSON.stringify(opts ?? {})}`);
    return true;
  });
  mocks.deletePreviewBackup.mockImplementation((kind: string, id: string) => {
    callOrder.push(`deleteBackup:${kind}:${id}`);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("commands/preview guards", () => {
  it("wraps preview --build in runWithoutSpicetifySideEffects before saving backup and avoids double config resolve", async () => {
    await previewProject({ root: ROOT, build: true });

    expect(callOrder.slice(0, 4)).toEqual([
      "guard:enter",
      "viteBuild:guard=true",
      "guard:exit",
      "savePreviewBackup",
    ]);
    expect(mocks.resolveConfig).not.toHaveBeenCalled();
  });

  it("rolls back newly created backup when applyPreviewSpicetifyConfig or applySpicetifyChanges fails", async () => {
    mocks.findProjectPreviewTarget
      .mockReturnValueOnce(undefined)
      .mockReturnValueOnce({ kind: "themes", id: "ocean-theme" });
    mocks.applyPreviewSpicetifyConfig.mockImplementationOnce(() => {
      throw new Error("config failed");
    });

    await expect(previewProject({ root: ROOT, build: true })).rejects.toThrow("config failed");
    expect(mocks.restorePreviewByKindAndId).toHaveBeenCalledWith("themes", "ocean-theme");

    vi.clearAllMocks();
    mocks.getResolvedSpicetifyMetadata.mockReturnValue(themeMeta);
    mocks.getSpicetifyConfig.mockResolvedValue({
      Setting: { current_theme: "", color_scheme: "", inject_theme_js: "1", inject_css: "1" },
      AdditionalOptions: { extensions: [], custom_apps: [] },
    });
    mocks.resolveSpicetifyIdentifier.mockReturnValue({
      slug: "ocean-theme",
      identifier: "ocean-theme",
    });
    mocks.collectBuiltSpicetifyArtifacts.mockReturnValue({
      identifier: "ocean-theme",
      entries: [{ fileName: "user.css", source: "body{}" }],
    });
    mocks.copyEntriesToSpicetifyDir.mockResolvedValue(true);
    mocks.findProjectPreviewTarget
      .mockReturnValueOnce(undefined)
      .mockReturnValueOnce({ kind: "themes", id: "ocean-theme" });
    mocks.applySpicetifyChanges.mockReturnValueOnce(false);

    await expect(previewProject({ root: ROOT, build: true })).rejects.toThrow(
      "spicetify apply failed.",
    );
    expect(mocks.restorePreviewByKindAndId).toHaveBeenCalledWith("themes", "ocean-theme");
  });

  it("retains backup metadata when --clear --all fails during apply and deletes only after apply succeeds", async () => {
    mocks.findActivePreviewEntries.mockReturnValue([
      { kind: "themes", id: "ocean-theme" },
      { kind: "extensions", id: "demo.mjs" },
    ]);
    mocks.applySpicetifyChanges.mockImplementationOnce(() => {
      callOrder.push("apply:fail");
      return false;
    });

    await expect(previewProject({ clear: true, all: true })).rejects.toThrow(
      "spicetify apply failed.",
    );
    expect(mocks.restorePreviewByKindAndId).toHaveBeenNthCalledWith(1, "themes", "ocean-theme", {
      deleteBackup: false,
    });
    expect(mocks.restorePreviewByKindAndId).toHaveBeenNthCalledWith(2, "extensions", "demo.mjs", {
      deleteBackup: false,
    });
    expect(mocks.deletePreviewBackup).not.toHaveBeenCalled();

    callOrder.length = 0;
    mocks.applySpicetifyChanges.mockImplementationOnce(() => {
      callOrder.push("apply:ok");
      return true;
    });

    await previewProject({ clear: true, all: true });
    expect(callOrder).toEqual([
      'restore:themes:ocean-theme:{"deleteBackup":false}',
      'restore:extensions:demo.mjs:{"deleteBackup":false}',
      "apply:ok",
      "deleteBackup:themes:ocean-theme",
      "deleteBackup:extensions:demo.mjs",
    ]);
  });

  it("rejects invalid colorScheme values before building or touching backups", async () => {
    await expect(
      previewProject({ root: ROOT, build: true, colorScheme: "--evil" }),
    ).rejects.toThrow(/color_scheme/);
    await expect(
      previewProject({ root: ROOT, build: true, colorScheme: "Dark\nInjected" }),
    ).rejects.toThrow(/color_scheme/);

    expect(mocks.viteBuild).not.toHaveBeenCalled();
    expect(mocks.savePreviewBackup).not.toHaveBeenCalled();
  });
});
