import { relative, resolve } from "node:path";

import {
  build as viteBuild,
  normalizePath,
  type LibraryOptions,
  type Plugin,
  type PluginOption,
  type ResolvedConfig,
  type Rolldown,
  type UserConfig,
  type ViteDevServer,
} from "vite";
import pluginExternal, { type Options as ExternalPluginOptions } from "vite-plugin-external";

import { getEnName, getOutputFormatInfo, resolveExternals, resolveSpicetifyConfig } from "@/config";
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
  reconcileHmrInjection,
  type HmrSession,
} from "@/utils/hmr";
import { renderDevRoot } from "@/vite/devRoot";
import { colorIniHmrPlugin, VIRTUAL_COLOR_INI_ID } from "@/vite/plugins/colorIniHmr";
import { createCustomAppRenderFooter, customAppHmrPlugin } from "@/vite/plugins/customAppHmr";
import { marketplaceManifestPlugin } from "@/vite/plugins/marketplaceManifest";
import { spicetifyOutputPlugin } from "@/vite/plugins/spicetifyOutput";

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
      cors: userConfig.server?.cors ?? true,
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

function createRolldownOutputOptions(cfg: ResolvedSpicetifyConfig, globalName: string) {
  if (cfg.type === "custom-app") {
    return {
      footer: createCustomAppRenderFooter(globalName),
    };
  }

  const { isEsm } = getOutputFormatInfo(cfg.format);
  if (isEsm) return { codeSplitting: false };
  return undefined;
}

function mergeRolldownOutput(
  rolldownOutput: Record<string, unknown> | undefined,
  userOutput: NonNullable<NonNullable<UserConfig["build"]>["rolldownOptions"]>["output"],
) {
  if (!rolldownOutput || Array.isArray(userOutput)) return undefined;
  return { output: rolldownOutput };
}

function createBuildConfig(
  userConfig: UserConfig,
  cfg: ResolvedSpicetifyConfig,
  sharedConfig: UserConfig,
): UserConfig {
  const globalName = varSlugify(getEnName(cfg.name));
  const rolldownOutput = createRolldownOutputOptions(cfg, globalName);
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

async function buildCustomAppExtension(
  config: Extract<ResolvedSpicetifyConfig, { type: "custom-app" }>,
  entry: string,
  viteConfig: ResolvedConfig,
  userPlugins: Plugin[],
  userAssetsInclude?: UserConfig["assetsInclude"],
  userCss?: UserConfig["css"],
): Promise<{ code: string; watchFiles: string[] }> {
  const globalName = `${varSlugify(getEnName(config.name))}_ext`;
  const minify = viteConfig.build.minify;
  const { isEsm, ext, viteFormat } = getOutputFormatInfo(config.format);

  const result = await viteBuild({
    configFile: false,
    root: viteConfig.root,
    mode: viteConfig.mode,
    logLevel: viteConfig.logLevel,
    envPrefix: viteConfig.envPrefix,
    ...(userAssetsInclude !== undefined ? { assetsInclude: userAssetsInclude } : {}),
    ...(userCss !== undefined ? { css: userCss } : {}),
    resolve: {
      alias: viteConfig.resolve.alias,
    },
    define: viteConfig.define,
    oxc: getOxcJsxConfig(config.react),
    plugins: [...userPlugins, createExternalsPlugin(config.externals, viteConfig.root).plugin],
    build: {
      write: false,
      emptyOutDir: false,
      target: viteConfig.build.target,
      minify,
      cssMinify: minify ? "lightningcss" : false,
      sourcemap: false,
      cssCodeSplit: false,
      lib: {
        entry,
        ...(isEsm ? {} : { name: globalName }),
        formats: [viteFormat],
        fileName: () => `extension.${ext}`,
      },
      rolldownOptions: isEsm ? { output: { codeSplitting: false } } : undefined,
    },
  });

  const items: Array<Rolldown.OutputChunk | Rolldown.OutputAsset> =
    (Array.isArray(result) ? result[0] : (result as Rolldown.RolldownOutput))?.output ?? [];
  const entryChunk = items.find(
    (item): item is Rolldown.OutputChunk => item.type === "chunk" && item.isEntry,
  );
  if (!entryChunk) {
    throw new Error(`Failed to bundle custom-app extension.${ext}`);
  }

  const watchFiles = items
    .filter((item): item is Rolldown.OutputChunk => item.type === "chunk")
    .flatMap((chunk) => chunk.moduleIds)
    .filter((id) => !id.startsWith("\0") && !id.includes("/node_modules/"));

  const css = items
    .filter(
      (item): item is Rolldown.OutputAsset =>
        item.type === "asset" && item.fileName.endsWith(".css"),
    )
    .map((item) => String(item.source))
    .join("\n")
    .trim();

  if (!css) return { code: entryChunk.code, watchFiles };

  const injectCss = `(()=>{const s=document.createElement("style");s.textContent=${JSON.stringify(css)};(document.head||document.documentElement).appendChild(s);})();`;
  return { code: `${entryChunk.code}\n${injectCss}`, watchFiles };
}

export function spicetify(options: SpicetifyPluginOptions = {}): PluginOption[] {
  let resolvedConfig: ResolvedSpicetifyConfig | undefined;
  let viteResolvedConfig: ResolvedConfig | undefined;
  let resolvedRoot = process.cwd();
  let isServe = false;
  let userPlugins: Plugin[] = [];
  let userAssetsInclude: UserConfig["assetsInclude"];
  let userCss: UserConfig["css"];
  let pendingArrayRolldownOutput: Record<string, unknown> | undefined;

  type ServerHmrState = {
    root: string;
    closed: boolean;
    restarting: boolean;
    session: HmrSession | undefined;
    reconcilePromise: Promise<void> | undefined;
    sigintHandler: (() => void) | undefined;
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

  const detachSigint = (state: ServerHmrState) => {
    if (state.sigintHandler) {
      process.off("SIGINT", state.sigintHandler);
      state.sigintHandler = undefined;
    }
  };

  const finalizeServerState = (state: ServerHmrState, reason: "restart" | "close") => {
    state.closed = true;
    detachSigint(state);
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

      userAssetsInclude = userConfig.assetsInclude;
      userCss = userConfig.css;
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
        ? createRolldownOutputOptions(cfg, globalName)
        : undefined;
      return createBuildConfig(userConfig, cfg, sharedConfig);
    },

    configResolved(resolved) {
      isServe = resolved.command === "serve";
      viteResolvedConfig = resolved;
      const cfg = getConfig();
      if (cfg.type === "custom-app" && !cfg.entry.extension && options.format === "esm") {
        resolved.logger.warn(
          '[vite:spicetify] custom-app index.js is always emitted as IIFE; format: "esm" only applies to an optional custom-app extension entry.',
          { timestamp: true },
        );
      }
      if (
        !isServe &&
        pendingArrayRolldownOutput &&
        Array.isArray(resolved.build.rolldownOptions?.output)
      ) {
        const merged = resolved.build.rolldownOptions.output.map((entry) => ({
          ...entry,
          ...pendingArrayRolldownOutput,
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
      server.middlewares.use((req, res, next) => {
        const url = req.url?.split("?")[0];
        if (url === "/" || url === "/index.html") {
          res.statusCode = 200;
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.end(renderDevRoot(getConfig()));
          return;
        }
        next();
      });

      const state: ServerHmrState = {
        root: server.config.root,
        closed: false,
        restarting: false,
        session: undefined,
        reconcilePromise: undefined,
        sigintHandler: undefined,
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
          try {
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

        detachSigint(state);
        let isClosing = false;
        state.sigintHandler = () => {
          if (isClosing) return;
          isClosing = true;
          state.closed = true;
          const pendingReconcile =
            state.reconcilePromise?.catch(() => undefined) ?? Promise.resolve();
          void pendingReconcile
            .then(() => server.close())
            .finally(() => {
              process.exit(130);
            });
        };
        process.once("SIGINT", state.sigintHandler);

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

        const reconcileTask = reconcileHmrInjection(rootLink, cfg, actualPort, state.root).then(
          (session) => {
            if (state.closed) {
              session.cleanup();
              return;
            }
            state.session = session;
          },
        );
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
      if (cfg.type !== "custom-app" || !cfg.entry.extension || !viteResolvedConfig) return;

      const { code: extCode, watchFiles } = await buildCustomAppExtension(
        cfg,
        cfg.entry.extension,
        viteResolvedConfig,
        userPlugins,
        userAssetsInclude,
        userCss,
      );
      for (const watchFile of watchFiles) {
        this.addWatchFile(watchFile);
      }
      const { ext } = getOutputFormatInfo(cfg.format);
      this.emitFile({
        type: "asset",
        fileName: `extension.${ext}`,
        source: extCode,
      });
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
