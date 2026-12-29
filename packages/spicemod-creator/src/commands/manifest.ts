import { relative, resolve } from "node:path";

import { Command, Option } from "commander";
import * as v from "valibot";

import { templateTypes } from "@/choices";
import { getEnName, resolveSpicetifyConfig } from "@/config";
import type {
  ResolvedSpicetifyConfig,
  SpicetifyPluginOptions,
  SpicetifyType,
} from "@/config/schema";
import { CHECK, CROSS, DOCS_LINK, WARN } from "@/constants";
import { env } from "@/env";
import {
  collectWorkspaceManifestFragments,
  generateMarketplaceManifest,
  resolveRepoRoot,
  validateMarketplaceManifestFile,
} from "@/marketplace";
import { pc } from "@/utils/common";
import { logger } from "@/utils/logger";
import { normalizePosix } from "@/utils/path";
import { safeParse } from "@/utils/schema";
import { resolveViteSpicetifyProject } from "@/utils/vite-config";

const TOPIC_BY_TYPE: Record<SpicetifyType, string> = {
  extension: "spicetify-extensions",
  theme: "spicetify-themes",
  "custom-app": "spicetify-apps",
};

const ManifestCliOptionsSchema = v.object({
  check: v.optional(v.boolean()),
  collect: v.optional(v.boolean()),
  dryRun: v.optional(v.boolean()),
  merge: v.optional(v.boolean()),
  file: v.optional(v.string()),
  outDir: v.optional(v.string()),
  type: v.optional(v.picklist(templateTypes)),
  name: v.optional(v.string()),
  description: v.optional(v.string()),
  preview: v.optional(v.string()),
  main: v.optional(v.string()),
  usercss: v.optional(v.string()),
  schemes: v.optional(v.string()),
  readme: v.optional(v.string()),
  branch: v.optional(v.union([v.string(), v.boolean()])),
  tag: v.optional(v.array(v.string())),
  include: v.optional(v.array(v.string())),
  baseUrl: v.optional(v.string()),
});

function buildTypeOverrideConfig(
  meta: ResolvedSpicetifyConfig,
  explicitType: SpicetifyType,
): SpicetifyPluginOptions {
  return {
    name: explicitType === "custom-app" ? meta.name : getEnName(meta.name),
    outDir: meta.outDir,
    format: meta.format,
    react: meta.react,
    externals: meta.externals,
    copy: meta.copy,
    apply: meta.apply,
    verbose: meta.verbose,
    serverConfig: meta.serverConfig,
    marketplace: meta.marketplace,
    type: explicitType,
  };
}

export async function resolveManifestProjectConfig(
  cwd: string,
  explicitType?: SpicetifyType,
): Promise<ResolvedSpicetifyConfig> {
  const project = await resolveViteSpicetifyProject(cwd, "build");
  const meta = project?.meta;
  if (!meta) {
    return resolveSpicetifyConfig(cwd, { type: explicitType ?? "extension" });
  }
  if (!explicitType || explicitType === meta.type) {
    return meta;
  }
  return resolveSpicetifyConfig(cwd, buildTypeOverrideConfig(meta, explicitType));
}

type ManifestCliOptions = v.InferOutput<typeof ManifestCliOptionsSchema>;

const DIRECT_MARKETPLACE_KEYS = [
  "name",
  "description",
  "preview",
  "main",
  "usercss",
  "schemes",
  "readme",
  "branch",
  "include",
  "baseUrl",
] as const;

function mergeCliMarketplaceConfig(
  baseConfig: ResolvedSpicetifyConfig,
  opts: ManifestCliOptions,
): ResolvedSpicetifyConfig {
  const overrides: Record<string, unknown> = {
    ...baseConfig.marketplace,
    enabled: true,
  };

  for (const key of DIRECT_MARKETPLACE_KEYS) {
    if (opts[key] !== undefined) {
      overrides[key] = opts[key];
    }
  }
  if (opts.file) overrides.outFile = opts.file;
  if (opts.tag) overrides.tags = opts.tag;
  if (opts.merge) overrides.mode = "merge";

  return {
    ...baseConfig,
    marketplace: overrides as ResolvedSpicetifyConfig["marketplace"],
  };
}

function reportManifestDiagnostics(
  warnings: string[],
  errors: string[],
  failed: boolean,
  failureHeader: string,
): boolean {
  for (const warning of warnings) {
    console.error(`${WARN} ${pc.yellow(warning)}`);
  }

  if (!failed) return false;

  console.error(pc.red(`${CROSS} ${failureHeader}`));
  for (const error of errors) {
    console.error(pc.red(`  - ${error}`));
  }
  process.exitCode = 1;
  return true;
}

function runManifestCheck(cwd: string, repoRoot: string, file?: string): void {
  const targetPath = file ? resolve(cwd, file) : resolve(repoRoot, "manifest.json");
  const result = validateMarketplaceManifestFile(targetPath, repoRoot);

  if (
    reportManifestDiagnostics(
      result.warnings,
      result.errors,
      !result.valid,
      "Marketplace manifest validation failed:",
    )
  ) {
    return;
  }

  if (!env.quiet) {
    const relTarget = normalizePosix(relative(cwd, targetPath)) || "manifest.json";
    console.log(
      pc.green(
        `${CHECK} ${relTarget} is valid (${result.entriesCount} ${result.entriesCount === 1 ? "entry" : "entries"}).`,
      ),
    );
  }
}

function getManifestFlagConflict(opts: ManifestCliOptions): string | undefined {
  if (!opts.check) return undefined;
  const conflicts: string[] = [];
  if (opts.collect) conflicts.push("--collect");
  if (opts.dryRun) conflicts.push("--dry-run");
  if (opts.merge) conflicts.push("--merge");
  if (conflicts.length === 0) return undefined;
  return `--check cannot be combined with ${conflicts.join(", ")}.`;
}

function runManifestCollect(cwd: string, repoRoot: string, opts: ManifestCliOptions): void {
  const outFileAbs = opts.file ? resolve(cwd, opts.file) : resolve(repoRoot, "manifest.json");
  const collected = collectWorkspaceManifestFragments({
    repoRoot,
    outFileAbs,
    outDir: opts.outDir,
    write: !opts.dryRun,
  });

  if (
    reportManifestDiagnostics(
      collected.warnings,
      collected.errors,
      collected.errors.length > 0 || !collected.content,
      "Failed to collect Marketplace manifest fragments:",
    )
  ) {
    return;
  }

  if (opts.dryRun) {
    console.log(collected.content);
    return;
  }

  if (!env.quiet) {
    const relOut = normalizePosix(relative(cwd, collected.outFileAbs)) || "manifest.json";
    console.log(
      pc.green(
        `${CHECK} Collected ${collected.fragmentFiles.length} fragment(s) into ${pc.bold(relOut)}`,
      ),
    );
  }
}

async function runManifestGenerate(cwd: string, opts: ManifestCliOptions): Promise<void> {
  const baseConfig = await resolveManifestProjectConfig(cwd, opts.type);
  const mergedConfig = mergeCliMarketplaceConfig(baseConfig, opts);
  const result = generateMarketplaceManifest({
    config: mergedConfig,
    viteRoot: cwd,
    write: !opts.dryRun,
  });

  if (
    reportManifestDiagnostics(
      result.warnings,
      result.errors,
      result.errors.length > 0 || !result.content,
      "Failed to generate Marketplace manifest:",
    )
  ) {
    return;
  }

  if (opts.dryRun) {
    console.log(result.content);
    return;
  }

  if (!env.quiet) {
    const relOut = normalizePosix(relative(cwd, result.outFileAbs)) || "manifest.json";
    console.log(pc.green(`${CHECK} Generated Marketplace manifest at ${pc.bold(relOut)}`));
    console.log(
      pc.dim(`  Ensure your public GitHub repo has topic tag: ${TOPIC_BY_TYPE[mergedConfig.type]}`),
    );
  }
}

export async function runManifestAction(rawOpts: unknown): Promise<void> {
  const opts = safeParse(ManifestCliOptionsSchema, rawOpts);
  const conflict = getManifestFlagConflict(opts);
  if (conflict) {
    console.error(pc.red(`${CROSS} ${conflict}`));
    process.exitCode = 1;
    return;
  }

  const cwd = process.cwd();
  const repoRoot = resolveRepoRoot(cwd);

  if (opts.check) {
    runManifestCheck(cwd, repoRoot, opts.file);
    return;
  }

  if (opts.collect) {
    runManifestCollect(cwd, repoRoot, opts);
    return;
  }

  await runManifestGenerate(cwd, opts);
}

const typeOption = new Option(
  "-t, --type <name>",
  "Project type (overrides vite.config when set)",
).choices(templateTypes);

export const manifestCommand = new Command("manifest")
  .description("Generate or validate Spicetify Marketplace manifest.json")
  .option("-c, --check", "Validate an existing manifest.json without writing")
  .option(
    "--collect",
    "Collect workspace marketplace.manifest.json fragments into root manifest.json",
  )
  .option("--out-dir <dir>", "Build output directory to scan for fragments (default: dist)")
  .option("-f, --file <path>", "Path to manifest.json (defaults to <repoRoot>/manifest.json)")
  .addOption(typeOption)
  .option("--name <name>", "Override Marketplace entry name")
  .option("--description <text>", "Override Marketplace description")
  .option("--preview <path>", "Preview image path or URL")
  .option("--main <path>", "Extension main .js file path or URL")
  .option("--usercss <path>", "Theme user.css file path or URL")
  .option("--schemes <path>", "Theme color.ini file path or URL")
  .option("--readme <path>", "README file path or URL")
  .option("--branch [name]", "Git branch name (auto-detects current branch when no name is given)")
  .option("--tag <tags...>", "Tags to show on the Marketplace card")
  .option("--include <urls...>", "Extension URLs to include with a theme")
  .option("--base-url <url>", "Hosted base URL (e.g. GitHub Pages /spice subpath) for built files")
  .option("--merge", "Merge into existing manifest.json as an array entry")
  .option("--dry-run", "Print generated manifest.json without writing to disk")
  .addHelpText(
    "after",
    `
Examples:
  $ sc manifest
  $ sc manifest --check
  $ sc manifest --dry-run
  $ sc manifest --base-url https://user.github.io/repo/spice --merge

Docs: ${DOCS_LINK}guides/publishing-to-marketplace/#cli-sc-manifest`,
  )
  .action(async (rawOpts) => {
    try {
      await runManifestAction(rawOpts);
    } catch (error) {
      logger.error(
        `${CROSS} Failed to generate Marketplace manifest: ${error instanceof Error ? error.message : String(error)}`,
      );
      process.exitCode = 1;
    }
  });
