# `@spicemod/creator`

CLI and Vite 8 plugin for building Spicetify extensions, themes, and custom apps

## Package

If you are looking for the `@spicemod/creator` package, you can find it in the [`packages/spicemod-creator/`](./packages/spicemod-creator/) directory.

## Project structure

This project uses Bun workspaces and Turborepo to develop `@spicemod/creator` from the `packages/spicemod-creator/` directory, along with an internal Vite 8 externals plugin in [`packages/vite-plugin-external/`](./packages/vite-plugin-external/) (adapted from [`fengxinming/vite-plugins`](https://github.com/fengxinming/vite-plugins/tree/main/plugins/vite-plugin-external), MIT). An Astro Starlight documentation site is available in the [`apps/docs/`](./apps/docs/) directory and deployed at [spicetify-creator.sanooj.uk](https://spicetify-creator.sanooj.uk/).

## TODO

- [] Make better documentation
- [] Review templates and HMR setup
- [] More framework support ?
- [] Review the current docs (AI gen for now)

## License

[MIT](/LICENSE)

Versions under `0.0.38` are licensed under GPL-3.0.
