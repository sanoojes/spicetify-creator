import { randomBytes, timingSafeEqual } from "node:crypto";
import { relative, resolve } from "node:path";

import {
  build as viteBuild,
  normalizePath,
  type InlineConfig,
  type LibraryOptions,
  type Plugin,
  type PluginOption,
  type ResolvedConfig,
  type Rolldown,
  type UserConfig,
  type ViteDevServer,
} from "vite";
import pluginExternal, { type Options as ExternalPluginOptions } from "vite-plugin-external";

import {
  getCustomAppExtensionEntries,
  getEnName,
  getOutputFormatInfo,
  resolveCustomAppExtensionOutputs,
  resolveCustomAppSubfileOutputs,
  resolveExternals,
  resolveSpicetifyConfig,
} from "@/config";
import type {
  ResolvedSpicetifyConfig,
  SpicetifyExternals,
  SpicetifyPluginOptions,
} from "@/config/schema";
import { DEFAULT_PORT, SPICETIFY_EXTERNALS } from "@/constants";
import { urlSlugify, varSlugify } from "@/utils/common";
import {
  deferHmrRestart,
  flushPendingHmrRestart,
  getPendingHmrToken,
  reconcileHmrInjection,
  ThemeDevConflictError,
  type HmrSession,
} from "@/utils/hmr";
import { normalizePosix } from "@/utils/path";
import { renderDevRoot } from "@/vite/devRoot";
import { colorIniHmrPlugin, VIRTUAL_COLOR_INI_ID } from "@/vite/plugins/colorIniHmr";
import { createCustomAppRenderFooter, customAppHmrPlugin } from "@/vite/plugins/customAppHmr";
import { marketplaceManifestPlugin } from "@/vite/plugins/marketplaceManifest";
import { spicetifyOutputPlugin, stripViteCssMarkers } from "@/vite/plugins/spicetifyOutput";

export { SPICETIFY_EXTERNALS };
export type {
  SpicetifyExternalValue,
  SpicetifyExternals,
  SpicetifyOutputFormat,
  SpicetifyPluginOptions,
  SpicetifyType,
} from "@/config/schema";
export type {
  MarketplaceAuthor,
  MarketplaceCustomAppManifest,
  MarketplaceExtensionManifest,
  MarketplaceManifestEntry,
  MarketplaceManifestFile,
  MarketplaceManifestMode,
  MarketplacePluginOptions,
  MarketplaceThemeManifest,
} from "@/marketplace/schema";

const RESOLVED_META_SYMBOL = Symbol.for("@spicemod/creator/resolvedMetadataByRoot");
const globalStore = globalThis as typeof globalThis & {
  [RESOLVED_META_SYMBOL]?: Map<string, ResolvedSpicetifyConfig>;
};
const resolvedMetadataByRoot = (globalStore[RESOLVED_META_SYMBOL] ??= new Map<
  string,
  ResolvedSpicetifyConfig
>());

const serverHmrTokens = new WeakMap<object, string>();

export const ALLOWED_DEV_ORIGIN_RE =
  /^(?:https:\/\/xpui\.app\.spotify\.com|https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?)$/;

const DEV_ROOT_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export function isAllowedDevOrigin(origin: string): boolean {
  return ALLOWED_DEV_ORIGIN_RE.test(origin);
}

export function isValidHmrToken(provided: string | null | undefined, expected: string): boolean {
  if (!provided || !expected) return false;
  const providedBuf = Buffer.from(provided, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (providedBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(providedBuf, expectedBuf);
}

export function getDevServerHmrToken(server: ViteDevServer): string | undefined {
  return serverHmrTokens.get(server.config) ?? serverHmrTokens.get(server);
}

export function getResolvedSpicetifyMetadata(root: string): ResolvedSpicetifyConfig | undefined {
  return resolvedMetadataByRoot.get(resolve(root));
}

const EXTERNAL_VERSION_BANNER_RE = /Vite@\S+\s+vite-plugin-external@\S+/;
function createExternalsPlugin(externals: SpicetifyExternals, root?: string) {
  const pluginOptions: ExternalPluginOptions & {
    cwd?: string;
    interop: "auto";
    externals: SpicetifyExternals;
  } = {
    ...(root ? { cwd: root } : {}),
    interop: "auto",
    enableBanner: false,
    externals,
  };

  // hacky fix because of https://github.com/fengxinming/vite-plugins/blob/7bef952496d5ed6b8cc3001e53a4fa7bd763bb0d/plugins/vite-plugin-external/src/index.ts#L56
  const originalLog = console.log;
  console.log = (...args: unknown[]) => {
    if (args.some((arg) => typeof arg === "string" && EXTERNAL_VERSION_BANNER_RE.test(arg))) return;
    originalLog.apply(console, args);
  };

  let plugin: ReturnType<typeof pluginExternal>;
  try {
    plugin = pluginExternal(pluginOptions);
  } finally {
    console.log = originalLog;
  }

  return {
    options: pluginOptions,
    plugin,
  };
}

function flattenPlugins(plugins: PluginOption[] | undefined): Plugin[] {
  if (!plugins) return [];
  const result: Plugin[] = [];
  for (const item of plugins) {
    if (!item || typeof item === "boolean") continue;
    if (Array.isArray(item)) {
      result.push(...flattenPlugins(item));
    } else if (!(item instanceof Promise)) {
      result.push(item);
    }
  }
  return result;
}

function createPrependedLineSourceMap(code: string, id: string) {
  const lineCount = code.split("\n").length;
  const mappings = [
    "",
    ...Array.from({ length: lineCount }, (_, index) => (index === 0 ? "AAAA" : "AACA")),
  ].join(";");

  return {
    version: 3 as const,
    sources: [id],
    sourcesContent: [code],
    names: [],
    mappings,
  };
}

function getOxcJsxConfig(react: boolean): UserConfig["oxc"] {
  if (!react) return undefined;
  return {
    jsx: {
      runtime: "automatic",
      importSource: "react",
      // Spicetify exposes the production React runtime (`Spicetify.ReactJSX`) without `jsxDEV`.
      development: false,
    },
  };
}

function createServeConfig(
  userConfig: UserConfig,
  cfg: ResolvedSpicetifyConfig,
  sharedConfig: UserConfig,
): UserConfig {
  const preferredPort = userConfig.server?.port ?? cfg.serverConfig.port ?? DEFAULT_PORT;
  return {
    ...sharedConfig,
    legacy: {
      ...userConfig.legacy,
      inconsistentCjsInterop: userConfig.legacy?.inconsistentCjsInterop ?? true,
    },
    server: {
      port: preferredPort,
      strictPort: userConfig.server?.strictPort ?? false,
      cors: userConfig.server?.cors ?? { origin: ALLOWED_DEV_ORIGIN_RE },
    },
  };
}

function createLibConfig(cfg: ResolvedSpicetifyConfig, globalName: string): LibraryOptions {
  if (cfg.type === "custom-app") {
    return {
      entry: cfg.entry.app,
      name: globalName,
      formats: ["iife"],
      fileName: () => "index.js",
      cssFileName: "style",
    };
  }

  const { isEsm, ext, viteFormat } = getOutputFormatInfo(cfg.format);
  const formatLibFields = {
    ...(isEsm ? {} : { name: globalName }),
    formats: [viteFormat],
  };

  if (cfg.type === "extension") {
    return {
      entry: cfg.entry,
      ...formatLibFields,
      fileName: () => `${urlSlugify(getEnName(cfg.name))}.${ext}`,
    };
  }

  return {
    entry: cfg.entry.js,
    ...formatLibFields,
    fileName: () => `theme.${ext}`,
    cssFileName: "user",
  };
}

function shouldForceOxcMinify(minify: NonNullable<UserConfig["build"]>["minify"]): boolean {
  return minify === undefined || minify === true || minify === "oxc";
}

function createRolldownOutputOptions(
  cfg: ResolvedSpicetifyConfig,
  globalName: string,
  minify: NonNullable<UserConfig["build"]>["minify"],
) {
  // Omit `comments: false` so Rolldown/Oxc preserves legal/license comments (`/*!`, `@license`).
  const minifyOverrides = shouldForceOxcMinify(minify) ? { minify: true } : undefined;

  if (cfg.type === "custom-app") {
    return {
      footer: createCustomAppRenderFooter(globalName),
      ...minifyOverrides,
    };
  }

  const { isEsm } = getOutputFormatInfo(cfg.format);
  if (isEsm) {
    return {
      codeSplitting: false,
      ...minifyOverrides,
    };
  }
  return minifyOverrides;
}

function mergeRolldownOutput(
  rolldownOutput: Record<string, unknown> | undefined,
  userOutput: NonNullable<NonNullable<UserConfig["build"]>["rolldownOptions"]>["output"],
) {
  if (!rolldownOutput || Array.isArray(userOutput)) return undefined;
  if (!userOutput) return { output: rolldownOutput };
  return {
    output: {
      ...rolldownOutput,
      ...userOutput,
    },
  };
}

function createBuildConfig(
  userConfig: UserConfig,
  cfg: ResolvedSpicetifyConfig,
  sharedConfig: UserConfig,
): UserConfig {
  const globalName = varSlugify(getEnName(cfg.name));
  const rolldownOutput = createRolldownOutputOptions(cfg, globalName, userConfig.build?.minify);
  const userOutput = userConfig.build?.rolldownOptions?.output;

  return {
    ...sharedConfig,
    build: {
      ...(!userConfig.build?.outDir && cfg.outDir ? { outDir: cfg.outDir } : {}),
      cssCodeSplit: userConfig.build?.cssCodeSplit ?? false,
      lib: createLibConfig(cfg, globalName),
      rolldownOptions: mergeRolldownOutput(rolldownOutput, userOutput),
    },
  };
}

function appendCssInjection(code: string, css: string, minify: boolean): string {
  const injectCss = minify
    ? `(()=>{const s=document.createElement("style");s.textContent=${JSON.stringify(css)};(document.head||document.documentElement).appendChild(s);})();`
    : `(() => {\n  const style = document.createElement("style");\n  style.textContent = ${JSON.stringify(css)};\n  (document.head || document.documentElement).appendChild(style);\n})();`;
  // Newline before `(` is NOT an ASI terminator in JS; ensure `;` prevents calling the bundle result.
  const separator = code.trimEnd().endsWith(";") ? "\n" : "\n;";
  return `${code}${separator}${injectCss}`;
}

type ExtraEntryUserOverrides = {
  assetsInclude?: UserConfig["assetsInclude"];
  css?: UserConfig["css"];
  publicDir?: UserConfig["publicDir"];
  base?: UserConfig["base"];
  resolveConditions?: NonNullable<UserConfig["resolve"]>["conditions"];
  resolveDedupe?: NonNullable<UserConfig["resolve"]>["dedupe"];
  resolveExtensions?: NonNullable<UserConfig["resolve"]>["extensions"];
  rolldownExternal?: NonNullable<NonNullable<UserConfig["build"]>["rolldownOptions"]>["external"];
  rolldownPlugins?: NonNullable<NonNullable<UserConfig["build"]>["rolldownOptions"]>["plugins"];
};

function buildExtraEntryBuildConfig(
  config: Extract<ResolvedSpicetifyConfig, { type: "custom-app" }>,
  options: { entry: string; fileName: string; globalName: string; format: "es" | "iife" },
  viteConfig: ResolvedConfig,
  userPlugins: Plugin[],
  overrides: ExtraEntryUserOverrides,
): InlineConfig {
  const minify = viteConfig.build.minify;
  const forceOxcMinify = shouldForceOxcMinify(minify);
  const isEsm = options.format === "es";

  return {
    configFile: false,
    root: viteConfig.root,
    mode: viteConfig.mode,
    logLevel: viteConfig.logLevel,
    envPrefix: viteConfig.envPrefix,
    ...(overrides.base !== undefined ? { base: overrides.base } : {}),
    ...(overrides.publicDir !== undefined ? { publicDir: overrides.publicDir } : {}),
    ...(overrides.assetsInclude !== undefined ? { assetsInclude: overrides.assetsInclude } : {}),
    ...(overrides.css !== undefined ? { css: overrides.css } : {}),
    resolve: {
      alias: viteConfig.resolve.alias,
      ...(overrides.resolveConditions !== undefined
        ? { conditions: overrides.resolveConditions }
        : {}),
      ...(overrides.resolveDedupe !== undefined ? { dedupe: overrides.resolveDedupe } : {}),
      ...(overrides.resolveExtensions !== undefined
        ? { extensions: overrides.resolveExtensions }
        : {}),
    },
    define: viteConfig.define,
    oxc: getOxcJsxConfig(config.react),
    plugins: [...userPlugins, createExternalsPlugin(config.externals, viteConfig.root).plugin],
    build: {
      write: false,
      emptyOutDir: false,
      target: viteConfig.build.target,
      minify,
      cssMinify: viteConfig.build.cssMinify,
      sourcemap: false,
      cssCodeSplit: false,
      lib: {
        entry: options.entry,
        ...(isEsm ? {} : { name: options.globalName }),
        formats: [options.format],
        fileName: () => options.fileName,
      },
      rolldownOptions: {
        ...(overrides.rolldownExternal !== undefined
          ? { external: overrides.rolldownExternal }
          : {}),
        ...(overrides.rolldownPlugins !== undefined ? { plugins: overrides.rolldownPlugins } : {}),
        output: {
          ...(isEsm ? { codeSplitting: false } : {}),
          ...(forceOxcMinify ? { minify: true } : {}),
        },
      },
    },
  };
}

async function buildCustomAppExtraEntry(
  config: Extract<ResolvedSpicetifyConfig, { type: "custom-app" }>,
  options: {
    entry: string;
    fileName: string;
    globalName: string;
    format: "es" | "iife";
  },
  viteConfig: ResolvedConfig,
  userPlugins: Plugin[],
  overrides: ExtraEntryUserOverrides,
): Promise<{ code: string; watchFiles: string[] }> {
  const result = await viteBuild(
    buildExtraEntryBuildConfig(config, options, viteConfig, userPlugins, overrides),
  );

  const items: Array<Rolldown.OutputChunk | Rolldown.OutputAsset> =
    (Array.isArray(result) ? result[0] : (result as Rolldown.RolldownOutput))?.output ?? [];
  const entryChunk = items.find(
    (item): item is Rolldown.OutputChunk => item.type === "chunk" && item.isEntry,
  );
  if (!entryChunk) {
    throw new Error(`Failed to bundle custom-app ${options.fileName}`);
  }

  const watchFiles = items
    .filter((item): item is Rolldown.OutputChunk => item.type === "chunk")
    .flatMap((chunk) => chunk.moduleIds)
    .filter((id) => !id.startsWith("\0") && !normalizePosix(id).includes("/node_modules/"));

  const rawCss = items
    .filter(
      (item): item is Rolldown.OutputAsset =>
        item.type === "asset" && item.fileName.endsWith(".css"),
    )
    .map((item) => String(item.source))
    .join("\n");
  const css = stripViteCssMarkers(rawCss).trim();

  if (!css) return { code: entryChunk.code, watchFiles };

  return {
    code: appendCssInjection(entryChunk.code, css, Boolean(viteConfig.build.minify)),
    watchFiles,
  };
}

function hasCustomFooter(
  output: NonNullable<NonNullable<UserConfig["build"]>["rolldownOptions"]>["output"],
  expectedFooter: string,
): boolean {
  if (!output) return false;
  if (Array.isArray(output)) {
    return output.some((entry) =>
      Boolean(entry && "footer" in entry && entry.footer && entry.footer !== expectedFooter),
    );
  }
  return Boolean("footer" in output && output.footer && output.footer !== expectedFooter);
}

function extractRequestToken(req: {
  url?: string;
  headers?: Record<string, string | string[] | undefined>;
}): string | null {
  const headerToken = req.headers?.["x-sc-hmr-token"];
  if (typeof headerToken === "string" && headerToken) return headerToken;
  if (!req.url) return null;
  try {
    const parsed = new URL(req.url, "http://localhost");
    return parsed.searchParams.get("token");
  } catch {
    return null;
  }
}

export function spicetify(options: SpicetifyPluginOptions = {}): PluginOption[] {
  let resolvedConfig: ResolvedSpicetifyConfig | undefined;
  let viteResolvedConfig: ResolvedConfig | undefined;
  let resolvedRoot = process.cwd();
  let isServe = false;
  let userPlugins: Plugin[] = [];
  let extraEntryOverrides: ExtraEntryUserOverrides = {};
  let pendingArrayRolldownOutput: Record<string, unknown> | undefined;

  type ServerHmrState = {
    root: string;
    hmrToken: string;
    closed: boolean;
    restarting: boolean;
    session: HmrSession | undefined;
    reconcilePromise: Promise<void> | undefined;
    signalHandlers: Array<{ signal: NodeJS.Signals; handler: () => void }>;
  };
  const serverStates = new Map<ViteDevServer, ServerHmrState>();

  const externalsSetup = createExternalsPlugin(resolveExternals(options.externals));
  const ownPluginSet = new Set<Plugin>();

  const getConfig = () => {
    if (!resolvedConfig) {
      resolvedConfig = resolveSpicetifyConfig(resolvedRoot, options);
    }
    return resolvedConfig;
  };

  const detachSignals = (state: ServerHmrState) => {
    for (const { signal, handler } of state.signalHandlers) {
      process.off(signal, handler);
    }
    state.signalHandlers = [];
  };

  const cleanupRootMetadataIfUnused = (root: string) => {
    const target = resolve(root);
    for (const remaining of serverStates.values()) {
      if (resolve(remaining.root) === target) return;
    }
    resolvedMetadataByRoot.delete(target);
  };

  const finalizeServerState = (state: ServerHmrState, reason: "restart" | "close") => {
    state.closed = true;
    detachSignals(state);
    const session = state.session;
    state.session = undefined;

    if (reason === "restart") {
      if (session) {
        deferHmrRestart(state.root, session);
      }
      return;
    }

    session?.cleanup();
    flushPendingHmrRestart(state.root);
    cleanupRootMetadataIfUnused(state.root);
  };

  const corePlugin: Plugin = {
    name: "spicetify",

    config(userConfig, env) {
      const root = resolve(userConfig.root ?? process.cwd());
      resolvedRoot = root;
      externalsSetup.options.cwd = root;

      const cfg = resolveSpicetifyConfig(root, options);
      resolvedConfig = cfg;
      resolvedMetadataByRoot.set(root, cfg);

      extraEntryOverrides = {
        assetsInclude: userConfig.assetsInclude,
        css: userConfig.css,
        publicDir: userConfig.publicDir,
        base: userConfig.base,
        resolveConditions: userConfig.resolve?.conditions,
        resolveDedupe: userConfig.resolve?.dedupe,
        resolveExtensions: userConfig.resolve?.extensions,
        rolldownExternal: userConfig.build?.rolldownOptions?.external,
        rolldownPlugins: userConfig.build?.rolldownOptions?.plugins,
      };
      userPlugins = flattenPlugins(userConfig.plugins).filter((plugin) => {
        if (ownPluginSet.has(plugin)) return false;
        if (typeof plugin.apply === "function") {
          return plugin.apply(userConfig, { command: "build", mode: env.mode });
        }
        return plugin.apply !== "serve";
      });

      isServe = env.command === "serve";
      const sharedConfig: UserConfig = {
        oxc: getOxcJsxConfig(cfg.react),
        define: {
          "process.env.NODE_ENV": JSON.stringify(
            env.mode === "development" ? "development" : "production",
          ),
        },
      };

      if (isServe) {
        pendingArrayRolldownOutput = undefined;
        return createServeConfig(userConfig, cfg, sharedConfig);
      }

      const globalName = varSlugify(getEnName(cfg.name));
      const userOutput = userConfig.build?.rolldownOptions?.output;
      pendingArrayRolldownOutput = Array.isArray(userOutput)
        ? createRolldownOutputOptions(cfg, globalName, userConfig.build?.minify)
        : undefined;
      return createBuildConfig(userConfig, cfg, sharedConfig);
    },

    configResolved(resolved) {
      isServe = resolved.command === "serve";
      viteResolvedConfig = resolved;
      const cfg = getConfig();
      if (
        cfg.type === "custom-app" &&
        getCustomAppExtensionEntries(cfg.entry).length === 0 &&
        options.format === "esm"
      ) {
        resolved.logger.warn(
          '[vite:spicetify] custom-app index.js is always emitted as IIFE; format: "esm" only applies to optional custom-app extension entries.',
          { timestamp: true },
        );
      }
      if (
        !isServe &&
        cfg.type === "custom-app" &&
        hasCustomFooter(
          resolved.build.rolldownOptions?.output,
          createCustomAppRenderFooter(varSlugify(getEnName(cfg.name))),
        )
      ) {
        resolved.logger.warn(
          "[vite:spicetify] Custom build.rolldownOptions.output.footer overrides the generated Spicetify custom-app render() footer and may prevent Spotify from rendering your app.",
          { timestamp: true },
        );
      }
      if (
        !isServe &&
        pendingArrayRolldownOutput &&
        Array.isArray(resolved.build.rolldownOptions?.output)
      ) {
        const merged = resolved.build.rolldownOptions.output.map((entry) => ({
          ...pendingArrayRolldownOutput,
          ...entry,
        }));
        resolved.build.rolldownOptions.output = merged;
        pendingArrayRolldownOutput = undefined;
      }
    },

    transform: {
      filter: {
        id: /\.(?:[cm]?[jt]sx?)(?:$|\?)/,
      },
      handler(code, id) {
        if (this.environment.name !== "client") return null;

        const cfg = getConfig();
        const [rawCleanId, query = ""] = id.split("?");
        if (/(?:^|&)(?:raw|url|inline|worker|sharedworker)(?:=|$)/.test(query)) return null;
        const cleanId = normalizePath(rawCleanId ?? id);

        if (cfg.type === "theme" && cleanId === normalizePath(cfg.entry.js)) {
          const cssImport = `import ${JSON.stringify(normalizePath(cfg.entry.css))};`;
          const prepended = isServe
            ? `import ${JSON.stringify(VIRTUAL_COLOR_INI_ID)}; ${cssImport}`
            : cssImport;
          return {
            code: `${prepended}\n${code}`,
            map: createPrependedLineSourceMap(code, cleanId),
          };
        }

        return null;
      },
    },

    hotUpdate({ file }) {
      if (this.environment.name !== "client") return;
      const cfg = getConfig();
      if (cfg.type !== "custom-app") return;

      const changed = normalizePath(file);
      const isIcon =
        changed === normalizePath(cfg.icon.default) ||
        (cfg.icon.active ? changed === normalizePath(cfg.icon.active) : false);

      if (isIcon) {
        viteResolvedConfig?.logger.info(
          "[spicetify] Custom app icon changed; restart `vite dev` to re-apply manifest.json.",
          { timestamp: true },
        );
      }
    },

    generateBundle(_, bundle) {
      if (isServe) return;
      const cfg = getConfig();
      if (cfg.type !== "custom-app") return;

      const entryChunk = Object.values(bundle).find(
        (item): item is Rolldown.OutputChunk => item.type === "chunk" && item.isEntry,
      );
      if (
        entryChunk &&
        !entryChunk.exports.includes("default") &&
        !entryChunk.exports.includes("render")
      ) {
        const displayEntry =
          normalizePath(relative(viteResolvedConfig?.root ?? resolvedRoot, cfg.entry.app)) ||
          cfg.entry.app;
        this.error(
          `Custom app entry "${displayEntry}" must export a default or render React component.`,
        );
      }
    },

    configureServer(server) {
      const hmrToken = getPendingHmrToken(server.config.root) ?? randomBytes(16).toString("hex");
      serverHmrTokens.set(server.config, hmrToken);

      server.middlewares.use((req, res, next) => {
        const urlPath = req.url?.split("?")[0];
        if (urlPath === "/" || urlPath === "/index.html") {
          res.statusCode = 200;
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.setHeader("X-Content-Type-Options", "nosniff");
          res.setHeader("Content-Security-Policy", DEV_ROOT_CSP);
          res.end(renderDevRoot(getConfig()));
          return;
        }
        if (urlPath?.startsWith("/@spicemod/")) {
          const provided = extractRequestToken(req);
          if (!isValidHmrToken(provided, hmrToken)) {
            res.statusCode = 403;
            res.setHeader("Content-Type", "text/plain; charset=utf-8");
            res.setHeader("X-Content-Type-Options", "nosniff");
            res.end("Forbidden: invalid or missing HMR token.");
            return;
          }
        }
        next();
      });

      const state: ServerHmrState = {
        root: server.config.root,
        hmrToken,
        closed: false,
        restarting: false,
        session: undefined,
        reconcilePromise: undefined,
        signalHandlers: [],
      };
      serverStates.set(server, state);

      if (typeof server.restart === "function") {
        const originalRestart = server.restart.bind(server);
        server.restart = async (...args) => {
          state.restarting = true;
          try {
            return await originalRestart(...args);
          } finally {
            state.restarting = false;
          }
        };
      }

      if (typeof server.close === "function") {
        const originalClose = server.close.bind(server);
        server.close = async (...args) => {
          state.closed = true;
          const pending = state.reconcilePromise?.catch(() => undefined);
          try {
            if (pending) await pending;
            return await originalClose(...args);
          } finally {
            if (!state.restarting && serverStates.delete(server)) {
              finalizeServerState(state, "close");
            }
          }
        };
      }

      const onListening = async () => {
        if (state.closed) return;

        detachSignals(state);
        let isClosing = false;
        for (const signal of ["SIGINT", "SIGTERM"] as const) {
          const handler = () => {
            if (isClosing) return;
            isClosing = true;
            state.closed = true;
            detachSignals(state);
            const pendingReconcile =
              state.reconcilePromise?.catch(() => undefined) ?? Promise.resolve();
            void pendingReconcile
              .then(() => server.close())
              .finally(() => {
                if (process.listenerCount(signal) === 0) {
                  process.exitCode = signal === "SIGINT" ? 130 : 143;
                }
              });
          };
          process.once(signal, handler);
          state.signalHandlers.push({ signal, handler });
        }

        const cfg = getConfig();
        const address = server.httpServer?.address();
        const actualPort =
          typeof address === "object" && address !== null
            ? address.port
            : (server.config.server.port ?? DEFAULT_PORT);
        const protocol = server.config.server.https ? "https" : "http";
        const rootLink = `${protocol}://localhost:${actualPort}`;

        if (!server.config.server.origin) {
          server.config.server.origin = rootLink;
        }

        const reconcileTask = reconcileHmrInjection(
          rootLink,
          cfg,
          actualPort,
          state.root,
          state.hmrToken,
        ).then((session) => {
          if (state.closed) {
            session.cleanup();
            return;
          }
          state.session = session;
        });
        state.reconcilePromise = reconcileTask;
        try {
          await reconcileTask;
        } finally {
          if (state.reconcilePromise === reconcileTask) {
            state.reconcilePromise = undefined;
          }
        }
      };

      server.httpServer?.once("listening", () => {
        void onListening().catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          viteResolvedConfig?.logger.error(`[spicetify] HMR setup failed: ${message}`);
          if (err instanceof ThemeDevConflictError && !state.closed) {
            state.closed = true;
            detachSignals(state);
            void server.close().finally(() => {
              process.exitCode = 1;
            });
          }
        });
      });
    },

    closeServer({ reason }) {
      if (reason === "restart") {
        const restartingEntry = [...serverStates.entries()].find(([, s]) => s.restarting);
        const target = restartingEntry ?? [...serverStates.entries()][0];
        if (target) {
          const [srv, state] = target;
          serverStates.delete(srv);
          finalizeServerState(state, "restart");
        }
        return;
      }

      const states = [...serverStates.values()];
      serverStates.clear();

      if (states.length === 0) {
        flushPendingHmrRestart(viteResolvedConfig?.root ?? resolvedRoot);
        cleanupRootMetadataIfUnused(viteResolvedConfig?.root ?? resolvedRoot);
        return;
      }

      for (const state of states) {
        finalizeServerState(state, reason);
      }
    },
  };

  const customAppExtensionPlugin: Plugin = {
    name: "spicetify:custom-app-extension",
    apply: "build",
    enforce: "post",
    async generateBundle() {
      const cfg = getConfig();
      const resolved = viteResolvedConfig;
      if (cfg.type !== "custom-app" || !resolved) return;

      const root = resolved.root ?? resolvedRoot;
      const { viteFormat } = getOutputFormatInfo(cfg.format);
      const extensionOutputs = resolveCustomAppExtensionOutputs(cfg);
      const subfileOutputs = resolveCustomAppSubfileOutputs(
        cfg,
        root,
        extensionOutputs.map((output) => output.fileName),
      );
      if (extensionOutputs.length === 0 && subfileOutputs.length === 0) return;

      const baseGlobalName = varSlugify(getEnName(cfg.name));
      const allTargets = [
        ...extensionOutputs.map((output, index) => ({
          entry: output.entry,
          fileName: output.fileName,
          globalName:
            extensionOutputs.length === 1
              ? `${baseGlobalName}_ext`
              : `${baseGlobalName}_ext_${index + 1}`,
          format: viteFormat,
        })),
        ...subfileOutputs.map((output, index) => ({
          entry: output.entry,
          fileName: output.fileName,
          globalName: `${baseGlobalName}_subfile_${index + 1}`,
          format: "iife" as const,
        })),
      ];

      const builtTargets = await Promise.all(
        allTargets.map(async (target) => ({
          target,
          ...(await buildCustomAppExtraEntry(
            cfg,
            target,
            resolved,
            userPlugins,
            extraEntryOverrides,
          )),
        })),
      );
      for (const { target, code, watchFiles } of builtTargets) {
        for (const watchFile of watchFiles) {
          this.addWatchFile(watchFile);
        }
        this.emitFile({
          type: "asset",
          fileName: target.fileName,
          source: code,
        });
      }
    },
  };

  const customAppHmr = customAppHmrPlugin(getConfig, () => resolvedRoot);
  const colorIniHmr = colorIniHmrPlugin(getConfig, () => resolvedRoot);
  const outputPlugin = spicetifyOutputPlugin({
    getConfig,
    emitManifest: true,
  });
  const marketplacePlugin = marketplaceManifestPlugin(getConfig);

  const plugins: PluginOption[] = [
    corePlugin,
    externalsSetup.plugin,
    customAppHmr,
    colorIniHmr,
    customAppExtensionPlugin,
    outputPlugin,
    marketplacePlugin,
  ];

  for (const p of flattenPlugins(plugins)) {
    ownPluginSet.add(p);
  }

  return plugins;
}
