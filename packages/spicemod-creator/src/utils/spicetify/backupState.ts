import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import * as v from "valibot";

import { SPICETIFY_LINK } from "@/constants";
import { env } from "@/env";
import { mkdirp } from "@/utils/fs";
import { validateColorScheme } from "@/utils/path";
import { runSpice } from "@/utils/spicetify";
import type { SpicetifyConfig } from "@/utils/spicetify/schema";

export type ThemeSettingsBackup = {
  hadExistingDir: boolean;
  previousTheme: string;
  previousColorScheme: string;
  previousInjectThemeJs: string;
  previousInjectCss: string;
};

export const ThemeSettingsBackupFields = {
  hadExistingDir: v.boolean(),
  previousTheme: v.string(),
  previousColorScheme: v.string(),
  previousInjectThemeJs: v.string(),
  previousInjectCss: v.string(),
};

export function readBackupMetadata<T>(
  backupDir: string,
  metaFile: string,
  schema?: v.GenericSchema<unknown, T>,
): T | undefined {
  const metaPath = resolve(backupDir, metaFile);
  if (!existsSync(metaPath)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(metaPath, "utf8")) as unknown;
  } catch {
    return undefined;
  }
  if (!schema) return parsed as T;
  const checked = v.safeParse(schema, parsed);
  return checked.success ? checked.output : undefined;
}

export function writeDirBackupSnapshot<T extends object>(
  destDir: string,
  backupDir: string,
  metaFile: string,
  meta: T,
  hadExistingDir: boolean,
): void {
  mkdirp(backupDir);

  if (hadExistingDir) {
    const filesDir = resolve(backupDir, "files");
    mkdirp(filesDir);
    cpSync(destDir, filesDir, { recursive: true, dereference: false });
  }

  writeFileSync(resolve(backupDir, metaFile), JSON.stringify(meta, null, 2));
}

export function restoreDirBackupFiles(
  destDir: string,
  backupDir: string,
  hadExistingDir: boolean | undefined,
): void {
  const backupFilesDir = resolve(backupDir, "files");

  if (hadExistingDir) {
    if (!existsSync(backupFilesDir)) {
      throw new Error(`Backup files directory is missing: ${backupFilesDir}`);
    }
    rmSync(destDir, { recursive: true, force: true });
    mkdirp(destDir);
    cpSync(backupFilesDir, destDir, { recursive: true, dereference: false });
    return;
  }

  rmSync(destDir, { recursive: true, force: true });
}

export function assertSpiceSuccess(
  args: string[],
  result: ReturnType<typeof runSpice> | undefined,
): void {
  if (!result) return;
  const { error, status, stderr, stdout } = result;
  if (!error && status === 0) return;

  const errCode = (error as NodeJS.ErrnoException | undefined)?.code;
  const detail =
    errCode === "ENOENT"
      ? "Spicetify CLI not found. Install Spicetify or set SPICETIFY_BIN."
      : stderr?.trim() || stdout?.trim() || error?.message || `exit code ${status}`;
  const err = new Error(`Spicetify command failed (spicetify ${args.join(" ")}): ${detail}`, {
    cause: error,
  });
  if (errCode) {
    (err as NodeJS.ErrnoException).code = errCode;
  }
  throw err;
}

export function formatSpicetifyError(error: unknown): string {
  const err = error as NodeJS.ErrnoException | undefined;
  const cause = err?.cause as NodeJS.ErrnoException | undefined;
  if (err?.code === "ENOENT" || cause?.code === "ENOENT") {
    return `Spicetify CLI ("${env.spicetifyBin}") was not found. Install Spicetify (${SPICETIFY_LINK}) or set SPICETIFY_BIN to the binary path.`;
  }
  return error instanceof Error ? error.message : String(error);
}

export function applyThemeSpicetifyConfig(
  themeId: string,
  colorScheme: string | undefined,
  spiceConfig: SpicetifyConfig,
  verbose?: boolean,
): void {
  const safeScheme = colorScheme ? validateColorScheme(colorScheme) : "";
  const execChecked = (args: string[]) => assertSpiceSuccess(args, runSpice(args, { verbose }));
  execChecked(["config", "current_theme", themeId]);
  execChecked(["config", "color_scheme", safeScheme]);
  if (spiceConfig.Setting.inject_theme_js !== "1") {
    execChecked(["config", "inject_theme_js", "1"]);
  }
  if (spiceConfig.Setting.inject_css !== "1") {
    execChecked(["config", "inject_css", "1"]);
  }
}

export function restoreThemeSettings(
  themeId: string,
  meta: ThemeSettingsBackup | undefined,
  verbose?: boolean,
): void {
  const execChecked = (args: string[]) => assertSpiceSuccess(args, runSpice(args, { verbose }));
  const current = runSpice(["config", "current_theme"], { internal: true, verbose });
  const activeTheme = current.status === 0 ? current.stdout?.trim() : undefined;

  // Do not overwrite current_theme / color_scheme if the user switched themes mid-session.
  if (activeTheme && activeTheme !== themeId) {
    return;
  }

  if (!meta) {
    if (activeTheme === themeId) {
      execChecked(["config", "current_theme", ""]);
      execChecked(["config", "color_scheme", ""]);
    }
    return;
  }

  const restoredTheme =
    meta.previousTheme && (meta.previousTheme !== themeId || meta.hadExistingDir)
      ? meta.previousTheme
      : "";
  execChecked(["config", "current_theme", restoredTheme]);
  execChecked(["config", "color_scheme", meta.previousColorScheme]);

  if (meta.previousInjectThemeJs && meta.previousInjectThemeJs !== "1") {
    execChecked(["config", "inject_theme_js", meta.previousInjectThemeJs]);
  }
  if (meta.previousInjectCss && meta.previousInjectCss !== "1") {
    execChecked(["config", "inject_css", meta.previousInjectCss]);
  }
}
