import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, relative, resolve } from "node:path";

import * as v from "valibot";

import {
  getEnName,
  resolveCustomAppExtensionOutputs,
  resolveCustomAppSubfileOutputs,
} from "@/config";
import type { ResolvedSpicetifyConfig } from "@/config/schema";
import { CHECK, CROSS, DEFAULT_PORT } from "@/constants";
import { env } from "@/env";
import { hmrCustomAppFilePath, liveReloadFilePath } from "@/metadata";
import { pc, urlSlugify } from "@/utils/common";
import { mkdirp, replace } from "@/utils/fs";
import { logger } from "@/utils/logger";
import {
  assertSafeChildDir,
  HMR_LOADER_MARKER,
  HMR_TOKEN_PLACEHOLDER,
  isPathInsideDir,
  normalizePosix,
} from "@/utils/path";
import {
  getCustomAppsDir,
  getExtensionDir,
  getSpicetifyConfig,
  getThemesDir,
  runSpice,
} from "@/utils/spicetify";
import {
  applyThemeSpicetifyConfig,
  assertSpiceSuccess,
  readBackupMetadata,
  restoreDirBackupFiles,
  restoreThemeSettings,
  ThemeSettingsBackupFields,
  writeDirBackupSnapshot,
} from "@/utils/spicetify/backupState";
import { VIRTUAL_CUSTOM_APP_BROWSER_PATH } from "@/vite/plugins/customAppHmr";

export const HMR_MARKER_FILE = ".sc-hmr-loader";
const HMR_BACKUP_DIR_NAME = ".sc-hmr-backups";
const HMR_THEME_BACKUP_DIR_NAME = ".sc-hmr-theme-backups";
const HMR_BACKUP_META_FILE = "metadata.json";
const HMR_THEME_LOCK_FILE = "active-theme.lock";
const LOCK_PENDING_GRACE_MS = 5000;

const ThemeDevLockSchema = v.object({
  themeId: v.pipe(v.string(), v.minLength(1)),
  port: v.pipe(v.number(), v.integer()),
  pid: v.pipe(v.number(), v.integer(), v.minValue(1)),
  token: v.pipe(v.string(), v.minLength(1)),
  root: v.string(),
  startedAt: v.string(),
});

const ThemeMarkerSchema = v.object({
  themeId: v.pipe(v.string(), v.minLength(1)),
  port: v.pipe(v.number(), v.integer()),
  pid: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
  root: v.optional(v.string()),
  token: v.optional(v.string()),
});

type ThemeDevLock = v.InferOutput<typeof ThemeDevLockSchema>;

/**
 * Thrown when starting a theme dev server while another theme dev server is already active.
 * Spicetify can only apply one `current_theme` at a time.
 */
export class ThemeDevConflictError extends Error {
  readonly code = "THEME_DEV_ACTIVE";
  readonly activeThemeId: string;
  readonly activePid: number;
  readonly activePort: number;
  readonly activeRoot?: string;

  constructor(active: { themeId: string; pid: number; port: number; root?: string }) {
    const location = active.root ? `, ${active.root}` : "";
    super(
      `Another theme dev server is already running ("${active.themeId}", PID ${active.pid}, port ${active.port}${location}). Only one theme can be applied to Spicetify at a time. Stop the other theme dev server before starting a new one (extensions and custom apps support multiple dev servers concurrently).`,
    );
    this.name = "ThemeDevConflictError";
    this.activeThemeId = active.themeId;
    this.activePid = active.pid;
    this.activePort = active.port;
    this.activeRoot = active.root;
  }
}

const CustomAppBackupMetaSchema = v.object({
  customAppId: v.pipe(v.string(), v.minLength(1)),
  wasEnabled: v.boolean(),
  hadExistingDir: v.boolean(),
});

const ThemeBackupMetaSchema = v.object({
  ...ThemeSettingsBackupFields,
  themeId: v.pipe(v.string(), v.minLength(1)),
});

type CustomAppBackupMeta = v.InferOutput<typeof CustomAppBackupMetaSchema>;
type ThemeBackupMeta = v.InferOutput<typeof ThemeBackupMetaSchema>;

type HmrCleanup = (opts?: { apply?: boolean; verbose?: boolean }) => void;

export type HmrSession = {
  kind: "extension" | "custom-app" | "theme";
  id: string;
  token: string;
  signature: string;
  cleanup: HmrCleanup;
};

type ExtensionHmrPayload = {
  kind: "extension";
  id: string;
  token: string;
  code: string;
  signature: string;
};

type CustomAppHmrPayload = {
  kind: "custom-app";
  id: string;
  port: number;
  token: string;
  indexCode: string;
  subfiles: Array<{ fileName: string; code: string }>;
  extensions: Array<{ fileName: string; code: string }>;
  manifestJson: string;
  signature: string;
};

type ThemeHmrPayload = {
  kind: "theme";
  id: string;
  port: number;
  token: string;
  root: string;
  themeJsCode: string;
  userCssCode: string;
  colorIniCode: string;
  colorScheme?: string;
  signature: string;
};

type HmrPayload = ExtensionHmrPayload | CustomAppHmrPayload | ThemeHmrPayload;

const pendingRestartSessions = new Map<string, HmrSession>();

function getRootKey(root: string): string {
  return normalizePosix(resolve(root));
}

export function deferHmrRestart(root: string, session: HmrSession): void {
  pendingRestartSessions.set(getRootKey(root), session);
}

export function getPendingHmrToken(root: string): string | undefined {
  return pendingRestartSessions.get(getRootKey(root))?.token;
}

export function flushPendingHmrRestart(root: string): void {
  const key = getRootKey(root);
  const prev = pendingRestartSessions.get(key);
  if (!prev) return;
  pendingRestartSessions.delete(key);
  prev.cleanup();
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function requireSlug(config: ResolvedSpicetifyConfig): string {
  const rawName = getEnName(config.name);
  const slug = urlSlugify(rawName);
  if (!slug) {
    throw new Error(
      `Invalid project name "${rawName}": slug is empty after sanitization (use ASCII letters or digits).`,
    );
  }
  return slug;
}

export function getHmrExtensionName(slugifiedName: string, port: number): string {
  const base = slugifiedName || "helper";
  return port === DEFAULT_PORT ? `sc-${base}.js` : `sc-${base}-${port}.js`;
}

function isValidPortSuffix(portStr: string): boolean {
  const port = Number(portStr);
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

function isHmrExtensionFile(fileName: string, slugifiedName?: string): boolean {
  if (!slugifiedName) {
    return /^sc-.+\.js$/.test(fileName);
  }
  const base = escapeRegex(slugifiedName);
  const match = fileName.match(new RegExp(`^sc-${base}(?:-(\\d+))?\\.js$`));
  if (!match) return false;
  return match[1] === undefined || isValidPortSuffix(match[1]);
}

function hasHmrLoaderMarker(filePath: string): boolean {
  try {
    const stat = lstatSync(filePath, { throwIfNoEntry: false });
    if (!stat || !stat.isFile()) return false;
    const content = readFileSync(filePath, "utf8");
    const firstLine = content.split(/\r?\n/, 1)[0]?.trim();
    return firstLine === HMR_LOADER_MARKER;
  } catch {
    return false;
  }
}

export function findHmrExtensions(
  configuredExtensions: Set<string>,
  slugifiedName?: string,
): string[] {
  const found = new Set<string>();
  const extDir = getExtensionDir();

  if (existsSync(extDir)) {
    for (const entry of readdirSync(extDir, { withFileTypes: true })) {
      if (!entry.isFile() || !isHmrExtensionFile(entry.name, slugifiedName)) continue;
      if (!hasHmrLoaderMarker(resolve(extDir, entry.name))) continue;
      found.add(entry.name);
    }
  }

  for (const extName of configuredExtensions) {
    if (!isHmrExtensionFile(extName, slugifiedName)) continue;
    const filePath = resolve(extDir, extName);
    if (!isPathInsideDir(extDir, filePath)) continue;
    const stat = lstatSync(filePath, { throwIfNoEntry: false });
    if (stat) {
      if (hasHmrLoaderMarker(filePath)) found.add(extName);
      continue;
    }
    // Only remove missing config entries when scoped to a specific project slug.
    if (slugifiedName) {
      found.add(extName);
    }
  }

  return [...found];
}

function getPortQualifiedId(slugifiedName: string, port: number): string {
  return port === DEFAULT_PORT ? slugifiedName : `${slugifiedName}-${port}`;
}

function getHmrCustomAppId(slugifiedName: string, port: number): string {
  return getPortQualifiedId(slugifiedName, port);
}

export function getHmrThemeId(slugifiedName: string, port: number): string {
  return getPortQualifiedId(slugifiedName, port);
}

function getMainDevEntry(config: Exclude<ResolvedSpicetifyConfig, { type: "custom-app" }>): string {
  if (config.type === "theme") return config.entry.js;
  return config.entry;
}

function toViteDevUrl(rootLink: string, root: string, filePath: string): string {
  if (isPathInsideDir(root, filePath)) {
    const rel = normalizePosix(relative(root, filePath));
    return `${rootLink}/${rel}`;
  }
  const normalized = normalizePosix(filePath);
  return `${rootLink}/@fs${normalized.startsWith("/") ? "" : "/"}${normalized}`;
}

function renderLiveReloadLoader(
  rootLink: string,
  root: string,
  entryPath: string,
  removeCmd: string,
  token: string,
): string {
  const sourceCode = readFileSync(liveReloadFilePath, "utf8");
  return replace(sourceCode, {
    __SC_VITE_CLIENT_URL__: JSON.stringify(`${rootLink}/@vite/client`),
    __SC_ENTRY_URL__: JSON.stringify(toViteDevUrl(rootLink, root, entryPath)),
    __SC_REMOVE_CMD__: JSON.stringify(removeCmd),
    [HMR_TOKEN_PLACEHOLDER]: JSON.stringify(token),
  });
}

function readIconSafe(iconPath: string, label: string): string {
  try {
    return readFileSync(iconPath, "utf8");
  } catch (err) {
    throw new Error(
      `Failed to read ${label} icon at "${iconPath}": ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
}

function getBackupDir(baseDir: string, backupDirName: string, id: string): string {
  return assertSafeChildDir(resolve(dirname(baseDir), backupDirName), id);
}

function getThemeDevLockPath(themesDir: string): string {
  return resolve(dirname(themesDir), HMR_THEME_BACKUP_DIR_NAME, HMR_THEME_LOCK_FILE);
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM indicates the process exists but belongs to another user.
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

function readJsonValidated<T>(
  filePath: string,
  schema: v.GenericSchema<unknown, T>,
): T | undefined {
  if (!existsSync(filePath)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    const checked = v.safeParse(schema, parsed);
    return checked.success ? checked.output : undefined;
  } catch {
    return undefined;
  }
}

function releaseThemeDevLock(themesDir: string, token?: string): void {
  const lockPath = getThemeDevLockPath(themesDir);
  if (!existsSync(lockPath)) return;
  if (token) {
    const current = readJsonValidated<ThemeDevLock>(lockPath, ThemeDevLockSchema);
    if (current && current.token !== token) {
      return;
    }
  }
  rmSync(lockPath, { force: true });
}

function releaseThemeDevLockForTheme(themesDir: string, themeId: string): void {
  const lockPath = getThemeDevLockPath(themesDir);
  if (!existsSync(lockPath)) return;
  const current = readJsonValidated<ThemeDevLock>(lockPath, ThemeDevLockSchema);
  if (!current || current.themeId === themeId) {
    rmSync(lockPath, { force: true });
  }
}

function assertNoActiveLegacyThemeMarker(themesDir: string, currentThemeId: string): void {
  if (!existsSync(themesDir)) return;
  for (const entry of readdirSync(themesDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === currentThemeId) continue;
    const markerPath = resolve(themesDir, entry.name, HMR_MARKER_FILE);
    const marker = readJsonValidated(markerPath, ThemeMarkerSchema);
    if (!marker?.pid) continue;
    if (isProcessAlive(marker.pid)) {
      throw new ThemeDevConflictError({
        themeId: marker.themeId,
        pid: marker.pid,
        port: marker.port,
        root: marker.root,
      });
    }
  }
}

function handleExistingThemeDevLock(
  lockPath: string,
  themesDir: string,
  nextLock: ThemeDevLock,
  verbose?: boolean,
): "refresh" | "retry" {
  const existing = readJsonValidated<ThemeDevLock>(lockPath, ThemeDevLockSchema);
  if (!existing) {
    const stat = statSync(lockPath, { throwIfNoEntry: false });
    if (stat && stat.size === 0 && Date.now() - stat.mtimeMs < LOCK_PENDING_GRACE_MS) {
      throw new ThemeDevConflictError({
        themeId: "unknown",
        pid: process.pid,
        port: nextLock.port,
      });
    }
    rmSync(lockPath, { force: true });
    return "retry";
  }

  if (existing.pid === process.pid && existing.token === nextLock.token) {
    return "refresh";
  }

  if (isProcessAlive(existing.pid)) {
    throw new ThemeDevConflictError(existing);
  }

  logger.warn(
    `Removing stale theme dev lock from exited process (PID ${existing.pid}, theme "${existing.themeId}").`,
  );
  rmSync(lockPath, { force: true });
  if (existing.themeId !== nextLock.themeId) {
    cleanupHmrTheme(existing.themeId, {
      apply: false,
      restoreConfig: true,
      verbose,
    });
  }
  return "retry";
}

function acquireThemeDevLock(themesDir: string, nextLock: ThemeDevLock, verbose?: boolean): void {
  const lockPath = getThemeDevLockPath(themesDir);
  mkdirp(dirname(lockPath));
  assertNoActiveLegacyThemeMarker(themesDir, nextLock.themeId);

  const serialized = JSON.stringify(nextLock, null, 2);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let fd: number | undefined;
    try {
      fd = openSync(lockPath, "wx");
      writeFileSync(fd, serialized);
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") {
        throw err;
      }
      const action = handleExistingThemeDevLock(lockPath, themesDir, nextLock, verbose);
      if (action === "refresh") {
        writeFileSync(lockPath, serialized);
        return;
      }
    } finally {
      if (fd !== undefined) {
        closeSync(fd);
      }
    }
  }

  const remaining = readJsonValidated<ThemeDevLock>(lockPath, ThemeDevLockSchema);
  throw new ThemeDevConflictError(
    remaining ?? { themeId: "unknown", pid: process.pid, port: nextLock.port },
  );
}

function backupExistingHmrDir<T extends object>(destDir: string, backupDir: string, meta: T): void {
  const markerPath = resolve(destDir, HMR_MARKER_FILE);
  if (existsSync(markerPath)) {
    return;
  }

  const hadExistingDir = existsSync(destDir);
  rmSync(backupDir, { recursive: true, force: true });
  writeDirBackupSnapshot(destDir, backupDir, HMR_BACKUP_META_FILE, meta, hadExistingDir);
}

function restoreHmrDirBackup<T extends { hadExistingDir: boolean }>(
  destDir: string,
  backupDir: string,
  schema: v.GenericSchema<unknown, T>,
): { hadArtifact: boolean; meta: T | undefined } {
  const markerPath = resolve(destDir, HMR_MARKER_FILE);
  const meta = readBackupMetadata<T>(backupDir, HMR_BACKUP_META_FILE, schema);

  if (!existsSync(markerPath) && !meta) {
    return { hadArtifact: false, meta: undefined };
  }

  restoreDirBackupFiles(destDir, backupDir, meta?.hadExistingDir);
  rmSync(backupDir, { recursive: true, force: true });

  return { hadArtifact: true, meta };
}

function collectMatchingSubdirs(
  dirPath: string,
  matchesSlug: (id: string) => boolean,
  requireMarker: boolean,
  found: Set<string>,
): void {
  if (!existsSync(dirPath)) return;
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    if (!entry.isDirectory() || !matchesSlug(entry.name)) continue;
    if (requireMarker && !existsSync(resolve(dirPath, entry.name, HMR_MARKER_FILE))) continue;
    found.add(entry.name);
  }
}

function findMarkedHmrDirs(
  baseDir: string,
  backupDirName: string,
  slugifiedName?: string,
): string[] {
  const found = new Set<string>();
  const matchesSlug = (id: string) => {
    if (!slugifiedName) return true;
    if (id === slugifiedName) return true;
    const match = id.match(new RegExp(`^${escapeRegex(slugifiedName)}-(\\d+)$`));
    return Boolean(match?.[1] && isValidPortSuffix(match[1]));
  };

  collectMatchingSubdirs(baseDir, matchesSlug, true, found);
  collectMatchingSubdirs(resolve(dirname(baseDir), backupDirName), matchesSlug, false, found);

  return [...found];
}

function runSpiceChecked(args: string[], verbose?: boolean): void {
  assertSpiceSuccess(args, runSpice(args, { verbose }));
}

function replaceDirViaStaging(destDir: string, populate: (stageDir: string) => void): void {
  const parentDir = dirname(destDir);
  mkdirp(parentDir);
  const stageDir = resolve(parentDir, `.sc-stage-${process.pid}-${randomBytes(4).toString("hex")}`);
  mkdirp(stageDir);
  try {
    populate(stageDir);
    rmSync(destDir, { recursive: true, force: true });
    renameSync(stageDir, destDir);
  } catch (err) {
    rmSync(stageDir, { recursive: true, force: true });
    throw err;
  }
}

/**
 * Removes an injected HMR extension file from disk (only if it carries `HMR_LOADER_MARKER`)
 * and disables it in Spicetify config.
 */
export function cleanupHmrExtension(
  extName: string,
  {
    apply = true,
    removeConfig = true,
    verbose,
  }: { apply?: boolean; removeConfig?: boolean; verbose?: boolean } = {},
): void {
  const extDir = getExtensionDir(verbose);
  const extPath = assertSafeChildDir(extDir, extName);
  const stat = lstatSync(extPath, { throwIfNoEntry: false });

  if (stat) {
    if (!hasHmrLoaderMarker(extPath)) {
      logger.warn(
        `Skipping removal of "${extName}" because it does not contain the "${HMR_LOADER_MARKER}" marker.`,
      );
      return;
    }
    rmSync(extPath, { force: true });
  }

  if (removeConfig) {
    runSpiceChecked(["config", "extensions", `${extName}-`], verbose);
  }
  if (apply) {
    runSpiceChecked(["apply"], verbose);
  }
}

/**
 * Removes a dev custom-app loader, restores any backed-up production custom app,
 * and updates Spicetify config accordingly.
 */
export function cleanupHmrCustomApp(
  customAppId: string,
  {
    apply = true,
    removeConfig = true,
    verbose,
  }: { apply?: boolean; removeConfig?: boolean; verbose?: boolean } = {},
): void {
  const customAppsDir = getCustomAppsDir(verbose);
  const destDir = assertSafeChildDir(customAppsDir, customAppId);
  const backupDir = getBackupDir(customAppsDir, HMR_BACKUP_DIR_NAME, customAppId);
  const { hadArtifact, meta } = restoreHmrDirBackup<CustomAppBackupMeta>(
    destDir,
    backupDir,
    CustomAppBackupMetaSchema,
  );
  if (!hadArtifact) {
    return;
  }

  if (removeConfig && !meta?.wasEnabled) {
    runSpiceChecked(["config", "custom_apps", `${customAppId}-`], verbose);
  }
  if (apply) {
    runSpiceChecked(["apply"], verbose);
  }
}

/**
 * Removes a dev theme loader, restores any backed-up production theme,
 * and restores the previous Spicetify theme settings.
 */
export function cleanupHmrTheme(
  themeId: string,
  {
    apply = true,
    restoreConfig = true,
    verbose,
  }: { apply?: boolean; restoreConfig?: boolean; verbose?: boolean } = {},
): void {
  const themesDir = getThemesDir(verbose);
  const destDir = assertSafeChildDir(themesDir, themeId);
  const backupDir = getBackupDir(themesDir, HMR_THEME_BACKUP_DIR_NAME, themeId);
  const { hadArtifact, meta } = restoreHmrDirBackup<ThemeBackupMeta>(
    destDir,
    backupDir,
    ThemeBackupMetaSchema,
  );
  releaseThemeDevLockForTheme(themesDir, themeId);
  if (!hadArtifact) {
    return;
  }

  if (restoreConfig) {
    restoreThemeSettings(themeId, meta, verbose);
  }
  if (apply) {
    runSpiceChecked(["apply"], verbose);
  }
}

/**
 * Lists all custom-app IDs under Spicetify CustomApps that currently hold a dev HMR marker or backup.
 */
export function findMarkedHmrCustomApps(slugifiedName?: string): string[] {
  return findMarkedHmrDirs(getCustomAppsDir(), HMR_BACKUP_DIR_NAME, slugifiedName);
}

/**
 * Lists all theme IDs under Spicetify Themes that currently hold a dev HMR marker or backup.
 */
export function findMarkedHmrThemes(slugifiedName?: string): string[] {
  return findMarkedHmrDirs(getThemesDir(), HMR_THEME_BACKUP_DIR_NAME, slugifiedName);
}

function buildExtensionPayload(
  rootLink: string,
  config: Extract<ResolvedSpicetifyConfig, { type: "extension" }>,
  port: number,
  root: string,
  token: string,
): ExtensionHmrPayload {
  const id = getHmrExtensionName(requireSlug(config), port);
  const code = renderLiveReloadLoader(
    rootLink,
    root,
    getMainDevEntry(config),
    `spicetify config extensions ${id}- && spicetify apply`,
    token,
  );
  return {
    kind: "extension",
    id,
    token,
    code,
    signature: JSON.stringify({ kind: "extension", id, code }),
  };
}

function buildCustomAppPayload(
  rootLink: string,
  config: Extract<ResolvedSpicetifyConfig, { type: "custom-app" }>,
  port: number,
  root: string,
  token: string,
): CustomAppHmrPayload {
  const id = getHmrCustomAppId(requireSlug(config), port);
  const removeCmd = `spicetify config custom_apps ${id}- && spicetify apply`;

  const hmrCustomAppIndex = readFileSync(hmrCustomAppFilePath, "utf8");
  const indexCode = replace(hmrCustomAppIndex, {
    _HOST_LINK: JSON.stringify(`${rootLink}${VIRTUAL_CUSTOM_APP_BROWSER_PATH}`),
    _VITE_CLIENT_LINK: JSON.stringify(`${rootLink}/@vite/client`),
    __SC_REMOVE_CMD__: JSON.stringify(removeCmd),
    [HMR_TOKEN_PLACEHOLDER]: JSON.stringify(token),
  });

  const extensions = resolveCustomAppExtensionOutputs(config, "js").map((output) => ({
    fileName: output.fileName,
    code: renderLiveReloadLoader(rootLink, root, output.entry, removeCmd, token),
  }));
  const subfiles = resolveCustomAppSubfileOutputs(
    config,
    root,
    extensions.map((ext) => ext.fileName),
  ).map((output) => ({
    fileName: output.fileName,
    code: renderLiveReloadLoader(rootLink, root, output.entry, removeCmd, token),
  }));

  const icon = readIconSafe(config.icon.default, "default");
  const activeIcon = config.icon.active ? readIconSafe(config.icon.active, "active") : icon;
  const manifestJson = JSON.stringify(
    {
      name: config.name,
      subfiles: subfiles.map((subfile) => subfile.fileName),
      subfiles_extension: extensions.map((ext) => ext.fileName),
      icon,
      "active-icon": activeIcon,
    },
    null,
    2,
  );

  return {
    kind: "custom-app",
    id,
    port,
    token,
    indexCode,
    subfiles,
    extensions,
    manifestJson,
    signature: JSON.stringify({
      kind: "custom-app",
      id,
      indexCode,
      subfiles,
      extensions,
      manifestJson,
    }),
  };
}

function buildGenericThemeColorIni(colorScheme?: string): string {
  const section = colorScheme || "Base";
  return [
    `[${section}]`,
    "text               = FFFFFF",
    "subtext            = B3B3B3",
    "main               = 121212",
    "sidebar            = 000000",
    "player             = 181818",
    "card               = 282828",
    "shadow             = 000000",
    "selected-row       = FFFFFF",
    "button             = 1DB954",
    "button-active      = 1ED760",
    "button-disabled    = 535353",
    "tab-active         = 282828",
    "notification       = 4687D6",
    "notification-error = E22134",
    "misc               = 7F7F7F",
    "",
  ].join("\n");
}

function buildThemePayload(
  rootLink: string,
  config: Extract<ResolvedSpicetifyConfig, { type: "theme" }>,
  port: number,
  root: string,
  token: string,
): ThemeHmrPayload {
  const id = getHmrThemeId(requireSlug(config), port);
  const removeCmd = 'spicetify config current_theme "" && spicetify apply';
  const themeJsCode = renderLiveReloadLoader(
    rootLink,
    root,
    getMainDevEntry(config),
    removeCmd,
    token,
  );
  const userCssCode = "/* Spicemod Creator Dev HMR Theme */\n";
  const colorScheme = config.colorScheme;
  const colorIniCode = buildGenericThemeColorIni(colorScheme);

  return {
    kind: "theme",
    id,
    port,
    token,
    root,
    themeJsCode,
    userCssCode,
    colorIniCode,
    colorScheme,
    signature: JSON.stringify({
      kind: "theme",
      id,
      themeJsCode,
      userCssCode,
      colorIniCode,
      colorScheme: colorScheme ?? null,
    }),
  };
}

function buildHmrPayload(
  rootLink: string,
  config: ResolvedSpicetifyConfig,
  port: number,
  root: string,
  token: string,
): HmrPayload & { verbose?: boolean } {
  const verbose = config.verbose;
  if (config.type === "custom-app") {
    return { ...buildCustomAppPayload(rootLink, config, port, root, token), verbose };
  }
  if (config.type === "theme") {
    return { ...buildThemePayload(rootLink, config, port, root, token), verbose };
  }
  return { ...buildExtensionPayload(rootLink, config, port, root, token), verbose };
}

/**
 * Runs an HMR injection step with unified `skipSpicetify` handling, error logging, and cleanup guarding.
 */
async function runHmrApply(
  payload: HmrPayload,
  label: string,
  onApply: (markDirty: () => void) => Promise<void>,
  onCleanup: (opts: { apply: boolean }) => void,
): Promise<HmrSession> {
  let injected = false;
  const markDirty = () => {
    injected = true;
  };
  const cleanup: HmrCleanup = ({ apply = true } = {}) => {
    if (!injected) return;
    injected = false;
    logger.info(`Removing Live reload ${label}...`);
    try {
      if (!env.skipSpicetify) {
        onCleanup({ apply });
      }
      logger.info(pc.green(`${CHECK} Cleanup successful.`));
    } catch (e) {
      logger.error(pc.red(`${CROSS} Cleanup failed: `), e);
    }
  };

  try {
    logger.debug(`Preparing Vite live reload ${label}...`);
    if (env.skipSpicetify) {
      logger.info(pc.yellow(`Skipping Spicetify HMR ${label} injection...`));
      return {
        kind: payload.kind,
        id: payload.id,
        token: payload.token,
        signature: payload.signature,
        cleanup,
      };
    }

    await onApply(markDirty);
    injected = true;
    logger.debug(pc.green(`${CHECK} Live reload ${label} injected successfully.`));
  } catch (err) {
    if (err instanceof ThemeDevConflictError) {
      throw err;
    }
    cleanup({ apply: false });
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      logger.warn(
        `Spicetify CLI not found, skipping HMR ${label} injection. Install Spicetify or set SPICETIFY_BIN.`,
      );
    } else {
      logger.error(
        pc.red(
          `${CROSS} Failed to inject HMR ${label}: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    }
  }

  return {
    kind: payload.kind,
    id: payload.id,
    token: payload.token,
    signature: payload.signature,
    cleanup,
  };
}

let warnedDevToolsDisabled = false;

function warnIfDevToolsDisabled(spiceConfig: Awaited<ReturnType<typeof getSpicetifyConfig>>) {
  if (warnedDevToolsDisabled || spiceConfig.Setting.always_enable_devtools === "1") return;
  warnedDevToolsDisabled = true;
  logger.info(
    pc.yellow(
      [
        "Tip: Spicetify DevTools is disabled (always_enable_devtools = 0).",
        "Enable it to inspect errors and console logs:",
        "  spicetify config always_enable_devtools 1",
        "  spicetify apply",
      ].join("\n"),
    ),
  );
}

function applyExtensionPayload(
  payload: ExtensionHmrPayload & { verbose?: boolean },
): Promise<HmrSession> {
  return runHmrApply(
    payload,
    "extension",
    async (markDirty) => {
      const spiceConfig = await getSpicetifyConfig(payload.verbose);
      warnIfDevToolsDisabled(spiceConfig);
      const destDir = getExtensionDir(payload.verbose);
      const extPath = assertSafeChildDir(destDir, payload.id);
      const existing = lstatSync(extPath, { throwIfNoEntry: false });
      if (existing?.isSymbolicLink()) {
        throw new Error(`Refusing to overwrite symlink at "${extPath}".`);
      }
      markDirty();
      mkdirp(destDir);
      writeFileSync(extPath, payload.code);

      runSpiceChecked(["config", "extensions", payload.id], payload.verbose);
      runSpiceChecked(["apply"], payload.verbose);
    },
    ({ apply }) => cleanupHmrExtension(payload.id, { apply, verbose: payload.verbose }),
  );
}

function writeCustomAppStage(stageDir: string, payload: CustomAppHmrPayload): void {
  writeFileSync(resolve(stageDir, "index.js"), payload.indexCode);
  for (const subfile of payload.subfiles) {
    const subfilePath = resolve(stageDir, subfile.fileName);
    if (!isPathInsideDir(stageDir, subfilePath)) {
      throw new Error(`Refusing to write HMR subfile outside staging dir: "${subfile.fileName}"`);
    }
    mkdirp(dirname(subfilePath));
    writeFileSync(subfilePath, subfile.code);
  }
  for (const ext of payload.extensions) {
    const extPath = assertSafeChildDir(stageDir, ext.fileName);
    writeFileSync(extPath, ext.code);
  }
  writeFileSync(resolve(stageDir, "manifest.json"), payload.manifestJson);
  writeFileSync(
    resolve(stageDir, HMR_MARKER_FILE),
    JSON.stringify({ customAppId: payload.id, port: payload.port }, null, 2),
  );
}

function applyCustomAppPayload(
  payload: CustomAppHmrPayload & { verbose?: boolean },
): Promise<HmrSession> {
  return runHmrApply(
    payload,
    "custom-app",
    async (markDirty) => {
      const spiceConfig = await getSpicetifyConfig(payload.verbose);
      warnIfDevToolsDisabled(spiceConfig);
      const customAppsDir = getCustomAppsDir(payload.verbose);
      const destDir = assertSafeChildDir(customAppsDir, payload.id);
      const enabledApps = new Set(spiceConfig.AdditionalOptions.custom_apps);
      const wasEnabled = enabledApps.has(payload.id);

      markDirty();
      backupExistingHmrDir<CustomAppBackupMeta>(
        destDir,
        getBackupDir(customAppsDir, HMR_BACKUP_DIR_NAME, payload.id),
        {
          customAppId: payload.id,
          wasEnabled,
          hadExistingDir: existsSync(destDir),
        },
      );
      replaceDirViaStaging(destDir, (stageDir) => writeCustomAppStage(stageDir, payload));

      runSpiceChecked(["config", "custom_apps", payload.id], payload.verbose);
      runSpiceChecked(["apply"], payload.verbose);
    },
    ({ apply }) => cleanupHmrCustomApp(payload.id, { apply, verbose: payload.verbose }),
  );
}

function applyThemePayload(payload: ThemeHmrPayload & { verbose?: boolean }): Promise<HmrSession> {
  let lockThemesDir: string | undefined;
  return runHmrApply(
    payload,
    "theme",
    async (markDirty) => {
      const themesDir = getThemesDir(payload.verbose);
      acquireThemeDevLock(
        themesDir,
        {
          themeId: payload.id,
          port: payload.port,
          pid: process.pid,
          token: payload.token,
          root: payload.root,
          startedAt: new Date().toISOString(),
        },
        payload.verbose,
      );
      lockThemesDir = themesDir;
      markDirty();

      const spiceConfig = await getSpicetifyConfig(payload.verbose);
      warnIfDevToolsDisabled(spiceConfig);
      const destDir = assertSafeChildDir(themesDir, payload.id);

      backupExistingHmrDir<ThemeBackupMeta>(
        destDir,
        getBackupDir(themesDir, HMR_THEME_BACKUP_DIR_NAME, payload.id),
        {
          themeId: payload.id,
          hadExistingDir: existsSync(destDir),
          previousTheme: spiceConfig.Setting.current_theme || "",
          previousColorScheme: spiceConfig.Setting.color_scheme ?? "",
          previousInjectThemeJs: spiceConfig.Setting.inject_theme_js || "1",
          previousInjectCss: spiceConfig.Setting.inject_css || "1",
        },
      );
      replaceDirViaStaging(destDir, (stageDir) => {
        writeFileSync(resolve(stageDir, "theme.js"), payload.themeJsCode);
        writeFileSync(resolve(stageDir, "user.css"), payload.userCssCode);
        writeFileSync(resolve(stageDir, "color.ini"), payload.colorIniCode);
        writeFileSync(
          resolve(stageDir, HMR_MARKER_FILE),
          JSON.stringify(
            {
              themeId: payload.id,
              port: payload.port,
              pid: process.pid,
              root: payload.root,
              token: payload.token,
            },
            null,
            2,
          ),
        );
      });

      applyThemeSpicetifyConfig(payload.id, payload.colorScheme, spiceConfig, payload.verbose);
      runSpiceChecked(["apply"], payload.verbose);
    },
    ({ apply }) => {
      try {
        cleanupHmrTheme(payload.id, { apply, verbose: payload.verbose });
      } finally {
        if (lockThemesDir) {
          releaseThemeDevLock(lockThemesDir, payload.token);
        }
      }
    },
  );
}

/**
 * Reconciles HMR injection across initial server starts and Vite config restarts.
 * Keeps the active Spicetify loader intact when restart leaves loader files unchanged,
 * and cleans up mismatched previous artifacts before running a single `spicetify apply`.
 */
export async function reconcileHmrInjection(
  rootLink: string,
  config: ResolvedSpicetifyConfig,
  port: number,
  root: string = process.cwd(),
  token?: string,
): Promise<HmrSession> {
  const rootKey = getRootKey(root);
  const prev = pendingRestartSessions.get(rootKey);
  pendingRestartSessions.delete(rootKey);

  const sessionToken = token ?? prev?.token ?? randomBytes(16).toString("hex");
  const payload = buildHmrPayload(rootLink, config, port, root, sessionToken);

  if (prev) {
    if (env.skipSpicetify) {
      prev.cleanup();
    } else if (
      prev.kind === payload.kind &&
      prev.id === payload.id &&
      prev.signature === payload.signature
    ) {
      logger.debug(pc.dim(`Keeping active ${payload.kind} HMR loader (${payload.id}) on restart.`));
      return prev;
    } else if (prev.kind !== payload.kind || prev.id !== payload.id) {
      prev.cleanup({ apply: false });
    }
  }

  if (payload.kind === "custom-app") {
    return applyCustomAppPayload(payload);
  }
  if (payload.kind === "theme") {
    return applyThemePayload(payload);
  }
  return applyExtensionPayload(payload);
}

export const injectHMRExtension = async (
  rootLink: string,
  config: Extract<ResolvedSpicetifyConfig, { type: "extension" }>,
  port: number,
  root: string = process.cwd(),
  token: string = randomBytes(16).toString("hex"),
): Promise<HmrCleanup> => {
  const payload = buildExtensionPayload(rootLink, config, port, root, token);
  const session = await applyExtensionPayload(payload);
  return session.cleanup;
};

export const injectHMRTheme = async (
  rootLink: string,
  config: ResolvedSpicetifyConfig,
  port: number,
  root: string = process.cwd(),
  token: string = randomBytes(16).toString("hex"),
): Promise<HmrCleanup> => {
  if (config.type !== "theme") {
    throw new Error("only supports theme templates");
  }
  const payload = buildThemePayload(rootLink, config, port, root, token);
  const session = await applyThemePayload(payload);
  return session.cleanup;
};

export const injectHMRCustomApp = async (
  rootLink: string,
  config: ResolvedSpicetifyConfig,
  port: number,
  root: string = process.cwd(),
  token: string = randomBytes(16).toString("hex"),
): Promise<HmrCleanup> => {
  if (config.type !== "custom-app") {
    throw new Error("only supports custom-app templates");
  }
  const payload = buildCustomAppPayload(rootLink, config, port, root, token);
  const session = await applyCustomAppPayload(payload);
  return session.cleanup;
};
