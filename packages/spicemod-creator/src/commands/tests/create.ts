import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createProjectMock = vi.hoisted(() => vi.fn().mockResolvedValue(true));

vi.mock("@/create", () => ({
  createProject: createProjectMock,
}));

vi.mock("@/utils/run-command", () => ({
  runCommand: async (fn: () => Promise<void>) => {
    await fn();
  },
}));

vi.mock("@clack/prompts", () => ({
  outro: vi.fn(),
}));

import { create } from "@/commands/create";

beforeEach(() => {
  process.exitCode = 0;
});

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  process.exitCode = 0;
});

describe("commands/create --no-input", () => {
  it("fails with missing option list when --no-input is passed without --yes or all required flags", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await create.parseAsync(["my-ext", "--no-input", "-t", "extension"], { from: "user" });

    expect(process.exitCode).toBe(1);
    expect(createProjectMock).not.toHaveBeenCalled();
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining("--name"));
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining("--framework"));
  });

  it("allows --no-input without --yes when all required flags are provided", async () => {
    await create.parseAsync(
      [
        "my-ext",
        "--no-input",
        "-n",
        "my-ext",
        "-t",
        "extension",
        "--framework",
        "react",
        "--language",
        "ts",
        "--linter",
        "oxlint",
        "--pm",
        "bun",
        "--no-install",
        "--no-git",
      ],
      { from: "user" },
    );

    expect(process.exitCode).toBe(0);
    expect(createProjectMock).toHaveBeenCalledTimes(1);
  });
});
