---
"@spicemod/creator": patch
---

Enforce a single active theme dev server at a time using an atomic lock (`.sc-hmr-theme-backups/active-theme.lock`) and legacy live-marker checks while keeping concurrent extension and custom-app dev servers supported; auto-recover stale locks from exited processes and close conflicting servers cleanly with `ThemeDevConflictError`.

Harden dev HMR with per-session token verification for `/@spicemod/*` endpoints, strict CORS origin allowlisting, `// @sc-hmr-loader` marker checks before deleting extension loaders, and `server.config`-keyed HMR token lookup for Vite 8.

Suppress Spicetify copy/apply side effects during `sc preview --build` via `sideEffectGuard`, and stop auto-loading `.env` files in `env.ts` so `process.env` is read directly.

Harden Marketplace manifest validation to require `https://` for remote URLs, reject Windows drive-relative paths and escaping paths, sort merged entries deterministically, and escape glob characters in `outDir`.

Fix `create` prompt cancellation narrowing, `buildExtraEntryBuildConfig` typing (`InlineConfig`), parallel custom-app extra entry builds, and Vite 8 `SIGTERM` listener test assertions.
