import type { ViteDevServer } from "vite";

import type { Resolver } from "../common/Resolver";
import type { ExternalFn } from "./deps";
import type { ResolvedOptions } from "./options";

export interface ExternalsSetup {
  externalFn: ExternalFn;
  globalObject: Record<string, string>;
}

export interface PluginContext {
  options: ResolvedOptions;
  resolver: Resolver;
  devServer?: ViteDevServer;
  externalsSetup: ExternalsSetup;
  readonly depsOptimizer?: NonNullable<ViteDevServer["environments"]["client"]>["depsOptimizer"];
}
