import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import { logger } from "@/utils/logger";

function runGit(args: string[], cwd: string, captureStderr = false): void {
  execFileSync("git", args, {
    cwd,
    stdio: captureStderr ? ["ignore", "ignore", "pipe"] : "ignore",
  });
}

function formatExecError(error: unknown): string {
  if (error && typeof error === "object" && "stderr" in error) {
    const stderr = (error as { stderr?: unknown }).stderr;
    const text =
      stderr instanceof Uint8Array
        ? Buffer.from(stderr).toString("utf8").trim()
        : typeof stderr === "string"
          ? stderr.trim()
          : "";
    if (text) return text;
  }
  return error instanceof Error ? error.message : String(error);
}

function isInGitRepository(cwd: string): boolean {
  try {
    runGit(["rev-parse", "--is-inside-work-tree"], cwd);
    return true;
  } catch {
    return false;
  }
}

function isInMercurialRepository(cwd: string): boolean {
  try {
    execFileSync("hg", ["--cwd", ".", "root"], { cwd, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function isDefaultBranchSet(cwd: string): boolean {
  try {
    runGit(["config", "init.defaultBranch"], cwd);
    return true;
  } catch {
    return false;
  }
}

function cleanupCreatedGitDir(gitDir: string): void {
  try {
    rmSync(gitDir, { recursive: true, force: true });
  } catch (cleanupError) {
    logger.warn(`Failed to clean up "${gitDir}": ${formatExecError(cleanupError)}`);
  }
}

function stageInitialRepo(root: string): void {
  if (!isDefaultBranchSet(root)) {
    runGit(["checkout", "-b", "main"], root, true);
  }
  runGit(["add", "-A"], root, true);
}

export function tryGitInit(root: string): boolean {
  const gitDir = join(root, ".git");
  const hadExistingGit = existsSync(gitDir);

  try {
    runGit(["--version"], root);
  } catch {
    return false;
  }

  if (hadExistingGit || isInGitRepository(root) || isInMercurialRepository(root)) {
    return false;
  }

  let createdGitDir = false;
  try {
    runGit(["init"], root, true);
    createdGitDir = !hadExistingGit && existsSync(gitDir);
    stageInitialRepo(root);
  } catch (error) {
    if (createdGitDir && !hadExistingGit) {
      cleanupCreatedGitDir(gitDir);
    }
    logger.warn(`Failed to initialize git repository: ${formatExecError(error)}`);
    return false;
  }

  try {
    runGit(["commit", "-m", "Initial commit from @spicemod/creator create"], root, true);
    return true;
  } catch (error) {
    logger.warn(`Git repository initialized, but initial commit failed: ${formatExecError(error)}`);
    return false;
  }
}
