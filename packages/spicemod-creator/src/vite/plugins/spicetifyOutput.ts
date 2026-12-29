import { readFileSync } from "node:fs";

import type { Plugin, Rolldown } from "vite";

import {
  getCustomAppExtensionEntries,
  getCustomAppSubfileEntries,
  resolveCustomAppExtensionOutputs,
  resolveCustomAppSubfileOutputs,
} from "@/config";
import type { ResolvedSpicetifyConfig } from "@/config/schema";
import { env } from "@/env";
import { formatColorIniDiagnostic, parseColorIni } from "@/utils/colorIni";
import { pc } from "@/utils/common";
import { createLogger } from "@/utils/logger";
import {
  applySpicetifyChanges,
  copyEntriesToSpicetifyDir,
  resolveDestinationDir,
  resolveSpicetifyIdentifier,
  setupSpicetifyApply,
} from "@/utils/spicetify/apply";
import { getMissingColorSchemeWarning } from "@/vite/plugins/colorIniScheme";
import { isSpicetifySideEffectsDisabled } from "@/vite/sideEffectGuard";

const EXACT_VITE_CSS_MARKER_RE = /^\/\*\$vite\$:\d+\*\/$/;

function readQuotedCssLiteral(css: string, start: number): number {
  const quote = css[start]!;
  let i = start + 1;
  while (i < css.length) {
    const ch = css[i]!;
    if (ch === "\\" && i + 1 < css.length) {
      i += 2;
      continue;
    }
    i += 1;
    if (ch === quote) break;
  }
  return i;
}

/**
 * Strips Vite's internal `/*$vite$:<n>*\/` CSS marker comments without mutating
 * quoted CSS string literals or unrelated whitespace in unminified stylesheets.
 */
export function stripViteCssMarkers(css: string): string {
  let out = "";
  let i = 0;

  while (i < css.length) {
    const ch = css[i]!;
    if (ch === '"' || ch === "'") {
      const end = readQuotedCssLiteral(css, i);
      out += css.slice(i, end);
      i = end;
      continue;
    }

    if (ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      if (end === -1) {
        out += css.slice(i);
        break;
      }
      const comment = css.slice(i, end + 2);
      if (EXACT_VITE_CSS_MARKER_RE.test(comment)) {
        const nextChar = css[end + 2];
        if (out.endsWith("\n") && (nextChar === "\n" || nextChar === undefined)) {
          out = out.slice(0, -1);
        }
      } else {
        out += comment;
      }
      i = end + 2;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

type SpicetifyOutputOptions = {
  getConfig: () => ResolvedSpicetifyConfig;
  emitManifest?: boolean;
};

function copyBundleFiles(
  bundle: Rolldown.OutputBundle,
  destDir: string,
  logger: ReturnType<typeof createLogger>,
): Promise<boolean> {
  const entries = Object.entries(bundle).map(([fileName, output]) => ({
    fileName,
    source: output.type === "chunk" ? output.code : output.source,
  }));
  return copyEntriesToSpicetifyDir(entries, destDir, logger);
}

function readIconFile(iconPath: string, label: string): string {
  try {
    return readFileSync(iconPath, "utf-8");
  } catch (err) {
    throw new Error(
      `Failed to read ${label} icon at "${iconPath}": ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
}

function createManifestSource(
  config: Extract<ResolvedSpicetifyConfig, { type: "custom-app" }>,
  root: string,
) {
  const extensionOutputs = resolveCustomAppExtensionOutputs(config);
  const subfileOutputs = resolveCustomAppSubfileOutputs(
    config,
    root,
    extensionOutputs.map((output) => output.fileName),
  );
  const icon = readIconFile(config.icon.default, "default");
  const activeIcon = config.icon.active ? readIconFile(config.icon.active, "active") : icon;
  return JSON.stringify(
    {
      name: config.name,
      subfiles: subfileOutputs.map((output) => output.fileName),
      subfiles_extension: extensionOutputs.map((output) => output.fileName),
      icon,
      "active-icon": activeIcon,
    },
    null,
    2,
  );
}

function getOutputWatchFiles(config: ResolvedSpicetifyConfig): string[] {
  if (config.type === "theme") {
    return config.schemes ? [config.schemes] : [];
  }
  if (config.type === "custom-app") {
    return [
      ...getCustomAppExtensionEntries(config.entry),
      ...getCustomAppSubfileEntries(config.entry),
      config.icon.default,
      config.icon.active,
    ].filter((file): file is string => Boolean(file));
  }
  return [];
}

function stripBundleCssMarkers(bundle: Rolldown.OutputBundle): void {
  for (const item of Object.values(bundle)) {
    if (item.type !== "asset" || !item.fileName.endsWith(".css")) continue;
    const source =
      typeof item.source === "string" ? item.source : Buffer.from(item.source).toString("utf8");
    const cleaned = stripViteCssMarkers(source);
    if (cleaned !== source) {
      item.source = cleaned;
    }
  }
}

function emitThemeSchemesAsset(
  ctx: {
    error: (message: string) => never;
    emitFile: (file: { type: "asset"; fileName: string; source: string }) => void;
  },
  config: Extract<ResolvedSpicetifyConfig, { type: "theme" }>,
  logger: ReturnType<typeof createLogger>,
): void {
  if (!config.schemes) return;
  let rawSchemes: string;
  try {
    rawSchemes = readFileSync(config.schemes, "utf-8");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    ctx.error(`Failed to read color.ini at "${config.schemes}": ${message}`);
  }
  const parsed = parseColorIni(rawSchemes, config.schemes);
  for (const warn of parsed.warnings) {
    logger.warn(formatColorIniDiagnostic(warn));
  }
  if (!parsed.ok) {
    ctx.error(
      `Invalid color.ini:\n${parsed.errors.map((e) => `  - ${formatColorIniDiagnostic(e)}`).join("\n")}`,
    );
  }
  const missingSchemeWarning = getMissingColorSchemeWarning(
    config.colorScheme,
    parsed,
    config.schemes,
  );
  if (missingSchemeWarning) {
    logger.warn(missingSchemeWarning);
  }

  ctx.emitFile({
    type: "asset",
    fileName: "color.ini",
    source: rawSchemes,
  });
}

export function spicetifyOutputPlugin({
  getConfig,
  emitManifest = false,
}: SpicetifyOutputOptions): Plugin {
  const logger = createLogger("vite:spicetify");
  let viteRoot = process.cwd();
  let hasConfigured = false;
  let hasAppliedOnce = false;
  let spDestDir: string | undefined;
  let spicetifyMissing = false;
  let unregisterSignalCleanup: (() => void) | undefined;

  const resolveBehavior = () => {
    const config = getConfig();
    const { copy, apply } = config;
    const { identifier } = resolveSpicetifyIdentifier(config);

    return { config, copy, apply, identifier };
  };

  const handleMissingSpicetify = (err: unknown): boolean => {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") return false;
    spicetifyMissing = true;
    hasConfigured = true;
    logger.warn("Spicetify CLI not found, skipping copy/apply.");
    return true;
  };

  const ensureCopyDestDir = (
    config: ResolvedSpicetifyConfig,
    identifier: string,
  ): string | undefined => {
    if (spDestDir) return spDestDir;
    try {
      spDestDir = resolveDestinationDir(config.type, identifier, config.verbose);
      return spDestDir;
    } catch (err) {
      if (handleMissingSpicetify(err)) return undefined;
      throw err;
    }
  };

  const ensureApplyConfigured = async (
    config: ResolvedSpicetifyConfig,
    identifier: string,
    watchMode: boolean,
  ): Promise<boolean> => {
    if (hasConfigured) return true;
    try {
      await setupSpicetifyApply(config, identifier, logger, {
        registerSignalCleanup: watchMode,
        onSignalCleanup: (unregister) => {
          unregisterSignalCleanup?.();
          unregisterSignalCleanup = unregister;
        },
      });
      hasConfigured = true;
      return true;
    } catch (err) {
      if (handleMissingSpicetify(err)) return false;
      throw err;
    }
  };

  const isWriteDisabled = (copy: boolean, apply: boolean): boolean =>
    env.skipSpicetify || isSpicetifySideEffectsDisabled() || spicetifyMissing || (!copy && !apply);

  const copyBundleIfEnabled = async (
    bundle: Rolldown.OutputBundle,
    config: ResolvedSpicetifyConfig,
    identifier: string,
    copy: boolean,
  ): Promise<boolean> => {
    if (!copy) return true;
    const destDir = ensureCopyDestDir(config, identifier);
    return Boolean(destDir && (await copyBundleFiles(bundle, destDir, logger)));
  };

  const applyBundleIfNeeded = async (
    config: ResolvedSpicetifyConfig,
    identifier: string,
    watchMode: boolean,
  ): Promise<void> => {
    if (!(await ensureApplyConfigured(config, identifier, watchMode))) return;
    if (watchMode && hasAppliedOnce) return;
    if (applySpicetifyChanges(logger, config.verbose)) {
      hasAppliedOnce = true;
    }
  };

  return {
    name: "spicetify:output",
    apply: "build",
    enforce: "post",

    configResolved(resolved) {
      viteRoot = resolved.root;
    },

    buildStart() {
      const { config } = resolveBehavior();
      for (const watchFile of getOutputWatchFiles(config)) {
        this.addWatchFile(watchFile);
      }
      if (env.skipSpicetify && !hasConfigured) {
        logger.info(pc.yellow("Skipping Spicetify operations..."));
        hasConfigured = true;
      }
    },

    generateBundle(_, bundle) {
      stripBundleCssMarkers(bundle);

      const config = getConfig();
      if (config.type === "theme") {
        emitThemeSchemesAsset(this, config, logger);
      }

      if (!emitManifest || config.type !== "custom-app") return;

      this.emitFile({
        type: "asset",
        fileName: "manifest.json",
        source: createManifestSource(config, viteRoot),
      });
    },

    async writeBundle(_, bundle) {
      const { config, copy, apply, identifier } = resolveBehavior();
      if (isWriteDisabled(copy, apply)) return;
      if (!(await copyBundleIfEnabled(bundle, config, identifier, copy))) return;
      if (apply) {
        await applyBundleIfNeeded(config, identifier, this.meta.watchMode);
      }
    },

    closeWatcher() {
      unregisterSignalCleanup?.();
      unregisterSignalCleanup = undefined;
    },
  };
}
