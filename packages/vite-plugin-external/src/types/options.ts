import type { ConfigEnv, Plugin } from "vite";

import type { External, ExternalFn, Externals } from "./deps";

export type LogLevel = "silent" | "error" | "warn" | "debug";

export interface InterceptorContext {
  resolve: BasicResolver;
}

export type BasicResolver = (id: string, external: External) => Promise<string> | string;

export type Interceptor = (
  id: string,
  importer: string | undefined,
  external: External | undefined,
  ctx: InterceptorContext,
) => Promise<string | undefined | null> | string | undefined | null;

export type InteropMode = "auto" | "none";

export interface Options {
  externals?: Externals;
  /** Interop strategy for non-IIFE builds. `'auto'` creates CJS/ESM stash shims; `'none'` leaves bare externals. */
  interop?: InteropMode;
  /** Treat Node built-in modules (`node:*` / builtins) as external. */
  nodeBuiltins?: boolean;
  /** Modules to treat as external built-ins exclusion/override or extra cache options. */
  nodeBuiltinsPrefix?: boolean;
  /** Custom working directory (defaults to Vite root or `process.cwd()`). */
  cwd?: string;
  /** Custom stash directory path (defaults to `<cwd>/node_modules/.vite_external`). */
  cacheDir?: string;
  /** Vite plugin execution order. */
  enforce?: Plugin["enforce"];
  /** Conditional plugin application (`'serve' | 'build' | fn`). */
  apply?: Plugin["apply"] | ((config: unknown, env: ConfigEnv) => boolean);
  /** Disable `DepsOptimizer` integration in dev mode. */
  disableOptimizeDeps?: boolean;
  /** Inject `<link rel="modulepreload">` for ES externals in `index.html`. Defaults to `true`. */
  injectModulePreload?: boolean;
  /** Custom resolver hook called when a module matches an external entry. */
  resolve?: Interceptor;
  /** Logger verbosity. Defaults to `'silent'` so CLI output stays clean. */
  logLevel?: LogLevel;
}

export interface ResolvedOptions {
  externals: ExternalFn[];
  interop: InteropMode;
  nodeBuiltins: boolean;
  cwd: string;
  cacheDir: string;
  enforce?: Plugin["enforce"];
  apply?: Plugin["apply"];
  disableOptimizeDeps: boolean;
  injectModulePreload: boolean;
  resolve?: Interceptor;
  logLevel: LogLevel;
  command: ConfigEnv["command"];
  mode: string;
}
