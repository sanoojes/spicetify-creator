import { execSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";

function isInGitRepository(cwd: string): boolean {
  try {
    execSync("git rev-parse --is-inside-work-tree", { cwd, stdio: "ignore" });
    return true;
  } catch {}
  return false;
}

function isInMercurialRepository(cwd: string): boolean {
  try {
    execSync("hg --cwd . root", { cwd, stdio: "ignore" });
    return true;
  } catch {}
  return false;
}

function isDefaultBranchSet(cwd: string): boolean {
  try {
    execSync("git config init.defaultBranch", { cwd, stdio: "ignore" });
    return true;
  } catch {}
  return false;
}

export function tryGitInit(root: string): boolean {
  let didInit = false;
  try {
    execSync("git --version", { cwd: root, stdio: "ignore" });
    if (isInGitRepository(root) || isInMercurialRepository(root)) {
      return false;
    }

    execSync("git init", { cwd: root, stdio: "ignore" });
    didInit = true;

    if (!isDefaultBranchSet(root)) {
      execSync("git checkout -b main", { cwd: root, stdio: "ignore" });
    }

    execSync("git add -A", { cwd: root, stdio: "ignore" });
    execSync('git commit -m "Initial commit from @spicemod/creator create"', {
      cwd: root,
      stdio: "ignore",
    });
    return true;
  } catch {
    if (didInit) {
      try {
        rmSync(join(root, ".git"), { recursive: true, force: true });
      } catch {}
    }
    return false;
  }
}
