import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { mkdirp } from "@/utils/fs";
import { runSpice } from "@/utils/spicetify";

export type ThemeSettingsBackup = {
  hadExistingDir: boolean;
  previousTheme: string;
  previousColorScheme: string;
  previousInjectThemeJs: string;
  previousInjectCss: string;
};

/**
 * Reads and parses JSON backup metadata from a backup directory, returning undefined if missing or invalid.
 */
export function readBackupMetadata<T>(backupDir: string, metaFile: string): T | undefined {
  const metaPath = resolve(backupDir, metaFile);
  if (!existsSync(metaPath)) return undefined;
  try {
    return JSON.parse(readFileSync(metaPath, "utf8")) as T;
  } catch {
    return undefined;
  }
}

/**
 * Persists backup metadata and snapshots an existing destination directory into `backupDir/files`.
 */
export function writeDirBackupSnapshot<T extends object>(
  destDir: string,
  backupDir: string,
  metaFile: string,
  meta: T,
): void {
  mkdirp(backupDir);
  writeFileSync(resolve(backupDir, metaFile), JSON.stringify(meta, null, 2));

  if (existsSync(destDir)) {
    const filesDir = resolve(backupDir, "files");
    mkdirp(filesDir);
    cpSync(destDir, filesDir, { recursive: true });
  }
}

/**
 * Removes `destDir` and restores any backed-up directory contents from `backupDir/files`.
 */
export function restoreDirBackupFiles(
  destDir: string,
  backupDir: string,
  hadExistingDir: boolean | undefined,
): void {
  const backupFilesDir = resolve(backupDir, "files");
  rmSync(destDir, { recursive: true, force: true });

  if (hadExistingDir && existsSync(backupFilesDir)) {
    mkdirp(destDir);
    cpSync(backupFilesDir, destDir, { recursive: true });
  }
}

/**
 * Restores Spicetify theme settings (`current_theme`, `color_scheme`, `inject_theme_js`, `inject_css`).
 */
export function restoreThemeSettings(themeId: string, meta: ThemeSettingsBackup | undefined): void {
  if (!meta) {
    runSpice(["config", "current_theme", ""]);
    runSpice(["config", "color_scheme", ""]);
    return;
  }

  const restoredTheme =
    meta.previousTheme && (meta.previousTheme !== themeId || meta.hadExistingDir)
      ? meta.previousTheme
      : "";
  runSpice(["config", "current_theme", restoredTheme]);
  runSpice(["config", "color_scheme", meta.previousColorScheme]);

  if (meta.previousInjectThemeJs && meta.previousInjectThemeJs !== "1") {
    runSpice(["config", "inject_theme_js", meta.previousInjectThemeJs]);
  }
  if (meta.previousInjectCss && meta.previousInjectCss !== "1") {
    runSpice(["config", "inject_css", meta.previousInjectCss]);
  }
}
