import { existsSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@clack/prompts", () => ({
  cancel: vi.fn(),
  confirm: vi.fn(),
  isCancel: () => false,
  log: { error: vi.fn(), info: vi.fn(), success: vi.fn(), warn: vi.fn() },
  note: vi.fn(),
  select: vi.fn(),
  spinner: () => ({ start: vi.fn(), stop: vi.fn() }),
  text: vi.fn(),
}));

vi.mock("@/utils/update-types", () => ({
  updateTypes: vi.fn().mockResolvedValue([]),
}));

import { createProject } from "@/create";
import { createTempDirManager } from "@/utils/tests/helpers/tempDir";

const tempDirManager = createTempDirManager("sc-create-project-");

afterEach(() => {
  vi.restoreAllMocks();
  tempDirManager.cleanup();
});

describe("createProject non-empty directory guard", () => {
  it("rejects --yes on a non-empty directory without --force", async () => {
    const dir = tempDirManager.createTempProject({ "existing.txt": "keep me" });

    await expect(
      createProject(dir, {
        yes: true,
        install: false,
        git: false,
        dirCheck: true,
      }),
    ).rejects.toThrow(/--force/);

    expect(existsSync(join(dir, "package.json"))).toBe(false);
    expect(existsSync(join(dir, "existing.txt"))).toBe(true);
  });

  it("proceeds on a non-empty directory when --yes and --force are both provided", async () => {
    const dir = tempDirManager.createTempProject({ "existing.txt": "keep me" });
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit should not be called");
    });

    const created = await createProject(dir, {
      yes: true,
      force: true,
      install: false,
      git: false,
      dirCheck: true,
      name: "forced-ext",
    });

    expect(created).toBe(true);
    expect(existsSync(join(dir, "package.json"))).toBe(true);
    expect(exitSpy).not.toHaveBeenCalled();
  });
});
