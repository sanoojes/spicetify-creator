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

export const VIRTUAL_COLOR_INI_ID = "virtual:spicemod-color-ini";
const RESOLVED_VIRTUAL_COLOR_INI_ID = `\0${VIRTUAL_COLOR_INI_ID}`;

const RESOLVE_COLOR_INI_RE = /^virtual:spicemod-color-ini$/;
const LOAD_COLOR_INI_RE = /^\0virtual:spicemod-color-ini$/;
const SCHEME_INI_REL_RE = /^(?:src\/)?(?:(?:theme|styles)\/)?(?:color|schemes)\.ini$/i;

type ColorIniClientPayload = {
  ok: boolean;
  exists: boolean;
  filePath: string | null;
  themeSlug: string;
  configuredScheme: string | null;
  serverSelectedScheme: string | null;
  schemes: Record<string, Record<string, string>>;
  cssByScheme: Record<string, string>;
  errors: Array<{ line: number; column: number; message: string; formatted: string }>;
  warnings: Array<{ line: number; column: number; message: string; formatted: string }>;
};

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
  const themeSlug = urlSlugify(options.themeName);

  if (options.source === null) {
    return {
      payload: {
        ok: true,
        exists: false,
        filePath: displayFilePath,
        themeSlug,
        configuredScheme: options.configuredScheme ?? null,
        serverSelectedScheme: options.serverSelectedScheme ?? null,
        schemes: {},
        cssByScheme: {},
        errors: [],
        warnings: [],
      },
    };
  }

  const parseResult = parseColorIni(options.source, options.filePath ?? undefined);
  const cssByScheme: Record<string, string> = {};
  for (const [schemeName, entries] of Object.entries(parseResult.schemes)) {
    cssByScheme[schemeName] = renderSchemeCss(entries);
  }

  const errors = parseResult.errors.map((diag) => ({
    line: diag.line,
    column: diag.column,
    message: diag.message,
    formatted: formatColorIniDiagnostic(diag, options.root),
  }));

  const warnings = parseResult.warnings.map((diag) => ({
    line: diag.line,
    column: diag.column,
    message: diag.message,
    formatted: formatColorIniDiagnostic(diag, options.root),
  }));

  if (
    options.configuredScheme &&
    parseResult.ok &&
    Object.keys(parseResult.schemes).length > 0 &&
    !parseResult.schemes[options.configuredScheme]
  ) {
    const available = Object.keys(parseResult.schemes).join(", ");
    const msg = `Configured colorScheme "${options.configuredScheme}" not found in ${displayFilePath ?? "color.ini"} (available: ${available}).`;
    warnings.push({
      line: 1,
      column: 1,
      message: msg,
      formatted: `${displayFilePath ?? "color.ini"}:1:1 - ${msg}`,
    });
  }

  return {
    parseResult,
    payload: {
      ok: parseResult.ok,
      exists: true,
      filePath: displayFilePath,
      themeSlug,
      configuredScheme: options.configuredScheme ?? null,
      serverSelectedScheme: options.serverSelectedScheme ?? null,
      schemes: parseResult.schemes,
      cssByScheme,
      errors,
      warnings,
    },
  };
}

/**
 * Generates the dev-only virtual module that injects parsed `color.ini` CSS variables,
 * exposes a Spicetify Profile Menu scheme switcher, and renders non-destructive INI errors.
 */
function renderVirtualColorIniModule(payload: ColorIniClientPayload): string {
  const payloadLiteral = JSON.stringify(payload);

  return `export const colorIniState = ${payloadLiteral};

const STYLE_ELEMENT_ID = "spicemod-color-scheme-hmr";
const ERROR_ELEMENT_ID = "spicemod-color-ini-error";
const STORAGE_KEY = "sc:dev:color-scheme:" + colorIniState.themeSlug;
const CONFIG_STORAGE_KEY = "sc:dev:configured-scheme:" + colorIniState.themeSlug;

const hot = import.meta.hot;
const hotData = hot?.data ?? {};

const getStorage = () => {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
};

const readStorage = (key) => {
  try {
    return getStorage()?.getItem(key) || undefined;
  } catch {
    return undefined;
  }
};

const writeStorage = (key, value) => {
  try {
    if (value) {
      getStorage()?.setItem(key, value);
    }
  } catch {}
};

const clearMenu = () => {
  if (hotData.menuTimer) {
    clearTimeout(hotData.menuTimer);
    hotData.menuTimer = undefined;
  }
  try {
    hotData.menuSubmenu?.deregister?.();
  } catch {}
  hotData.menuSubmenu = undefined;
};

const clearErrorBanner = () => {
  if (hotData.errorEl) {
    try {
      hotData.errorEl.remove();
    } catch {}
    hotData.errorEl = undefined;
  }
};

const ensureStyleElement = () => {
  const target = document.body || document.head || document.documentElement;
  let el = hotData.styleEl || document.getElementById(STYLE_ELEMENT_ID);
  if (!el) {
    el = document.createElement("style");
    el.id = STYLE_ELEMENT_ID;
  }
  if (target && el.parentElement !== target) {
    target.appendChild(el);
  }
  hotData.styleEl = el;
  return el;
};

const removeStyleElement = () => {
  if (hotData.styleEl) {
    try {
      hotData.styleEl.remove();
    } catch {}
    hotData.styleEl = undefined;
  }
};

const showErrorBanner = (state) => {
  const target = document.body || document.documentElement;
  if (!target) return;

  let host = hotData.errorEl || document.getElementById(ERROR_ELEMENT_ID);
  if (!host) {
    host = document.createElement("div");
    host.id = ERROR_ELEMENT_ID;
    host.style.cssText =
      "position:fixed;right:16px;bottom:16px;z-index:999999;max-width:520px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;";
    target.appendChild(host);
  }
  hotData.errorEl = host;

  const root =
    host.shadowRoot || (typeof host.attachShadow === "function" ? host.attachShadow({ mode: "open" }) : host);

  const lines = state.errors
    .map((err) => "<li>" + escapeHtml(err.formatted || err.message) + "</li>")
    .join("");

  root.innerHTML =
    '<div style="background:#1b1114;color:#ffd6dc;border:1px solid #e2495a;border-radius:10px;padding:12px 14px;box-shadow:0 10px 30px rgba(0,0,0,0.45);font-size:12px;line-height:1.45;">' +
    '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:6px;">' +
    '<strong style="color:#ff7b89;">[SC] color.ini syntax error' +
    (state.filePath ? " (" + escapeHtml(state.filePath) + ")" : "") +
    "</strong>" +
    '<button type="button" data-sc-dismiss="1" style="background:transparent;color:#ffd6dc;border:1px solid rgba(255,214,220,0.35);border-radius:4px;padding:2px 8px;cursor:pointer;font-size:11px;">Dismiss</button>' +
    "</div>" +
    '<ul style="margin:0;padding-left:16px;max-height:180px;overflow:auto;">' +
    lines +
    "</ul>" +
    "</div>";

  const btn = root.querySelector?.('[data-sc-dismiss="1"]');
  btn?.addEventListener("click", clearErrorBanner, { once: true });
};

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const pickActiveScheme = (state) => {
  const names = Object.keys(state.schemes);
  if (names.length === 0) return undefined;

  const prevConfigured = hotData.lastConfiguredScheme ?? readStorage(CONFIG_STORAGE_KEY);
  const configuredChanged =
    Boolean(state.configuredScheme) &&
    state.configuredScheme !== prevConfigured &&
    Boolean(state.schemes[state.configuredScheme]);

  if (state.configuredScheme) {
    hotData.lastConfiguredScheme = state.configuredScheme;
    writeStorage(CONFIG_STORAGE_KEY, state.configuredScheme);
  }

  if (configuredChanged) {
    return state.configuredScheme;
  }

  if (hotData.activeScheme && state.schemes[hotData.activeScheme]) {
    return hotData.activeScheme;
  }

  const stored = readStorage(STORAGE_KEY);
  if (stored && state.schemes[stored]) {
    return stored;
  }

  if (state.serverSelectedScheme && state.schemes[state.serverSelectedScheme]) {
    return state.serverSelectedScheme;
  }

  if (state.configuredScheme && state.schemes[state.configuredScheme]) {
    return state.configuredScheme;
  }

  const currentSpicetifyScheme = window.Spicetify?.Config?.color_scheme;
  if (currentSpicetifyScheme && state.schemes[currentSpicetifyScheme]) {
    return currentSpicetifyScheme;
  }

  return names[0];
};

const syncMenu = (state, onSelect, attempt = 0) => {
  clearMenu();
  const names = Object.keys(state.schemes);
  if (names.length === 0) return;

  const Menu = window.Spicetify?.Menu;
  if (!Menu?.SubMenu || !Menu?.Item) {
    if (attempt < 40) {
      hotData.menuTimer = setTimeout(() => syncMenu(state, onSelect, attempt + 1), 250);
    }
    return;
  }

  const items = names.map((schemeName) => {
    const item = new Menu.Item(
      schemeName,
      schemeName === hotData.activeScheme,
      () => onSelect(schemeName, { notify: true, persist: true, userSelected: true }),
    );
    return item;
  });

  const submenu = new Menu.SubMenu("Color Scheme (Dev)", items);
  submenu.register();
  hotData.menuSubmenu = submenu;
};

const applyScheme = (state, schemeName, opts = {}) => {
  const css = state.cssByScheme[schemeName];
  if (css === undefined) return false;

  const styleEl = ensureStyleElement();
  styleEl.textContent = css;

  hotData.activeScheme = schemeName;
  if (opts.userSelected) {
    hotData.userSelectedScheme = schemeName;
  }

  if (window.Spicetify?.Config) {
    window.Spicetify.Config.color_scheme = schemeName;
  }

  if (opts.persist) {
    writeStorage(STORAGE_KEY, schemeName);
  }

  hot?.send("spicemod:color-scheme-select", { scheme: schemeName });
  syncMenu(state, (nextName, nextOpts) => applyScheme(state, nextName, nextOpts));

  if (opts.notify) {
    window.Spicetify?.showNotification?.("[SC] Applied color scheme: " + schemeName);
  }

  return true;
};

const applyState = (state, isHmrUpdate) => {
  hotData.latestState = state;

  for (const warn of state.warnings) {
    console.warn("[SC] color.ini:", warn.formatted || warn.message);
  }

  if (!state.exists) {
    clearErrorBanner();
    clearMenu();
    removeStyleElement();
    hotData.lastErrorSig = undefined;
    return;
  }

  if (!state.ok) {
    for (const err of state.errors) {
      console.error("[SC] color.ini error:", err.formatted || err.message);
    }
    showErrorBanner(state);
    const sig = state.errors.map((e) => e.formatted).join("|");
    if (sig !== hotData.lastErrorSig) {
      hotData.lastErrorSig = sig;
      const first = state.errors[0];
      window.Spicetify?.showNotification?.(
        "[SC] color.ini error (line " + first.line + "): " + first.message,
        true,
      );
    }
    if (Object.keys(state.schemes).length > 0) {
      syncMenu(state, (nextName, nextOpts) => applyScheme(state, nextName, nextOpts));
    }
    return;
  }

  const hadPreviousError = Boolean(hotData.lastErrorSig);
  hotData.lastErrorSig = undefined;
  clearErrorBanner();

  const chosen = pickActiveScheme(state);
  if (!chosen) {
    removeStyleElement();
    clearMenu();
    return;
  }

  applyScheme(state, chosen, { notify: false, persist: false });

  window.__SC_SET_COLOR_SCHEME__ = (name) => {
    const latest = hotData.latestState;
    if (!latest || !latest.schemes[name]) {
      console.warn(
        "[SC] Unknown color scheme:",
        name,
        "Available:",
        latest ? Object.keys(latest.schemes) : [],
      );
      return false;
    }
    return applyScheme(latest, name, { notify: true, persist: true, userSelected: true });
  };

  if (isHmrUpdate) {
    console.info("[SC] Hot-updated color.ini (" + chosen + ")");
    if (hadPreviousError) {
      window.Spicetify?.showNotification?.("[SC] color.ini fixed (" + chosen + ")");
    }
  }
};

applyState(colorIniState, Boolean(hotData.initialized));
hotData.initialized = true;

if (hot) {
  hot.accept((nextMod) => {
    if (!nextMod?.colorIniState) return;
    applyState(nextMod.colorIniState, true);
  });

  hot.prune(() => {
    clearErrorBanner();
    clearMenu();
    removeStyleElement();
    if ("__SC_SET_COLOR_SCHEME__" in window) {
      delete window.__SC_SET_COLOR_SCHEME__;
    }
  });
}
`;
}

function isMatchingColorIniPath(
  filePath: string,
  root: string,
  cfg: ResolvedSpicetifyConfig,
): boolean {
  const cleanFile = normalizePath(filePath);
  if (cfg.type !== "theme") return false;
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
  const pendingContents = new Map<string, string>();
  let serverSelectedScheme: string | undefined;

  const resolveSchemesPath = (cfg: ResolvedSpicetifyConfig, root: string): string | null => {
    if (cfg.type !== "theme") return null;
    if (cfg.schemes && existsSync(cfg.schemes)) return cfg.schemes;
    return findFirstGlobMatch(THEME_SCHEMES_GLOBS, root) ?? null;
  };

  const triggerVirtualReload = async (server: ViteDevServer) => {
    const clientEnv = server.environments.client;
    const mod = clientEnv.moduleGraph.getModuleById(RESOLVED_VIRTUAL_COLOR_INI_ID);
    if (!mod) return;
    clientEnv.moduleGraph.invalidateModule(mod);
    await clientEnv.reloadModule(mod);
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
      devServer = server;

      server.environments.client.hot.on("spicemod:color-scheme-select", (data) => {
        if (
          data &&
          typeof data === "object" &&
          "scheme" in data &&
          typeof data.scheme === "string"
        ) {
          serverSelectedScheme = data.scheme;
        }
      });

      const handleAddOrUnlink = (event: "add" | "unlink") => (changedPath: string) => {
        const cfg = getConfig();
        const root = getRoot();
        if (!isMatchingColorIniPath(changedPath, root, cfg)) return;

        const normalized = normalizePath(changedPath);
        if (event === "unlink") {
          pendingContents.delete(normalized);
          if (cfg.type === "theme" && cfg.schemes && normalizePath(cfg.schemes) === normalized) {
            cfg.schemes = undefined;
          }
        }
        if (cfg.type === "theme" && event === "add" && !cfg.schemes) {
          cfg.schemes = resolve(changedPath);
        }
        void triggerVirtualReload(server);
      };

      server.watcher.on("add", handleAddOrUnlink("add"));
      server.watcher.on("unlink", handleAddOrUnlink("unlink"));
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
          if (buffered !== undefined) {
            source = buffered;
          } else if (existsSync(schemesPath)) {
            source = readFileSync(schemesPath, "utf8");
          }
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

      if (!isMatchingColorIniPath(file, root, cfg)) return;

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
