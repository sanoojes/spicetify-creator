# vite-plugin-external (Internal Vite 8 Package)

Internal workspace package bundled into `@spicemod/creator` to configure Vite 8 externals without startup banner output or extra runtime dependencies.

## Attribution

Based on and adapted from [`fengxinming/vite-plugins/plugins/vite-plugin-external`](https://github.com/fengxinming/vite-plugins/tree/main/plugins/vite-plugin-external) by [Jesse Feng](https://github.com/fengxinming) (MIT License).

### Differences from Upstream

- **Vite 8 only**: Keeps only the Vite 8 / Rolldown implementation (`DepsOptimizer` integration and `build.rolldownOptions`).
- **Silent by default**: Removes the unconditional `Vite@... vite-plugin-external@...` startup `console.log` banner (`vp-runtime-helper` / `figlet`) and defaults `logLevel` to `"silent"`.
- **Zero external runtime dependencies**: Replaces `vp-runtime-helper`, `fs-extra`, `es-toolkit`, `is-what-type`, `base-log-factory`, and `@rolldown/pluginutils` with Node built-ins (`node:fs`, `node:path`, `node:crypto`, `node:module`).
- **Workspace bundled**: Compiled via `tsdown` and bundled directly into `@spicemod/creator`.

## Options Overview

```ts
import vitePluginExternal from "vite-plugin-external";

export default {
  plugins: [
    vitePluginExternal({
      externals: {
        react: "Spicetify.React",
      },
      interop: "auto",
      logLevel: "silent",
    }),
  ],
};
```

- `externals`: Mapping, string, `RegExp`, predicate function, or array of matchers (including ES URL targets `{ format: "es", url, exports }`).
- `interop`: `"auto"` generates cached CJS/ESM shims in `node_modules/.vite_external` so named/default imports work across both IIFE and ESM builds; `"none"` uses native Rolldown `external` + `output.globals`.
- `logLevel`: `"silent"` (default), `"error"`, `"warn"`, or `"debug"`.

## License

MIT — see [LICENSE](./LICENSE). Original work Copyright (c) 2021 Jesse Feng ([`fengxinming/vite-plugins`](https://github.com/fengxinming/vite-plugins/tree/main/plugins/vite-plugin-external)).
