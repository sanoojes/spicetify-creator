# {{project-name}}

A Spicetify **custom app** bootstrapped with [@spicemod/creator]({{github-link}}).

## Getting Started

Install dependencies:

```bash
{{package-manager}} install
```

Start the Vite dev server with live React HMR in Spotify:

```bash
{{package-manager}} run dev
```

Vite serves your custom app over localhost and injects a temporary loader into Spicetify's `CustomApps` directory. Press `Ctrl+C` when finished to clean it up.

## Available Scripts

### `dev`

Starts the Vite dev server with HMR for both the custom app page and optional startup extension.

### `build`

Bundles `index.js`, `style.css`, `manifest.json`, and optional `extension.mjs`/`extension.js` into `dist/` and copies them to Spicetify's `CustomApps` directory.

### `preview`

Builds, backs up your previous Spicetify state, copies the production custom app into Spicetify, and runs `spicetify apply`.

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
│   ├── css/
│   │   └── app.module.css   # Scoped styles for the custom app page
│   ├── extension/
│   │   ├── app.css
│   │   └── index.{{entry-ext}}    # Optional startup extension (delete folder if unused)
│   ├── types/
│   │   └── spicetify.d.ts
│   ├── app.{{entry-ext}}          # Custom app React page (route {{project-url}})
│   ├── icon.svg             # Sidebar icon
│   └── icon-active.svg      # Active sidebar icon
├── package.json
└── vite.config.{{language}} # Vite + @spicemod/creator configuration
```

## Learn More

- [Spicetify]({{spicetify-link}})
- [Spicetify Development]({{spicetify-dev-link}})
- [@spicemod/creator Docs]({{docs-link}})
