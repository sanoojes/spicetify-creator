import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";

import { createServer, build as viteBuild, type Plugin, type Rolldown } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createLogger } from "@/utils/logger";
import { collectBuiltSpicetifyArtifacts, copyEntriesToSpicetifyDir } from "@/utils/spicetify/apply";
import { createTempDirManager } from "@/utils/tests/helpers/tempDir";
import {
  getDevServerHmrToken,
  isAllowedDevOrigin,
  spicetify,
  type SpicetifyPluginOptions,
} from "@/vite";
import { VIRTUAL_COLOR_INI_ID } from "@/vite/plugins/colorIniHmr";
import { VIRTUAL_CUSTOM_APP_BROWSER_PATH } from "@/vite/plugins/customAppHmr";
import { runWithoutSpicetifySideEffects } from "@/vite/sideEffectGuard";

function runBundledWithDom(code: string) {
  const appended: string[] = [];
  const logs: unknown[] = [];
  runInNewContext(code, {
    console: { log: (...args: unknown[]) => logs.push(args) },
    document: {
      createElement: () => ({ textContent: "" }),
      head: { appendChild: (el: { textContent: string }) => appended.push(el.textContent) },
      documentElement: {
        appendChild: (el: { textContent: string }) => appended.push(el.textContent),
      },
    },
  });
  return { appended, logs };
}

const tempDirManager = createTempDirManager("sc-vite-test-");

function createTempProject(files: Record<string, string>): string {
  return tempDirManager.createTempProject(files);
}

function expectServerOriginMatchesPort(server: Awaited<ReturnType<typeof createServer>>): number {
  const address = server.httpServer?.address();
  const port = typeof address === "object" && address ? address.port : 0;
  expect(port).toBeGreaterThan(0);
  expect(server.config.server.origin).toBe(`http://localhost:${port}`);
  return port;
}

async function buildTestProject(files: Record<string, string>, options: SpicetifyPluginOptions) {
  const root = createTempProject(files);
  const result = await viteBuild({
    configFile: false,
    root,
    logLevel: "silent",
    plugins: [
      spicetify({
        copy: false,
        apply: false,
        ...options,
      }),
    ],
    build: {
      write: false,
    },
  });

  return Array.isArray(result) ? result[0]! : (result as Rolldown.RolldownOutput);
}

afterEach(() => {
  tempDirManager.cleanup();
});

describe("spicetify vite plugin", () => {
  it("merges user externals on top of default React externals during build", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const output = await buildTestProject(
        {
          "package.json": JSON.stringify({ name: "ext-override" }),
          "src/app.tsx": [
            'import React from "react";',
            'import ReactDOM from "react-dom";',
            'import lodash from "lodash";',
            "export const out = [React, ReactDOM, lodash];",
          ].join("\n"),
        },
        {
          type: "extension",
          externals: {
            react: "CustomReact",
            lodash: "Spicetify._",
          },
        },
      );

      const entryChunk = output.output.find(
        (item): item is Rolldown.OutputChunk => item.type === "chunk" && item.isEntry,
      );

      expect(entryChunk?.fileName).toBe("ext-override.mjs");
      expect(entryChunk?.code).toContain("CustomReact");
      expect(entryChunk?.code).toContain("Spicetify.ReactDOM");
      expect(entryChunk?.code).toContain("Spicetify._");
      expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining("vite-plugin-external@"));
    } finally {
      logSpy.mockRestore();
    }
  });

  it("emits single-file .mjs outputs by default and .js IIFE outputs in cjs format", async () => {
    const extEsm = await buildTestProject(
      {
        "package.json": JSON.stringify({ name: "esm-ext" }),
        "src/app.tsx": 'console.log("hi"); export {};',
      },
      { type: "extension" },
    );
    const extEsmChunks = extEsm.output.filter(
      (item): item is Rolldown.OutputChunk => item.type === "chunk",
    );
    expect(extEsmChunks.map((c) => c.fileName)).toEqual(["esm-ext.mjs"]);

    const extCjs = await buildTestProject(
      {
        "package.json": JSON.stringify({ name: "cjs-ext" }),
        "src/app.tsx": 'console.log("hi"); export {};',
      },
      { type: "extension", format: "cjs" },
    );
    expect(
      extCjs.output
        .filter((item): item is Rolldown.OutputChunk => item.type === "chunk")
        .map((c) => c.fileName),
    ).toEqual(["cjs-ext.js"]);

    const themeEsm = await buildTestProject(
      {
        "package.json": JSON.stringify({ name: "esm-theme" }),
        "src/app.ts": 'console.log("theme");',
        "src/app.css": "body { color: red; }",
      },
      { type: "theme" },
    );
    expect(themeEsm.output.map((item) => item.fileName).toSorted()).toEqual([
      "theme.mjs",
      "user.css",
    ]);

    const appEsm = await buildTestProject(
      {
        "package.json": JSON.stringify({
          name: "esm-app",
          type: "module",
          imports: { "#/*": "./src/*" },
        }),
        "src/app.css": ".root { color: red; }",
        "src/extension/app.css": ".ext-banner { color: blue; }",
        "src/app.tsx":
          'import "#/app.css"; export default function App() { return "rendered-app"; }',
        "src/extension/index.tsx": 'import "#/extension/app.css"; export {};',
        "src/icon.svg": "<svg />",
        "src/icon-active.svg": "<svg><path /></svg>",
      },
      { type: "custom-app" },
    );
    const indexEsmChunk = appEsm.output.find(
      (item): item is Rolldown.OutputChunk => item.type === "chunk" && item.fileName === "index.js",
    );
    const extEsmAsset = appEsm.output.find(
      (item): item is Rolldown.OutputAsset =>
        item.type === "asset" && item.fileName === "extension.mjs",
    );
    const manifestEsmAsset = appEsm.output.find(
      (item): item is Rolldown.OutputAsset =>
        item.type === "asset" && item.fileName === "manifest.json",
    );
    const manifestEsm = JSON.parse(String(manifestEsmAsset?.source));
    expect(appEsm.output.map((item) => item.fileName).toSorted()).toEqual([
      "extension.mjs",
      "index.js",
      "manifest.json",
      "style.css",
    ]);
    expect(indexEsmChunk?.code).toMatch(/\brender\s*=\s*\(\)\s*=>/);
    expect(indexEsmChunk?.code).toContain("Spicetify.React.createElement");
    expect(indexEsmChunk?.code).not.toMatch(/^\s*export\b/m);
    const chunkRendered = runInNewContext(
      `(() => { "use strict";\n${indexEsmChunk!.code}\nreturn render(); })()`,
      {
        Spicetify: {
          React: {
            createElement: (Comp: () => string) => Comp(),
          },
          ReactJSX: {},
        },
      },
    );
    expect(chunkRendered).toBe("rendered-app");
    expect(String(extEsmAsset?.source)).toContain(".ext-banner");
    expect(manifestEsm.subfiles_extension).toEqual(["extension.mjs"]);
    expect(manifestEsm["active-icon"]).toBe("<svg><path /></svg>");
    expect(manifestEsm.activeIcon).toBeUndefined();

    const appNoExt = await buildTestProject(
      {
        "package.json": JSON.stringify({ name: "no-ext-app" }),
        "src/app.tsx": "export default function App() { return null; }",
        "src/icon.svg": "<svg />",
      },
      { type: "custom-app" },
    );
    const manifestNoExt = JSON.parse(
      String(
        appNoExt.output.find(
          (item): item is Rolldown.OutputAsset =>
            item.type === "asset" && item.fileName === "manifest.json",
        )?.source,
      ),
    );
    expect(appNoExt.output.map((item) => item.fileName).toSorted()).toEqual([
      "index.js",
      "manifest.json",
    ]);
    expect(manifestNoExt.subfiles_extension).toEqual([]);

    const appCjs = await buildTestProject(
      {
        "package.json": JSON.stringify({ name: "cjs-app" }),
        "src/app.tsx": "export default function App() { return null; }",
        "src/extension/index.tsx": "export {};",
        "src/icon.svg": "<svg />",
      },
      { type: "custom-app", format: "cjs" },
    );
    const indexCjsChunk = appCjs.output.find(
      (item): item is Rolldown.OutputChunk => item.type === "chunk" && item.fileName === "index.js",
    );
    const manifestCjsAsset = appCjs.output.find(
      (item): item is Rolldown.OutputAsset =>
        item.type === "asset" && item.fileName === "manifest.json",
    );
    const manifestCjs = JSON.parse(String(manifestCjsAsset?.source));
    expect(appCjs.output.map((item) => item.fileName).toSorted()).toEqual([
      "extension.js",
      "index.js",
      "manifest.json",
    ]);
    expect(indexCjsChunk?.code).toMatch(/\brender\s*=\s*\(\)\s*=>/);
    expect(indexCjsChunk?.code).toContain("Spicetify.React.createElement");
    expect(manifestCjs.subfiles_extension).toEqual(["extension.js"]);
    expect(manifestCjs["active-icon"]).toBe("<svg />");
  });

  it("resolves #/* subpath imports from package.json without Vite alias", async () => {
    const output = await buildTestProject(
      {
        "package.json": JSON.stringify({
          name: "subpath-ext",
          type: "module",
          imports: { "#/*": "./src/*" },
        }),
        "src/app.css": "body { color: green; }",
        "src/lib/greeting.ts": 'export const greeting = "hello-subpath";',
        "src/app.tsx": [
          'import "#/app.css";',
          'import { greeting } from "#/lib/greeting";',
          "export const value = greeting;",
        ].join("\n"),
      },
      { type: "extension" },
    );

    const chunk = output.output.find(
      (item): item is Rolldown.OutputChunk => item.type === "chunk" && item.isEntry,
    );
    expect(chunk?.code).toContain("hello-subpath");
    expect(output.output.some((item) => item.fileName.endsWith(".css"))).toBe(true);
  });

  it("fails vite build when custom-app entry omits default and render exports", async () => {
    await expect(
      buildTestProject(
        {
          "package.json": JSON.stringify({ name: "missing-export-app" }),
          "src/app.tsx": 'const App = () => "nope"; console.log(App);',
          "src/icon.svg": "<svg />",
        },
        { type: "custom-app" },
      ),
    ).rejects.toThrow(/must export a default or render React component/);
  });

  it("supports named render export in custom-app builds and forwards user plugins to extension build", async () => {
    const injectPlugin: Plugin = {
      name: "test:inject-marker",
      transform(code, id) {
        if (id.endsWith("extension/index.tsx")) {
          return `${code}\nexport const injectedByUserPlugin = "ok-user-plugin";`;
        }
      },
    };

    const root = createTempProject({
      "package.json": JSON.stringify({ name: "named-render-app" }),
      "src/app.tsx": 'export function render() { return "named-render"; }',
      "src/extension/index.tsx": 'console.log("ext");',
      "src/icon.svg": "<svg />",
    });

    const result = await viteBuild({
      configFile: false,
      root,
      logLevel: "silent",
      plugins: [
        injectPlugin,
        spicetify({
          type: "custom-app",
          copy: false,
          apply: false,
        }),
      ],
      build: { write: false },
    });

    const output = Array.isArray(result) ? result[0]! : (result as Rolldown.RolldownOutput);
    const indexChunk = output.output.find(
      (item): item is Rolldown.OutputChunk => item.type === "chunk" && item.fileName === "index.js",
    );
    const extAsset = output.output.find(
      (item): item is Rolldown.OutputAsset =>
        item.type === "asset" && item.fileName === "extension.mjs",
    );

    const rendered = runInNewContext(
      `(() => { "use strict";\n${indexChunk!.code}\nreturn render(); })()`,
      {
        Spicetify: {
          React: { createElement: (Comp: () => string) => Comp() },
          ReactJSX: {},
        },
      },
    );
    expect(rendered).toBe("named-render");
    expect(String(extAsset?.source)).toContain("ok-user-plugin");
  });

  it("serves virtual custom-app host with native HMR accept and sets server.origin on listen", async () => {
    const prevSkip = process.env.SPICETIFY_SKIP;
    process.env.SPICETIFY_SKIP = "true";

    const root = createTempProject({
      "package.json": JSON.stringify({ name: "dev-custom-app" }),
      "src/app.tsx": "export default function App() { return null; }",
      "src/icon.svg": "<svg />",
    });

    const server = await createServer({
      configFile: false,
      root,
      logLevel: "silent",
      server: { port: 0 },
      plugins: [
        spicetify({
          type: "custom-app",
          copy: false,
          apply: false,
        }),
      ],
    });

    try {
      await server.listen();
      const port = expectServerOriginMatchesPort(server);

      const rootRes = await fetch(`http://localhost:${port}/`);
      expect(rootRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect(rootRes.headers.get("content-security-policy")).toContain("default-src 'none'");
      const rootHtml = await rootRes.text();
      expect(rootHtml).toContain("custom-app · dev-custom-app");
      expect(rootHtml).toContain('href="spotify:"');

      const transformed = await server.transformRequest(VIRTUAL_CUSTOM_APP_BROWSER_PATH);
      expect(transformed?.code).toContain("import.meta.hot.accept(");
      expect(transformed?.code).toContain("must export a default or render React component.");
      expect(transformed?.code).not.toContain("__SC_HMR_LATEST_CUSTOM_APP__");
      expect(transformed?.code).not.toContain("__SC_HMR_UPDATE_CUSTOM_APP__");

      const entryTransformed = await server.transformRequest("/src/app.tsx");
      expect(entryTransformed?.code).not.toContain("__SC_HMR_UPDATE_CUSTOM_APP__");
    } finally {
      await server.close();
      if (prevSkip === undefined) {
        delete process.env.SPICETIFY_SKIP;
      } else {
        process.env.SPICETIFY_SKIP = prevSkip;
      }
    }
  });

  it("emits source map referencing app.ts when prepending theme CSS import", async () => {
    const root = createTempProject({
      "package.json": JSON.stringify({ name: "theme-sourcemap" }),
      "src/app.ts": "const x = 1;\nconsole.log(x);",
      "src/app.css": "body { color: red; }",
    });

    const result = await viteBuild({
      configFile: false,
      root,
      logLevel: "silent",
      plugins: [
        spicetify({
          type: "theme",
          copy: false,
          apply: false,
        }),
      ],
      build: {
        write: false,
        sourcemap: true,
      },
    });

    const output = Array.isArray(result) ? result[0]! : (result as Rolldown.RolldownOutput);
    const chunk = output.output.find(
      (item): item is Rolldown.OutputChunk => item.type === "chunk" && item.isEntry,
    );
    expect(chunk?.map).toBeTruthy();
    expect(chunk?.map?.sources.some((s) => s?.endsWith("app.ts"))).toBe(true);
  });

  it("handles Vite server.restart cleanly without leaking SIGINT listeners", async () => {
    const prevSkip = process.env.SPICETIFY_SKIP;
    process.env.SPICETIFY_SKIP = "true";

    const root = createTempProject({
      "package.json": JSON.stringify({ name: "restart-custom-app" }),
      "src/app.tsx": "export default function App() { return null; }",
      "src/icon.svg": "<svg />",
    });

    const sigintBefore = process.listenerCount("SIGINT");
    const sigtermBefore = process.listenerCount("SIGTERM");
    const server = await createServer({
      configFile: false,
      root,
      logLevel: "silent",
      server: { port: 0 },
      plugins: [
        spicetify({
          type: "custom-app",
          copy: false,
          apply: false,
        }),
      ],
    });

    try {
      await server.listen();
      const sigintActive = process.listenerCount("SIGINT");
      const sigtermActive = process.listenerCount("SIGTERM");
      expect(sigintActive).toBe(sigintBefore + 1);
      // Vite may register its own SIGTERM handler during server startup.
      expect(sigtermActive).toBeGreaterThanOrEqual(sigtermBefore + 1);
      expect(sigtermActive).toBeLessThanOrEqual(sigtermBefore + 2);

      await server.restart();
      expect(process.listenerCount("SIGINT")).toBe(sigintActive);
      expect(process.listenerCount("SIGTERM")).toBe(sigtermActive);

      expectServerOriginMatchesPort(server);
    } finally {
      await server.close();
      expect(process.listenerCount("SIGINT")).toBe(sigintBefore);
      expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore);
      if (prevSkip === undefined) {
        delete process.env.SPICETIFY_SKIP;
      } else {
        process.env.SPICETIFY_SKIP = prevSkip;
      }
    }
  });

  it("generates root Marketplace manifest.json for extension, theme (with color.ini), and custom-app without colliding with runtime manifest", async () => {
    const extRoot = createTempProject({
      "package.json": JSON.stringify({
        name: "my-market-ext",
        description: "Marketplace ready extension",
        author: "Author Name <a@b.c> (https://github.com/author)",
        keywords: ["utility"],
      }),
      "src/app.ts": "console.log('market');",
      "README.md": "# Market Ext",
      "assets/preview.png": "png",
    });

    await viteBuild({
      configFile: false,
      root: extRoot,
      logLevel: "silent",
      plugins: [
        spicetify({
          type: "extension",
          format: "cjs",
          copy: false,
          apply: false,
          marketplace: true,
        }),
      ],
    });

    const extManifest = JSON.parse(readFileSync(join(extRoot, "manifest.json"), "utf8"));
    expect(extManifest).toEqual({
      name: "my-market-ext",
      description: "Marketplace ready extension",
      preview: "assets/preview.png",
      readme: "README.md",
      main: "dist/my-market-ext.js",
      authors: [{ name: "Author Name", url: "https://github.com/author" }],
      tags: ["utility"],
    });

    const themeRoot = createTempProject({
      "package.json": JSON.stringify({
        name: "my-market-theme",
        description: "Marketplace ready theme",
      }),
      "src/app.ts": "console.log('theme');",
      "src/app.css": "body { color: cyan; }",
      "src/color.ini": "[Dark]\ntext = FFFFFF\n",
      "README.md": "# Theme",
      "preview.webp": "webp",
    });

    await viteBuild({
      configFile: false,
      root: themeRoot,
      logLevel: "silent",
      plugins: [
        spicetify({
          type: "theme",
          copy: false,
          apply: false,
          marketplace: {
            include: ["https://author.github.io/my-market-theme/theme.js"],
          },
        }),
      ],
    });

    expect(existsSync(join(themeRoot, "dist/color.ini"))).toBe(true);
    const themeManifest = JSON.parse(readFileSync(join(themeRoot, "manifest.json"), "utf8"));
    expect(themeManifest).toEqual({
      name: "my-market-theme",
      description: "Marketplace ready theme",
      preview: "preview.webp",
      readme: "README.md",
      usercss: "dist/user.css",
      schemes: "src/color.ini",
      include: ["https://author.github.io/my-market-theme/theme.js"],
    });

    const appRoot = createTempProject({
      "package.json": JSON.stringify({
        name: "my-market-app",
        description: "Marketplace ready app",
      }),
      "src/app.tsx": "export default function App() { return null; }",
      "src/icon.svg": "<svg />",
      "README.md": "# App",
      "preview.png": "png",
    });

    await viteBuild({
      configFile: false,
      root: appRoot,
      logLevel: "silent",
      plugins: [
        spicetify({
          type: "custom-app",
          copy: false,
          apply: false,
          marketplace: true,
        }),
      ],
    });

    const runtimeManifest = JSON.parse(readFileSync(join(appRoot, "dist/manifest.json"), "utf8"));
    expect(runtimeManifest.icon).toBe("<svg />");
    const marketAppManifest = JSON.parse(readFileSync(join(appRoot, "manifest.json"), "utf8"));
    expect(marketAppManifest).toEqual({
      name: "my-market-app",
      description: "Marketplace ready app",
      preview: "preview.png",
      readme: "README.md",
    });
  });

  it("emits Marketplace manifest as an in-memory Vite asset when outFile targets outDir and rejects custom-app collisions", async () => {
    const extOutput = await buildTestProject(
      {
        "package.json": JSON.stringify({ name: "in-dist-ext", description: "In dist" }),
        "src/app.ts": "console.log(1);",
        "README.md": "# Ext",
        "preview.png": "png",
      },
      {
        type: "extension",
        format: "cjs",
        marketplace: {
          outFile: "dist/manifest.json",
        },
      },
    );

    const manifestAsset = extOutput.output.find(
      (item): item is Rolldown.OutputAsset =>
        item.type === "asset" && item.fileName === "manifest.json",
    );
    expect(manifestAsset).toBeDefined();
    expect(JSON.parse(String(manifestAsset?.source)).main).toBe("dist/in-dist-ext.js");

    await expect(
      buildTestProject(
        {
          "package.json": JSON.stringify({ name: "collide-app", description: "App" }),
          "src/app.tsx": "export default function App() { return null; }",
          "src/icon.svg": "<svg />",
          "README.md": "# App",
          "preview.png": "png",
        },
        {
          type: "custom-app",
          marketplace: {
            outFile: "dist/manifest.json",
          },
        },
      ),
    ).rejects.toThrow(/collides with the Spicetify custom-app runtime manifest\.json/);
  });

  it("handles multi-output rolldown builds and strict: false without crashing on missing preview", async () => {
    const multiRoot = createTempProject({
      "package.json": JSON.stringify({ name: "multi-out-ext", description: "Multi output ext" }),
      "src/app.ts": "console.log('multi');",
      "README.md": "# Multi",
      "preview.png": "png",
    });

    await viteBuild({
      configFile: false,
      root: multiRoot,
      logLevel: "silent",
      plugins: [
        spicetify({
          type: "extension",
          copy: false,
          apply: false,
          marketplace: true,
        }),
      ],
      build: {
        rolldownOptions: {
          output: [
            { format: "es", entryFileNames: "multi-out-ext.mjs" },
            { format: "iife", name: "multi_out_ext", entryFileNames: "multi-out-ext.js" },
          ],
        },
      },
    });

    const multiManifest = JSON.parse(readFileSync(join(multiRoot, "manifest.json"), "utf8"));
    expect(multiManifest.main).toBe("dist/multi-out-ext.js");

    const nonStrictRoot = createTempProject({
      "package.json": JSON.stringify({
        name: "missing-preview-ext",
        description: "No preview yet",
      }),
      "src/app.ts": "console.log('no-preview');",
      "README.md": "# Ext",
    });

    await viteBuild({
      configFile: false,
      root: nonStrictRoot,
      logLevel: "silent",
      plugins: [
        spicetify({
          type: "extension",
          copy: false,
          apply: false,
          marketplace: { strict: false },
        }),
      ],
    });

    expect(existsSync(join(nonStrictRoot, "manifest.json"))).toBe(false);
  });

  it("serves virtual:spicemod-color-ini and triggers hotUpdate when color.ini changes in Vite dev", async () => {
    const prevSkip = process.env.SPICETIFY_SKIP;
    process.env.SPICETIFY_SKIP = "true";

    const root = createTempProject({
      "package.json": JSON.stringify({ name: "theme-ini-hmr" }),
      "src/app.ts": "console.log('theme');",
      "src/app.css": "body { color: var(--spice-text); }",
      "src/color.ini": "[Base]\ntext = FFFFFF\nmain = 121212\n",
    });

    const server = await createServer({
      configFile: false,
      root,
      logLevel: "silent",
      server: { port: 0 },
      plugins: [
        spicetify({
          type: "theme",
          copy: false,
          apply: false,
        }),
      ],
    });

    try {
      const entryTransformed = await server.environments.client.transformRequest("/src/app.ts");
      expect(entryTransformed?.code).toContain("virtual:spicemod-color-ini");

      const virtualMod = await server.environments.client.transformRequest(VIRTUAL_COLOR_INI_ID);
      expect(virtualMod?.code).toContain("--spice-main: #121212;");

      const colorIniPlugin = server.config.plugins.find(
        (p) => p.name === "spicetify:color-ini-hmr",
      );
      const hotUpdateHook =
        typeof colorIniPlugin?.hotUpdate === "function"
          ? colorIniPlugin.hotUpdate
          : colorIniPlugin?.hotUpdate?.handler;

      const updatedModules = await hotUpdateHook?.call(
        { environment: server.environments.client } as never,
        {
          type: "update",
          file: join(root, "src/color.ini"),
          timestamp: Date.now(),
          modules: [],
          server,
          read: async () => "[Base]\ntext = 00FF00\nmain = 222222\n",
        },
      );

      expect(Array.isArray(updatedModules)).toBe(true);
      expect(updatedModules).toHaveLength(1);

      const reloadedMod = await server.environments.client.transformRequest(VIRTUAL_COLOR_INI_ID);
      expect(reloadedMod?.code).toContain("--spice-main: #222222;");
    } finally {
      await server.close();
      if (prevSkip === undefined) {
        delete process.env.SPICETIFY_SKIP;
      } else {
        process.env.SPICETIFY_SKIP = prevSkip;
      }
    }
  });

  it("fails vite build when theme color.ini has invalid hex colors", async () => {
    await expect(
      buildTestProject(
        {
          "package.json": JSON.stringify({ name: "bad-ini-theme" }),
          "src/app.ts": "console.log('theme');",
          "src/app.css": "body { color: red; }",
          "src/color.ini": "[Base]\nmain = NOTHEX\n",
        },
        { type: "theme" },
      ),
    ).rejects.toThrow(/Invalid color\.ini/);
  });

  it("respects explicit build.outDir over plugin outDir and merges array rolldownOptions.output", async () => {
    const outRoot = createTempProject({
      "package.json": JSON.stringify({ name: "outdir-ext" }),
      "src/app.ts": "export const ok = true;",
    });

    await viteBuild({
      configFile: false,
      root: outRoot,
      logLevel: "silent",
      plugins: [
        spicetify({
          type: "extension",
          outDir: "plugin-dist",
          copy: false,
          apply: false,
        }),
      ],
      build: {
        outDir: "cli-dist",
      },
    });

    expect(existsSync(join(outRoot, "cli-dist/outdir-ext.mjs"))).toBe(true);
    expect(existsSync(join(outRoot, "plugin-dist/outdir-ext.mjs"))).toBe(false);

    const appRoot = createTempProject({
      "package.json": JSON.stringify({ name: "array-out-app" }),
      "src/app.tsx": 'export default function App() { return "array-rendered"; }',
      "src/icon.svg": "<svg />",
    });

    const appResult = await viteBuild({
      configFile: false,
      root: appRoot,
      logLevel: "silent",
      plugins: [
        spicetify({
          type: "custom-app",
          copy: false,
          apply: false,
        }),
      ],
      build: {
        write: false,
        rolldownOptions: {
          output: [{ format: "iife", name: "array_out_app" }],
        },
      },
    });

    const appOutput = Array.isArray(appResult)
      ? appResult[0]!
      : (appResult as Rolldown.RolldownOutput);
    const indexChunk = appOutput.output.find(
      (item): item is Rolldown.OutputChunk => item.type === "chunk" && item.fileName === "index.js",
    );
    expect(indexChunk?.code).toMatch(/\brender\s*=\s*\(\)\s*=>/);
    expect(indexChunk?.code).toContain("Spicetify.React.createElement");
  });

  it("externalizes react to Spicetify.React in dev even when installed in node_modules and included in optimizeDeps", async () => {
    const prevSkip = process.env.SPICETIFY_SKIP;
    process.env.SPICETIFY_SKIP = "true";

    const root = createTempProject({
      "package.json": JSON.stringify({ name: "dev-externals-ext", type: "module" }),
      "node_modules/react/package.json": JSON.stringify({ name: "react", main: "index.js" }),
      "node_modules/react/index.js": "export default { REAL_LOCAL_REACT: true };",
      "src/app.tsx": 'import React from "react";\nconsole.log(React);\n',
    });

    const server = await createServer({
      configFile: false,
      root,
      logLevel: "silent",
      server: { port: 0 },
      optimizeDeps: {
        include: ["react"],
      },
      plugins: [
        spicetify({
          type: "extension",
          copy: false,
          apply: false,
        }),
      ],
    });

    try {
      await server.listen();
      const base = server.resolvedUrls!.local[0]!.replace(/\/$/, "");
      const appRes = await fetch(`${base}/src/app.tsx`).then((r) => r.text());
      const depPath = appRes.match(/from "([^"]+)"/)?.[1];
      expect(depPath).toBeTruthy();

      const depRes = await fetch(`${base}${depPath}`).then((r) => r.text());
      expect(depRes).toContain("Spicetify.React");
      expect(depRes).not.toContain("REAL_LOCAL_REACT");
    } finally {
      await server.close();
      if (prevSkip === undefined) {
        delete process.env.SPICETIFY_SKIP;
      } else {
        process.env.SPICETIFY_SKIP = prevSkip;
      }
    }
  });

  it("emits direct CDN external imports for ES URL externals in build", async () => {
    const output = await buildTestProject(
      {
        "package.json": JSON.stringify({ name: "cdn-ext" }),
        "src/app.ts": [
          'import mylib from "mylib";',
          'import { fn } from "custom";',
          "export const out = [mylib, fn];",
        ].join("\n"),
      },
      {
        type: "extension",
        externals: {
          mylib: "https://esm.sh/mylib@1",
          custom: { format: "es", url: "https://esm.sh/custom@2", exports: "named" },
        },
      },
    );

    const entryChunk = output.output.find(
      (item): item is Rolldown.OutputChunk => item.type === "chunk" && item.isEntry,
    );
    expect(entryChunk?.code).toContain("https://esm.sh/mylib@1");
    expect(entryChunk?.code).toContain("https://esm.sh/custom@2");
  });

  it("resolves relative custom-app entry and icon paths in virtual HMR host", async () => {
    const root = createTempProject({
      "package.json": JSON.stringify({ name: "rel-custom-app", type: "module" }),
      "src/app.tsx": "export default function App() { return <div>ok</div>; }\n",
      "src/icon.svg": "<svg></svg>",
    });

    const prevSkip = process.env.SPICETIFY_SKIP;
    process.env.SPICETIFY_SKIP = "true";

    const server = await createServer({
      root,
      configFile: false,
      logLevel: "silent",
      server: { port: 0, hmr: true },
      plugins: [
        spicetify({
          type: "custom-app",
          entry: { app: "src/app.tsx" },
          icon: { default: "src/icon.svg" },
        }),
      ],
    });

    try {
      await server.listen();
      const base = server.resolvedUrls!.local[0]!.replace(/\/$/, "");
      const unauthRes = await fetch(`${base}/@spicemod/custom-app.js`);
      expect(unauthRes.status).toBe(403);

      const token = getDevServerHmrToken(server);
      expect(token).toBeTruthy();

      const res = await fetch(`${base}/@spicemod/custom-app.js?token=${token}`);
      expect(res.status).toBe(200);
      const code = await res.text();
      expect(code).toContain("/src/app.tsx");
      expect(code).not.toContain('from "src/app.tsx"');

      const headerRes = await fetch(`${base}/@spicemod/custom-app.js`, {
        headers: { "x-sc-hmr-token": token! },
      });
      expect(headerRes.status).toBe(200);

      expect(isAllowedDevOrigin("http://localhost:54321")).toBe(true);
      expect(isAllowedDevOrigin("http://127.0.0.1:8080")).toBe(true);
      expect(isAllowedDevOrigin("http://[::1]:54321")).toBe(true);
      expect(isAllowedDevOrigin("https://xpui.app.spotify.com")).toBe(true);
      expect(isAllowedDevOrigin("https://evil.example")).toBe(false);
      expect(isAllowedDevOrigin("http://localhost.evil.com")).toBe(false);
      expect(isAllowedDevOrigin("https://xpui.app.spotify.com.evil.com")).toBe(false);
    } finally {
      await server.close();
      if (prevSkip === undefined) {
        delete process.env.SPICETIFY_SKIP;
      } else {
        process.env.SPICETIFY_SKIP = prevSkip;
      }
    }
  });

  it("renders React.memo-like $$typeof default export and throws clearly on missing custom-app export", async () => {
    const memoOut = await buildTestProject(
      {
        "package.json": JSON.stringify({ name: "memo-app" }),
        "src/icon.svg": "<svg></svg>",
        "src/app.tsx":
          'export default { $$typeof: Symbol.for("react.memo"), type: () => "memo-ok" };',
      },
      { type: "custom-app", name: "MemoApp" },
    );

    const memoChunk = memoOut.output.find(
      (item): item is Rolldown.OutputChunk => item.type === "chunk" && item.isEntry,
    );
    expect(memoChunk).toBeDefined();

    const rendered = runInNewContext(`${memoChunk!.code}\nrender();`, {
      Spicetify: {
        React: {
          createElement: (comp: { type: () => string }) => comp.type(),
        },
      },
    });
    expect(rendered).toBe("memo-ok");

    await expect(
      buildTestProject(
        {
          "package.json": JSON.stringify({ name: "bad-app" }),
          "src/icon.svg": "<svg></svg>",
          "src/app.tsx": "export const notAComponent = 123;",
        },
        { type: "custom-app", name: "BadApp" },
      ),
    ).rejects.toThrow(/must export a default or render React component/);
  });

  it("unwraps CJS __esModule default component imports in dev for type:module custom apps", async () => {
    const root = createTempProject({
      "package.json": JSON.stringify({ name: "cjs-interop-app", type: "module" }),
      "src/icon.svg": "<svg></svg>",
      "src/app.tsx":
        'import FakeDefault from "fake-cjs-esm";\nexport default () => <FakeDefault />;\n',
      "node_modules/fake-cjs-esm/package.json": JSON.stringify({
        name: "fake-cjs-esm",
        main: "index.cjs",
      }),
      "node_modules/fake-cjs-esm/index.cjs": [
        'Object.defineProperty(exports, "__esModule", { value: true });',
        "exports.default = function FakeDefault() { return null; };",
      ].join("\n"),
    });

    const prevSkip = process.env.SPICETIFY_SKIP;
    process.env.SPICETIFY_SKIP = "true";

    const server = await createServer({
      root,
      configFile: false,
      logLevel: "silent",
      server: { port: 0 },
      plugins: [spicetify({ type: "custom-app", name: "CjsInteropApp" })],
    });

    try {
      await server.listen();
      const base = server.resolvedUrls!.local[0]!.replace(/\/$/, "");
      const code = await fetch(`${base}/src/app.tsx`).then((r) => r.text());
      expect(code).toContain(".__esModule");
      expect(code).toContain(".default");
    } finally {
      await server.close();
      if (prevSkip === undefined) {
        delete process.env.SPICETIFY_SKIP;
      } else {
        process.env.SPICETIFY_SKIP = prevSkip;
      }
    }
  });

  it("fully minifies ES extension, theme, custom-app JS, and strips Vite CSS markers", async () => {
    const extOut = await buildTestProject(
      {
        "package.json": JSON.stringify({ name: "minified-ext", type: "module" }),
        "src/app.css": ".ext-box {\n  color: blue;\n  background-color: #ffffff;\n}\n",
        "src/app.ts": [
          'import "./app.css";',
          "const longVariableName = 40;",
          "const anotherLongName = longVariableName + 2;",
          "console.log(anotherLongName);",
          "export const answer = anotherLongName;",
        ].join("\n"),
      },
      { type: "extension" },
    );

    const extChunk = extOut.output.find(
      (item): item is Rolldown.OutputChunk =>
        item.type === "chunk" && item.fileName === "minified-ext.mjs",
    );
    const extCss = extOut.output.find(
      (item): item is Rolldown.OutputAsset =>
        item.type === "asset" && item.fileName.endsWith(".css"),
    );
    expect(extChunk?.code).not.toContain("\n");
    expect(extChunk?.code).not.toContain("// ");
    expect(extChunk?.code).not.toContain("longVariableName");
    expect(String(extCss?.source)).toBe(".ext-box{color:#00f;background-color:#fff}");

    const appOut = await buildTestProject(
      {
        "package.json": JSON.stringify({ name: "minified-app", type: "module" }),
        "src/icon.svg": "<svg />",
        "src/app.css": ".app-root {\n  padding: 8px 16px;\n}\n",
        "src/app.tsx": [
          'import "./app.css";',
          "const appMessage = 'hello';",
          "export default function App() { return <div>{appMessage}</div>; }",
        ].join("\n"),
        "src/extension/app.css": ".ext-style {\n  color: red;\n}\n",
        "src/extension/index.ts": [
          'import "./app.css";',
          "const extMessage = 'ext-ready';",
          "console.log(extMessage);",
          "export const exportedExt = extMessage;",
        ].join("\n"),
      },
      { type: "custom-app" },
    );

    const appChunk = appOut.output.find(
      (item): item is Rolldown.OutputChunk => item.type === "chunk" && item.fileName === "index.js",
    );
    const appCss = appOut.output.find(
      (item): item is Rolldown.OutputAsset =>
        item.type === "asset" && item.fileName === "style.css",
    );
    const appExt = appOut.output.find(
      (item): item is Rolldown.OutputAsset =>
        item.type === "asset" && item.fileName === "extension.mjs",
    );
    expect(appChunk?.code).not.toContain("\n");
    expect(String(appCss?.source)).toBe(".app-root{padding:8px 16px}");
    expect(String(appExt?.source)).not.toContain("// ");
    expect(String(appExt?.source)).not.toContain("/*$vite$:");
    expect(String(appExt?.source)).not.toContain("extMessage");
    expect(String(appExt?.source)).toContain(".ext-style{color:red}");

    const unminifiedRoot = createTempProject({
      "package.json": JSON.stringify({ name: "unminified-ext", type: "module" }),
      "src/app.css": ".box {\n  color: blue;\n}\n",
      "src/app.ts":
        'import "./app.css";\nexport function keepMyName(value: number) {\n  return value + 1;\n}\n',
    });
    const unminifiedResult = await viteBuild({
      configFile: false,
      root: unminifiedRoot,
      logLevel: "silent",
      plugins: [spicetify({ type: "extension", copy: false, apply: false })],
      build: { write: false, minify: false, cssMinify: false },
    });
    const unminifiedOut = Array.isArray(unminifiedResult)
      ? unminifiedResult[0]!
      : (unminifiedResult as Rolldown.RolldownOutput);
    const unminifiedChunk = unminifiedOut.output.find(
      (item): item is Rolldown.OutputChunk => item.type === "chunk" && item.isEntry,
    );
    const unminifiedCss = unminifiedOut.output.find(
      (item): item is Rolldown.OutputAsset =>
        item.type === "asset" && item.fileName.endsWith(".css"),
    );
    expect(unminifiedChunk?.code).toContain("keepMyName");
    expect(String(unminifiedCss?.source)).toContain("\n");
    expect(String(unminifiedCss?.source)).not.toContain("/*$vite$:");
  });

  it("bundles custom-app multiple flat extensions and nested subfiles in manifest order", async () => {
    const output = await buildTestProject(
      {
        "package.json": JSON.stringify({ name: "multi-entry-app", type: "module" }),
        "src/icon.svg": "<svg />",
        "src/app.tsx": "export default function App() { return 'main'; }",
        "src/components/Helper.ts":
          "export const helperValue = 'helper-ok';\nconsole.log(helperValue);",
        "src/utils/sub.css": ".sub-box {\n  color: green;\n}\n",
        "src/utils/Sub.ts": 'import "./sub.css";\nconsole.log("sub-ok");',
        "src/ext-a/startup.ts":
          "const firstExt = 'a';\nconsole.log(firstExt);\nexport { firstExt };",
        "src/ext-b/startup.ts":
          "const secondExt = 'b';\nconsole.log(secondExt);\nexport { secondExt };",
      },
      {
        type: "custom-app",
        entry: {
          app: "src/app.tsx",
          subfiles: ["src/components/Helper.ts", "src/utils/Sub.ts"],
          extension: ["src/ext-a/startup.ts", "src/ext-b/startup.ts"],
        },
      },
    );

    const manifestAsset = output.output.find(
      (item): item is Rolldown.OutputAsset =>
        item.type === "asset" && item.fileName === "manifest.json",
    );
    const manifest = JSON.parse(String(manifestAsset?.source));

    expect(manifest.subfiles).toEqual(["src/components/Helper.js", "src/utils/Sub.js"]);
    expect(manifest.subfiles_extension).toEqual(["startup.mjs", "startup-2.mjs"]);
    expect(manifest.subfiles_extension.every((name: string) => !name.includes("/"))).toBe(true);

    const helperAsset = output.output.find(
      (item): item is Rolldown.OutputAsset =>
        item.type === "asset" && item.fileName === "src/components/Helper.js",
    );
    const subAsset = output.output.find(
      (item): item is Rolldown.OutputAsset =>
        item.type === "asset" && item.fileName === "src/utils/Sub.js",
    );
    const extOneAsset = output.output.find(
      (item): item is Rolldown.OutputAsset =>
        item.type === "asset" && item.fileName === "startup.mjs",
    );
    const extTwoAsset = output.output.find(
      (item): item is Rolldown.OutputAsset =>
        item.type === "asset" && item.fileName === "startup-2.mjs",
    );

    expect(String(helperAsset?.source)).toContain("helper-ok");
    expect(String(helperAsset?.source)).not.toContain("export ");
    expect(String(subAsset?.source)).toContain(".sub-box{color:green}");
    expect(String(subAsset?.source)).not.toContain("/*$vite$:");
    const subRuntime = runBundledWithDom(String(subAsset?.source));
    expect(subRuntime.appended).toEqual([".sub-box{color:green}"]);
    expect(subRuntime.logs).toEqual([["sub-ok"]]);
    expect(String(extOneAsset?.source)).not.toContain("\n");
    expect(String(extOneAsset?.source)).not.toContain("var firstExt");
    expect(String(extOneAsset?.source)).toContain("export{e as firstExt}");
    expect(String(extOneAsset?.source)).not.toContain("// ");
    expect(String(extTwoAsset?.source)).not.toContain("\n");
    expect(String(extTwoAsset?.source)).not.toContain("var secondExt");
    expect(String(extTwoAsset?.source)).toContain("export{e as secondExt}");
    expect(String(extTwoAsset?.source)).not.toContain("// ");

    // Verify nested subfiles and multiple extensions survive copyEntriesToSpicetifyDir and preview artifact collection
    const distDir = createTempProject({});
    const copiedDir = createTempProject({});
    const entries = output.output.map((item) => ({
      fileName: item.fileName,
      source: item.type === "chunk" ? item.code : item.source,
    }));
    const copied = await copyEntriesToSpicetifyDir(entries, distDir, createLogger("test"));
    expect(copied).toBe(true);
    expect(existsSync(join(distDir, "src/components/Helper.js"))).toBe(true);
    expect(existsSync(join(distDir, "src/utils/Sub.js"))).toBe(true);
    expect(existsSync(join(distDir, "startup.mjs"))).toBe(true);
    expect(existsSync(join(distDir, "startup-2.mjs"))).toBe(true);

    const collected = collectBuiltSpicetifyArtifacts(
      {
        type: "custom-app",
        name: "multi-entry-app",
        format: "esm",
        entry: {
          app: "src/app.tsx",
          subfiles: ["src/components/Helper.ts", "src/utils/Sub.ts"],
          extension: ["src/ext-a/startup.ts", "src/ext-b/startup.ts"],
        },
        icon: { default: "src/icon.svg" },
        react: true,
        externals: {},
        copy: false,
        apply: false,
        serverConfig: {},
      },
      distDir,
    );
    expect(collected.entries.map((e) => e.fileName)).toEqual([
      "index.js",
      "manifest.json",
      "src/components/Helper.js",
      "src/utils/Sub.js",
      "startup.mjs",
      "startup-2.mjs",
    ]);
    await copyEntriesToSpicetifyDir(collected.entries, copiedDir, createLogger("test"));
    expect(existsSync(join(copiedDir, "src/components/Helper.js"))).toBe(true);
    expect(existsSync(join(copiedDir, "Helper.js"))).toBe(false);
  });

  it("skips Spicetify side effects when run inside runWithoutSpicetifySideEffects", async () => {
    const root = createTempProject({
      "package.json": JSON.stringify({ name: "guard-ext" }),
      "src/app.ts": "export const ok = true;",
    });
    const prevBin = process.env.SPICETIFY_BIN;
    process.env.SPICETIFY_BIN = "/nonexistent-spicetify-bin";
    try {
      await expect(
        runWithoutSpicetifySideEffects(() =>
          viteBuild({
            configFile: false,
            root,
            logLevel: "silent",
            plugins: [spicetify({ type: "extension", copy: true, apply: true })],
            build: { write: false },
          }),
        ),
      ).resolves.toBeDefined();
    } finally {
      if (prevBin === undefined) delete process.env.SPICETIFY_BIN;
      else process.env.SPICETIFY_BIN = prevBin;
    }
  });
});
