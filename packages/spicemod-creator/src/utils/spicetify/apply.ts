import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";

import { getEnName, getOutputFormatInfo } from "@/config";
import type { ResolvedSpicetifyConfig } from "@/config/schema";
import { CHECK, CROSS } from "@/constants";
import { pc, urlSlugify } from "@/utils/common";
import { mkdirp } from "@/utils/fs";
import type { createLogger } from "@/utils/logger";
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
  const slug = urlSlugify(getEnName(config.name));
  const identifier = config.type === "extension" ? `${slug}.${ext}` : slug;
  return { slug, identifier };
}

export function resolveDestinationDir(
  type: ResolvedSpicetifyConfig["type"],
  identifier: string,
): string {
  if (type === "extension") return getExtensionDir();
  if (type === "custom-app") return resolve(getCustomAppsDir(), identifier);
  return resolve(getThemesDir(), identifier);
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
  };
}

function runSpiceChecked(args: string[], verbose?: boolean): void {
  assertSpiceSuccess(args, runSpice(args, { verbose }));
}

function restoreSpicetifySnapshot(snapshot: SpicetifyConfigSnapshot): void {
  if (snapshot.type === "theme") {
    runSpiceChecked(["config", CONFIG_KEY_BY_TYPE.theme, snapshot.defaultTheme]);
    if (snapshot.defaultColorScheme !== undefined) {
      runSpiceChecked(["config", "color_scheme", snapshot.defaultColorScheme]);
    }
    return;
  }

  if (!snapshot.wasEnabled) {
    runSpiceChecked(["config", CONFIG_KEY_BY_TYPE[snapshot.type], `${snapshot.identifier}-`]);
  }
}

function registerSignalRestore(snapshot: SpicetifyConfigSnapshot): () => void {
  const cleanup = (signal: NodeJS.Signals) => {
    process.off("SIGINT", cleanup);
    process.off("SIGTERM", cleanup);
    restoreSpicetifySnapshot(snapshot);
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
  const spiceConfig = await getSpicetifyConfig();
  logger.debug(pc.green("Spicetify Config: "), spiceConfig);

  const activeColorScheme =
    options.colorScheme ?? (config.type === "theme" ? config.colorScheme : undefined);
  const snapshot = captureSpicetifySnapshot(spiceConfig, config, identifier, activeColorScheme);

  runSpiceChecked(["config", CONFIG_KEY_BY_TYPE[config.type], identifier], config.verbose);
  if (config.type === "theme" && activeColorScheme) {
    runSpiceChecked(["config", "color_scheme", activeColorScheme], config.verbose);
  }

  if (options.registerSignalCleanup && config.type !== "extension") {
    const unregister = registerSignalRestore(snapshot);
    options.onSignalCleanup?.(unregister);
  }

  return snapshot;
}

export async function copyEntriesToSpicetifyDir(
  entries: SpicetifyOutputEntry[],
  destDir: string,
  logger: ApplyLogger,
): Promise<boolean> {
  try {
    mkdirp(destDir);
    await Promise.all(
      entries.map(({ fileName, source }) =>
        writeFile(resolve(destDir, basename(fileName)), source),
      ),
    );
    logger.debug(pc.green(`${CHECK} Copied files to ${destDir}`));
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
  outDirAbs: string,
  candidates: string[],
): SpicetifyOutputEntry | undefined {
  for (const fileName of candidates) {
    const absPath = resolve(outDirAbs, fileName);
    if (existsSync(absPath)) {
      return { fileName, source: readFileSync(absPath) };
    }
  }
  return undefined;
}

function collectThemeArtifacts(
  outDirAbs: string,
  ext: string,
  altExt: string,
  slug: string,
): { identifier: string; entries: SpicetifyOutputEntry[] } {
  const jsEntry = readExistingBuiltFile(outDirAbs, [`theme.${ext}`, `theme.${altExt}`]);
  const cssEntry = readExistingBuiltFile(outDirAbs, ["user.css"]);
  const iniEntry = readExistingBuiltFile(outDirAbs, ["color.ini"]);
  const entries = [jsEntry, cssEntry, iniEntry].filter(
    (item): item is SpicetifyOutputEntry => item !== undefined,
  );

  if (!jsEntry && !cssEntry) {
    throw new Error(
      `Built theme files ("theme.${ext}", "user.css") not found in "${outDirAbs}". Run "vite build" first or pass "sc preview --build".`,
    );
  }
  return { identifier: slug, entries };
}

function collectCustomAppArtifacts(
  outDirAbs: string,
  ext: string,
  altExt: string,
  slug: string,
): { identifier: string; entries: SpicetifyOutputEntry[] } {
  const indexEntry = readExistingBuiltFile(outDirAbs, ["index.js"]);
  const manifestEntry = readExistingBuiltFile(outDirAbs, ["manifest.json"]);
  if (!indexEntry || !manifestEntry) {
    throw new Error(
      `Built custom-app files ("index.js", "manifest.json") not found in "${outDirAbs}". Run "vite build" first or pass "sc preview --build".`,
    );
  }

  const styleEntry = readExistingBuiltFile(outDirAbs, ["style.css"]);
  const extEntry = readExistingBuiltFile(outDirAbs, [`extension.${ext}`, `extension.${altExt}`]);
  const entries = [indexEntry, manifestEntry, styleEntry, extEntry].filter(
    (item): item is SpicetifyOutputEntry => item !== undefined,
  );

  return { identifier: slug, entries };
}

/**
 * Collects the built Spicetify runtime artifacts from `outDirAbs` for `config`.
 * Throws a clear error if `outDirAbs` or required build outputs are missing.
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

  const { ext } = getOutputFormatInfo(config.format);
  const altExt = ext === "mjs" ? "js" : "mjs";
  const slug = urlSlugify(getEnName(config.name));

  if (config.type === "extension") {
    const entry = readExistingBuiltFile(outDirAbs, [`${slug}.${ext}`, `${slug}.${altExt}`]);
    if (!entry) {
      throw new Error(
        `Built extension "${slug}.${ext}" not found in "${outDirAbs}". Run "vite build" first or pass "sc preview --build".`,
      );
    }
    return { identifier: entry.fileName, entries: [entry] };
  }

  if (config.type === "theme") {
    return collectThemeArtifacts(outDirAbs, ext, altExt, slug);
  }

  return collectCustomAppArtifacts(outDirAbs, ext, altExt, slug);
}
