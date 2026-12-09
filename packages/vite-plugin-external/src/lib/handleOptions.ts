import path from "node:path";

import type { ConfigEnv, Plugin, UserConfig } from "vite";

import { CACHE_DIR_NAME } from "../common/constants";
import { compileExternals } from "../common/ExternalHook";
import type { ExternalFn, Externals, ExternalsItem } from "../types/deps";
import type { Options, ResolvedOptions } from "../types/options";
import { isPlainObject } from "../utils";

export interface RawOptions extends Options {
  development?: Partial<Options>;
  production?: Partial<Options>;
  externalizeDeps?: Array<string | RegExp>;
}

export function defaultApply(apply: Options["apply"], config: UserConfig, env: ConfigEnv): boolean {
  if (apply === undefined) return true;
  if (typeof apply === "function") return Boolean(apply(config, env));
  if (apply === "serve" || apply === "build") return env.command === apply;
  return Boolean(apply);
}

function mergeExternals(
  base: Externals | undefined,
  overlay: Externals | undefined,
): Externals | undefined {
  if (overlay === undefined) return base;
  if (isPlainObject(base) && isPlainObject(overlay)) {
    return {
      ...(base as Record<string, ExternalsItem[keyof ExternalsItem]>),
      ...(overlay as Record<string, ExternalsItem[keyof ExternalsItem]>),
    } as Externals;
  }
  return overlay;
}

export interface ExtendedResolvedOptions extends ResolvedOptions {
  externalizeDeps?: Array<string | RegExp>;
  rawExternals?: Externals;
  command: ConfigEnv["command"];
  mode: string;
}

export function buildOptions(
  rawOpts: RawOptions,
  env: ConfigEnv,
  config?: UserConfig,
): ExtendedResolvedOptions {
  const modeOverride =
    env.mode === "development"
      ? rawOpts.development
      : env.mode === "production"
        ? rawOpts.production
        : undefined;

  const mergedExternals = mergeExternals(rawOpts.externals, modeOverride?.externals);
  const effective: RawOptions = {
    ...rawOpts,
    ...modeOverride,
    externals: mergedExternals,
  };

  const cwd = effective.cwd
    ? path.resolve(effective.cwd)
    : config?.root
      ? path.resolve(config.root)
      : process.cwd();

  const cacheDir = effective.cacheDir
    ? path.resolve(cwd, effective.cacheDir)
    : path.join(cwd, "node_modules", CACHE_DIR_NAME);

  const compiled: ExternalFn[] = compileExternals(effective.externals);

  let applyOption: Plugin["apply"] | undefined;
  if (
    effective.apply === "serve" ||
    effective.apply === "build" ||
    typeof effective.apply === "function"
  ) {
    applyOption = effective.apply as Plugin["apply"];
  }

  return {
    externals: compiled,
    rawExternals: mergedExternals,
    externalizeDeps: effective.externalizeDeps,
    interop: effective.interop ?? "none",
    nodeBuiltins: effective.nodeBuiltins ?? false,
    cwd,
    cacheDir,
    enforce: effective.enforce,
    apply: applyOption,
    disableOptimizeDeps: effective.disableOptimizeDeps ?? false,
    injectModulePreload: effective.injectModulePreload ?? true,
    resolve: effective.resolve,
    logLevel: effective.logLevel ?? "silent",
    command: env.command,
    mode: env.mode,
  };
}
