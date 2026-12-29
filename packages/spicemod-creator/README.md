# @spicemod/creator

CLI (`sc` / `spicemod-creator`) and Vite 8 plugin (`@spicemod/creator/vite`) for building Spicetify extensions, themes, and custom apps.

Documentation: [spicetify-creator.sanooj.uk](https://spicetify-creator.sanooj.uk/)

## Requirements

- **Node.js** `^20.19.0 || >=22.12.0` (or **Bun**)
- **Vite** `^8.0.0` (peer dependency)
- **Sass** (`sass-embedded`, optional peer dependency — only needed for `.scss`/`.sass` stylesheets)
- **Spicetify CLI v2** (optional for CI builds with `SPICETIFY_SKIP=true` or `CI=true`)

## Quick Start

```bash
# npm
npx @spicemod/creator create

# pnpm
pnpm dlx @spicemod/creator create

# yarn
yarn dlx @spicemod/creator create

# bun
bunx @spicemod/creator create
```

Non-interactive scaffolding (`-y` / `--no-input`) refuses to overwrite a non-empty directory unless `--force` is passed.

## CLI Commands

- **`create [path]`** (`init`): Scaffold an `extension`, `theme`, or `custom-app` project (`-y`, `--force`, `--no-input`, `-t`, `--language`, `--framework`, `--linter`, `--pm`).
- **`preview [root]`**: Back up current Spicetify state, copy built artifacts, and apply them locally (`--build`, `--color-scheme`), or revert with `--clear` / `--remove` (`--all`).
- **`manifest`**: Generate or validate Spicetify Marketplace `manifest.json` (`--check`, `--collect`, `--dry-run`, `--merge`). Remote Marketplace asset URLs must use `https://`.
- **`update-types`**: Download or update Spicetify TypeScript definitions into `src/types/spicetify.d.ts`.
- **`clean-spicetify`** (`clean-spice`): Remove temporary HMR extensions (verified by the `// @sc-hmr-loader` header), themes, and custom apps from Spicetify (`--all`).

Projects run standard Vite scripts (`vite dev` and `vite build`) configured via `spicetify()` in `vite.config.ts` / `vite.config.js`.

## Features

- **Project Scaffolding**: Templates for extensions, themes, and custom apps with TypeScript or JavaScript, React or Vanilla, and Oxlint, Biome, or ESLint.
- **Vite 8 Bundling**: Outputs `.mjs` (ESM) or `.js` (IIFE) extensions/themes, plus custom-app `index.js`, `style.css`, `manifest.json`, optional single or multiple startup extensions (`entry.extension: string | string[]`), and optional `entry.subfiles` (IIFE `.js`).
- **Dev & HMR**: Injects marked temporary live-reload loaders (`// @sc-hmr-loader`) secured with a per-session token and an explicit localhost/`https://xpui.app.spotify.com` CORS allowlist (with live `color.ini` scheme HMR and Profile Menu switcher for themes), cleaning them up on exit.
- **Spicetify Integration**: Validates trimmed non-empty slugs, copies builds to Spicetify directories, optionally runs `spicetify apply`, and generates/validates Marketplace `manifest.json` files.
- **Environment Variables**: Process environment variables only — `.env` files are **not** auto-loaded (`SPICETIFY_BIN`, `SPICETIFY_SKIP`, `CI`, `IS_DEV`, `SC_QUIET`/`QUIET`, `SC_VERBOSE`/`VERBOSE`, `NO_COLOR`, `FORCE_COLOR`, `NO_CLEAR`).

## License

[MIT](https://github.com/sanoojes/spicetify-creator/blob/main/LICENSE)

Versions under `0.0.38` are licensed under GPL-3.0.
