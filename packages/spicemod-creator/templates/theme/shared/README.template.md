# {{project-name}}

A Spicetify **theme** bootstrapped with [@spicemod/creator]({{github-link}}).

## Getting Started

Install dependencies:

```bash
{{package-manager}} install
```

Start the Vite dev server with live CSS and `color.ini` HMR in Spotify:

```bash
{{package-manager}} run dev
```

Vite injects a temporary dev theme loader into Spicetify and hot-reloads CSS and `color.ini` schemes without running `spicetify apply` on every edit. Press `Ctrl+C` when finished to restore your previous theme.

## Available Scripts

### `dev`

Starts the Vite dev server with live CSS and `color.ini` scheme HMR inside Spotify.

### `build`

Bundles `theme.mjs`/`theme.js`, `user.css`, and validated `color.ini` into `dist/` and copies them to Spicetify's `Themes` directory.

### `preview`

Builds, backs up your previous Spicetify theme settings, copies the production theme into Spicetify, and runs `spicetify apply`.

### `preview:clear`

Removes the active preview and restores your previous Spicetify theme settings.

### `manifest`

Generates your repository root Spicetify Marketplace `manifest.json`.

### `manifest:check`

Validates an existing Marketplace `manifest.json` schema and referenced local files.

### `typecheck`

Runs TypeScript type checking (`tsc -b --noEmit`) in TypeScript projects.

### `update-types`

Downloads the latest Spicetify TypeScript declarations into `src/types/spicetify.d.ts`.

### `clean-spice`

Removes any leftover temporary HMR loaders from Spicetify and restores backed-up theme settings.
{{lint-section}}
## Project Structure

```text
.
├── src/
│   ├── components/
│   │   └── Onboarding.{{entry-ext}}
│   ├── types/
│   │   └── spicetify.d.ts
│   ├── app.css              # Theme stylesheet (bundled to user.css)
│   ├── app.{{entry-ext}}          # Theme script (bundled to theme.mjs / theme.js)
│   └── color.ini            # Color schemes
├── package.json
└── vite.config.{{language}} # Vite + @spicemod/creator configuration
```

## Learn More

- [Spicetify]({{spicetify-link}})
- [Spicetify Development]({{spicetify-dev-link}})
- [@spicemod/creator Docs]({{docs-link}})
