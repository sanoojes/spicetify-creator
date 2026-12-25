import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const envState = vi.hoisted(() => ({
  spicetifyBin: "spicetify",
  skipSpicetify: false,
  CI: false,
  isDev: false,
  noClear: false,
  quiet: true,
}));

const spiceMock = vi.hoisted(() => ({
  getSpicetifyConfig: vi.fn(),
  runSpice: vi.fn(),
}));

const hmrMock = vi.hoisted(() => ({
  cleanupHmrCustomApp: vi.fn(),
  cleanupHmrExtension: vi.fn(),
  cleanupHmrTheme: vi.fn(),
  findHmrExtensions: vi.fn(),
  findMarkedHmrCustomApps: vi.fn(),
  findMarkedHmrThemes: vi.fn(),
}));

vi.mock("@/env", () => ({
  env: envState,
}));

vi.mock("@/utils/spicetify", () => spiceMock);
vi.mock("@/utils/hmr", () => hmrMock);

import { cleanSpicetify, runCleanSpicetify } from "@/commands/clean-spicetify";

beforeEach(() => {
  envState.spicetifyBin = "spicetify";
  envState.skipSpicetify = false;
  envState.quiet = true;
  process.exitCode = undefined;

  spiceMock.getSpicetifyConfig.mockResolvedValue({
    AdditionalOptions: {
      extensions: ["sc-demo.js"],
      custom_apps: ["demo-app"],
    },
  });
  spiceMock.runSpice.mockReturnValue({ status: 0, stdout: "", stderr: "" });
  hmrMock.findHmrExtensions.mockReturnValue(["sc-demo.js"]);
  hmrMock.findMarkedHmrCustomApps.mockReturnValue(["demo-app"]);
  hmrMock.findMarkedHmrThemes.mockReturnValue(["demo-theme"]);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  process.exitCode = undefined;
});

describe("commands/clean-spicetify", () => {
  it("throws when skipSpicetify is enabled", async () => {
    envState.skipSpicetify = true;

    await expect(runCleanSpicetify({ all: true })).rejects.toThrow(/SPICETIFY_SKIP or CI is set/);
    expect(spiceMock.getSpicetifyConfig).not.toHaveBeenCalled();
  });

  it("cleans collected HMR artifacts and runs spicetify apply", async () => {
    await runCleanSpicetify({ all: true });

    expect(hmrMock.cleanupHmrExtension).toHaveBeenCalledWith("sc-demo.js", {
      apply: false,
      removeConfig: true,
    });
    expect(hmrMock.cleanupHmrCustomApp).toHaveBeenCalledWith("demo-app", {
      apply: false,
      removeConfig: true,
    });
    expect(hmrMock.cleanupHmrTheme).toHaveBeenCalledWith("demo-theme", {
      apply: false,
      restoreConfig: true,
    });
    expect(spiceMock.runSpice).toHaveBeenCalledWith(["apply"]);
  });

  it("reports SPICETIFY_BIN guidance and sets exitCode = 1 on ENOENT", async () => {
    const enoent = Object.assign(new Error("spawn spicetify ENOENT"), { code: "ENOENT" });
    spiceMock.runSpice.mockReturnValue({ status: null, stdout: "", stderr: "", error: enoent });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await cleanSpicetify.parseAsync(["--all"], { from: "user" });

    expect(process.exitCode).toBe(1);
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining("SPICETIFY_BIN"));
  });
});
