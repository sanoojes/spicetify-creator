import { readFileSync } from "node:fs";
import { basename, extname, relative, resolve } from "node:path";

import { globSync } from "tinyglobby";
import * as v from "valibot";

import {
  ENTRY_MAP,
  ICON_ACTIVE_GLOBS,
  ICON_GLOBS,
  THEME_SCHEMES_GLOBS,
  type EntryType,
} from "@/config/globs";
import {
  ResolvedConfigSchema,
  type ResolvedSpicetifyConfig,
  type SpicetifyExternals,
  type SpicetifyOutputFormat,
  type SpicetifyPluginOptions,
  type SpicetifyType,
} from "@/config/schema";
import { SPICETIFY_EXTERNALS } from "@/constants";
import { isHttpUrl } from "@/marketplace/schema";
import { pc, urlSlugify } from "@/utils/common";
import { createLogger } from "@/utils/logger";
import { isPathInsideDir, normalizePosix } from "@/utils/path";

const logger = createLogger("config");

export type PackageAuthor = string | { name?: string; url?: string; email?: string };

export type PackageMeta = {
  name?: string;
  description?: string;
  keywords?: string[];
  author?: PackageAuthor;
  contributors?: PackageAuthor[];
  repository?: string | { type?: string; url?: string };
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

export const getEnName = (configName: ResolvedSpicetifyConfig["name"]): string =>
  typeof configName === "string" ? configName : configName.en;

export function getPackageMeta(cwd: string): PackageMeta {
  const pkgPath = resolve(cwd, "package.json");
  try {
    return JSON.parse(readFileSync(pkgPath, "utf-8")) as PackageMeta;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      logger.warn(`Failed to read ${pkgPath}: ${err instanceof Error ? err.message : String(err)}`);
    }
    return {};
  }
}

export function findFirstGlobMatch(globs: string[], cwd: string): string | undefined {
  for (const glob of globs) {
    const matches = globSync(glob, { cwd, absolute: true });
    if (matches.length > 0 && matches[0]) return matches[0];
  }
  return undefined;
}

function resolveDefaultEntry(cwd: string, type: EntryType): string {
  const globs = ENTRY_MAP[type];
  const match = findFirstGlobMatch(globs, cwd);
  if (match) return match;

  const displayType = {
    js: "JavaScript/TypeScript",
    css: "CSS/Stylesheet",
    "js-app-only": "JavaScript/TypeScript (Custom App)",
    "js-extension-only": "JavaScript/TypeScript (Extension)",
  }[type];

  const expectedFiles = globs.map((g) => `  - ${g}`).join("\n");

  throw new Error(
    `No ${displayType} entry file found in your project.\n` +
      `Please create one of the following files:\n${expectedFiles}`,
  );
}

function resolveConfigEntries(type: SpicetifyType, cwd: string) {
  if (type === "theme") {
    return {
      js: resolveDefaultEntry(cwd, "js"),
      css: resolveDefaultEntry(cwd, "css"),
    };
  }

  if (type === "custom-app") {
    return {
      app: resolveDefaultEntry(cwd, "js-app-only"),
      extension: findFirstGlobMatch(ENTRY_MAP["js-extension-only"], cwd),
    };
  }

  return resolveDefaultEntry(cwd, "js");
}

function resolveDefaultIcon(cwd: string): string {
  const match = findFirstGlobMatch(ICON_GLOBS, cwd);
  if (match) return match;

  const expectedFiles = ICON_GLOBS.map((g) => `  - ${g}`).join("\n");

  throw new Error(
    `No icon file found in your project.\n` +
      `Please create one of the following files:\n${expectedFiles}`,
  );
}

function resolveActiveIcon(cwd: string): string | undefined {
  return findFirstGlobMatch(ICON_ACTIVE_GLOBS, cwd);
}

function allocateUniqueFileName(
  baseName: string,
  ext: string,
  usedNamesLower: Set<string>,
): string {
  let candidate = `${baseName}.${ext}`;
  let suffix = 2;
  while (usedNamesLower.has(candidate.toLowerCase())) {
    candidate = `${baseName}-${suffix}.${ext}`;
    suffix += 1;
  }
  usedNamesLower.add(candidate.toLowerCase());
  return candidate;
}

function createUsedNamesSet(seed?: Iterable<string>): Set<string> {
  const used = new Set<string>(["index.js", "manifest.json", "style.css"]);
  if (seed) {
    for (const item of seed) {
      used.add(item.toLowerCase());
    }
  }
  return used;
}

export type CustomAppExtraEntryOutput = {
  entry: string;
  fileName: string;
};

export function getCustomAppExtensionEntries(
  entry: Extract<ResolvedSpicetifyConfig, { type: "custom-app" }>["entry"],
): string[] {
  if (!entry.extension) return [];
  return Array.isArray(entry.extension) ? entry.extension : [entry.extension];
}

export function getCustomAppSubfileEntries(
  entry: Extract<ResolvedSpicetifyConfig, { type: "custom-app" }>["entry"],
): string[] {
  return entry.subfiles ?? [];
}

/**
 * Resolves output filenames for custom-app startup extensions.
 * Note: a single string `entry.extension` always emits `extension.<ext>`, whereas
 * an array `entry.extension` (including a 1-element array) emits `<slugified-stem>.<ext>`.
 */
export function resolveCustomAppExtensionOutputs(
  config: Extract<ResolvedSpicetifyConfig, { type: "custom-app" }>,
  extOverride?: "js" | "mjs",
): CustomAppExtraEntryOutput[] {
  const entries = getCustomAppExtensionEntries(config.entry);
  if (entries.length === 0) return [];

  const ext = extOverride ?? getOutputFormatInfo(config.format).ext;
  if (!Array.isArray(config.entry.extension)) {
    return [{ entry: entries[0]!, fileName: `extension.${ext}` }];
  }

  const usedNames = createUsedNamesSet();
  return entries.map((entryPath) => {
    const stem = basename(entryPath, extname(entryPath));
    const baseName = urlSlugify(stem) || "extension";
    return {
      entry: entryPath,
      fileName: allocateUniqueFileName(baseName, ext, usedNames),
    };
  });
}

export function resolveCustomAppSubfileOutputs(
  config: Extract<ResolvedSpicetifyConfig, { type: "custom-app" }>,
  root: string,
  usedNamesSeed?: Iterable<string>,
): CustomAppExtraEntryOutput[] {
  const entries = getCustomAppSubfileEntries(config.entry);
  if (entries.length === 0) return [];

  const resolvedRoot = resolve(root);
  const usedNames = createUsedNamesSet(usedNamesSeed);

  return entries.map((entryPath) => {
    const isInsideRoot = isPathInsideDir(resolvedRoot, entryPath);
    const stem = basename(entryPath, extname(entryPath));

    let baseWithoutExt: string;
    if (isInsideRoot) {
      const rel = normalizePosix(relative(resolvedRoot, entryPath));
      const extLength = extname(rel).length;
      baseWithoutExt = extLength > 0 ? rel.slice(0, -extLength) : rel;
    } else {
      baseWithoutExt = `subfiles/${urlSlugify(stem) || "subfile"}`;
    }

    return {
      entry: entryPath,
      fileName: allocateUniqueFileName(baseWithoutExt, "js", usedNames),
    };
  });
}

function validateUniqueCustomAppEntries(
  config: Extract<ResolvedSpicetifyConfig, { type: "custom-app" }>,
): void {
  const seen = new Map<string, string>();
  const register = (entryPath: string, role: string) => {
    const key = normalizePosix(resolve(entryPath));
    const existing = seen.get(key);
    if (existing) {
      throw new Error(
        `Duplicate custom-app entry "${entryPath}" is listed in both ${existing} and ${role}.`,
      );
    }
    seen.set(key, role);
  };

  register(config.entry.app, "entry.app");
  for (const extEntry of getCustomAppExtensionEntries(config.entry)) {
    register(extEntry, "entry.extension");
  }
  for (const subfileEntry of getCustomAppSubfileEntries(config.entry)) {
    register(subfileEntry, "entry.subfiles");
  }
}

function detectReact(
  pkg: PackageMeta,
  entry:
    | string
    | { js: string; css: string }
    | { extension?: string | string[]; subfiles?: string[]; app: string },
): boolean {
  const hasReactDep = [pkg.dependencies, pkg.devDependencies, pkg.peerDependencies].some((deps) =>
    Boolean(deps?.react),
  );
  if (hasReactDep) return true;

  const entryPaths =
    typeof entry === "string"
      ? [entry]
      : "js" in entry
        ? [entry.js]
        : [
            entry.app,
            ...(Array.isArray(entry.extension)
              ? entry.extension
              : entry.extension
                ? [entry.extension]
                : []),
            ...(entry.subfiles ?? []),
          ];

  return entryPaths.some((p) => /\.[tj]sx$/.test(p));
}

export function getOutputFormatInfo(format: SpicetifyOutputFormat) {
  const isEsm = format === "esm";
  return {
    isEsm,
    ext: isEsm ? ("mjs" as const) : ("js" as const),
    viteFormat: isEsm ? ("es" as const) : ("iife" as const),
  };
}

export function resolveExternals(externals?: SpicetifyExternals): SpicetifyExternals {
  return {
    ...SPICETIFY_EXTERNALS,
    ...externals,
  };
}

function normalizeMarketplaceOption(marketplace: SpicetifyPluginOptions["marketplace"]) {
  if (!marketplace) return undefined;
  if (marketplace === true) return { enabled: true };
  return {
    ...marketplace,
    enabled: marketplace.enabled ?? true,
  };
}

function assignTypeSpecificOptions(
  type: SpicetifyType,
  cwd: string,
  options: SpicetifyPluginOptions,
  candidate: Record<string, unknown>,
): void {
  if (type === "theme") {
    if (options.schemes && isHttpUrl(options.schemes)) {
      throw new Error('Theme "schemes" must be a local file path, not an HTTP URL.');
    }
    candidate.schemes = options.schemes
      ? resolve(cwd, options.schemes)
      : findFirstGlobMatch(THEME_SCHEMES_GLOBS, cwd);
    candidate.colorScheme = options.colorScheme;
    return;
  }

  if (type === "custom-app") {
    candidate.icon = options.icon
      ? {
          default: resolve(cwd, options.icon.default),
          ...(options.icon.active ? { active: resolve(cwd, options.icon.active) } : {}),
        }
      : {
          default: resolveDefaultIcon(cwd),
          active: resolveActiveIcon(cwd),
        };
  }
}

function resolveEntryPaths(
  cwd: string,
  entry: SpicetifyPluginOptions["entry"],
): SpicetifyPluginOptions["entry"] {
  if (!entry) return undefined;
  if (typeof entry === "string") return resolve(cwd, entry);
  if ("js" in entry) {
    return {
      js: resolve(cwd, entry.js),
      css: resolve(cwd, entry.css),
    };
  }
  return {
    app: resolve(cwd, entry.app),
    ...(entry.extension
      ? {
          extension: Array.isArray(entry.extension)
            ? entry.extension.map((extEntry) => resolve(cwd, extEntry))
            : resolve(cwd, entry.extension),
        }
      : {}),
    ...(entry.subfiles
      ? { subfiles: entry.subfiles.map((subfileEntry) => resolve(cwd, subfileEntry)) }
      : {}),
  };
}

export function resolveSpicetifyConfig(
  root: string,
  options: SpicetifyPluginOptions = {},
): ResolvedSpicetifyConfig {
  const cwd = resolve(root);
  const type: SpicetifyType = options.type ?? "extension";
  const pkg = getPackageMeta(cwd);

  const name = options.name || pkg.name || basename(cwd);
  const entry = resolveEntryPaths(cwd, options.entry) ?? resolveConfigEntries(type, cwd);
  const react = options.react ?? detectReact(pkg, entry);
  const externals = resolveExternals(options.externals);

  const candidate: Record<string, unknown> = {
    type,
    name,
    format: options.format ?? "esm",
    entry,
    react,
    externals,
    outDir: options.outDir ? resolve(cwd, options.outDir) : undefined,
    copy: options.copy ?? true,
    apply: options.apply ?? false,
    verbose: options.verbose,
    serverConfig: options.serverConfig ?? {},
    marketplace: normalizeMarketplaceOption(options.marketplace),
  };

  assignTypeSpecificOptions(type, cwd, options, candidate);

  const result = v.safeParse(ResolvedConfigSchema, candidate);
  if (result.success) {
    if (result.output.type === "custom-app") {
      validateUniqueCustomAppEntries(result.output);
    }
    return result.output;
  }

  logger.error(pc.red("Invalid Spicetify plugin configuration:"));
  result.issues.forEach((issue) => {
    const issuePath = issue.path?.map((p) => p.key).join(".") || "input";
    logger.error(`${pc.dim(" └─")} ${pc.yellow(issuePath)}: ${pc.white(issue.message)}`);
  });
  throw new Error("Invalid Spicetify configuration");
}
