# @spicemod/creator

## 1.0.0-beta.4

### Patch Changes

- Enforce a single active theme dev server at a time using an atomic lock (`.sc-hmr-theme-backups/active-theme.lock`) and legacy live-marker checks while keeping concurrent extension and custom-app dev servers supported; auto-recover stale locks from exited processes and close conflicting servers cleanly with `ThemeDevConflictError`.
- Harden dev HMR with per-session token verification for `/@spicemod/*` endpoints, strict CORS origin allowlisting, `// @sc-hmr-loader` marker checks before deleting extension loaders, and `server.config`-keyed HMR token lookup for Vite 8.
- Suppress Spicetify copy/apply side effects during `sc preview --build` via `sideEffectGuard`, and stop auto-loading `.env` files in `env.ts` so `process.env` is read directly.
- Harden Marketplace manifest validation to require `https://` for remote URLs, reject Windows drive-relative paths and escaping paths, sort merged entries deterministically, and escape glob characters in `outDir`.
- Fix `create` prompt cancellation narrowing, `buildExtraEntryBuildConfig` typing (`InlineConfig`), parallel custom-app extra entry builds, and Vite 8 `SIGTERM` listener test assertions.
- Move `vite` (`^8.0.0`) and `sass-embedded` (`^1.109.0`) to optional `peerDependencies`, remove `dotenv`, switch package `exports` to `{ types, default }`, mark `sideEffects: false`, and require `--force` on non-interactive `sc create` in non-empty directories.
- Validate trimmed non-empty slugs (`urlSlugify` / `varSlugify`) with `assertSafeChildDir` before destructive deletes, check manifest containment before reads, and add `hasControlChar` validation without control-character regexes.
- Avoid false-positive custom-app `footer` override warnings, preserve `cause` on icon read errors, extract `writeBundle` and CLI/plugin helpers, replace `.sort()` with `.toSorted()`, and add runtime `node:vm` tests for `hmrCustomApp.js` and `liveReload.js` templates.
- Update lockfile dependencies for `immutable` (`5.1.8`) and `picomatch` (`4.0.4`) advisories.

## 1.0.0-beta.3

### Patch Changes

- Define default `process.env.NODE_ENV` based on Vite `mode` (`development` or `production`) for Spotify browser runtime compatibility.
- Remove unused `.spicetify/` entry from scaffold template `.gitignore` files.

## 1.0.0-beta.2

### Minor Changes

- Add monorepo Marketplace `mode: "fragment"` and `sc manifest --collect` for race-free parallel workspace builds with deterministic sorting and atomic writes.
- Add verbose mode (`-v`, `--verbose`, `SC_VERBOSE`/`VERBOSE`, or `spicetify({ verbose: true })`) to log internal Spicetify commands (`path`, `--version`) and stdout/stderr; hide internal lookup commands by default and log invoked `config`/`apply` commands.
- Add `manifest` and `manifest:check` scripts to scaffolded `package.json`.
- Add jsDelivr fallback URL (`cdn.jsdelivr.net/gh/spicetify/cli@refs/heads/main/globals.d.ts`) to `sc update-types`.
- Add one-time DevTools tip during dev HMR when `always_enable_devtools` is disabled in Spicetify config.
- Fix backup/restore ordering to prevent data loss when backups are missing or copies fail, validate Spicetify command exit codes with actionable `ENOENT` errors (`SPICETIFY_BIN` + install link), and avoid wiping `current_theme` if the user switched themes.
- Fix custom-app dev HMR resolution for explicit relative `entry` and `icon` paths, track Vite dev server HMR state per server instance, await in-flight `reconcileHmrInjection` before `SIGINT` exit, detach watcher listeners on close, guard transform query suffixes, and remove `forwardConsole: true` default.
- Fix `colorIni` prototype-safe scheme lookups and empty-section warning line numbers, `toRepoRelativePath` handling for `..foo`, `upsertEntry` merge identity by `(name, type)`, `mkdirp` `EEXIST` masking, `replace` key-length sorting, `urlSlugify` hyphen trimming, `is-online` proxy fallbacks, and Windows `shell` option on `package-manager` spawn.

## 1.0.0-beta.1

### Minor Changes

- Improve the dev server index page with a project type and name badge, an Open Spotify action button, HMR usage tips, and documentation links

### Patch Changes

- Use upstream `vite-plugin-external@^8.1.0` instead of the internal workspace copy, and replace `"SpicetifyDefault"` theme defaults and backup fallbacks with `""`
- Suppress the unnecessary `vite-plugin-external` startup banner when initializing Vite externals

## 1.0.0-beta.0

### Major Changes

- Initial Beta release
