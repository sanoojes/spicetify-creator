import { existsSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";

import { normalizePath, type Plugin, type ResolvedConfig, type ViteDevServer } from "vite";

import { findFirstGlobMatch, getEnName } from "@/config";
import { THEME_SCHEMES_GLOBS } from "@/config/globs";
import type { ResolvedSpicetifyConfig } from "@/config/schema";
import {
  formatColorIniDiagnostic,
  parseColorIni,
  renderSchemeCss,
  type ColorIniParseResult,
} from "@/utils/colorIni";
import { urlSlugify } from "@/utils/common";
import {
  renderVirtualColorIniModule,
  type ColorIniClientPayload,
} from "@/vite/plugins/colorIniClient";
import { getMissingColorSchemeWarning } from "@/vite/plugins/colorIniScheme";

export const VIRTUAL_COLOR_INI_ID = "virtual:spicemod-color-ini";
const RESOLVED_VIRTUAL_COLOR_INI_ID = `\0${VIRTUAL_COLOR_INI_ID}`;

const RESOLVE_COLOR_INI_RE = /^virtual:spicemod-color-ini$/;
const LOAD_COLOR_INI_RE = /^\0virtual:spicemod-color-ini$/;
const SCHEME_INI_REL_RE = /^(?:src\/)?(?:(?:theme|styles)\/)?(?:color|schemes)\.ini$/i;

function buildColorIniClientPayload(options: {
  source: string | null;
  filePath: string | null;
  root: string;
  themeName: string;
  configuredScheme?: string;
  serverSelectedScheme?: string;
}): { payload: ColorIniClientPayload; parseResult?: ColorIniParseResult } {
  const displayFilePath = options.filePath
    ? normalizePath(relative(options.root, options.filePath)) || options.filePath
    : null;
  const basePayload = {
    filePath: displayFilePath,
    themeSlug: urlSlugify(options.themeName),
    configuredScheme: options.configuredScheme ?? null,
    serverSelectedScheme: options.serverSelectedScheme ?? null,
  };

  if (options.source === null) {
    return {
      payload: {
        ...basePayload,
        ok: true,
        exists: false,
        schemes: {},
        cssByScheme: {},
        errors: [],
        warnings: [],
      },
    };
  }

  const parseResult = parseColorIni(options.source, options.filePath ?? undefined);
  const cssByScheme: Record<string, string> = Object.create(null);
  for (const [schemeName, entries] of Object.entries(parseResult.schemes)) {
    cssByScheme[schemeName] = renderSchemeCss(entries);
  }

  const mapDiag = (diag: ColorIniParseResult["errors"][number]) => ({
    line: diag.line,
    column: diag.column,
    message: diag.message,
    formatted: formatColorIniDiagnostic(diag, options.root),
  });

  const errors = parseResult.errors.map(mapDiag);
  const warnings = parseResult.warnings.map(mapDiag);

  const file = displayFilePath ?? "color.ini";
  const missingWarning = getMissingColorSchemeWarning(options.configuredScheme, parseResult, file);
  if (missingWarning) {
    warnings.push({
      line: 1,
      column: 1,
      message: missingWarning,
      formatted: `${file}:1:1 - ${missingWarning}`,
    });
  }

  return {
    parseResult,
    payload: {
      ...basePayload,
      ok: parseResult.ok,
      exists: true,
      schemes: parseResult.schemes,
      cssByScheme,
      errors,
      warnings,
    },
  };
}

function isMatchingColorIniPath(
  filePath: string,
  root: string,
  cfg: ResolvedSpicetifyConfig,
  watchedSchemesPath?: string | null,
): boolean {
  const cleanFile = normalizePath(filePath);
  if (cfg.type !== "theme") return false;
  if (watchedSchemesPath && normalizePath(watchedSchemesPath) === cleanFile) {
    return true;
  }
  if (cfg.schemes && normalizePath(cfg.schemes) === cleanFile) {
    return true;
  }
  const rel = normalizePath(relative(root, cleanFile));
  return SCHEME_INI_REL_RE.test(rel);
}

/**
 * Vite dev-only plugin that resolves `virtual:spicemod-color-ini` and hot-reloads
 * Spicetify theme `color.ini` files without requiring `spicetify apply`.
 */
export function colorIniHmrPlugin(
  getConfig: () => ResolvedSpicetifyConfig,
  getRoot: () => string,
): Plugin {
  let resolvedConfig: ResolvedConfig | undefined;
  let devServer: ViteDevServer | undefined;
  let detachWatcher: (() => void) | undefined;
  let watchedSchemesPath: string | null | undefined;
  const pendingContents = new Map<string, string>();
  let serverSelectedScheme: string | undefined;

  const resolveSchemesPath = (cfg: ResolvedSpicetifyConfig, root: string): string | null => {
    if (cfg.type !== "theme") return null;
    if (typeof watchedSchemesPath === "string" && existsSync(watchedSchemesPath)) {
      return watchedSchemesPath;
    }
    if (watchedSchemesPath !== null && cfg.schemes && existsSync(cfg.schemes)) {
      return cfg.schemes;
    }
    return findFirstGlobMatch(THEME_SCHEMES_GLOBS, root) ?? null;
  };

  const triggerVirtualReload = async (server: ViteDevServer) => {
    const clientEnv = server.environments.client;
    const mod = clientEnv.moduleGraph.getModuleById(RESOLVED_VIRTUAL_COLOR_INI_ID);
    if (!mod) return;
    clientEnv.moduleGraph.invalidateModule(mod);
    await clientEnv.reloadModule(mod);
  };

  const cleanupWatcher = () => {
    detachWatcher?.();
    detachWatcher = undefined;
  };

  return {
    name: "spicetify:color-ini-hmr",
    apply: "serve",
    applyToEnvironment(environment) {
      return environment.name === "client";
    },

    configResolved(resolved) {
      resolvedConfig = resolved;
    },

    configureServer(server) {
      cleanupWatcher();
      devServer = server;
      watchedSchemesPath = undefined;

      const clientHot = server.environments.client.hot;
      const onSchemeSelect = (data: unknown) => {
        if (
          data &&
          typeof data === "object" &&
          "scheme" in data &&
          typeof data.scheme === "string"
        ) {
          serverSelectedScheme = data.scheme;
        }
      };
      clientHot.on("spicemod:color-scheme-select", onSchemeSelect);

      const handleAddOrUnlink = (event: "add" | "unlink") => (changedPath: string) => {
        const cfg = getConfig();
        const root = getRoot();
        if (!isMatchingColorIniPath(changedPath, root, cfg, watchedSchemesPath)) return;

        const normalized = normalizePath(changedPath);
        if (event === "unlink") {
          pendingContents.delete(normalized);
          const matchesConfigured =
            cfg.type === "theme" && cfg.schemes && normalizePath(cfg.schemes) === normalized;
          const matchesWatched =
            typeof watchedSchemesPath === "string" &&
            normalizePath(watchedSchemesPath) === normalized;
          if (matchesConfigured || matchesWatched) {
            watchedSchemesPath = null;
          }
        } else if (cfg.type === "theme" && (!cfg.schemes || watchedSchemesPath === null)) {
          watchedSchemesPath = resolve(changedPath);
        }

        void triggerVirtualReload(server).catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          server.config.logger.error(`[spicetify:color-ini] Failed to reload module: ${message}`, {
            timestamp: true,
          });
        });
      };

      const onAdd = handleAddOrUnlink("add");
      const onUnlink = handleAddOrUnlink("unlink");
      server.watcher.on("add", onAdd);
      server.watcher.on("unlink", onUnlink);
      detachWatcher = () => {
        server.watcher.off("add", onAdd);
        server.watcher.off("unlink", onUnlink);
        const maybeOff = (
          clientHot as { off?: (event: string, listener: (data: unknown) => void) => void }
        ).off;
        maybeOff?.call(clientHot, "spicemod:color-scheme-select", onSchemeSelect);
      };
      server.httpServer?.once("close", cleanupWatcher);
    },

    closeServer() {
      cleanupWatcher();
    },

    resolveId: {
      filter: { id: RESOLVE_COLOR_INI_RE },
      handler(id) {
        if (id === VIRTUAL_COLOR_INI_ID && getConfig().type === "theme") {
          return RESOLVED_VIRTUAL_COLOR_INI_ID;
        }
        return null;
      },
    },

    load: {
      filter: { id: LOAD_COLOR_INI_RE },
      handler(id) {
        if (id !== RESOLVED_VIRTUAL_COLOR_INI_ID) return null;
        const cfg = getConfig();
        if (cfg.type !== "theme") return null;

        const root = resolvedConfig?.root ?? getRoot();
        const schemesPath = resolveSchemesPath(cfg, root);
        let source: string | null = null;

        if (schemesPath) {
          this.addWatchFile(schemesPath);
          const normalized = normalizePath(schemesPath);
          const buffered = pendingContents.get(normalized);
          pendingContents.delete(normalized);
          source = buffered ?? (existsSync(schemesPath) ? readFileSync(schemesPath, "utf8") : null);
        }

        const { payload } = buildColorIniClientPayload({
          source,
          filePath: schemesPath,
          root,
          themeName: getEnName(cfg.name),
          configuredScheme: cfg.colorScheme,
          serverSelectedScheme,
        });

        const logger = devServer?.config.logger ?? resolvedConfig?.logger;
        for (const warn of payload.warnings) {
          logger?.warn(`[spicetify:color-ini] ${warn.formatted}`, { timestamp: true });
        }
        for (const err of payload.errors) {
          logger?.error(`[spicetify:color-ini] ${err.formatted}`, { timestamp: true });
        }

        return renderVirtualColorIniModule(payload);
      },
    },

    async hotUpdate({ file, read, timestamp }) {
      if (this.environment.name !== "client") return;
      const cfg = getConfig();
      const root = resolvedConfig?.root ?? getRoot();

      if (!isMatchingColorIniPath(file, root, cfg, watchedSchemesPath)) return;

      const normalized = normalizePath(file);
      try {
        const content = await read();
        pendingContents.set(normalized, content);
      } catch {
        pendingContents.delete(normalized);
      }

      const mod = this.environment.moduleGraph.getModuleById(RESOLVED_VIRTUAL_COLOR_INI_ID);
      if (!mod) return;

      const invalidated = new Set<typeof mod>();
      this.environment.moduleGraph.invalidateModule(mod, invalidated, timestamp, true);
      return [mod];
    },
  };
}
