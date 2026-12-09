# @spicemod/creator

CLI (`sc` / `spicemod-creator`) and Vite 8 plugin (`@spicemod/creator/vite`) for building Spicetify extensions, themes, and custom apps.

Documentation: [spicetify-creator.sanooj.uk](https://spicetify-creator.sanooj.uk/)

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

## CLI Commands

- **`create [path]`** (`init`): Scaffold an `extension`, `theme`, or `custom-app` project.
- **`preview [root]`**: Back up current Spicetify state, copy built artifacts, and apply them locally (`--build`, `--color-scheme`), or revert with `--clear` / `--remove` (`--all`).
- **`manifest`**: Generate or validate Spicetify Marketplace `manifest.json` (`--check`, `--dry-run`, `--merge`).
- **`update-types`**: Download or update Spicetify TypeScript definitions into `src/types/spicetify.d.ts`.
- **`clean-spicetify`** (`clean-spice`): Remove temporary HMR extensions, themes, and custom apps from Spicetify (`--all`).

Projects run standard Vite scripts (`vite dev` and `vite build`) configured via `spicetify()` in `vite.config.ts` / `vite.config.js`.

## Features

- **Project Scaffolding**: Templates for extensions, themes, and custom apps with TypeScript or JavaScript, React or Vanilla, and Oxlint, Biome, or ESLint.
- **Vite 8 Bundling**: Outputs `.mjs` (ESM) or `.js` (IIFE) extensions/themes, plus chunked `index.js`, `style.css`, `manifest.json`, and optional startup `extension.*` for custom apps.
- **Dev & HMR**: Injects temporary live-reload loaders into Spicetify during `vite dev` (with live `color.ini` scheme HMR and Profile Menu switcher for themes) and cleans them up on exit.
- **Spicetify Integration**: Automatically copies builds to Spicetify directories, optionally runs `spicetify apply`, and generates/validates Marketplace `manifest.json` files.

## Acknowledgements

- Embedded Vite 8 externals support is adapted from [`fengxinming/vite-plugins/plugins/vite-plugin-external`](https://github.com/fengxinming/vite-plugins/tree/main/plugins/vite-plugin-external) by [Jesse Feng](https://github.com/fengxinming) (MIT License).

## License

[MIT](https://github.com/sanoojes/spicetify-creator/blob/main/LICENSE)

Versions under `0.0.38` are licensed under GPL-3.0.
