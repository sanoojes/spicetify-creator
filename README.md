# `@spicemod/creator`

CLI and Vite 8 plugin for building Spicetify extensions, themes, and custom apps.

## Package

If you are looking for the published `@spicemod/creator` package, see [`packages/spicemod-creator/`](./packages/spicemod-creator/).

## Project structure

This monorepo uses Bun workspaces (`bun@1.4.5`) and Turborepo:

- [`packages/spicemod-creator/`](./packages/spicemod-creator/) — CLI (`sc` / `spicemod-creator`), Vite 8 plugin (`@spicemod/creator/vite`), Marketplace helpers, and project templates.
- [`apps/docs/`](./apps/docs/) — Astro Starlight documentation site deployed at [spicetify-creator.sanooj.uk](https://spicetify-creator.sanooj.uk/).

## Development

```bash
bun install
bun run build
bun run test
bun run typecheck
bun run lint
bun run fmt:check
```

Additional commands:

- `bun run dev` — Run workspace dev tasks via Turborepo.
- `bun run fmt` / `bun run lint:fix` — Auto-format or auto-fix with `oxfmt` / `oxlint`.
- `bun run --cwd apps/docs check` — Typecheck the docs site (requires `@astrojs/check`).
- `bun pm pack --dry-run` (in `packages/spicemod-creator/`) — Preview the published tarball contents.

## Releases

Versioning and publishing use Changesets (`.changeset/`), currently in `beta` prerelease mode (`.changeset/pre.json`). Use `bun run changeset`, `bun run version-packages`, and `bun run release`.

## TODO

- [ ] Review and refine the documentation in [`apps/docs/`](./apps/docs/)
- [ ] Verify templates and HMR behavior in Spotify across extensions, themes, and custom apps
- [ ] Evaluate additional framework support beyond React and Vanilla

## License

[MIT](/LICENSE)

Versions under `0.0.38` are licensed under GPL-3.0.
