import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";

import { normalizePath } from "vite";

import { getEnName } from "@/config";
import type { ResolvedSpicetifyConfig } from "@/config/schema";
import { CHECK, CROSS, DEFAULT_PORT } from "@/constants";
import { env } from "@/env";
import { hmrCustomAppFilePath, liveReloadFilePath } from "@/metadata";
import { pc, urlSlugify } from "@/utils/common";
import { mkdirp, replace } from "@/utils/fs";
import { logger } from "@/utils/logger";
import {
  getCustomAppsDir,
  getExtensionDir,
  getSpicetifyConfig,
  getThemesDir,
  runSpice,
} from "@/utils/spicetify";
import { VIRTUAL_CUSTOM_APP_BROWSER_PATH } from "@/vite/plugins/customAppHmr";

export const HMR_MARKER_FILE = ".sc-hmr-loader";
const HMR_BACKUP_DIR_NAME = ".sc-hmr-backups";
const HMR_THEME_BACKUP_DIR_NAME = ".sc-hmr-theme-backups";
const HMR_BACKUP_META_FILE = "metadata.json";

type CustomAppBackupMeta = {
  customAppId: string;
  wasEnabled: boolean;
  hadExistingDir: boolean;
};

type ThemeBackupMeta = {
  themeId: string;
  hadExistingDir: boolean;
  previousTheme: string;
  previousColorScheme: string;
  previousInjectThemeJs: string;
  previousInjectCss: string;
};

type HmrCleanup = (opts?: { apply?: boolean }) => void;

export type HmrSession = {
  kind: "extension" | "custom-app" | "theme";
  id: string;
  signature: string;
  cleanup: HmrCleanup;
};

type ExtensionHmrPayload = {
  kind: "extension";
  id: string;
  code: string;
  signature: string;
};

type CustomAppHmrPayload = {
  kind: "custom-app";
  id: string;
  port: number;
  indexCode: string;
  extensionCode: string | null;
  manifestJson: string;
  signature: string;
};

type ThemeHmrPayload = {
  kind: "theme";
  id: string;
  port: number;
  themeJsCode: string;
  userCssCode: string;
  colorIniCode: string;
  colorScheme?: string;
  signature: string;
};

type HmrPayload = ExtensionHmrPayload | CustomAppHmrPayload | ThemeHmrPayload;

const pendingRestartSessions = new Map<string, HmrSession>();

function getRootKey(root: string): string {
  return normalizePath(resolve(root));
}

export function deferHmrRestart(root: string, session: HmrSession): void {
  pendingRestartSessions.set(getRootKey(root), session);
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

export function getHmrExtensionName(slugifiedName: string, port: number): string {
  const base = slugifiedName || "helper";
  return port === DEFAULT_PORT ? `sc-${base}.js` : `sc-${base}-${port}.js`;
}

function isHmrExtensionFile(fileName: string, slugifiedName?: string): boolean {
  if (!slugifiedName) {
    return /^sc-.+\.js$/.test(fileName);
  }
  const base = escapeRegex(slugifiedName);
  return new RegExp(`^sc-${base}(?:-\\d+)?\\.js$`).test(fileName);
}

export function findHmrExtensions(
  configuredExtensions: Set<string>,
  slugifiedName?: string,
): string[] {
  const found = new Set<string>();
  const extDir = getExtensionDir();

  if (existsSync(extDir)) {
    for (const entry of readdirSync(extDir, { withFileTypes: true })) {
      if (entry.isFile() && isHmrExtensionFile(entry.name, slugifiedName)) {
        found.add(entry.name);
      }
    }
  }

  for (const extName of configuredExtensions) {
    if (isHmrExtensionFile(extName, slugifiedName)) {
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
  const rel = normalizePath(relative(root, filePath));
  if (rel && !rel.startsWith("..") && !isAbsolute(rel)) {
    return `${rootLink}/${rel}`;
  }
  const normalized = normalizePath(filePath);
  return `${rootLink}/@fs${normalized.startsWith("/") ? "" : "/"}${normalized}`;
}

function renderLiveReloadLoader(
  rootLink: string,
  root: string,
  entryPath: string,
  removeCmd: string,
): string {
  const sourceCode = readFileSync(liveReloadFilePath, "utf8");
  return replace(sourceCode, {
    __SC_VITE_CLIENT_URL__: JSON.stringify(`${rootLink}/@vite/client`),
    __SC_ENTRY_URL__: JSON.stringify(toViteDevUrl(rootLink, root, entryPath)),
    __SC_REMOVE_CMD__: JSON.stringify(removeCmd),
  });
}

function getBackupDir(baseDir: string, backupDirName: string, id: string): string {
  return resolve(dirname(baseDir), backupDirName, id);
}

function readBackupMeta<T>(backupDir: string): T | undefined {
  const metaPath = resolve(backupDir, HMR_BACKUP_META_FILE);
  if (!existsSync(metaPath)) return undefined;
  try {
    return JSON.parse(readFileSync(metaPath, "utf8")) as T;
  } catch {
    return undefined;
  }
}

function backupExistingHmrDir<T extends object>(destDir: string, backupDir: string, meta: T): void {
  const markerPath = resolve(destDir, HMR_MARKER_FILE);
  if (existsSync(markerPath)) {
    return;
  }

  const hadExistingDir = existsSync(destDir);
  rmSync(backupDir, { recursive: true, force: true });
  mkdirp(backupDir);
  writeFileSync(resolve(backupDir, HMR_BACKUP_META_FILE), JSON.stringify(meta, null, 2));

  if (hadExistingDir) {
    const filesDir = resolve(backupDir, "files");
    mkdirp(filesDir);
    cpSync(destDir, filesDir, { recursive: true });
  }
}

function restoreHmrDirBackup<T extends { hadExistingDir: boolean }>(
  destDir: string,
  backupDir: string,
): { hadArtifact: boolean; meta: T | undefined } {
  const markerPath = resolve(destDir, HMR_MARKER_FILE);
  const backupFilesDir = resolve(backupDir, "files");
  const meta = readBackupMeta<T>(backupDir);

  if (!existsSync(markerPath) && !meta) {
    return { hadArtifact: false, meta: undefined };
  }

  rmSync(destDir, { recursive: true, force: true });

  if (meta?.hadExistingDir && existsSync(backupFilesDir)) {
    mkdirp(destDir);
    cpSync(backupFilesDir, destDir, { recursive: true });
  }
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
  const matchesSlug = (id: string) =>
    !slugifiedName ||
    id === slugifiedName ||
    new RegExp(`^${escapeRegex(slugifiedName)}-\\d+$`).test(id);

  collectMatchingSubdirs(baseDir, matchesSlug, true, found);
  collectMatchingSubdirs(resolve(dirname(baseDir), backupDirName), matchesSlug, false, found);

  return [...found];
}

/**
 * Removes an injected HMR extension file from disk and disables it in Spicetify config.
 */
export function cleanupHmrExtension(
  extName: string,
  { apply = true, removeConfig = true }: { apply?: boolean; removeConfig?: boolean } = {},
): void {
  const extPath = resolve(getExtensionDir(), extName);
  rmSync(extPath, { force: true });

  if (removeConfig) {
    runSpice(["config", "extensions", `${extName}-`]);
  }
  if (apply) {
    runSpice(["apply"]);
  }
}

/**
 * Removes a dev custom-app loader, restores any backed-up production custom app,
 * and updates Spicetify config accordingly.
 */
export function cleanupHmrCustomApp(
  customAppId: string,
  { apply = true, removeConfig = true }: { apply?: boolean; removeConfig?: boolean } = {},
): void {
  const customAppsDir = getCustomAppsDir();
  const destDir = resolve(customAppsDir, customAppId);
  const backupDir = getBackupDir(customAppsDir, HMR_BACKUP_DIR_NAME, customAppId);
  const { hadArtifact, meta } = restoreHmrDirBackup<CustomAppBackupMeta>(destDir, backupDir);
  if (!hadArtifact) {
    return;
  }

  if (removeConfig && !meta?.wasEnabled) {
    runSpice(["config", "custom_apps", `${customAppId}-`]);
  }
  if (apply) {
    runSpice(["apply"]);
  }
}

function restoreThemeSpicetifyConfig(themeId: string, meta: ThemeBackupMeta | undefined): void {
  if (!meta) {
    runSpice(["config", "current_theme", "SpicetifyDefault"]);
    runSpice(["config", "color_scheme", ""]);
    return;
  }

  const restoredTheme =
    meta.previousTheme && (meta.previousTheme !== themeId || meta.hadExistingDir)
      ? meta.previousTheme
      : "SpicetifyDefault";
  runSpice(["config", "current_theme", restoredTheme]);
  runSpice(["config", "color_scheme", meta.previousColorScheme]);

  if (meta.previousInjectThemeJs && meta.previousInjectThemeJs !== "1") {
    runSpice(["config", "inject_theme_js", meta.previousInjectThemeJs]);
  }
  if (meta.previousInjectCss && meta.previousInjectCss !== "1") {
    runSpice(["config", "inject_css", meta.previousInjectCss]);
  }
}

/**
 * Removes a dev theme loader, restores any backed-up production theme,
 * and restores the previous Spicetify theme settings.
 */
export function cleanupHmrTheme(
  themeId: string,
  { apply = true, restoreConfig = true }: { apply?: boolean; restoreConfig?: boolean } = {},
): void {
  const themesDir = getThemesDir();
  const destDir = resolve(themesDir, themeId);
  const backupDir = getBackupDir(themesDir, HMR_THEME_BACKUP_DIR_NAME, themeId);
  const { hadArtifact, meta } = restoreHmrDirBackup<ThemeBackupMeta>(destDir, backupDir);
  if (!hadArtifact) {
    return;
  }

  if (restoreConfig) {
    restoreThemeSpicetifyConfig(themeId, meta);
  }
  if (apply) {
    runSpice(["apply"]);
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
): ExtensionHmrPayload {
  const id = getHmrExtensionName(urlSlugify(getEnName(config.name)), port);
  const code = renderLiveReloadLoader(
    rootLink,
    root,
    getMainDevEntry(config),
    `spicetify config extensions ${id}- && spicetify apply`,
  );
  return {
    kind: "extension",
    id,
    code,
    signature: JSON.stringify({ kind: "extension", id, code }),
  };
}

function buildCustomAppPayload(
  rootLink: string,
  config: Extract<ResolvedSpicetifyConfig, { type: "custom-app" }>,
  port: number,
  root: string,
): CustomAppHmrPayload {
  const identifier = getEnName(config.name);
  const id = getHmrCustomAppId(urlSlugify(identifier), port);
  const removeCmd = `spicetify config custom_apps ${id}- && spicetify apply`;

  const hmrCustomAppIndex = readFileSync(hmrCustomAppFilePath, "utf8");
  const indexCode = replace(hmrCustomAppIndex, {
    _HOST_LINK: JSON.stringify(`${rootLink}${VIRTUAL_CUSTOM_APP_BROWSER_PATH}`),
    _VITE_CLIENT_LINK: JSON.stringify(`${rootLink}/@vite/client`),
    __SC_REMOVE_CMD__: JSON.stringify(removeCmd),
  });

  const extensionCode = config.entry.extension
    ? renderLiveReloadLoader(rootLink, root, config.entry.extension, removeCmd)
    : null;

  const icon = readFileSync(config.icon.default).toString();
  const activeIcon = config.icon.active ? readFileSync(config.icon.active).toString() : icon;
  const manifestJson = JSON.stringify(
    {
      name: config.name,
      subfiles: [],
      subfiles_extension: extensionCode ? ["extension.js"] : [],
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
    indexCode,
    extensionCode,
    manifestJson,
    signature: JSON.stringify({ kind: "custom-app", id, indexCode, extensionCode, manifestJson }),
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
): ThemeHmrPayload {
  const id = getHmrThemeId(urlSlugify(getEnName(config.name)), port);
  const removeCmd = "spicetify config current_theme SpicetifyDefault && spicetify apply";
  const themeJsCode = renderLiveReloadLoader(rootLink, root, getMainDevEntry(config), removeCmd);
  const userCssCode = "/* Spicemod Creator Dev HMR Theme */\n";
  const colorScheme = config.colorScheme;
  const colorIniCode = buildGenericThemeColorIni(colorScheme);

  return {
    kind: "theme",
    id,
    port,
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
): HmrPayload {
  if (config.type === "custom-app") {
    return buildCustomAppPayload(rootLink, config, port, root);
  }
  if (config.type === "theme") {
    return buildThemePayload(rootLink, config, port, root);
  }
  return buildExtensionPayload(rootLink, config, port, root);
}

/**
 * Runs an HMR injection step with unified `skipSpicetify` handling, error logging, and cleanup guarding.
 */
async function runHmrApply(
  payload: HmrPayload,
  label: string,
  onApply: () => Promise<void>,
  onCleanup: (opts: { apply: boolean }) => void,
): Promise<HmrSession> {
  let injected = false;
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
      return { kind: payload.kind, id: payload.id, signature: payload.signature, cleanup };
    }

    await onApply();
    injected = true;
    logger.debug(pc.green(`${CHECK} Live reload ${label} injected successfully.`));
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      logger.warn(`Spicetify CLI not found, skipping HMR ${label} injection.`);
    } else {
      logger.error(
        pc.red(
          `${CROSS} Failed to inject HMR ${label}: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    }
  }

  return { kind: payload.kind, id: payload.id, signature: payload.signature, cleanup };
}

function applyExtensionPayload(payload: ExtensionHmrPayload): Promise<HmrSession> {
  return runHmrApply(
    payload,
    "extension",
    async () => {
      await getSpicetifyConfig();
      const destDir = getExtensionDir();
      mkdirp(destDir);
      writeFileSync(resolve(destDir, payload.id), payload.code);

      runSpice(["config", "extensions", payload.id]);
      runSpice(["apply"]);
    },
    ({ apply }) => cleanupHmrExtension(payload.id, { apply }),
  );
}

function applyCustomAppPayload(payload: CustomAppHmrPayload): Promise<HmrSession> {
  return runHmrApply(
    payload,
    "custom-app",
    async () => {
      const spiceConfig = await getSpicetifyConfig();
      const customAppsDir = getCustomAppsDir();
      const destDir = resolve(customAppsDir, payload.id);
      const enabledApps = new Set(spiceConfig.AdditionalOptions.custom_apps);
      const wasEnabled = enabledApps.has(payload.id);

      backupExistingHmrDir<CustomAppBackupMeta>(
        destDir,
        getBackupDir(customAppsDir, HMR_BACKUP_DIR_NAME, payload.id),
        {
          customAppId: payload.id,
          wasEnabled,
          hadExistingDir: existsSync(destDir),
        },
      );
      rmSync(destDir, { recursive: true, force: true });
      mkdirp(destDir);

      writeFileSync(resolve(destDir, "index.js"), payload.indexCode);
      const extensionJsPath = resolve(destDir, "extension.js");
      if (payload.extensionCode) {
        writeFileSync(extensionJsPath, payload.extensionCode);
      } else {
        rmSync(extensionJsPath, { force: true });
      }
      writeFileSync(resolve(destDir, "manifest.json"), payload.manifestJson);
      writeFileSync(
        resolve(destDir, HMR_MARKER_FILE),
        JSON.stringify({ customAppId: payload.id, port: payload.port }, null, 2),
      );

      runSpice(["config", "custom_apps", payload.id]);
      runSpice(["apply"]);
    },
    ({ apply }) => cleanupHmrCustomApp(payload.id, { apply }),
  );
}

function applyThemePayload(payload: ThemeHmrPayload): Promise<HmrSession> {
  return runHmrApply(
    payload,
    "theme",
    async () => {
      const spiceConfig = await getSpicetifyConfig();
      const themesDir = getThemesDir();
      const destDir = resolve(themesDir, payload.id);

      backupExistingHmrDir<ThemeBackupMeta>(
        destDir,
        getBackupDir(themesDir, HMR_THEME_BACKUP_DIR_NAME, payload.id),
        {
          themeId: payload.id,
          hadExistingDir: existsSync(destDir),
          previousTheme: spiceConfig.Setting.current_theme || "SpicetifyDefault",
          previousColorScheme: spiceConfig.Setting.color_scheme ?? "",
          previousInjectThemeJs: spiceConfig.Setting.inject_theme_js || "1",
          previousInjectCss: spiceConfig.Setting.inject_css || "1",
        },
      );
      rmSync(destDir, { recursive: true, force: true });
      mkdirp(destDir);

      writeFileSync(resolve(destDir, "theme.js"), payload.themeJsCode);
      writeFileSync(resolve(destDir, "user.css"), payload.userCssCode);
      writeFileSync(resolve(destDir, "color.ini"), payload.colorIniCode);
      writeFileSync(
        resolve(destDir, HMR_MARKER_FILE),
        JSON.stringify({ themeId: payload.id, port: payload.port }, null, 2),
      );

      runSpice(["config", "current_theme", payload.id]);
      runSpice(["config", "color_scheme", payload.colorScheme ?? ""]);
      if (spiceConfig.Setting.inject_theme_js !== "1") {
        runSpice(["config", "inject_theme_js", "1"]);
      }
      if (spiceConfig.Setting.inject_css !== "1") {
        runSpice(["config", "inject_css", "1"]);
      }
      runSpice(["apply"]);
    },
    ({ apply }) => cleanupHmrTheme(payload.id, { apply }),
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
): Promise<HmrSession> {
  const rootKey = getRootKey(root);
  const prev = pendingRestartSessions.get(rootKey);
  pendingRestartSessions.delete(rootKey);

  const payload = buildHmrPayload(rootLink, config, port, root);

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
): Promise<HmrCleanup> => {
  const payload = buildExtensionPayload(rootLink, config, port, root);
  const session = await applyExtensionPayload(payload);
  return session.cleanup;
};

export const injectHMRTheme = async (
  rootLink: string,
  config: ResolvedSpicetifyConfig,
  port: number,
  root: string = process.cwd(),
): Promise<HmrCleanup> => {
  if (config.type !== "theme") {
    throw new Error("only supports theme templates");
  }
  const payload = buildThemePayload(rootLink, config, port, root);
  const session = await applyThemePayload(payload);
  return session.cleanup;
};

export const injectHMRCustomApp = async (
  rootLink: string,
  config: ResolvedSpicetifyConfig,
  port: number,
  root: string = process.cwd(),
): Promise<HmrCleanup> => {
  if (config.type !== "custom-app") {
    throw new Error("only supports custom-app templates");
  }
  const payload = buildCustomAppPayload(rootLink, config, port, root);
  const session = await applyCustomAppPayload(payload);
  return session.cleanup;
};
