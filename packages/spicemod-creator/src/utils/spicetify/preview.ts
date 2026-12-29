import { copyFileSync, existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import * as v from "valibot";

import { getOutputFormatInfo } from "@/config";
import type { ResolvedSpicetifyConfig } from "@/config/schema";
import { mkdirp } from "@/utils/fs";
import { assertSafeChildDir, validateColorScheme } from "@/utils/path";
import {
  getCustomAppsDir,
  getExtensionDir,
  getSpicetifyConfig,
  getThemesDir,
  runSpice,
} from "@/utils/spicetify";
import { resolveDestinationDir, resolveSpicetifyIdentifier } from "@/utils/spicetify/apply";
import {
  applyThemeSpicetifyConfig,
  assertSpiceSuccess,
  readBackupMetadata,
  restoreDirBackupFiles,
  restoreThemeSettings,
  ThemeSettingsBackupFields,
  writeDirBackupSnapshot,
} from "@/utils/spicetify/backupState";
import type { SpicetifyConfig } from "@/utils/spicetify/schema";

const PREVIEW_BACKUP_DIR_NAME = ".sc-preview-backups";
const PREVIEW_META_FILE = "metadata.json";

type PreviewKind = "extensions" | "themes" | "custom-apps";

const ExtensionPreviewMetaSchema = v.object({
  kind: v.literal("extension"),
  identifier: v.pipe(v.string(), v.minLength(1)),
  wasEnabled: v.boolean(),
  hadExistingFile: v.boolean(),
});

const CustomAppPreviewMetaSchema = v.object({
  kind: v.literal("custom-app"),
  id: v.pipe(v.string(), v.minLength(1)),
  wasEnabled: v.boolean(),
  hadExistingDir: v.boolean(),
});

const ThemePreviewMetaSchema = v.object({
  ...ThemeSettingsBackupFields,
  kind: v.literal("theme"),
  id: v.pipe(v.string(), v.minLength(1)),
});

const PreviewBackupMetaSchema = v.variant("kind", [
  ExtensionPreviewMetaSchema,
  CustomAppPreviewMetaSchema,
  ThemePreviewMetaSchema,
]);

type ExtensionPreviewMeta = v.InferOutput<typeof ExtensionPreviewMetaSchema>;
type CustomAppPreviewMeta = v.InferOutput<typeof CustomAppPreviewMetaSchema>;
type ThemePreviewMeta = v.InferOutput<typeof ThemePreviewMetaSchema>;
type PreviewBackupMeta = v.InferOutput<typeof PreviewBackupMetaSchema>;

function getPreviewBackupRoot(): string {
  return resolve(dirname(getExtensionDir()), PREVIEW_BACKUP_DIR_NAME);
}

function getPreviewBackupDir(kind: PreviewKind, id: string): string {
  return assertSafeChildDir(resolve(getPreviewBackupRoot(), kind), id);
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
    const extPath = assertSafeChildDir(getExtensionDir(), identifier);
    const hadExistingFile = existsSync(extPath);
    const wasEnabled = new Set(spiceConfig.AdditionalOptions.extensions).has(identifier);
    const meta: ExtensionPreviewMeta = {
      kind: "extension",
      identifier,
      wasEnabled,
      hadExistingFile,
    };
    if (hadExistingFile) {
      copyFileSync(extPath, resolve(backupDir, "file"));
    }
    writeFileSync(resolve(backupDir, PREVIEW_META_FILE), JSON.stringify(meta, null, 2));
    return;
  }

  if (config.type === "custom-app") {
    const destDir = assertSafeChildDir(getCustomAppsDir(), identifier);
    const hadExistingDir = existsSync(destDir);
    const wasEnabled = new Set(spiceConfig.AdditionalOptions.custom_apps).has(identifier);
    const meta: CustomAppPreviewMeta = {
      kind: "custom-app",
      id: identifier,
      wasEnabled,
      hadExistingDir,
    };
    writeDirBackupSnapshot(destDir, backupDir, PREVIEW_META_FILE, meta, hadExistingDir);
    return;
  }

  const destDir = assertSafeChildDir(getThemesDir(), identifier);
  const hadExistingDir = existsSync(destDir);
  const meta: ThemePreviewMeta = {
    kind: "theme",
    id: identifier,
    hadExistingDir,
    previousTheme: spiceConfig.Setting.current_theme || "",
    previousColorScheme: spiceConfig.Setting.color_scheme ?? "",
    previousInjectThemeJs: spiceConfig.Setting.inject_theme_js || "1",
    previousInjectCss: spiceConfig.Setting.inject_css || "1",
  };
  writeDirBackupSnapshot(destDir, backupDir, PREVIEW_META_FILE, meta, hadExistingDir);
}

function runSpiceChecked(args: string[], verbose?: boolean): void {
  assertSpiceSuccess(args, runSpice(args, { verbose }));
}

export function applyPreviewSpicetifyConfig(
  spiceConfig: SpicetifyConfig,
  config: ResolvedSpicetifyConfig,
  identifier: string,
  colorScheme?: string,
): void {
  if (config.type === "extension") {
    runSpiceChecked(["config", "extensions", identifier], config.verbose);
    return;
  }

  if (config.type === "custom-app") {
    runSpiceChecked(["config", "custom_apps", identifier], config.verbose);
    return;
  }

  const rawScheme = colorScheme ?? config.colorScheme;
  const activeColorScheme = rawScheme ? validateColorScheme(rawScheme) : undefined;
  applyThemeSpicetifyConfig(identifier, activeColorScheme, spiceConfig, config.verbose);
}

export function restorePreviewByKindAndId(
  kind: PreviewKind,
  id: string,
  options: { deleteBackup?: boolean; verbose?: boolean } = {},
): boolean {
  const { deleteBackup = true, verbose } = options;
  const backupDir = getPreviewBackupDir(kind, id);
  const meta = readBackupMetadata<PreviewBackupMeta>(
    backupDir,
    PREVIEW_META_FILE,
    PreviewBackupMetaSchema,
  );
  if (!meta) return false;

  if (meta.kind === "extension") {
    const extPath = assertSafeChildDir(getExtensionDir(verbose), meta.identifier);
    const backupFile = resolve(backupDir, "file");
    if (meta.hadExistingFile) {
      if (!existsSync(backupFile)) {
        throw new Error(`Backup file is missing: ${backupFile}`);
      }
      mkdirp(getExtensionDir(verbose));
      rmSync(extPath, { force: true });
      copyFileSync(backupFile, extPath);
    } else {
      rmSync(extPath, { force: true });
    }
    if (!meta.wasEnabled) {
      runSpiceChecked(["config", "extensions", `${meta.identifier}-`], verbose);
    }
  } else {
    const destDir = resolveDestinationDir(meta.kind, meta.id, verbose);
    restoreDirBackupFiles(destDir, backupDir, meta.hadExistingDir);

    if (meta.kind === "custom-app") {
      if (!meta.wasEnabled) {
        runSpiceChecked(["config", "custom_apps", `${meta.id}-`], verbose);
      }
    } else {
      restoreThemeSettings(meta.id, meta, verbose);
    }
  }

  if (deleteBackup) {
    deletePreviewBackup(kind, id);
  }
  return true;
}

export function deletePreviewBackup(kind: PreviewKind, id: string): void {
  const backupDir = getPreviewBackupDir(kind, id);
  rmSync(backupDir, { recursive: true, force: true });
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
