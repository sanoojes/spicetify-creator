import { readFileSync } from "node:fs";

import type { Plugin, Rolldown } from "vite";

import { getOutputFormatInfo } from "@/config";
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
    );
  }
}

function createManifestSource(config: Extract<ResolvedSpicetifyConfig, { type: "custom-app" }>) {
  const { ext } = getOutputFormatInfo(config.format);
  const icon = readIconFile(config.icon.default, "default");
  const activeIcon = config.icon.active ? readIconFile(config.icon.active, "active") : icon;
  return JSON.stringify(
    {
      name: config.name,
      subfiles: [],
      subfiles_extension: config.entry.extension ? [`extension.${ext}`] : [],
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
    return [config.entry.extension, config.icon.default, config.icon.active].filter(
      (file): file is string => Boolean(file),
    );
  }
  return [];
}

export function spicetifyOutputPlugin({
  getConfig,
  emitManifest = false,
}: SpicetifyOutputOptions): Plugin {
  const logger = createLogger("vite:spicetify");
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

  return {
    name: "spicetify:output",
    apply: "build",
    enforce: "post",

    async buildStart() {
      const { config, copy, apply, identifier } = resolveBehavior();
      for (const watchFile of getOutputWatchFiles(config)) {
        this.addWatchFile(watchFile);
      }

      if (hasConfigured) return;

      if (env.skipSpicetify) {
        logger.info(pc.yellow("Skipping Spicetify operations..."));
        hasConfigured = true;
        return;
      }

      if (!copy && !apply) {
        hasConfigured = true;
        return;
      }

      try {
        if (copy) spDestDir = resolveDestinationDir(config.type, identifier);
        if (apply) {
          await setupSpicetifyApply(config, identifier, logger, {
            registerSignalCleanup: this.meta.watchMode,
            onSignalCleanup: (unregister) => {
              unregisterSignalCleanup?.();
              unregisterSignalCleanup = unregister;
            },
          });
        }
        hasConfigured = true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
          spicetifyMissing = true;
          hasConfigured = true;
          logger.warn("Spicetify CLI not found, skipping copy/apply.");
          return;
        }
        throw err;
      }
    },

    generateBundle() {
      const config = getConfig();
      if (config.type === "theme" && config.schemes) {
        let rawSchemes: string;
        try {
          rawSchemes = readFileSync(config.schemes, "utf-8");
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.error(`Failed to read color.ini at "${config.schemes}": ${message}`);
        }
        const parsed = parseColorIni(rawSchemes, config.schemes);
        for (const warn of parsed.warnings) {
          logger.warn(formatColorIniDiagnostic(warn));
        }
        if (!parsed.ok) {
          this.error(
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

        this.emitFile({
          type: "asset",
          fileName: "color.ini",
          source: rawSchemes,
        });
      }

      if (!emitManifest || config.type !== "custom-app") return;

      this.emitFile({
        type: "asset",
        fileName: "manifest.json",
        source: createManifestSource(config),
      });
    },

    async writeBundle(_, bundle) {
      const { copy, apply } = resolveBehavior();
      if (env.skipSpicetify || spicetifyMissing || (!copy && !apply)) return;

      if (copy && spDestDir && !(await copyBundleFiles(bundle, spDestDir, logger))) {
        return;
      }

      if (!apply) return;
      if (this.meta.watchMode && hasAppliedOnce) return;
      if (applySpicetifyChanges(logger, getConfig().verbose)) {
        hasAppliedOnce = true;
      }
    },

    closeWatcher() {
      unregisterSignalCleanup?.();
      unregisterSignalCleanup = undefined;
    },
  };
}
