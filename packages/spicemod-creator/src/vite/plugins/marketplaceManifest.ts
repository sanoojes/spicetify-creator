import { existsSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

import { normalizePath, type Plugin, type ResolvedConfig, type Rolldown } from "vite";

import { findFirstGlobMatch } from "@/config";
import { PREVIEW_GLOBS, README_GLOBS, THEME_SCHEMES_GLOBS } from "@/config/globs";
import type { ResolvedSpicetifyConfig } from "@/config/schema";
import {
  composeManifestDocument,
  resolveMarketplaceEntry,
  resolveMarketplaceManifestPath,
  resolveRepoRoot,
  serializeManifestDocument,
  writeMarketplaceManifestFile,
} from "@/marketplace";
import { isHttpUrl } from "@/marketplace/schema";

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

function resetBundleAccumulators(state: EnvBuildState) {
  state.completedOutputs = 0;
  state.mainAbsPath = undefined;
  state.userCssAbsPath = undefined;
  state.builtThemeJsPath = undefined;
  state.inMemoryPaths.clear();
}

function isInsideDir(targetAbs: string, dirAbs: string): string | undefined {
  const rel = normalizePath(relative(dirAbs, targetAbs));
  if (!rel || rel === "." || rel.startsWith("..") || isAbsolute(rel)) {
    return undefined;
  }
  return rel;
}

function recordBundleOutputs(
  state: EnvBuildState,
  cfg: ResolvedSpicetifyConfig,
  outDir: string,
  bundle: Record<string, Rolldown.OutputAsset | Rolldown.OutputChunk>,
): void {
  if (cfg.type === "extension") {
    const entryChunk = Object.values(bundle).find(
      (item): item is Rolldown.OutputChunk => item.type === "chunk" && item.isEntry,
    );
    if (entryChunk) {
      const absPath = resolve(outDir, entryChunk.fileName);
      state.inMemoryPaths.add(absPath);
      if (!state.mainAbsPath || absPath.endsWith(".js")) {
        state.mainAbsPath = absPath;
      }
    }
    return;
  }

  if (cfg.type !== "theme") return;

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

  const entryChunk = Object.values(bundle).find(
    (item): item is Rolldown.OutputChunk => item.type === "chunk" && item.isEntry,
  );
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

      const watchCandidates = new Set<string>([
        resolve(viteRoot, "package.json"),
        ...(repoRoot !== viteRoot ? [resolve(repoRoot, "package.json")] : []),
      ]);

      const addLocalCandidate = (explicit: string | undefined, globs: string[]) => {
        if (explicit) {
          if (!isHttpUrl(explicit)) {
            watchCandidates.add(resolve(viteRoot, explicit));
            watchCandidates.add(resolve(repoRoot, explicit));
          }
          return;
        }
        const match =
          findFirstGlobMatch(globs, viteRoot) ??
          (repoRoot !== viteRoot ? findFirstGlobMatch(globs, repoRoot) : undefined);
        if (match) watchCandidates.add(match);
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

      if (state.completedOutputs < expectedOutputs) {
        return;
      }

      const collectedMain = state.mainAbsPath;
      const collectedCss = state.userCssAbsPath;
      const collectedThemeJs = state.builtThemeJsPath;
      const collectedInMemory = new Set(state.inMemoryPaths);
      resetBundleAccumulators(state);

      const repoRoot = resolveRepoRoot(viteRoot, cfg.marketplace.rootDir);
      const outFileAbs = resolveMarketplaceManifestPath(viteRoot, repoRoot, cfg.marketplace);
      const relToOutDir = isInsideDir(outFileAbs, outDir);
      const collisionError = getCollisionError(
        cfg,
        outDir,
        outFileAbs,
        relToOutDir,
        viteResolvedConfig?.publicDir,
      );
      if (collisionError) {
        this.error(collisionError);
      }

      const resolved = resolveMarketplaceEntry({
        config: cfg,
        viteRoot,
        outDir,
        builtMainPath: collectedMain,
        builtUserCssPath: collectedCss,
        builtThemeJsPath: collectedThemeJs,
        inMemoryBundlePaths: collectedInMemory,
      });

      const log = viteResolvedConfig?.logger;
      for (const warning of resolved.warnings) {
        log?.warn(`[spicetify:marketplace] ${warning}`, { timestamp: true });
      }

      if (resolved.errors.length > 0 || !resolved.entry) {
        const details = resolved.errors.map((err) => `  - ${err}`).join("\n");
        const message = `Invalid Spicetify Marketplace manifest configuration:\n${details}`;
        if (cfg.marketplace.strict !== false) {
          this.error(message);
        } else {
          log?.warn(`[spicetify:marketplace] ${message}`, { timestamp: true });
          return;
        }
      }

      const doc = composeManifestDocument(resolved.entry, outFileAbs, {
        mode: cfg.marketplace.mode,
        extraEntries: cfg.marketplace.entries,
      });

      if (relToOutDir) {
        if (bundle[relToOutDir]) {
          this.error(
            `Marketplace manifest "${relToOutDir}" collides with an existing emitted bundle file.`,
          );
        }
        this.emitFile({
          type: "asset",
          fileName: relToOutDir,
          source: serializeManifestDocument(doc),
        });
      } else if (isWrite) {
        state.pendingWrite = {
          outFileAbs,
          doc,
        };
      }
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
