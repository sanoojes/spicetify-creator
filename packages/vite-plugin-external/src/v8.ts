import path from "node:path";

import type {
  ConfigEnv,
  HtmlTagDescriptor,
  Plugin,
  ResolvedConfig,
  Rolldown,
  UserConfig,
} from "vite";

import {
  CONFIG_PLUGIN_NAME,
  PLUGIN_NAME,
  RESOLVE_PLUGIN_NAME,
  ROLLUP_EXTERNAL_PREFIX,
} from "./common/constants";
import { Resolver } from "./common/Resolver";
import { setExternals } from "./lib/handleExternals";
import { createGlobalsFn } from "./lib/handleGlobals";
import { setOptimizeDeps } from "./lib/handleOptimizeDeps";
import {
  buildOptions,
  defaultApply,
  type ExtendedResolvedOptions,
  type RawOptions,
} from "./lib/handleOptions";
import type { PluginContext } from "./types/_context";
import { createLogger, getDepsCacheDir, isAbsoluteURL, removePath } from "./utils";

const IIFE_OR_UMD_FORMATS = new Set(["iife", "umd"]);

function shouldSkipResolve(id: string): boolean {
  return id.startsWith("\0") || id.startsWith("/@") || id.startsWith(ROLLUP_EXTERNAL_PREFIX);
}

async function cleanupCache(
  resolver: Resolver,
  config: Pick<ResolvedConfig, "root" | "cacheDir" | "command">,
): Promise<void> {
  if (config.command !== "serve") return;
  const metadata = await resolver.loadMetadata();
  const keys = metadata ? Object.keys(metadata.externalized) : [];
  if (keys.length === 0) return;

  const depsDir = getDepsCacheDir(config.root, config.cacheDir);
  await removePath(depsDir);
}

function createResolvePlugin(ctx: PluginContext, rawOpts: RawOptions = {}): Plugin {
  return {
    name: RESOLVE_PLUGIN_NAME,
    enforce: rawOpts.enforce,
    apply: (config, env) => defaultApply(rawOpts.apply, config, env),
    async resolveId(id, importer) {
      if (shouldSkipResolve(id)) return undefined;
      const resolved = await ctx.resolver.resolveWithInterceptor(
        id,
        importer,
        false,
        ctx.options.resolve,
      );
      if (resolved === undefined || resolved === false) return undefined;
      if (resolved === true) return { id, external: true };

      if (
        ctx.options.command === "serve" &&
        !ctx.options.disableOptimizeDeps &&
        ctx.depsOptimizer
      ) {
        const entry = ctx.resolver.stashMap.get(id);
        if (entry?.format === "iife") {
          const existing = ctx.depsOptimizer.metadata?.optimized?.[id];
          const optInfo = existing ?? ctx.depsOptimizer.registerMissingImport(id, resolved);
          return ctx.depsOptimizer.getOptimizedDepId(optInfo);
        }
      }

      return resolved;
    },
  };
}

function createConfigPlugin(ctx: PluginContext, rawOpts: RawOptions = {}): Plugin {
  let warnedUserExternal = false;

  return {
    name: CONFIG_PLUGIN_NAME,
    apply: (config, env) => defaultApply(rawOpts.apply, config, env),
    config(userConfig: UserConfig, env: ConfigEnv): UserConfig {
      const options: ExtendedResolvedOptions = buildOptions(rawOpts, env, userConfig);
      const logger = createLogger(PLUGIN_NAME, () => options.logLevel);

      ctx.options = options;
      if (!ctx.resolver) {
        ctx.resolver = new Resolver(options.cacheDir, options.cwd, logger);
      } else {
        ctx.resolver.configure(options.cacheDir, options.cwd);
      }

      ctx.externalsSetup = setExternals(ctx.resolver, options, userConfig);

      const userExternal = userConfig.build?.rolldownOptions?.external;
      if (userExternal !== undefined && !warnedUserExternal) {
        warnedUserExternal = true;
        logger.warn(
          "`build.rolldownOptions.external` is ignored because vite-plugin-external manages externals.",
        );
      }

      const useNativeExternal = options.interop !== "auto";
      const externalPredicate = (id: string, importer?: string, isResolved?: boolean): boolean => {
        if (isAbsoluteURL(id)) return true;
        const matched = ctx.externalsSetup.externalFn(id, importer, isResolved);
        if (matched === true) return true;
        if (typeof matched === "string") return useNativeExternal;
        return false;
      };

      const optimizePlugins: Rolldown.Plugin[] =
        env.command === "serve" && !options.disableOptimizeDeps
          ? setOptimizeDeps(ctx.resolver, ctx)
          : [];

      const patch: UserConfig = {
        build: {
          rolldownOptions: {
            external: externalPredicate,
          },
        },
      };

      if (optimizePlugins.length > 0) {
        patch.optimizeDeps = {
          rolldownOptions: {
            plugins: optimizePlugins,
          },
        };
      }

      return patch;
    },

    outputOptions(outputOptions: Rolldown.OutputOptions): Rolldown.OutputOptions | null {
      if (!ctx.options || ctx.options.interop === "auto") return null;
      const format = outputOptions.format;
      if (format && !IIFE_OR_UMD_FORMATS.has(format)) return null;

      const { globalObject } = ctx.externalsSetup;
      if (Object.keys(globalObject).length === 0) return null;

      return {
        ...outputOptions,
        globals: createGlobalsFn(globalObject, outputOptions.globals),
      };
    },

    configureServer(server) {
      ctx.devServer = server;
    },

    async configResolved(resolvedConfig) {
      const rootDir = resolvedConfig.root ? path.resolve(resolvedConfig.root) : ctx.options.cwd;
      if (ctx.resolver) {
        await cleanupCache(ctx.resolver, {
          root: rootDir,
          cacheDir: resolvedConfig.cacheDir,
          command: resolvedConfig.command,
        });
      }
    },

    transformIndexHtml(): HtmlTagDescriptor[] | undefined {
      if (!ctx.options?.injectModulePreload || !ctx.resolver) return undefined;
      const tags: HtmlTagDescriptor[] = [];
      for (const entry of ctx.resolver.stashMap.values()) {
        if (entry.format === "es") {
          tags.push({
            tag: "link",
            attrs: {
              rel: "modulepreload",
              href: entry.url,
            },
            injectTo: "head",
          });
        }
      }
      return tags.length > 0 ? tags : undefined;
    },

    buildEnd() {
      ctx.resolver?.flushMetadata();
    },
  };
}

export function vitePluginExternal(opts: RawOptions = {}): Plugin[] {
  const ctx = {} as PluginContext;
  Object.defineProperty(ctx, "depsOptimizer", {
    enumerable: true,
    get() {
      return ctx.devServer?.environments?.client?.depsOptimizer;
    },
  });

  return [createResolvePlugin(ctx, opts), createConfigPlugin(ctx, opts)];
}
