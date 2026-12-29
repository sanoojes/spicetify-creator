import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { getEnName, getOutputFormatInfo } from "@/config";
import type { ResolvedSpicetifyConfig } from "@/config/schema";
import { CHECK, CROSS } from "@/constants";
import { pc, urlSlugify } from "@/utils/common";
import { mkdirp } from "@/utils/fs";
import type { createLogger } from "@/utils/logger";
import { assertSafeChildDir, isPathInsideDir, validateColorScheme } from "@/utils/path";
import {
  getCustomAppsDir,
  getExtensionDir,
  getSpicetifyConfig,
  getThemesDir,
  runSpice,
} from "@/utils/spicetify";
import { assertSpiceSuccess } from "@/utils/spicetify/backupState";
import type { SpicetifyConfig } from "@/utils/spicetify/schema";

type ApplyLogger = ReturnType<typeof createLogger>;

type SpicetifyOutputEntry = {
  fileName: string;
  source: string | Uint8Array;
};

type SpicetifyConfigSnapshot = {
  type: ResolvedSpicetifyConfig["type"];
  identifier: string;
  defaultTheme: string;
  defaultColorScheme?: string;
  wasEnabled: boolean;
  verbose?: boolean;
};

const CONFIG_KEY_BY_TYPE: Record<ResolvedSpicetifyConfig["type"], string> = {
  extension: "extensions",
  "custom-app": "custom_apps",
  theme: "current_theme",
};

export function resolveSpicetifyIdentifier(config: ResolvedSpicetifyConfig): {
  slug: string;
  identifier: string;
} {
  const { ext } = getOutputFormatInfo(config.format);
  const rawName = getEnName(config.name);
  const slug = urlSlugify(rawName);
  if (!slug) {
    throw new Error(
      `Invalid project name "${rawName}": slug is empty after sanitization (use ASCII letters or digits).`,
    );
  }
  const identifier = config.type === "extension" ? `${slug}.${ext}` : slug;
  return { slug, identifier };
}

export function resolveDestinationDir(
  type: ResolvedSpicetifyConfig["type"],
  identifier: string,
  verbose?: boolean,
): string {
  if (type === "extension") return getExtensionDir(verbose);
  if (type === "custom-app") return assertSafeChildDir(getCustomAppsDir(verbose), identifier);
  return assertSafeChildDir(getThemesDir(verbose), identifier);
}

function captureSpicetifySnapshot(
  spiceConfig: SpicetifyConfig,
  config: ResolvedSpicetifyConfig,
  identifier: string,
  colorScheme?: string,
): SpicetifyConfigSnapshot {
  const configuredExtensions = new Set(spiceConfig.AdditionalOptions.extensions);
  const configuredCustomApps = new Set(spiceConfig.AdditionalOptions.custom_apps);

  const wasEnabled =
    config.type === "extension"
      ? configuredExtensions.has(identifier)
      : config.type === "custom-app"
        ? configuredCustomApps.has(identifier)
        : spiceConfig.Setting.current_theme === identifier;

  return {
    type: config.type,
    identifier,
    defaultTheme: spiceConfig.Setting.current_theme || "",
    defaultColorScheme:
      config.type === "theme" && colorScheme ? (spiceConfig.Setting.color_scheme ?? "") : undefined,
    wasEnabled,
    verbose: config.verbose,
  };
}

function runSpiceChecked(args: string[], verbose?: boolean): void {
  assertSpiceSuccess(args, runSpice(args, { verbose }));
}

function restoreSpicetifySnapshot(snapshot: SpicetifyConfigSnapshot): void {
  if (snapshot.type === "theme") {
    const current = runSpice(["config", "current_theme"], {
      internal: true,
      verbose: snapshot.verbose,
    });
    const activeTheme = current.status === 0 ? current.stdout?.trim() : undefined;
    if (activeTheme && activeTheme !== snapshot.identifier) {
      return;
    }
    runSpiceChecked(["config", CONFIG_KEY_BY_TYPE.theme, snapshot.defaultTheme], snapshot.verbose);
    if (snapshot.defaultColorScheme !== undefined) {
      runSpiceChecked(["config", "color_scheme", snapshot.defaultColorScheme], snapshot.verbose);
    }
    return;
  }

  if (!snapshot.wasEnabled) {
    runSpiceChecked(
      ["config", CONFIG_KEY_BY_TYPE[snapshot.type], `${snapshot.identifier}-`],
      snapshot.verbose,
    );
  }
}

function registerSignalRestore(snapshot: SpicetifyConfigSnapshot, logger: ApplyLogger): () => void {
  const cleanup = (signal: NodeJS.Signals) => {
    process.off("SIGINT", cleanup);
    process.off("SIGTERM", cleanup);
    try {
      restoreSpicetifySnapshot(snapshot);
    } catch (err) {
      logger.error(
        pc.red(
          `${CROSS} Failed to restore Spicetify config: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    }
    process.exit(signal === "SIGINT" ? 130 : 143);
  };

  process.once("SIGINT", cleanup);
  process.once("SIGTERM", cleanup);

  return () => {
    process.off("SIGINT", cleanup);
    process.off("SIGTERM", cleanup);
  };
}

export async function setupSpicetifyApply(
  config: ResolvedSpicetifyConfig,
  identifier: string,
  logger: ApplyLogger,
  options: {
    colorScheme?: string;
    registerSignalCleanup?: boolean;
    onSignalCleanup?: (unregister: () => void) => void;
  } = {},
): Promise<SpicetifyConfigSnapshot> {
  const spiceConfig = await getSpicetifyConfig(config.verbose);
  logger.debug(pc.green("Spicetify Config: "), spiceConfig);

  const rawScheme =
    options.colorScheme ?? (config.type === "theme" ? config.colorScheme : undefined);
  const activeColorScheme = rawScheme ? validateColorScheme(rawScheme) : undefined;
  const snapshot = captureSpicetifySnapshot(spiceConfig, config, identifier, activeColorScheme);

  runSpiceChecked(["config", CONFIG_KEY_BY_TYPE[config.type], identifier], config.verbose);
  if (config.type === "theme" && activeColorScheme) {
    runSpiceChecked(["config", "color_scheme", activeColorScheme], config.verbose);
  }

  if (options.registerSignalCleanup && config.type !== "extension") {
    const unregister = registerSignalRestore(snapshot, logger);
    options.onSignalCleanup?.(unregister);
  }

  return snapshot;
}

function assertWritableTarget(
  resolvedDestDir: string,
  realDestDir: string,
  fileName: string,
): string {
  const targetPath = resolve(resolvedDestDir, fileName);
  if (!isPathInsideDir(resolvedDestDir, targetPath)) {
    throw new Error(`Refusing to copy file outside destination directory: "${fileName}"`);
  }

  const parentDir = dirname(targetPath);
  mkdirp(parentDir);
  if (!isPathInsideDir(realDestDir, realpathSync(parentDir), true)) {
    throw new Error(
      `Refusing to copy "${fileName}": parent directory resolves outside destination directory.`,
    );
  }

  const existingStat = lstatSync(targetPath, { throwIfNoEntry: false });
  if (existingStat?.isSymbolicLink()) {
    throw new Error(`Refusing to overwrite symlink at destination: "${targetPath}"`);
  }
  return targetPath;
}

export async function copyEntriesToSpicetifyDir(
  entries: SpicetifyOutputEntry[],
  destDir: string,
  logger: ApplyLogger,
): Promise<boolean> {
  try {
    const resolvedDestDir = resolve(destDir);
    mkdirp(resolvedDestDir);
    const realDestDir = realpathSync(resolvedDestDir);
    await Promise.all(
      entries.map(({ fileName, source }) => {
        const targetPath = assertWritableTarget(resolvedDestDir, realDestDir, fileName);
        return writeFile(targetPath, source);
      }),
    );
    logger.debug(pc.green(`${CHECK} Copied files to ${resolvedDestDir}`));
    return true;
  } catch (err) {
    logger.error(
      pc.red(`${CROSS} Failed to copy files: ${err instanceof Error ? err.message : String(err)}`),
    );
    return false;
  }
}

export function applySpicetifyChanges(logger: ApplyLogger, verbose?: boolean): boolean {
  const args = ["apply"];
  const result = runSpice(args, { verbose });
  if (!result.error && result.status === 0) return true;

  const errCode = (result.error as NodeJS.ErrnoException | undefined)?.code;
  const detail =
    errCode === "ENOENT"
      ? "Spicetify CLI not found. Install Spicetify or set SPICETIFY_BIN."
      : result.stderr?.trim() || result.error?.message || `exit code ${result.status}`;
  logger.error(pc.red(`${CROSS} Spicetify apply failed (spicetify ${args.join(" ")}):`), detail);
  if (result.stdout?.trim()) {
    logger.error(result.stdout.trim());
  }
  return false;
}

function readExistingBuiltFile(
  realOutDir: string,
  candidates: string[],
): SpicetifyOutputEntry | undefined {
  for (const fileName of candidates) {
    const absPath = resolve(realOutDir, fileName);
    if (!isPathInsideDir(realOutDir, absPath)) {
      throw new Error(`Refusing to read built artifact outside output directory: "${fileName}"`);
    }
    if (!existsSync(absPath)) continue;
    const realFile = realpathSync(absPath);
    if (!isPathInsideDir(realOutDir, realFile)) {
      throw new Error(
        `Refusing to read symlinked built artifact escaping output directory: "${fileName}"`,
      );
    }
    return { fileName, source: readFileSync(realFile) };
  }
  return undefined;
}

function parseManifestDeclaredFiles(manifestSource: string | Uint8Array): string[] {
  let parsed: { subfiles?: unknown; subfiles_extension?: unknown };
  try {
    parsed = JSON.parse(String(manifestSource)) as {
      subfiles?: unknown;
      subfiles_extension?: unknown;
    };
  } catch (err) {
    throw new Error(
      `Invalid JSON in built custom-app manifest.json: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }

  const files: string[] = [];
  for (const field of ["subfiles", "subfiles_extension"] as const) {
    const value = parsed[field];
    if (value === undefined) continue;
    if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
      throw new Error(
        `Built custom-app manifest.json field "${field}" must be an array of strings.`,
      );
    }
    files.push(...(value as string[]));
  }
  return files;
}

function collectThemeArtifacts(
  realOutDir: string,
  ext: string,
  altExt: string,
  slug: string,
): { identifier: string; entries: SpicetifyOutputEntry[] } {
  const jsEntry = readExistingBuiltFile(realOutDir, [`theme.${ext}`, `theme.${altExt}`]);
  const cssEntry = readExistingBuiltFile(realOutDir, ["user.css"]);
  const iniEntry = readExistingBuiltFile(realOutDir, ["color.ini"]);
  const entries = [jsEntry, cssEntry, iniEntry].filter(
    (item): item is SpicetifyOutputEntry => item !== undefined,
  );

  if (!jsEntry && !cssEntry) {
    throw new Error(
      `Built theme files ("theme.${ext}", "user.css") not found in "${realOutDir}". Run "vite build" first or pass "sc preview --build".`,
    );
  }
  return { identifier: slug, entries };
}

function collectCustomAppArtifacts(
  realOutDir: string,
  ext: string,
  altExt: string,
  slug: string,
): { identifier: string; entries: SpicetifyOutputEntry[] } {
  const indexEntry = readExistingBuiltFile(realOutDir, ["index.js"]);
  const manifestEntry = readExistingBuiltFile(realOutDir, ["manifest.json"]);
  if (!indexEntry || !manifestEntry) {
    throw new Error(
      `Built custom-app files ("index.js", "manifest.json") not found in "${realOutDir}". Run "vite build" first or pass "sc preview --build".`,
    );
  }

  const styleEntry = readExistingBuiltFile(realOutDir, ["style.css"]);
  const seen = new Set<string>(["index.js", "manifest.json", ...(styleEntry ? ["style.css"] : [])]);
  const entries: SpicetifyOutputEntry[] = [
    indexEntry,
    manifestEntry,
    ...(styleEntry ? [styleEntry] : []),
  ];

  const manifestFiles = parseManifestDeclaredFiles(manifestEntry.source);
  for (const fileName of manifestFiles) {
    if (seen.has(fileName)) continue;
    const entry = readExistingBuiltFile(realOutDir, [fileName]);
    if (!entry) {
      throw new Error(
        `Built custom-app manifest.json references missing file "${fileName}" in "${realOutDir}".`,
      );
    }
    seen.add(entry.fileName);
    entries.push(entry);
  }

  if (manifestFiles.length === 0) {
    const extEntry = readExistingBuiltFile(realOutDir, [`extension.${ext}`, `extension.${altExt}`]);
    if (extEntry && !seen.has(extEntry.fileName)) {
      entries.push(extEntry);
    }
  }

  return { identifier: slug, entries };
}

/**
 * Collects the built Spicetify runtime artifacts from `outDirAbs` for `config`.
 * Throws a clear error if `outDirAbs`, required outputs, or manifest entries are missing or invalid.
 */
export function collectBuiltSpicetifyArtifacts(
  config: ResolvedSpicetifyConfig,
  outDirAbs: string,
): { identifier: string; entries: SpicetifyOutputEntry[] } {
  if (!existsSync(outDirAbs)) {
    throw new Error(
      `Build output directory not found at "${outDirAbs}". Run "vite build" first or pass "sc preview --build".`,
    );
  }

  const realOutDir = realpathSync(outDirAbs);
  const { ext } = getOutputFormatInfo(config.format);
  const altExt = ext === "mjs" ? "js" : "mjs";
  const slug = urlSlugify(getEnName(config.name));
  if (!slug) {
    throw new Error(
      `Invalid project name "${getEnName(config.name)}": slug is empty after sanitization.`,
    );
  }

  if (config.type === "extension") {
    const entry = readExistingBuiltFile(realOutDir, [`${slug}.${ext}`, `${slug}.${altExt}`]);
    if (!entry) {
      throw new Error(
        `Built extension "${slug}.${ext}" not found in "${realOutDir}". Run "vite build" first or pass "sc preview --build".`,
      );
    }
    return { identifier: entry.fileName, entries: [entry] };
  }

  if (config.type === "theme") {
    return collectThemeArtifacts(realOutDir, ext, altExt, slug);
  }

  return collectCustomAppArtifacts(realOutDir, ext, altExt, slug);
}
