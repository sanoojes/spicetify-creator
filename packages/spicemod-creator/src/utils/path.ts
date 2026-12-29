import { basename, dirname, isAbsolute, relative, resolve } from "node:path";

export const HMR_LOADER_MARKER = "// @sc-hmr-loader";
export const HMR_TOKEN_PLACEHOLDER = "__SC_HMR_TOKEN__";

export function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/**
 * Converts Windows backslash separators to POSIX forward slashes.
 */
export function normalizePosix(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

/**
 * Returns true if `candidate` resolves inside `dir` (not equal to `dir` unless
 * `allowRoot` is true). Handles Windows drive-letter differences and treats
 * names like `..foo.ts` directly inside `dir` as valid descendants.
 */
export function isPathInsideDir(dir: string, candidate: string, allowRoot = false): boolean {
  const rel = relative(resolve(dir), resolve(candidate));
  if (!rel) return allowRoot;
  return rel !== ".." && !rel.startsWith("../") && !rel.startsWith("..\\") && !isAbsolute(rel);
}

/**
 * Ensures `slug` resolves to a direct child directory of `parentDir` with no
 * traversal segments, separators, whitespace-only values, or control characters.
 */
export function assertSafeChildDir(parentDir: string, slug: string): string {
  if (!slug || !slug.trim() || slug !== slug.trim()) {
    throw new Error(`Invalid directory name "${slug}": must be a non-empty trimmed string.`);
  }
  if (slug === "." || slug === "..") {
    throw new Error(`Invalid directory name "${slug}": traversal segments are not allowed.`);
  }
  if (slug.includes("/") || slug.includes("\\")) {
    throw new Error(`Invalid directory name "${slug}": path separators are not allowed.`);
  }
  if (hasControlChar(slug)) {
    throw new Error(`Invalid directory name "${slug}": control characters are not allowed.`);
  }

  const resolvedParent = resolve(parentDir);
  const target = resolve(resolvedParent, slug);
  if (dirname(target) !== resolvedParent || basename(target) !== slug) {
    throw new Error(`Invalid directory name "${slug}": resolved path escapes "${resolvedParent}".`);
  }
  return target;
}

/**
 * Validates a Spicetify color_scheme name before passing it to CLI commands.
 */
export function validateColorScheme(scheme: string): string {
  if (!scheme || !scheme.trim()) {
    throw new Error("Invalid color_scheme: must be a non-empty string.");
  }
  if (scheme.startsWith("-")) {
    throw new Error(`Invalid color_scheme "${scheme}": must not start with "-".`);
  }
  if (hasControlChar(scheme)) {
    throw new Error(`Invalid color_scheme "${scheme}": control characters are not allowed.`);
  }
  return scheme;
}
