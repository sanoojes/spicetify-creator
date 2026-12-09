import { existsSync, mkdirSync } from "node:fs";
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { replace } from "@/utils/replace";

export { replace };

export function mkdirp(dir: string): void {
  try {
    mkdirSync(dir, { recursive: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "EEXIST") return;
    throw e;
  }
}

export function dist(path: string, url = import.meta.url): string {
  const insideDistFolder = basename(dirname(fileURLToPath(url))) === "dist";

  return fileURLToPath(new URL(`./${!insideDistFolder ? "dist/" : ""}${path}`, url).href);
}

export function resolveTemplateFile(relPath: string): string {
  const distPath = dist(relPath, import.meta.url);
  if (existsSync(distPath)) return distPath;
  return fileURLToPath(new URL(`../../${relPath}`, import.meta.url));
}
