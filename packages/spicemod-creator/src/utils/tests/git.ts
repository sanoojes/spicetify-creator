import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const execFileSyncMock = vi.hoisted(() => vi.fn());
const warnMock = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", () => ({
  execFileSync: execFileSyncMock,
}));

vi.mock("@/utils/logger", () => ({
  logger: { warn: warnMock },
}));

import { tryGitInit } from "@/utils/git";

const tempDirs: string[] = [];

function makeTempDir(prefix = "sc-git-test-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

beforeEach(() => {
  execFileSyncMock.mockReset();
  warnMock.mockReset();
});

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function mockGitInitFailure(gitDir: string, failingSubcommand: string, stderrText: string): void {
  execFileSyncMock.mockImplementation((cmd: string, args: string[]) => {
    if (cmd === "git" && args[0] === "--version") return Buffer.from("git version 2.0");
    if (cmd === "git" && args[0] === "rev-parse") throw new Error("not a repo");
    if (cmd === "hg") throw new Error("no hg");
    if (cmd === "git" && args[0] === "init") {
      mkdirSync(gitDir);
      return Buffer.from("");
    }
    if (cmd === "git" && args[0] === "config") return Buffer.from("main");
    if (cmd === "git" && args[0] === failingSubcommand) {
      throw Object.assign(new Error(`${failingSubcommand} failed`), {
        stderr: Buffer.from(stderrText),
      });
    }
    return Buffer.from("");
  });
}

describe("utils/git tryGitInit", () => {
  it("preserves a pre-existing .git directory and skips git init", () => {
    const dir = makeTempDir();
    const gitDir = join(dir, ".git");
    mkdirSync(gitDir);
    execFileSyncMock.mockReturnValue(Buffer.from(""));

    expect(tryGitInit(dir)).toBe(false);
    expect(existsSync(gitDir)).toBe(true);
    expect(execFileSyncMock).not.toHaveBeenCalledWith("git", ["init"], expect.anything());
  });

  it("keeps initialized .git directory and warns when initial commit fails", () => {
    const dir = makeTempDir();
    const gitDir = join(dir, ".git");
    mockGitInitFailure(gitDir, "commit", "Author identity unknown");

    expect(tryGitInit(dir)).toBe(false);
    expect(existsSync(gitDir)).toBe(true);
    expect(warnMock).toHaveBeenCalledWith(expect.stringContaining("Author identity unknown"));
  });

  it("removes only the .git directory it created when staging fails before commit", () => {
    const dir = makeTempDir();
    const gitDir = join(dir, ".git");
    mockGitInitFailure(gitDir, "add", "disk full");

    expect(tryGitInit(dir)).toBe(false);
    expect(existsSync(gitDir)).toBe(false);
    expect(warnMock).toHaveBeenCalledWith(expect.stringContaining("disk full"));
  });
});
