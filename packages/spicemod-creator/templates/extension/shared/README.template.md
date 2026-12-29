# {{project-name}}

A Spicetify **extension** bootstrapped with [@spicemod/creator]({{github-link}}).

## Getting Started

Install dependencies:

```bash
{{package-manager}} install
```

Start the Vite dev server with live HMR in Spotify:

```bash
{{package-manager}} run dev
```

Vite serves your extension over localhost and injects a temporary live-reload helper into Spicetify. Press `Ctrl+C` when finished to clean it up.

## Available Scripts

### `dev`

Starts the Vite dev server with live reload / HMR inside Spotify.

### `build`

Bundles your extension into `dist/` and copies the output to Spicetify's `Extensions` directory.

### `preview`

Builds, backs up your previous Spicetify state, copies the production bundle into Spicetify, and runs `spicetify apply`.

### `preview:clear`

Removes the active preview and restores your previous Spicetify settings.

### `manifest`

Generates your repository root Spicetify Marketplace `manifest.json`.

### `manifest:check`

Validates an existing Marketplace `manifest.json` schema and referenced local files.

### `typecheck`

Runs TypeScript type checking (`tsc -b --noEmit`) in TypeScript projects.

### `update-types`

Downloads the latest Spicetify TypeScript declarations into `src/types/spicetify.d.ts`.

### `clean-spice`

Removes any leftover temporary HMR loaders from Spicetify.
{{lint-section}}
## Project Structure

```text
.
├── src/
│   ├── components/
│   │   └── Onboarding.{{entry-ext}}
│   ├── types/
│   │   └── spicetify.d.ts
│   ├── app.css
│   └── app.{{entry-ext}}         # Extension entry point
├── package.json
└── vite.config.{{language}} # Vite + @spicemod/creator configuration
```

## Learn More

- [Spicetify]({{spicetify-link}})
- [Spicetify Development]({{spicetify-dev-link}})
- [@spicemod/creator Docs]({{docs-link}})
