import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

import { globSync } from "tinyglobby";
import * as v from "valibot";

import {
  findFirstGlobMatch,
  getEnName,
  getOutputFormatInfo,
  getPackageMeta,
  type PackageAuthor,
  type PackageMeta,
} from "@/config";
import { PREVIEW_GLOBS, README_GLOBS, THEME_SCHEMES_GLOBS } from "@/config/globs";
import type { ResolvedSpicetifyConfig } from "@/config/schema";
import {
  isHttpUrl,
  MarketplaceCustomAppManifestSchema,
  MarketplaceExtensionManifestSchema,
  MarketplaceIncludeUrlSchema,
  MarketplaceThemeManifestSchema,
  parseMarketplaceEntry,
  type MarketplaceAuthor,
  type MarketplaceManifestEntry,
  type MarketplaceManifestFile,
  type MarketplaceManifestMode,
  type ResolvedMarketplaceOptions,
} from "@/marketplace/schema";
import { urlSlugify } from "@/utils/common";
import { mkdirp } from "@/utils/fs";
import { isPathInsideDir, normalizePosix } from "@/utils/path";

export type ResolveMarketplaceInput = {
  config: ResolvedSpicetifyConfig;
  viteRoot: string;
  outDir?: string;
  builtMainPath?: string;
  builtUserCssPath?: string;
  builtThemeJsPath?: string;
  /** Paths generated in-memory during Vite `build.write: false` that aren't on disk yet. */
  inMemoryBundlePaths?: Set<string>;
};

export type ResolveMarketplaceResult = {
  entry?: MarketplaceManifestEntry;
  outFileAbs: string;
  repoRoot: string;
  warnings: string[];
  errors: string[];
};

export type MarketplaceValidationResult = {
  valid: boolean;
  entriesCount: number;
  errors: string[];
  warnings: string[];
};

const PLACEHOLDER_DESCRIPTION_RE =
  /^A Spicetify (?:extension|theme|custom-app) created with @spicemod\/creator$/;

const RESOURCE_FIELDS = ["preview", "readme", "main", "usercss", "schemes"] as const;

export function resolveRepoRoot(startDir: string, overrideRoot?: string): string {
  const base = resolve(startDir);
  if (overrideRoot) return resolve(base, overrideRoot);

  let current = base;
  while (true) {
    if (existsSync(join(current, ".git"))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return base;
}

function detectGitBranch(repoRoot: string): string | undefined {
  if (!existsSync(join(repoRoot, ".git"))) return undefined;
  try {
    const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: repoRoot,
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf8",
    }).trim();
    return branch && branch !== "HEAD" ? branch : undefined;
  } catch {
    return undefined;
  }
}

function isGitIgnored(absPath: string, repoRoot: string): boolean {
  if (!existsSync(join(repoRoot, ".git"))) return false;
  try {
    const result = spawnSync("git", ["check-ignore", "-q", "--", absPath], {
      cwd: repoRoot,
      stdio: "ignore",
    });
    return result.status === 0;
  } catch {
    return false;
  }
}

function parseSingleAuthor(raw: PackageAuthor): MarketplaceAuthor | undefined {
  if (typeof raw === "string") {
    const match = raw.match(/^([^<(]+?)(?:\s*<[^>]*>)?(?:\s*\(([^)]+)\))?\s*$/);
    const name = match?.[1]?.trim();
    if (!name) return undefined;
    const url = match?.[2]?.trim();
    return url && isHttpUrl(url) ? { name, url } : { name };
  }

  const name = raw.name?.trim();
  if (!name) return undefined;
  const url = raw.url?.trim();
  return url && isHttpUrl(url) ? { name, url } : { name };
}

export function parsePackageAuthors(pkg: PackageMeta): MarketplaceAuthor[] | undefined {
  const candidates: PackageAuthor[] = [
    ...(pkg.author ? [pkg.author] : []),
    ...(pkg.contributors ?? []),
  ];
  const seen = new Set<string>();
  const authors: MarketplaceAuthor[] = [];

  for (const item of candidates) {
    const parsed = parseSingleAuthor(item);
    if (!parsed || seen.has(parsed.name)) continue;
    seen.add(parsed.name);
    authors.push(parsed);
  }

  return authors.length > 0 ? authors : undefined;
}

function resolveLocalOrUrlPath(
  rawValue: string | undefined,
  viteRoot: string,
  repoRoot: string,
): { value?: string; absPath?: string; isUrl: boolean } {
  if (!rawValue) return { isUrl: false };
  if (isHttpUrl(rawValue)) return { value: rawValue, isUrl: true };

  if (isAbsolute(rawValue)) {
    return { absPath: rawValue, isUrl: false };
  }

  const fromViteRoot = resolve(viteRoot, rawValue);
  if (existsSync(fromViteRoot)) {
    return { absPath: fromViteRoot, isUrl: false };
  }

  const fromRepoRoot = resolve(repoRoot, rawValue);
  if (existsSync(fromRepoRoot)) {
    return { absPath: fromRepoRoot, isUrl: false };
  }

  return { absPath: fromViteRoot, isUrl: false };
}

function toRepoRelativePath(absPath: string, repoRoot: string, field: string): string {
  const rel = normalizePosix(relative(repoRoot, absPath));
  if (!rel || rel === "." || !isPathInsideDir(repoRoot, absPath)) {
    throw new Error(
      `Marketplace "${field}" path "${absPath}" must be inside repository root "${repoRoot}".`,
    );
  }
  return rel;
}

function findInProjectOrRepo(
  globs: string[],
  viteRoot: string,
  repoRoot: string,
): string | undefined {
  return (
    findFirstGlobMatch(globs, viteRoot) ??
    (repoRoot !== viteRoot ? findFirstGlobMatch(globs, repoRoot) : undefined)
  );
}

function resolveFieldResource(params: {
  field: string;
  explicit?: string;
  detectedAbs?: string;
  viteRoot: string;
  repoRoot: string;
  inMemoryBundlePaths?: Set<string>;
  warnings: string[];
  errors: string[];
}): string | undefined {
  const {
    field,
    explicit,
    detectedAbs,
    viteRoot,
    repoRoot,
    inMemoryBundlePaths,
    warnings,
    errors,
  } = params;

  const resolved = explicit
    ? resolveLocalOrUrlPath(explicit, viteRoot, repoRoot)
    : detectedAbs
      ? { absPath: detectedAbs, isUrl: false }
      : undefined;

  if (resolved?.isUrl) {
    return resolved.value;
  }

  const absPath = resolved?.absPath;
  if (!absPath) {
    errors.push(`Missing required Marketplace field "${field}".`);
    return undefined;
  }

  const isInMemory = inMemoryBundlePaths?.has(absPath) ?? false;
  if (!isInMemory && !existsSync(absPath)) {
    errors.push(`Marketplace "${field}" file not found: ${absPath}`);
    return undefined;
  }

  try {
    const relPath = toRepoRelativePath(absPath, repoRoot, field);
    if (isGitIgnored(absPath, repoRoot)) {
      warnings.push(
        `Marketplace "${field}" (${relPath}) is currently matched by .gitignore. Ensure it is committed (or published on a release/dist branch) so Spicetify Marketplace can fetch it.`,
      );
    }
    return relPath;
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
    return undefined;
  }
}

function formatValiIssues(issues: v.BaseIssue<unknown>[], prefix = ""): string[] {
  return issues.map((issue) => {
    const issuePath =
      issue.path
        ?.map((p) => String(p.key))
        .filter(Boolean)
        .join(".") || "manifest";
    const fullPath = prefix ? `${prefix}.${issuePath}` : issuePath;
    return `${fullPath}: ${issue.message}`;
  });
}

function normalizeExtensionName(rawName: string): string {
  return rawName.replace(/\.(?:[cm]?js)$/i, "");
}

function resolveDefaultBuiltExtension(
  cfg: ResolvedSpicetifyConfig,
  outDirAbs: string,
): string | undefined {
  const slug = urlSlugify(getEnName(cfg.name));
  const { ext } = getOutputFormatInfo(cfg.format);
  const preferred = resolve(outDirAbs, `${slug}.${ext}`);
  if (existsSync(preferred)) return preferred;

  const fallbackExt = ext === "mjs" ? "js" : "mjs";
  const fallback = resolve(outDirAbs, `${slug}.${fallbackExt}`);
  return existsSync(fallback) ? fallback : preferred;
}

function resolveDefaultBuiltThemeAsset(fileName: string, outDirAbs: string): string | undefined {
  const candidate = resolve(outDirAbs, fileName);
  return existsSync(candidate) ? candidate : undefined;
}

export function resolveMarketplaceManifestPath(
  viteRoot: string,
  repoRoot: string,
  opts?: ResolvedMarketplaceOptions,
): string {
  if (!opts?.outFile) {
    return resolve(repoRoot, "manifest.json");
  }
  return resolve(viteRoot, opts.outFile);
}

function normalizeBaseUrl(rawBaseUrl: string | undefined, errors: string[]): string | undefined {
  if (!rawBaseUrl) return undefined;
  const trimmed = rawBaseUrl.trim();
  const checked = v.safeParse(MarketplaceIncludeUrlSchema, trimmed);
  if (!checked.success) {
    errors.push(...formatValiIssues(checked.issues, "baseUrl"));
    return undefined;
  }
  return checked.output.replace(/\/+$/, "");
}

function warnWrongTypeFields(
  type: ResolvedSpicetifyConfig["type"],
  opts: ResolvedMarketplaceOptions | undefined,
  warnings: string[],
) {
  if (!opts) return;
  if (type !== "extension" && opts.main) {
    warnings.push(`Ignoring marketplace.main for "${type}" project.`);
  }
  if (type !== "theme") {
    if (opts.usercss) warnings.push(`Ignoring marketplace.usercss for "${type}" project.`);
    if (opts.schemes) warnings.push(`Ignoring marketplace.schemes for "${type}" project.`);
    if (opts.include && opts.include.length > 0) {
      warnings.push(`Ignoring marketplace.include for "${type}" project.`);
    }
  }
}

type MarketplaceResolveContext = {
  input: ResolveMarketplaceInput;
  repoRoot: string;
  outDirAbs: string;
  hostedBaseUrl?: string;
  warnings: string[];
  errors: string[];
};

const SCHEMA_BY_TYPE = {
  extension: MarketplaceExtensionManifestSchema,
  theme: MarketplaceThemeManifestSchema,
  "custom-app": MarketplaceCustomAppManifestSchema,
} as const;

function resolveBuiltOrHostedField(
  ctx: MarketplaceResolveContext,
  field: string,
  explicit: string | undefined,
  detectedAbs: string | undefined,
): string | undefined {
  const { input, repoRoot, hostedBaseUrl, warnings, errors } = ctx;
  const hostedUrl =
    !explicit && hostedBaseUrl && detectedAbs
      ? `${hostedBaseUrl}/${basename(detectedAbs)}`
      : undefined;

  return resolveFieldResource({
    field,
    explicit: explicit ?? hostedUrl,
    detectedAbs: explicit || hostedUrl ? undefined : detectedAbs,
    viteRoot: input.viteRoot,
    repoRoot,
    inMemoryBundlePaths: input.inMemoryBundlePaths,
    warnings,
    errors,
  });
}

function resolveMarketplaceDescription(
  explicit: string | undefined,
  pkg: PackageMeta,
  rootPkg: PackageMeta | undefined,
  warnings: string[],
  errors: string[],
): string | undefined {
  const description = (explicit ?? pkg.description ?? rootPkg?.description)?.trim();
  if (!description) {
    errors.push(
      'Missing required Marketplace field "description". Set marketplace.description or package.json "description".',
    );
    return undefined;
  }
  if (PLACEHOLDER_DESCRIPTION_RE.test(description)) {
    warnings.push(
      'Using default template "description" from package.json. Update it before publishing to Marketplace.',
    );
  }
  return description;
}

function resolveMarketplaceBranch(
  branchOpt: string | boolean | undefined,
  repoRoot: string,
): string | undefined {
  if (typeof branchOpt === "string") return branchOpt;
  return branchOpt === true ? detectGitBranch(repoRoot) : undefined;
}

function resolveMarketplaceTags(
  explicitTags: string[] | undefined,
  pkg: PackageMeta,
  rootPkg: PackageMeta | undefined,
): string[] | undefined {
  const rawTags = explicitTags ?? pkg.keywords ?? rootPkg?.keywords;
  const tags = rawTags?.map((t) => t.trim()).filter(Boolean);
  return tags && tags.length > 0 ? tags : undefined;
}

function resolveMarketplaceName(
  config: ResolvedSpicetifyConfig,
  opts: ResolvedMarketplaceOptions | undefined,
): string {
  const rawName = opts?.name ?? getEnName(config.name);
  return config.type === "extension" ? normalizeExtensionName(rawName) : rawName;
}

function resolveMarketplaceAuthors(
  explicit: MarketplaceAuthor[] | undefined,
  pkg: PackageMeta,
  rootPkg: PackageMeta | undefined,
): MarketplaceAuthor[] | undefined {
  if (explicit) return explicit.length > 0 ? explicit : undefined;
  for (const candidate of [pkg, rootPkg]) {
    if (!candidate) continue;
    const parsed = parsePackageAuthors(candidate);
    if (parsed) return parsed;
  }
  return undefined;
}

function detectCommonResource(
  ctx: MarketplaceResolveContext,
  field: string,
  explicit: string | undefined,
  globs: string[],
): string | undefined {
  const { input, repoRoot, warnings, errors } = ctx;
  return resolveFieldResource({
    field,
    explicit,
    detectedAbs: explicit ? undefined : findInProjectOrRepo(globs, input.viteRoot, repoRoot),
    viteRoot: input.viteRoot,
    repoRoot,
    warnings,
    errors,
  });
}

function resolveCommonMarketplaceFields(ctx: MarketplaceResolveContext): Record<string, unknown> {
  const { input, repoRoot, warnings, errors } = ctx;
  const { config, viteRoot } = input;
  const opts = config.marketplace;
  const pkg = getPackageMeta(viteRoot);
  const rootPkg = repoRoot !== viteRoot ? getPackageMeta(repoRoot) : undefined;

  const fields: Record<string, unknown> = {
    name: resolveMarketplaceName(config, opts),
    description: resolveMarketplaceDescription(opts?.description, pkg, rootPkg, warnings, errors),
    preview: detectCommonResource(ctx, "preview", opts?.preview, PREVIEW_GLOBS),
    readme: detectCommonResource(ctx, "readme", opts?.readme, README_GLOBS),
  };

  const branch = resolveMarketplaceBranch(opts?.branch, repoRoot);
  const authors = resolveMarketplaceAuthors(opts?.authors, pkg, rootPkg);
  const tags = resolveMarketplaceTags(opts?.tags, pkg, rootPkg);

  if (branch) fields.branch = branch;
  if (authors) fields.authors = authors;
  if (tags) fields.tags = tags;

  return fields;
}

function resolveThemeIncludeUrls(
  ctx: MarketplaceResolveContext,
  config: Extract<ResolvedSpicetifyConfig, { type: "theme" }>,
): string[] | undefined {
  const { ext } = getOutputFormatInfo(config.format);
  const builtThemeJs =
    ctx.input.builtThemeJsPath ?? resolveDefaultBuiltThemeAsset(`theme.${ext}`, ctx.outDirAbs);
  const explicitInclude = config.marketplace?.include;

  if (explicitInclude && explicitInclude.length > 0) {
    return explicitInclude;
  }
  if (ctx.hostedBaseUrl) {
    const fileName = builtThemeJs ? basename(builtThemeJs) : `theme.${ext}`;
    return [`${ctx.hostedBaseUrl}/${fileName}`];
  }
  if (builtThemeJs) {
    ctx.warnings.push(
      `Theme builds a JS bundle (theme.${ext}) while marketplace.include is empty. Set marketplace.baseUrl or marketplace.include to a hosted URL (GitHub Pages/CDN; GitHub RAW links do not work).`,
    );
  }
  return undefined;
}

function resolveThemeMarketplaceFields(
  ctx: MarketplaceResolveContext,
  candidate: Record<string, unknown>,
): void {
  const { input, repoRoot, outDirAbs, warnings, errors } = ctx;
  const { config, viteRoot } = input;
  if (config.type !== "theme") return;
  const opts = config.marketplace;

  candidate.usercss = resolveBuiltOrHostedField(
    ctx,
    "usercss",
    opts?.usercss,
    input.builtUserCssPath ?? resolve(outDirAbs, "user.css"),
  );

  const detectedSchemes =
    config.schemes ?? findInProjectOrRepo(THEME_SCHEMES_GLOBS, viteRoot, repoRoot);
  candidate.schemes = resolveFieldResource({
    field: "schemes",
    explicit: opts?.schemes,
    detectedAbs: opts?.schemes ? undefined : detectedSchemes,
    viteRoot,
    repoRoot,
    warnings,
    errors,
  });

  const resolvedInclude = resolveThemeIncludeUrls(ctx, config);
  if (resolvedInclude) {
    candidate.include = resolvedInclude;
  }
}

export function resolveMarketplaceEntry(input: ResolveMarketplaceInput): ResolveMarketplaceResult {
  const { config, viteRoot } = input;
  const opts = config.marketplace;
  const repoRoot = resolveRepoRoot(viteRoot, opts?.rootDir);
  const outDirAbs = input.outDir
    ? resolve(viteRoot, input.outDir)
    : (config.outDir ?? resolve(viteRoot, "dist"));
  const outFileAbs = resolveMarketplaceManifestPath(viteRoot, repoRoot, opts);

  const warnings: string[] = [];
  const errors: string[] = [];

  warnWrongTypeFields(config.type, opts, warnings);
  const hostedBaseUrl = normalizeBaseUrl(opts?.baseUrl, errors);
  const ctx: MarketplaceResolveContext = {
    input,
    repoRoot,
    outDirAbs,
    hostedBaseUrl,
    warnings,
    errors,
  };

  const baseCandidate = resolveCommonMarketplaceFields(ctx);
  if (config.type === "extension") {
    baseCandidate.main = resolveBuiltOrHostedField(
      ctx,
      "main",
      opts?.main,
      input.builtMainPath ?? resolveDefaultBuiltExtension(config, outDirAbs),
    );
  } else if (config.type === "theme") {
    resolveThemeMarketplaceFields(ctx, baseCandidate);
  }

  if (errors.length > 0) {
    return { outFileAbs, repoRoot, warnings, errors };
  }

  const parsed = v.safeParse(SCHEMA_BY_TYPE[config.type], baseCandidate);
  if (!parsed.success) {
    return {
      outFileAbs,
      repoRoot,
      warnings,
      errors: formatValiIssues(parsed.issues),
    };
  }

  return {
    entry: parsed.output,
    outFileAbs,
    repoRoot,
    warnings,
    errors,
  };
}

export const MARKETPLACE_FRAGMENT_FILE = "marketplace.manifest.json";

const ENTRY_TYPE_ORDER: Record<"extension" | "theme" | "custom-app", number> = {
  extension: 0,
  theme: 1,
  "custom-app": 2,
};

function compareMarketplaceEntries(
  a: MarketplaceManifestEntry,
  b: MarketplaceManifestEntry,
): number {
  const typeDiff = ENTRY_TYPE_ORDER[getEntryType(a)] - ENTRY_TYPE_ORDER[getEntryType(b)];
  if (typeDiff !== 0) return typeDiff;
  return a.name.localeCompare(b.name);
}

function getEntryType(entry: MarketplaceManifestEntry): "theme" | "extension" | "custom-app" {
  if ("usercss" in entry || "schemes" in entry || "include" in entry) return "theme";
  if ("main" in entry) return "extension";
  return "custom-app";
}

function upsertEntry(entries: MarketplaceManifestEntry[], next: MarketplaceManifestEntry) {
  const nextType = getEntryType(next);
  const index = entries.findIndex(
    (item) => item.name === next.name && getEntryType(item) === nextType,
  );
  if (index >= 0) {
    entries[index] = next;
  } else {
    entries.push(next);
  }
}

export function composeManifestDocument(
  entry: MarketplaceManifestEntry,
  outFileAbs: string,
  options?: { mode?: MarketplaceManifestMode; extraEntries?: MarketplaceManifestEntry[] },
): MarketplaceManifestFile {
  const mode = options?.mode ?? "single";
  const extraEntries = options?.extraEntries ?? [];
  const entries: MarketplaceManifestEntry[] = [];

  if (mode === "merge" && existsSync(outFileAbs)) {
    const raw = readFileSync(outFileAbs, "utf8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch (err) {
      throw new Error(
        `Invalid JSON in existing manifest at "${outFileAbs}": ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }
    const existingList = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of existingList) {
      const checked = parseMarketplaceEntry(item);
      if (!checked.success) {
        throw new Error(
          `Existing manifest at "${outFileAbs}" contains an invalid entry:\n${formatValiIssues(checked.issues).join("\n")}`,
        );
      }
      entries.push(checked.output);
    }
  }

  upsertEntry(entries, entry);
  for (const extra of extraEntries) {
    upsertEntry(entries, extra);
  }

  entries.sort(compareMarketplaceEntries);
  return entries.length === 1 ? entries[0]! : entries;
}

export function serializeManifestDocument(doc: MarketplaceManifestFile): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

export function validateMarketplaceManifestFile(
  manifestPath: string,
  repoRootOverride?: string,
): MarketplaceValidationResult {
  const absManifest = resolve(manifestPath);
  const repoRoot = resolveRepoRoot(dirname(absManifest), repoRootOverride);
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!existsSync(absManifest)) {
    return {
      valid: false,
      entriesCount: 0,
      errors: [`Manifest file not found: ${absManifest}`],
      warnings,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(absManifest, "utf8")) as unknown;
  } catch (err) {
    return {
      valid: false,
      entriesCount: 0,
      errors: [
        `Invalid JSON in ${absManifest}: ${err instanceof Error ? err.message : String(err)}`,
      ],
      warnings,
    };
  }

  const rawEntries = Array.isArray(parsed) ? parsed : [parsed];
  if (rawEntries.length === 0) {
    return {
      valid: false,
      entriesCount: 0,
      errors: ["Manifest array must contain at least one entry."],
      warnings,
    };
  }

  const isArray = Array.isArray(parsed);
  rawEntries.forEach((rawEntry, index) => {
    const prefix = isArray ? `[${index}]` : "";
    const result = parseMarketplaceEntry(rawEntry);
    if (!result.success) {
      errors.push(...formatValiIssues(result.issues, prefix));
      return;
    }

    validateEntryResources(result.output, repoRoot, prefix, errors, warnings);
  });

  return {
    valid: errors.length === 0,
    entriesCount: rawEntries.length,
    errors,
    warnings,
  };
}

export function writeMarketplaceManifestFile(
  outFileAbs: string,
  doc: MarketplaceManifestFile,
): string {
  const content = serializeManifestDocument(doc);
  mkdirp(dirname(outFileAbs));
  const tmpPath = `${outFileAbs}.tmp-${process.pid}-${randomBytes(8).toString("hex")}`;
  let created = false;
  let renamed = false;
  try {
    const fd = openSync(tmpPath, "wx");
    created = true;
    try {
      writeFileSync(fd, content, "utf8");
    } finally {
      closeSync(fd);
    }
    renameSync(tmpPath, outFileAbs);
    renamed = true;
  } finally {
    if (created && !renamed) {
      try {
        unlinkSync(tmpPath);
      } catch {}
    }
  }
  return content;
}

type CollectWorkspaceManifestsOptions = {
  repoRoot: string;
  outFileAbs: string;
  outDir?: string;
  write?: boolean;
};

type CollectWorkspaceManifestsResult = {
  manifest?: MarketplaceManifestFile;
  content?: string;
  outFileAbs: string;
  repoRoot: string;
  fragmentFiles: string[];
  warnings: string[];
  errors: string[];
};

function readWorkspaceGlobs(repoRoot: string): string[] {
  const pkgPath = resolve(repoRoot, "package.json");
  if (!existsSync(pkgPath)) return [];
  let raw: { workspaces?: unknown } | undefined;
  try {
    raw = JSON.parse(readFileSync(pkgPath, "utf8")) as { workspaces?: unknown };
  } catch {
    return [];
  }
  if (!raw?.workspaces) return [];
  if (Array.isArray(raw.workspaces)) {
    return raw.workspaces.filter((item): item is string => typeof item === "string");
  }
  if (
    typeof raw.workspaces === "object" &&
    raw.workspaces !== null &&
    "packages" in raw.workspaces &&
    Array.isArray((raw.workspaces as { packages?: unknown }).packages)
  ) {
    return (raw.workspaces as { packages: unknown[] }).packages.filter(
      (item): item is string => typeof item === "string",
    );
  }
  return [];
}

function escapeGlobPath(value: string): string {
  return normalizePosix(value)
    .replace(/\/+$/, "")
    .replace(/[*?()[\]{}!+@]/g, "\\$&");
}

function validateEntryResources(
  entry: MarketplaceManifestEntry,
  repoRoot: string,
  prefix: string,
  errors: string[],
  warnings: string[],
): void {
  const record = entry as Record<string, unknown>;
  for (const field of RESOURCE_FIELDS) {
    const value = record[field];
    if (typeof value !== "string" || isHttpUrl(value)) continue;
    const absTarget = resolve(repoRoot, value);
    const label = prefix ? `${prefix}.${field}` : field;
    if (!isPathInsideDir(repoRoot, absTarget)) {
      errors.push(`${label}: referenced path "${value}" escapes repository root "${repoRoot}".`);
    } else if (!existsSync(absTarget)) {
      errors.push(`${label}: referenced file "${value}" does not exist at ${absTarget}`);
    } else if (isGitIgnored(absTarget, repoRoot)) {
      warnings.push(
        `${label}: "${value}" is matched by .gitignore and will not be available on GitHub unless published.`,
      );
    }
  }
}

function collectFragmentEntriesFromFile(params: {
  file: string;
  repoRoot: string;
  seen: Map<string, string>;
  entries: MarketplaceManifestEntry[];
  errors: string[];
  warnings: string[];
}): void {
  const { file, repoRoot, seen, entries, errors, warnings } = params;
  const relFile = normalizePosix(relative(repoRoot, file));
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
  } catch (err) {
    errors.push(`${relFile}: invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  const list = Array.isArray(parsed) ? parsed : [parsed];
  for (const [idx, rawEntry] of list.entries()) {
    const checked = parseMarketplaceEntry(rawEntry);
    const label = list.length > 1 ? `${relFile}[${idx}]` : relFile;
    if (!checked.success) {
      errors.push(...formatValiIssues(checked.issues, label));
      continue;
    }

    const entry = checked.output;
    const key = `${getEntryType(entry)}:${entry.name}`;
    const existingSource = seen.get(key);
    if (existingSource) {
      errors.push(
        `${label}: duplicate ${getEntryType(entry)} entry "${entry.name}" (already defined in ${existingSource}).`,
      );
      continue;
    }
    seen.set(key, label);
    validateEntryResources(entry, repoRoot, label, errors, warnings);
    entries.push(entry);
  }
}

/**
 * Collects per-package Marketplace fragments emitted with `mode: "fragment"`,
 * validates every entry, sorts deterministically by `(type, name)`, and writes
 * the combined root manifest atomically.
 */
export function collectWorkspaceManifestFragments(
  options: CollectWorkspaceManifestsOptions,
): CollectWorkspaceManifestsResult {
  const { repoRoot, outFileAbs, outDir = "dist", write = true } = options;
  const warnings: string[] = [];
  const errors: string[] = [];

  const workspaceGlobs = readWorkspaceGlobs(repoRoot);
  if (workspaceGlobs.length === 0) {
    return {
      outFileAbs,
      repoRoot,
      fragmentFiles: [],
      warnings,
      errors: [`No "workspaces" globs found in ${resolve(repoRoot, "package.json")}.`],
    };
  }

  const safeOutDir = escapeGlobPath(outDir);
  if (isAbsolute(outDir) || safeOutDir.split("/").includes("..")) {
    return {
      outFileAbs,
      repoRoot,
      fragmentFiles: [],
      warnings,
      errors: [`Invalid --out-dir "${outDir}": must be a relative path inside the workspace.`],
    };
  }

  const patterns = workspaceGlobs.map((ws) => {
    const normalized = normalizePosix(ws).replace(/\/+$/, "");
    return `${normalized}/${safeOutDir}/${MARKETPLACE_FRAGMENT_FILE}`;
  });
  const fragmentFiles = globSync(patterns, {
    cwd: repoRoot,
    absolute: true,
    ignore: ["**/node_modules/**"],
  })
    .filter((file) => isPathInsideDir(repoRoot, file))
    .toSorted();

  if (fragmentFiles.length === 0) {
    return {
      outFileAbs,
      repoRoot,
      fragmentFiles,
      warnings,
      errors: [
        `No "${outDir}/${MARKETPLACE_FRAGMENT_FILE}" fragments found matching workspaces (${workspaceGlobs.join(", ")}). Build workspaces with marketplace.mode: "fragment" first.`,
      ],
    };
  }

  const seen = new Map<string, string>();
  const entries: MarketplaceManifestEntry[] = [];

  for (const file of fragmentFiles) {
    collectFragmentEntriesFromFile({ file, repoRoot, seen, entries, errors, warnings });
  }

  if (errors.length > 0) {
    return { outFileAbs, repoRoot, fragmentFiles, warnings, errors };
  }

  entries.sort(compareMarketplaceEntries);
  const doc: MarketplaceManifestFile = entries.length === 1 ? entries[0]! : entries;
  const content = write
    ? writeMarketplaceManifestFile(outFileAbs, doc)
    : serializeManifestDocument(doc);

  return { manifest: doc, content, outFileAbs, repoRoot, fragmentFiles, warnings, errors };
}

export type GenerateMarketplaceManifestOptions = {
  config: ResolvedSpicetifyConfig;
  viteRoot: string;
  outDir?: string;
  write?: boolean;
};

export type GenerateMarketplaceManifestResult = {
  manifest?: MarketplaceManifestFile;
  content?: string;
  outFileAbs: string;
  repoRoot: string;
  warnings: string[];
  errors: string[];
};

export function generateMarketplaceManifest(
  options: GenerateMarketplaceManifestOptions,
): GenerateMarketplaceManifestResult {
  const resolved = resolveMarketplaceEntry({
    config: options.config,
    viteRoot: options.viteRoot,
    outDir: options.outDir,
  });

  if (resolved.errors.length > 0 || !resolved.entry) {
    return {
      outFileAbs: resolved.outFileAbs,
      repoRoot: resolved.repoRoot,
      warnings: resolved.warnings,
      errors: resolved.errors,
    };
  }

  const doc = composeManifestDocument(resolved.entry, resolved.outFileAbs, {
    mode: options.config.marketplace?.mode,
    extraEntries: options.config.marketplace?.entries,
  });
  const content =
    options.write === false
      ? serializeManifestDocument(doc)
      : writeMarketplaceManifestFile(resolved.outFileAbs, doc);

  return {
    manifest: doc,
    content,
    outFileAbs: resolved.outFileAbs,
    repoRoot: resolved.repoRoot,
    warnings: resolved.warnings,
    errors: [],
  };
}
