import { builtinModules } from "node:module";

import type { UserConfig } from "vite";

import type { Resolver } from "../common/Resolver";
import type { ExternalsSetup } from "../types/_context";
import type { External, ExternalFn } from "../types/deps";
import type { ExtendedResolvedOptions } from "./handleOptions";

const BUILTIN_SET = new Set(builtinModules);

function isNodeBuiltin(id: string): boolean {
  if (id.startsWith("node:")) return true;
  if (BUILTIN_SET.has(id)) return true;
  const slashIdx = id.indexOf("/");
  if (slashIdx > 0) {
    return BUILTIN_SET.has(id.slice(0, slashIdx));
  }
  return false;
}

function matchExternalizeDep(id: string, pattern: string | RegExp): boolean {
  if (typeof pattern === "string") {
    return id === pattern || id.startsWith(`${pattern}/`);
  }
  pattern.lastIndex = 0;
  return pattern.test(id);
}

export function setExternals(
  resolver: Resolver,
  options: ExtendedResolvedOptions,
  _config?: UserConfig,
): ExternalsSetup {
  const globalObject: Record<string, string> = {};

  const externalFn: ExternalFn = (id, importer, isResolved) => {
    if (options.command === "build" && options.nodeBuiltins && isNodeBuiltin(id)) {
      return true as unknown as External;
    }

    if (options.externalizeDeps?.some((dep) => matchExternalizeDep(id, dep))) {
      return true as unknown as External;
    }

    for (const hook of options.externals) {
      const res = hook(id, importer, isResolved);
      if (res === undefined) continue;
      if (typeof res === "string") {
        globalObject[id] = res;
      }
      return res;
    }

    return undefined;
  };

  resolver.resetHooks();
  resolver.useHook(externalFn);

  return {
    externalFn,
    globalObject,
  };
}
