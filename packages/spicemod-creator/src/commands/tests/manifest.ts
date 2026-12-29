import { afterEach, describe, expect, it, vi } from "vitest";

const viteConfigMock = vi.hoisted(() => ({
  resolveViteSpicetifyProject: vi.fn(),
}));
const configMock = vi.hoisted(() => ({
  getEnName: (name: string | { en: string }) => (typeof name === "string" ? name : name.en),
  resolveSpicetifyConfig: vi.fn((_cwd: string, overrides: Record<string, unknown>) => ({
    ...overrides,
  })),
}));

vi.mock("@/utils/vite-config", () => viteConfigMock);
vi.mock("@/config", () => configMock);

import { resolveManifestProjectConfig, runManifestAction } from "@/commands/manifest";

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  process.exitCode = undefined;
});

describe("commands/manifest", () => {
  it("preserves existing config fields when -t overrides project type", async () => {
    const meta = {
      type: "custom-app",
      name: { en: "My App", fr: "Mon App" },
      outDir: "build",
      format: "cjs",
      react: true,
      externals: { foo: "Foo" },
      copy: false,
      apply: false,
      verbose: true,
      serverConfig: { port: 12345 },
      marketplace: { enabled: true, description: "Desc" },
      icon: { default: "src/icon.svg" },
      entry: { app: "src/app.tsx" },
    };
    viteConfigMock.resolveViteSpicetifyProject.mockResolvedValueOnce({ meta });

    await resolveManifestProjectConfig("/tmp/proj", "extension");

    expect(configMock.resolveSpicetifyConfig).toHaveBeenCalledWith("/tmp/proj", {
      type: "extension",
      name: "My App",
      outDir: "build",
      format: "cjs",
      react: true,
      externals: { foo: "Foo" },
      copy: false,
      apply: false,
      verbose: true,
      serverConfig: { port: 12345 },
      marketplace: { enabled: true, description: "Desc" },
    });
  });

  it("rejects --check combined with --collect, --dry-run, or --merge", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await runManifestAction({ check: true, collect: true });
    expect(process.exitCode).toBe(1);
    expect(errSpy).toHaveBeenLastCalledWith(
      expect.stringContaining("--check cannot be combined with --collect"),
    );

    process.exitCode = undefined;
    await runManifestAction({ check: true, dryRun: true });
    expect(process.exitCode).toBe(1);
    expect(errSpy).toHaveBeenLastCalledWith(
      expect.stringContaining("--check cannot be combined with --dry-run"),
    );

    process.exitCode = undefined;
    await runManifestAction({ check: true, collect: true, dryRun: true, merge: true });
    expect(process.exitCode).toBe(1);
    expect(errSpy).toHaveBeenLastCalledWith(
      expect.stringContaining("--collect, --dry-run, --merge"),
    );
  });
});
