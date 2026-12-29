export type ColorIniClientPayload = {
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

/**
 * Generates the dev-only virtual module that injects parsed `color.ini` CSS variables,
 * exposes a Spicetify Profile Menu scheme switcher, and renders non-destructive INI errors.
 */
export function renderVirtualColorIniModule(payload: ColorIniClientPayload): string {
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

const hasScheme = (state, name) => Boolean(name && Object.hasOwn(state.schemes, name));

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
  while (root.firstChild) {
    root.removeChild(root.firstChild);
  }

  const card = document.createElement("div");
  card.style.cssText =
    "background:#1b1114;color:#ffd6dc;border:1px solid #e2495a;border-radius:10px;padding:12px 14px;box-shadow:0 10px 30px rgba(0,0,0,0.45);font-size:12px;line-height:1.45;";

  const header = document.createElement("div");
  header.style.cssText =
    "display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:6px;";

  const title = document.createElement("strong");
  title.style.color = "#ff7b89";
  title.textContent =
    "[SC] color.ini syntax error" + (state.filePath ? " (" + state.filePath + ")" : "");

  const dismissBtn = document.createElement("button");
  dismissBtn.type = "button";
  dismissBtn.setAttribute("data-sc-dismiss", "1");
  dismissBtn.style.cssText =
    "background:transparent;color:#ffd6dc;border:1px solid rgba(255,214,220,0.35);border-radius:4px;padding:2px 8px;cursor:pointer;font-size:11px;";
  dismissBtn.textContent = "Dismiss";
  dismissBtn.addEventListener("click", clearErrorBanner, { once: true });

  header.appendChild(title);
  header.appendChild(dismissBtn);

  const list = document.createElement("ul");
  list.style.cssText = "margin:0;padding-left:16px;max-height:180px;overflow:auto;";
  for (const err of state.errors) {
    const item = document.createElement("li");
    item.textContent = err.formatted || err.message;
    list.appendChild(item);
  }

  card.appendChild(header);
  card.appendChild(list);
  root.appendChild(card);
};

const pickActiveScheme = (state) => {
  const names = Object.keys(state.schemes);
  if (names.length === 0) return undefined;

  const prevConfigured = hotData.lastConfiguredScheme ?? readStorage(CONFIG_STORAGE_KEY);
  const configuredChanged =
    Boolean(state.configuredScheme) &&
    state.configuredScheme !== prevConfigured &&
    hasScheme(state, state.configuredScheme);

  if (state.configuredScheme) {
    hotData.lastConfiguredScheme = state.configuredScheme;
    writeStorage(CONFIG_STORAGE_KEY, state.configuredScheme);
  }

  if (configuredChanged) {
    return state.configuredScheme;
  }

  if (hasScheme(state, hotData.activeScheme)) {
    return hotData.activeScheme;
  }

  const stored = readStorage(STORAGE_KEY);
  if (hasScheme(state, stored)) {
    return stored;
  }

  if (hasScheme(state, state.serverSelectedScheme)) {
    return state.serverSelectedScheme;
  }

  if (hasScheme(state, state.configuredScheme)) {
    return state.configuredScheme;
  }

  const currentSpicetifyScheme = window.Spicetify?.Config?.color_scheme;
  if (hasScheme(state, currentSpicetifyScheme)) {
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
    hot?.send("spicemod:color-scheme-select", { scheme: schemeName });
  }

  if (window.Spicetify?.Config) {
    window.Spicetify.Config.color_scheme = schemeName;
  }

  if (opts.persist) {
    writeStorage(STORAGE_KEY, schemeName);
  }

  syncMenu(state, (nextName, nextOpts) => applyScheme(state, nextName, nextOpts));

  if (opts.notify) {
    window.Spicetify?.showNotification?.("[SC] Applied color scheme: " + schemeName);
  }

  return true;
};

const clearSchemeSetter = () => {
  if ("__SC_SET_COLOR_SCHEME__" in window) {
    delete window.__SC_SET_COLOR_SCHEME__;
  }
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
    clearSchemeSetter();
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
      if (first) {
        window.Spicetify?.showNotification?.(
          "[SC] color.ini error (line " + first.line + "): " + first.message,
          true,
        );
      }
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
    clearSchemeSetter();
    return;
  }

  applyScheme(state, chosen, { notify: false, persist: false });

  window.__SC_SET_COLOR_SCHEME__ = (name) => {
    const latest = hotData.latestState;
    if (!latest || !hasScheme(latest, name)) {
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
    clearSchemeSetter();
  });
}
`;
}
