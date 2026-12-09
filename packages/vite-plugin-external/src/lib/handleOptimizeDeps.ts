import type { Rolldown } from "vite";

import { CONVERT_PLUGIN_NAME, PLUGIN_NAME, ROLLUP_EXTERNAL_PREFIX } from "../common/constants";
import type { Resolver } from "../common/Resolver";
import type { PluginContext } from "../types/_context";

export const METADATA_PLUGIN_NAME = `${PLUGIN_NAME}:optimize-deps-metadata`;

function shouldSkipId(id: string): boolean {
  return id.startsWith("\0") || id.startsWith("/@") || id.startsWith(ROLLUP_EXTERNAL_PREFIX);
}

export function setOptimizeDeps(resolver: Resolver, ctx: PluginContext): Rolldown.Plugin[] {
  const convertPlugin: Rolldown.Plugin = {
    name: CONVERT_PLUGIN_NAME,
    resolveId(id, importer) {
      if (shouldSkipId(id)) return undefined;
      const result = resolver.resolve(id, importer, false);
      if (result === true) {
        return { id, external: true };
      }
      if (typeof result === "string") {
        return { id: result };
      }
      return undefined;
    },
  };

  const metadataPlugin: Rolldown.Plugin = {
    name: METADATA_PLUGIN_NAME,
    buildEnd() {
      void ctx.devServer;
      resolver.flushMetadata();
    },
  };

  return [convertPlugin, metadataPlugin];
}
