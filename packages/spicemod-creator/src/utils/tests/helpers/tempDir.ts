import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface TempDirManager {
  createTempProject: (files: Record<string, string>, initGit?: boolean) => string;
  cleanup: () => void;
}

export function createTempDirManager(prefix: string): TempDirManager {
  const tempDirs: string[] = [];

  function createTempProject(files: Record<string, string>, initGit = false): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    if (initGit) {
      mkdirSync(join(dir, ".git"), { recursive: true });
    }
    for (const [relPath, content] of Object.entries(files)) {
      const parts = relPath.split("/");
      const fileName = parts.pop()!;
      const subDir = join(dir, ...parts);
      mkdirSync(subDir, { recursive: true });
      writeFileSync(join(subDir, fileName), content, "utf8");
    }
    return dir;
  }

  function cleanup(): void {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  }

  return { createTempProject, cleanup };
}
