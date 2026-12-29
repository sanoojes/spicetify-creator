import { existsSync } from "node:fs";
import { relative, resolve } from "node:path";

import { normalizePath, type Plugin, type ResolvedConfig, type Rolldown } from "vite";

import { findFirstGlobMatch } from "@/config";
import { PREVIEW_GLOBS, README_GLOBS, THEME_SCHEMES_GLOBS } from "@/config/globs";
import type { ResolvedSpicetifyConfig } from "@/config/schema";
import {
  composeManifestDocument,
  MARKETPLACE_FRAGMENT_FILE,
  resolveMarketplaceEntry,
  resolveMarketplaceManifestPath,
  resolveRepoRoot,
  serializeManifestDocument,
  writeMarketplaceManifestFile,
} from "@/marketplace";
import { isHttpUrl } from "@/marketplace/schema";
import { isPathInsideDir } from "@/utils/path";

type EnvBuildState = {
  completedOutputs: number;
  mainAbsPath?: string;
  userCssAbsPath?: string;
  builtThemeJsPath?: string;
  inMemoryPaths: Set<string>;
  pendingWrite?: {
    outFileAbs: string;
    doc: ReturnType<typeof composeManifestDocument>;
  };
};

type PluginBundleContext = {
  error: (message: string) => never;
  emitFile: (file: { type: "asset"; fileName: string; source: string }) => void;
};

function resetBundleAccumulators(state: EnvBuildState) {
  state.completedOutputs = 0;
  state.mainAbsPath = undefined;
  state.userCssAbsPath = undefined;
  state.builtThemeJsPath = undefined;
  state.inMemoryPaths.clear();
}

function getRelativeSubpath(targetAbs: string, dirAbs: string): string | undefined {
  if (!isPathInsideDir(dirAbs, targetAbs)) return undefined;
  return normalizePath(relative(dirAbs, targetAbs));
}

function recordBundleOutputs(
  state: EnvBuildState,
  cfg: ResolvedSpicetifyConfig,
  outDir: string,
  bundle: Record<string, Rolldown.OutputAsset | Rolldown.OutputChunk>,
): void {
  if (cfg.type === "custom-app") return;

  const entryChunk = Object.values(bundle).find(
    (item): item is Rolldown.OutputChunk => item.type === "chunk" && item.isEntry,
  );

  if (cfg.type === "extension") {
    if (entryChunk) {
      const absPath = resolve(outDir, entryChunk.fileName);
      state.inMemoryPaths.add(absPath);
      if (!state.mainAbsPath || absPath.endsWith(".js")) {
        state.mainAbsPath = absPath;
      }
    }
    return;
  }

  const cssAsset =
    (bundle["user.css"]?.type === "asset" ? bundle["user.css"] : undefined) ??
    Object.values(bundle).find(
      (item): item is Rolldown.OutputAsset =>
        item.type === "asset" && item.fileName.endsWith(".css"),
    );
  if (cssAsset) {
    const absCss = resolve(outDir, cssAsset.fileName);
    state.inMemoryPaths.add(absCss);
    state.userCssAbsPath = absCss;
  }

  if (entryChunk) {
    const absJs = resolve(outDir, entryChunk.fileName);
    state.inMemoryPaths.add(absJs);
    state.builtThemeJsPath = absJs;
  }
}

function getCollisionError(
  cfg: ResolvedSpicetifyConfig,
  outDir: string,
  outFileAbs: string,
  relToOutDir: string | undefined,
  publicDir: string | undefined,
): string | undefined {
  if (cfg.type === "custom-app" && outFileAbs === resolve(outDir, "manifest.json")) {
    return `Marketplace manifest path "${outFileAbs}" collides with the Spicetify custom-app runtime manifest.json in "${outDir}". Set marketplace.outFile to your repository root (or a different outDir).`;
  }
  if (relToOutDir && publicDir && existsSync(resolve(publicDir, relToOutDir))) {
    return `Marketplace manifest "${relToOutDir}" collides with an existing file in Vite publicDir ("${publicDir}"). Remove the static file or change marketplace.outFile.`;
  }
  return undefined;
}

function resolveManifestTarget(
  cfg: ResolvedSpicetifyConfig,
  viteRoot: string,
  outDir: string,
  publicDir: string | undefined,
  ctx: PluginBundleContext,
): { outFileAbs: string; relToOutDir: string | undefined; isFragment: boolean } {
  const repoRoot = resolveRepoRoot(viteRoot, cfg.marketplace?.rootDir);
  const isFragment = cfg.marketplace?.mode === "fragment";
  const outFileAbs = isFragment
    ? resolve(outDir, MARKETPLACE_FRAGMENT_FILE)
    : resolveMarketplaceManifestPath(viteRoot, repoRoot, cfg.marketplace);
  const relToOutDir = getRelativeSubpath(outFileAbs, outDir);
  const collisionError = getCollisionError(cfg, outDir, outFileAbs, relToOutDir, publicDir);
  if (collisionError) {
    ctx.error(collisionError);
  }
  return { outFileAbs, relToOutDir, isFragment };
}

function emitOrQueueManifest(params: {
  ctx: PluginBundleContext;
  state: EnvBuildState;
  outFileAbs: string;
  relToOutDir: string | undefined;
  doc: ReturnType<typeof composeManifestDocument>;
  bundle: Record<string, Rolldown.OutputAsset | Rolldown.OutputChunk>;
  isWrite: boolean;
}): void {
  const { ctx, state, outFileAbs, relToOutDir, doc, bundle, isWrite } = params;
  if (relToOutDir) {
    if (bundle[relToOutDir]) {
      ctx.error(
        `Marketplace manifest "${relToOutDir}" collides with an existing emitted bundle file.`,
      );
    }
    ctx.emitFile({
      type: "asset",
      fileName: relToOutDir,
      source: serializeManifestDocument(doc),
    });
    return;
  }
  if (isWrite) {
    state.pendingWrite = { outFileAbs, doc };
  }
}

function finalizeMarketplaceEntry(params: {
  cfg: ResolvedSpicetifyConfig;
  viteRoot: string;
  outDir: string;
  collected: {
    mainAbsPath?: string;
    userCssAbsPath?: string;
    builtThemeJsPath?: string;
    inMemoryPaths: Set<string>;
  };
  logger: ResolvedConfig["logger"] | undefined;
  ctx: PluginBundleContext;
}) {
  const { cfg, viteRoot, outDir, collected, logger, ctx } = params;
  const resolved = resolveMarketplaceEntry({
    config: cfg,
    viteRoot,
    outDir,
    builtMainPath: collected.mainAbsPath,
    builtUserCssPath: collected.userCssAbsPath,
    builtThemeJsPath: collected.builtThemeJsPath,
    inMemoryBundlePaths: collected.inMemoryPaths,
  });

  for (const warning of resolved.warnings) {
    logger?.warn(`[spicetify:marketplace] ${warning}`, { timestamp: true });
  }

  if (resolved.errors.length > 0 || !resolved.entry) {
    const details = resolved.errors.map((err) => `  - ${err}`).join("\n");
    const message = `Invalid Spicetify Marketplace manifest configuration:\n${details}`;
    if (cfg.marketplace?.strict !== false) ctx.error(message);
    logger?.warn(`[spicetify:marketplace] ${message}`, { timestamp: true });
    return undefined;
  }

  return resolved.entry;
}

export function marketplaceManifestPlugin(getConfig: () => ResolvedSpicetifyConfig): Plugin {
  let viteResolvedConfig: ResolvedConfig | undefined;
  let expectedOutputs = 1;
  const envStates = new WeakMap<object, EnvBuildState>();

  const getEnvState = (envKey: object): EnvBuildState => {
    let state = envStates.get(envKey);
    if (!state) {
      state = {
        completedOutputs: 0,
        inMemoryPaths: new Set(),
      };
      envStates.set(envKey, state);
    }
    return state;
  };

  return {
    name: "spicetify:marketplace-manifest",
    apply: "build",
    enforce: "post",

    configResolved(resolved) {
      viteResolvedConfig = resolved;
      const output = resolved.build.rolldownOptions?.output;
      const libFormats = resolved.build.lib ? resolved.build.lib.formats : undefined;
      expectedOutputs = Array.isArray(output)
        ? output.length
        : Array.isArray(libFormats)
          ? libFormats.length
          : 1;
    },

    buildStart() {
      const cfg = getConfig();
      if (!cfg.marketplace?.enabled) return;

      const viteRoot = viteResolvedConfig?.root ?? process.cwd();
      const repoRoot = resolveRepoRoot(viteRoot, cfg.marketplace.rootDir);
      const roots = repoRoot !== viteRoot ? [viteRoot, repoRoot] : [viteRoot];

      const watchCandidates = new Set<string>(roots.map((dir) => resolve(dir, "package.json")));

      const addLocalCandidate = (explicit: string | undefined, globs: string[]) => {
        if (explicit) {
          if (!isHttpUrl(explicit)) {
            for (const dir of roots) watchCandidates.add(resolve(dir, explicit));
          }
          return;
        }
        for (const dir of roots) {
          const match = findFirstGlobMatch(globs, dir);
          if (match) {
            watchCandidates.add(match);
            return;
          }
        }
      };

      addLocalCandidate(cfg.marketplace.preview, PREVIEW_GLOBS);
      addLocalCandidate(cfg.marketplace.readme, README_GLOBS);
      if (cfg.type === "theme") {
        if (cfg.schemes) watchCandidates.add(cfg.schemes);
        addLocalCandidate(cfg.marketplace.schemes, THEME_SCHEMES_GLOBS);
      }

      for (const file of watchCandidates) {
        if (existsSync(file)) {
          this.addWatchFile(file);
        }
      }
    },

    generateBundle(outputOptions, bundle, isWrite) {
      const cfg = getConfig();
      if (!cfg.marketplace?.enabled) return;

      const state = getEnvState(this.environment);
      state.completedOutputs += 1;

      const viteRoot = viteResolvedConfig?.root ?? process.cwd();
      const outDir =
        outputOptions.dir ?? resolve(viteRoot, viteResolvedConfig?.build.outDir ?? "dist");

      recordBundleOutputs(state, cfg, outDir, bundle);
      if (state.completedOutputs < expectedOutputs) return;

      const collected = {
        mainAbsPath: state.mainAbsPath,
        userCssAbsPath: state.userCssAbsPath,
        builtThemeJsPath: state.builtThemeJsPath,
        inMemoryPaths: new Set(state.inMemoryPaths),
      };
      resetBundleAccumulators(state);

      const { outFileAbs, relToOutDir, isFragment } = resolveManifestTarget(
        cfg,
        viteRoot,
        outDir,
        viteResolvedConfig?.publicDir,
        this,
      );

      const entry = finalizeMarketplaceEntry({
        cfg,
        viteRoot,
        outDir,
        collected,
        logger: viteResolvedConfig?.logger,
        ctx: this,
      });
      if (!entry) return;

      const doc = composeManifestDocument(entry, outFileAbs, {
        mode: isFragment ? "single" : cfg.marketplace.mode,
        extraEntries: cfg.marketplace.entries,
      });
      emitOrQueueManifest({ ctx: this, state, outFileAbs, relToOutDir, doc, bundle, isWrite });
    },

    writeBundle() {
      const state = envStates.get(this.environment);
      if (!state?.pendingWrite) return;

      const { outFileAbs, doc } = state.pendingWrite;
      state.pendingWrite = undefined;
      writeMarketplaceManifestFile(outFileAbs, doc);
      viteResolvedConfig?.logger.info(
        `[spicetify:marketplace] Generated ${normalizePath(relative(viteResolvedConfig.root, outFileAbs)) || outFileAbs}`,
        { timestamp: true },
      );
    },

    closeBundle(error) {
      if (error) {
        envStates.delete(this.environment);
      }
    },
  };
}
