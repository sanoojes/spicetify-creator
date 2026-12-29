# AGENTS.md

Repository context for coding agents working in `spicemod-monorepo`. Keep this concise and accurate.

## Project Overview

- Monorepo managed with Bun workspaces (`bun@1.4.5`) and Turborepo (`bunfig.toml` uses `linker = "hoisted"`).
- Primary package: `@spicemod/creator` (`packages/spicemod-creator/`)
  - Entry points: `src/bin.ts` (CLI bin `sc` / `spicemod-creator`), `src/index.ts` (public library API), `src/vite/index.ts` (`@spicemod/creator/vite` plugin)
  - Project templates: `packages/spicemod-creator/templates/` (extension, theme, custom-app JS/TS + `hmrCustomApp.js`, `liveReload.js`, `devRoot.html`)
- Docs site: `apps/docs/` (Astro Starlight, deployed to `https://spicetify-creator.sanooj.uk/`)

## Architecture Notes

- Layer boundaries are enforced via `.fallowrc.jsonc` (`boundaries` covering `packages/spicemod-creator/src/**`):
  - `entry` (`bin.ts`, `cli.ts`, `index.ts`) -> `commands`, `create`, `vite`, `marketplace`, `config`, `utils`, `shared`
  - `commands` -> `create`, `vite`, `marketplace`, `config`, `utils`, `shared`
  - `create` -> `config`, `marketplace`, `utils`, `shared` (type-only import allowed from `commands`)
  - `vite` -> `config`, `marketplace`, `utils`, `shared`
  - `marketplace` -> `config`, `utils`, `shared`
  - `config` -> `marketplace`, `utils`, `shared`
  - `utils` -> `config`, `shared` (current exception: `utils/hmr.ts` imports `VIRTUAL_CUSTOM_APP_BROWSER_PATH` from `vite/plugins/customAppHmr.ts`)
  - `shared` (`choices.ts`, `constants.ts`, `env.ts`, `metadata.ts`) -> `utils`
- Generated / ignored outputs (do not hand-edit): `packages/spicemod-creator/dist/` (including `dist/templates/`), `apps/docs/dist/`, `apps/docs/.astro/`, `.turbo/`, `.fallow/`, `tmp/`.
- Sensitive areas (test thoroughly when changing):
  - `packages/spicemod-creator/src/utils/spicetify/apply.ts` (Spicetify install/copy/config mutation)
  - `packages/spicemod-creator/src/utils/spicetify/backupState.ts` (backup/restore safety)
  - `packages/spicemod-creator/src/utils/hmr.ts` (HMR loader injection, tokens, cleanup)
  - `packages/spicemod-creator/src/utils/path.ts` (path containment, safe child dirs, color scheme validation)
  - `packages/spicemod-creator/src/vite/sideEffectGuard.ts` (suppresses copy/apply during `sc preview --build`)
  - `packages/spicemod-creator/src/env.ts` (process env only — `.env` is not auto-loaded)

## Commands

- Install: `bun install`
- Build: `bun run build`
- Test: `bun run test`
- Typecheck: `bun run typecheck`
- Docs check: `bun run --cwd apps/docs check`
- Lint / fix: `bun run lint` / `bun run lint:fix`
- Format / check: `bun run fmt` / `bun run fmt:check`
- Pack dry-run: `bun pm pack --dry-run` (in `packages/spicemod-creator`)
- Releases: `bun run changeset`, `bun run version-packages`, `bun run release` (currently in prerelease mode via `.changeset/pre.json`)

## Fallow

Configuration lives in `.fallowrc.jsonc` (not `fallow.toml`). Prefer the project-local binary (`./node_modules/.bin/fallow` or `bunx --no-install fallow`) over a globally installed `fallow`. `.claude/hooks/fallow-gate.sh` checks `./node_modules/.bin/fallow` first on `git commit` / `git push` and runs `audit --format json --quiet --explain --gate-marker agent` (default `gate=new-only`; set `"audit": { "gate": "all" }` in `.fallowrc.jsonc` to gate inherited findings).

| When about to... | Run |
|---|---|
| delete an "unused" export or file | `fallow dead-code --trace <file>:<export>` |
| prove a TypeScript symbol's exact consumers before refactoring | `fallow dead-code --type-aware --symbol-impact <file>:<export-or-class.method>` |
| find how one module reaches another | `fallow trace --path <from> <to>` |
| delete an "unused" dependency | `fallow dead-code --trace-dependency <name>` |
| migrate a dependency | `fallow trace --dependency <name> --sites` |
| commit or open a PR | `fallow audit --base <ref>` |
| read a diff before approving it | `fallow review --base <ref> --brief` |
| prioritize refactoring | `fallow health --hotspots --targets` |
| ask who owns code | `fallow health --ownership` |
| check untested-but-reachable code | `fallow health --coverage-gaps` |
| consolidate duplication | `fallow dupes --trace dup:<fingerprint>` |
| find feature flags | `fallow flags` |
| check architecture rules before changing a file | `fallow guard <files>` |
| check import cycles, boundaries, and policy rules after changing code | `fallow architecture` |
| surface security candidates | `fallow security` |
| understand a finding | `fallow explain <issue-type>` |
| scope a monorepo | `--workspace <glob>` / `--changed-workspaces <ref>` |

## Agent Rules

- Do not hand-edit `bun.lock` or generated `dist/` outputs.
- Keep `.agents/skills/` and `.claude/skills/` as real copied directories (do not replace with symlinks — Windows compatibility).
- Do not commit `.env`, `.env.*` (except `.env.example`), `.claude/settings.local.json`, `.npmrc`, or private keys/certs.
- Verify edits with relevant tests, `bun run typecheck`, `bun run lint`, `bun run fmt:check`, and `fallow audit` / `fallow architecture` when `node_modules` is installed.
- Do not exit `.changeset/pre.json` prerelease mode or publish releases unless explicitly asked.
