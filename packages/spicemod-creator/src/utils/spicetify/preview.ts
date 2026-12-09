import {
  copyFileSync,
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";

import { getOutputFormatInfo } from "@/config";
import type { ResolvedSpicetifyConfig } from "@/config/schema";
import { mkdirp } from "@/utils/fs";
import {
  getCustomAppsDir,
  getExtensionDir,
  getSpicetifyConfig,
  getThemesDir,
  runSpice,
} from "@/utils/spicetify";
import { resolveDestinationDir, resolveSpicetifyIdentifier } from "@/utils/spicetify/apply";
import type { SpicetifyConfig } from "@/utils/spicetify/schema";

const PREVIEW_BACKUP_DIR_NAME = ".sc-preview-backups";
const PREVIEW_META_FILE = "metadata.json";

type PreviewKind = "extensions" | "themes" | "custom-apps";

type ExtensionPreviewMeta = {
  kind: "extension";
  identifier: string;
  wasEnabled: boolean;
  hadExistingFile: boolean;
};

type CustomAppPreviewMeta = {
  kind: "custom-app";
  id: string;
  wasEnabled: boolean;
  hadExistingDir: boolean;
};

type ThemePreviewMeta = {
  kind: "theme";
  id: string;
  hadExistingDir: boolean;
  previousTheme: string;
  previousColorScheme: string;
  previousInjectThemeJs: string;
  previousInjectCss: string;
};

type PreviewBackupMeta = ExtensionPreviewMeta | CustomAppPreviewMeta | ThemePreviewMeta;

function getPreviewBackupRoot(): string {
  return resolve(dirname(getExtensionDir()), PREVIEW_BACKUP_DIR_NAME);
}

function getPreviewBackupDir(kind: PreviewKind, id: string): string {
  return resolve(getPreviewBackupRoot(), kind, id);
}

function readPreviewMeta<T extends PreviewBackupMeta>(backupDir: string): T | undefined {
  const metaPath = resolve(backupDir, PREVIEW_META_FILE);
  if (!existsSync(metaPath)) return undefined;
  try {
    return JSON.parse(readFileSync(metaPath, "utf8")) as T;
  } catch {
    return undefined;
  }
}

function getKindForType(type: ResolvedSpicetifyConfig["type"]): PreviewKind {
  if (type === "extension") return "extensions";
  if (type === "theme") return "themes";
  return "custom-apps";
}

export function savePreviewBackup(
  spiceConfig: SpicetifyConfig,
  config: ResolvedSpicetifyConfig,
  identifier: string,
): void {
  const kind = getKindForType(config.type);
  const backupDir = getPreviewBackupDir(kind, identifier);
  // Keep original pre-preview backup when re-running preview
  if (existsSync(resolve(backupDir, PREVIEW_META_FILE))) {
    return;
  }

  mkdirp(backupDir);

  if (config.type === "extension") {
    const extPath = resolve(getExtensionDir(), identifier);
    const hadExistingFile = existsSync(extPath);
    const wasEnabled = new Set(spiceConfig.AdditionalOptions.extensions).has(identifier);
    const meta: ExtensionPreviewMeta = {
      kind: "extension",
      identifier,
      wasEnabled,
      hadExistingFile,
    };
    writeFileSync(resolve(backupDir, PREVIEW_META_FILE), JSON.stringify(meta, null, 2));
    if (hadExistingFile) {
      copyFileSync(extPath, resolve(backupDir, "file"));
    }
    return;
  }

  if (config.type === "custom-app") {
    const destDir = resolve(getCustomAppsDir(), identifier);
    const hadExistingDir = existsSync(destDir);
    const wasEnabled = new Set(spiceConfig.AdditionalOptions.custom_apps).has(identifier);
    const meta: CustomAppPreviewMeta = {
      kind: "custom-app",
      id: identifier,
      wasEnabled,
      hadExistingDir,
    };
    writeFileSync(resolve(backupDir, PREVIEW_META_FILE), JSON.stringify(meta, null, 2));
    if (hadExistingDir) {
      const filesDir = resolve(backupDir, "files");
      mkdirp(filesDir);
      cpSync(destDir, filesDir, { recursive: true });
    }
    return;
  }

  const destDir = resolve(getThemesDir(), identifier);
  const hadExistingDir = existsSync(destDir);
  const meta: ThemePreviewMeta = {
    kind: "theme",
    id: identifier,
    hadExistingDir,
    previousTheme: spiceConfig.Setting.current_theme || "SpicetifyDefault",
    previousColorScheme: spiceConfig.Setting.color_scheme ?? "",
    previousInjectThemeJs: spiceConfig.Setting.inject_theme_js || "1",
    previousInjectCss: spiceConfig.Setting.inject_css || "1",
  };
  writeFileSync(resolve(backupDir, PREVIEW_META_FILE), JSON.stringify(meta, null, 2));
  if (hadExistingDir) {
    const filesDir = resolve(backupDir, "files");
    mkdirp(filesDir);
    cpSync(destDir, filesDir, { recursive: true });
  }
}

export function applyPreviewSpicetifyConfig(
  spiceConfig: SpicetifyConfig,
  config: ResolvedSpicetifyConfig,
  identifier: string,
  colorScheme?: string,
): void {
  if (config.type === "extension") {
    runSpice(["config", "extensions", identifier]);
    return;
  }

  if (config.type === "custom-app") {
    runSpice(["config", "custom_apps", identifier]);
    return;
  }

  runSpice(["config", "current_theme", identifier]);
  const activeColorScheme = colorScheme ?? config.colorScheme;
  if (activeColorScheme) {
    runSpice(["config", "color_scheme", activeColorScheme]);
  }
  if (spiceConfig.Setting.inject_theme_js !== "1") {
    runSpice(["config", "inject_theme_js", "1"]);
  }
  if (spiceConfig.Setting.inject_css !== "1") {
    runSpice(["config", "inject_css", "1"]);
  }
}

export function restorePreviewByKindAndId(kind: PreviewKind, id: string): boolean {
  const backupDir = getPreviewBackupDir(kind, id);
  const meta = readPreviewMeta(backupDir);
  if (!meta) return false;

  if (meta.kind === "extension") {
    const extPath = resolve(getExtensionDir(), meta.identifier);
    const backupFile = resolve(backupDir, "file");
    rmSync(extPath, { force: true });
    if (meta.hadExistingFile && existsSync(backupFile)) {
      mkdirp(getExtensionDir());
      copyFileSync(backupFile, extPath);
    }
    if (!meta.wasEnabled) {
      runSpice(["config", "extensions", `${meta.identifier}-`]);
    }
    rmSync(backupDir, { recursive: true, force: true });
    return true;
  }

  if (meta.kind === "custom-app") {
    const destDir = resolveDestinationDir("custom-app", meta.id);
    const filesDir = resolve(backupDir, "files");
    rmSync(destDir, { recursive: true, force: true });
    if (meta.hadExistingDir && existsSync(filesDir)) {
      mkdirp(destDir);
      cpSync(filesDir, destDir, { recursive: true });
    }
    if (!meta.wasEnabled) {
      runSpice(["config", "custom_apps", `${meta.id}-`]);
    }
    rmSync(backupDir, { recursive: true, force: true });
    return true;
  }

  const destDir = resolveDestinationDir("theme", meta.id);
  const filesDir = resolve(backupDir, "files");
  rmSync(destDir, { recursive: true, force: true });
  if (meta.hadExistingDir && existsSync(filesDir)) {
    mkdirp(destDir);
    cpSync(filesDir, destDir, { recursive: true });
  }

  const restoredTheme =
    meta.previousTheme && (meta.previousTheme !== meta.id || meta.hadExistingDir)
      ? meta.previousTheme
      : "SpicetifyDefault";
  runSpice(["config", "current_theme", restoredTheme]);
  runSpice(["config", "color_scheme", meta.previousColorScheme]);

  if (meta.previousInjectThemeJs && meta.previousInjectThemeJs !== "1") {
    runSpice(["config", "inject_theme_js", meta.previousInjectThemeJs]);
  }
  if (meta.previousInjectCss && meta.previousInjectCss !== "1") {
    runSpice(["config", "inject_css", meta.previousInjectCss]);
  }

  rmSync(backupDir, { recursive: true, force: true });
  return true;
}

export function findActivePreviewEntries(): Array<{ kind: PreviewKind; id: string }> {
  const root = getPreviewBackupRoot();
  const kinds: PreviewKind[] = ["extensions", "themes", "custom-apps"];
  const results: Array<{ kind: PreviewKind; id: string }> = [];

  for (const kind of kinds) {
    const kindDir = resolve(root, kind);
    if (!existsSync(kindDir)) continue;
    for (const entry of readdirSync(kindDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (existsSync(resolve(kindDir, entry.name, PREVIEW_META_FILE))) {
        results.push({ kind, id: entry.name });
      }
    }
  }

  return results;
}

export function findProjectPreviewTarget(
  config: ResolvedSpicetifyConfig,
): { kind: PreviewKind; id: string } | undefined {
  const kind = getKindForType(config.type);
  const { slug, identifier } = resolveSpicetifyIdentifier(config);

  if (existsSync(resolve(getPreviewBackupDir(kind, identifier), PREVIEW_META_FILE))) {
    return { kind, id: identifier };
  }

  if (config.type === "extension") {
    const { ext } = getOutputFormatInfo(config.format);
    const altId = `${slug}.${ext === "mjs" ? "js" : "mjs"}`;
    if (existsSync(resolve(getPreviewBackupDir(kind, altId), PREVIEW_META_FILE))) {
      return { kind, id: altId };
    }
  }

  return undefined;
}

export async function cleanupStaleHmrForProject(
  type: ResolvedSpicetifyConfig["type"],
  slug: string,
): Promise<void> {
  const [
    spiceConfig,
    {
      cleanupHmrCustomApp,
      cleanupHmrExtension,
      cleanupHmrTheme,
      findHmrExtensions,
      findMarkedHmrCustomApps,
      findMarkedHmrThemes,
    },
  ] = await Promise.all([getSpicetifyConfig(), import("@/utils/hmr")]);

  if (type === "custom-app") {
    const configuredCustomApps = new Set(spiceConfig.AdditionalOptions.custom_apps);
    for (const appId of findMarkedHmrCustomApps(slug)) {
      cleanupHmrCustomApp(appId, {
        apply: false,
        removeConfig: configuredCustomApps.has(appId),
      });
    }
    return;
  }

  const configuredExtensions = new Set(spiceConfig.AdditionalOptions.extensions);
  if (type === "theme") {
    for (const themeId of findMarkedHmrThemes(slug)) {
      cleanupHmrTheme(themeId, {
        apply: false,
        restoreConfig: true,
      });
    }
  }

  for (const extName of findHmrExtensions(configuredExtensions, slug)) {
    cleanupHmrExtension(extName, {
      apply: false,
      removeConfig: configuredExtensions.has(extName),
    });
  }
}
