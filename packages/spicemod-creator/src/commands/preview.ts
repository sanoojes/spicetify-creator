import { relative, resolve } from "node:path";

import { Command, Option } from "commander";
import * as v from "valibot";
import type { ResolvedConfig } from "vite";

import { resolveSpicetifyConfig } from "@/config";
import type { ResolvedSpicetifyConfig } from "@/config/schema";
import { CHECK, CROSS, DOCS_LINK } from "@/constants";
import { env } from "@/env";
import { pc } from "@/utils/common";
import { createLogger } from "@/utils/logger";
import { normalizePosix, validateColorScheme } from "@/utils/path";
import { safeParse } from "@/utils/schema";
import { getSpicetifyConfig } from "@/utils/spicetify";
import {
  applySpicetifyChanges,
  collectBuiltSpicetifyArtifacts,
  copyEntriesToSpicetifyDir,
  resolveDestinationDir,
  resolveSpicetifyIdentifier,
} from "@/utils/spicetify/apply";
import { formatSpicetifyError } from "@/utils/spicetify/backupState";
import {
  applyPreviewSpicetifyConfig,
  cleanupStaleHmrForProject,
  deletePreviewBackup,
  findActivePreviewEntries,
  findProjectPreviewTarget,
  restorePreviewByKindAndId,
  savePreviewBackup,
} from "@/utils/spicetify/preview";
import { resolveViteSpicetifyProject } from "@/utils/vite-config";
import { runWithoutSpicetifySideEffects } from "@/vite/sideEffectGuard";

const PreviewCliOptionsSchema = v.object({
  build: v.optional(v.boolean()),
  outDir: v.optional(v.string()),
  config: v.optional(v.string()),
  mode: v.optional(v.string()),
  colorScheme: v.optional(v.string()),
  clear: v.optional(v.boolean()),
  remove: v.optional(v.boolean()),
  all: v.optional(v.boolean()),
});

type PreviewOptions = v.InferOutput<typeof PreviewCliOptionsSchema> & {
  root?: string;
};

async function resolvePreviewProject(
  root: string,
  options: { configFile?: string; mode: string; outDir?: string },
): Promise<{ spicetifyConfig: ResolvedSpicetifyConfig; outDirAbs: string }> {
  const project = await resolveViteSpicetifyProject(root, "build", {
    configFile: options.configFile,
    mode: options.mode,
    outDir: options.outDir,
    defaultEnv: "production",
  });

  if (project?.meta) {
    const { resolvedVite, meta } = project;
    const outDirAbs = options.outDir
      ? resolve(root, options.outDir)
      : (meta.outDir ?? resolve(resolvedVite.root, resolvedVite.build.outDir));
    return { spicetifyConfig: meta, outDirAbs };
  }

  const spicetifyConfig = resolveSpicetifyConfig(
    root,
    options.outDir ? { outDir: options.outDir } : undefined,
  );
  const outDirAbs = options.outDir
    ? resolve(root, options.outDir)
    : (spicetifyConfig.outDir ?? resolve(root, "dist"));

  return { spicetifyConfig, outDirAbs };
}

function resolveFallbackPreviewProject(
  root: string,
  outDir?: string,
): { spicetifyConfig: ResolvedSpicetifyConfig; outDirAbs: string } {
  const spicetifyConfig = resolveSpicetifyConfig(root, outDir ? { outDir } : undefined);
  const outDirAbs = outDir
    ? resolve(root, outDir)
    : (spicetifyConfig.outDir ?? resolve(root, "dist"));
  return { spicetifyConfig, outDirAbs };
}

async function buildPreviewProject(
  root: string,
  options: PreviewOptions,
  mode: string,
): Promise<{ spicetifyConfig: ResolvedSpicetifyConfig; outDirAbs: string }> {
  const [{ build }, { getResolvedSpicetifyMetadata }] = await Promise.all([
    import("vite"),
    import("@/vite"),
  ]);

  let resolvedVite: ResolvedConfig | undefined;
  const capturePlugin = {
    name: "sc:preview-capture-config",
    configResolved(config: ResolvedConfig) {
      resolvedVite = config;
    },
  };

  await runWithoutSpicetifySideEffects(async () => {
    await build({
      root,
      ...(options.config ? { configFile: options.config } : {}),
      mode,
      ...(options.outDir ? { build: { outDir: options.outDir } } : {}),
      plugins: [capturePlugin],
    });
  });

  const meta =
    (resolvedVite ? getResolvedSpicetifyMetadata(resolvedVite.root) : undefined) ??
    getResolvedSpicetifyMetadata(root);
  if (meta && resolvedVite) {
    const outDirAbs = options.outDir
      ? resolve(root, options.outDir)
      : (meta.outDir ?? resolve(resolvedVite.root, resolvedVite.build.outDir));
    return { spicetifyConfig: meta, outDirAbs };
  }

  return resolveFallbackPreviewProject(root, options.outDir);
}

function logMessage(message: string): void {
  if (!env.quiet) console.log(message);
}

async function clearPreview(
  root: string,
  options: PreviewOptions,
  mode: string,
  logger: ReturnType<typeof createLogger>,
): Promise<void> {
  let entries: ReturnType<typeof findActivePreviewEntries>;
  let clearedMessage: string;

  if (options.all) {
    entries = findActivePreviewEntries();
    if (entries.length === 0) {
      logMessage(pc.blue("No active previews found to remove."));
      return;
    }
    const names = entries.map((e) => e.id).join(", ");
    clearedMessage = `${CHECK} Cleared preview(s) (${names}) and restored Spicetify.`;
  } else {
    const { spicetifyConfig } = await resolvePreviewProject(root, {
      configFile: options.config,
      mode,
    });
    const target = findProjectPreviewTarget(spicetifyConfig);
    if (!target) {
      const { identifier } = resolveSpicetifyIdentifier(spicetifyConfig);
      logMessage(pc.blue(`No active preview found for ${spicetifyConfig.type} "${identifier}".`));
      return;
    }
    entries = [target];
    clearedMessage = `${CHECK} Cleared preview (${spicetifyConfig.type}: ${pc.bold(target.id)}) and restored previous Spicetify settings.`;
  }

  for (const entry of entries) {
    restorePreviewByKindAndId(entry.kind, entry.id, { deleteBackup: false });
  }
  if (!applySpicetifyChanges(logger)) {
    throw new Error("spicetify apply failed.");
  }
  for (const entry of entries) {
    deletePreviewBackup(entry.kind, entry.id);
  }

  logMessage(pc.green(clearedMessage));
}

async function applyPreviewWithRollback(params: {
  root: string;
  outDirAbs: string;
  destDir: string;
  entries: ReturnType<typeof collectBuiltSpicetifyArtifacts>["entries"];
  spiceConfig: Awaited<ReturnType<typeof getSpicetifyConfig>>;
  spicetifyConfig: ResolvedSpicetifyConfig;
  identifier: string;
  validatedColorScheme: string | undefined;
  hadExistingBackup: boolean;
  logger: ReturnType<typeof createLogger>;
}): Promise<void> {
  const {
    root,
    outDirAbs,
    destDir,
    entries,
    spiceConfig,
    spicetifyConfig,
    identifier,
    validatedColorScheme,
    hadExistingBackup,
    logger,
  } = params;

  try {
    if (!(await copyEntriesToSpicetifyDir(entries, destDir, logger))) {
      throw new Error(`Failed to copy built files to "${destDir}".`);
    }

    if (!env.quiet) {
      const relOutDir = normalizePosix(relative(root, outDirAbs)) || "dist";
      const fileNames = entries.map((e) => e.fileName).join(", ");
      console.log(
        pc.green(`${CHECK} Copied ${fileNames} from ${pc.bold(relOutDir)} to ${pc.bold(destDir)}`),
      );
    }

    applyPreviewSpicetifyConfig(spiceConfig, spicetifyConfig, identifier, validatedColorScheme);
    if (!applySpicetifyChanges(logger)) {
      throw new Error("spicetify apply failed.");
    }
  } catch (error) {
    if (!hadExistingBackup) {
      const created = findProjectPreviewTarget(spicetifyConfig);
      if (created) {
        try {
          restorePreviewByKindAndId(created.kind, created.id);
        } catch (rollbackError) {
          logger.warn(
            `Rollback failed after preview error: ${formatSpicetifyError(rollbackError)}`,
          );
        }
      }
    }
    throw error;
  }
}

function logPreviewSuccess(
  spicetifyConfig: ResolvedSpicetifyConfig,
  identifier: string,
  validatedColorScheme: string | undefined,
): void {
  if (env.quiet) return;

  const activeScheme =
    spicetifyConfig.type === "theme"
      ? (validatedColorScheme ?? spicetifyConfig.colorScheme)
      : undefined;
  const schemeSuffix = activeScheme ? `, color_scheme: ${pc.bold(activeScheme)}` : "";
  console.log(
    pc.green(
      `${CHECK} Preview applied (${spicetifyConfig.type}: ${pc.bold(identifier)}${schemeSuffix}).`,
    ),
  );
  console.log(
    pc.dim(
      "Run `sc preview --clear` to remove the preview and restore previous Spicetify settings.",
    ),
  );
}

export async function previewProject(options: PreviewOptions = {}): Promise<void> {
  const logger = createLogger("preview");
  const root = resolve(options.root ?? process.cwd());
  const mode = options.mode ?? "production";

  if (env.skipSpicetify) {
    throw new Error("Spicetify preview is disabled because SPICETIFY_SKIP or CI is set.");
  }

  if (options.clear || options.remove) {
    await clearPreview(root, options, mode, logger);
    return;
  }

  if (options.all) {
    throw new Error("--all can only be used with --clear / --remove.");
  }

  const validatedColorScheme =
    options.colorScheme !== undefined ? validateColorScheme(options.colorScheme) : undefined;

  const { spicetifyConfig, outDirAbs } = options.build
    ? await buildPreviewProject(root, options, mode)
    : await resolvePreviewProject(root, {
        configFile: options.config,
        mode,
        outDir: options.outDir,
      });

  const { slug } = resolveSpicetifyIdentifier(spicetifyConfig);
  const { identifier, entries } = collectBuiltSpicetifyArtifacts(spicetifyConfig, outDirAbs);

  const hadExistingBackup = Boolean(findProjectPreviewTarget(spicetifyConfig));
  await cleanupStaleHmrForProject(spicetifyConfig.type, slug);

  const spiceConfig = await getSpicetifyConfig();
  savePreviewBackup(spiceConfig, spicetifyConfig, identifier);

  const destDir = resolveDestinationDir(spicetifyConfig.type, identifier);
  await applyPreviewWithRollback({
    root,
    outDirAbs,
    destDir,
    entries,
    spiceConfig,
    spicetifyConfig,
    identifier,
    validatedColorScheme,
    hadExistingBackup,
    logger,
  });

  logPreviewSuccess(spicetifyConfig, identifier, validatedColorScheme);
}

export const previewCommand = new Command("preview")
  .description("Copy built Spicetify artifacts to Spicetify directories and apply them locally")
  .argument("[root]", "Project root directory")
  .option("-b, --build", "Run vite build before previewing")
  .option("--out-dir <dir>", "Override build output directory")
  .addOption(new Option("--outDir <dir>", "Alias for --out-dir").hideHelp())
  .option("-c, --config <file>", "Use specified Vite config file")
  .option("-m, --mode <mode>", "Set Vite env mode", "production")
  .option("--color-scheme <name>", "Override theme color_scheme when applying")
  .option("--clear", "Remove an applied preview and restore previous Spicetify settings")
  .option("--remove", "Alias for --clear")
  .option("-a, --all", "Remove all active previews (use with --clear)")
  .addHelpText(
    "after",
    `
Examples:
  $ sc preview
  $ sc preview --build
  $ sc preview --build --color-scheme Dark
  $ sc preview --clear
  $ sc preview --clear --all

Docs: ${DOCS_LINK}guides/building-and-spicetify/#preview`,
  )
  .action(async (rootArg, rawOpts) => {
    try {
      const opts = safeParse(PreviewCliOptionsSchema, rawOpts);
      await previewProject({
        ...opts,
        root: rootArg,
      });
    } catch (error) {
      console.error(pc.red(`${CROSS} Preview failed: ${formatSpicetifyError(error)}`));
      process.exitCode = 1;
    }
  });
