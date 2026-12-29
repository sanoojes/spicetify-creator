import { cp, rm } from "node:fs/promises";

import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    bin: "src/bin.ts",
    index: "src/index.ts",
    vite: "src/vite/index.ts",
  },
  dts: true,
  exports: false,
  inputOptions: {
    experimental: {
      resolveNewUrlToAsset: false,
    },
  },
  hooks: {
    async "build:before"() {
      await copyTemplates();
    },
  },
});

const IGNORED_TEMPLATE_ENTRIES = new Set([".DS_Store", "Thumbs.db", "node_modules"]);

export async function copyTemplates() {
  const start = performance.now();

  await rm("dist/templates", { recursive: true, force: true });
  await cp("templates", "dist/templates", {
    recursive: true,
    filter: (src) => {
      const name = src.split(/[\\/]/).pop() ?? "";
      return !IGNORED_TEMPLATE_ENTRIES.has(name) && !name.endsWith(".swp");
    },
  });

  const green = "\x1b[32m";
  const reset = "\x1b[0m";
  console.log(`${green}✔${reset} Templates copied in ${Math.round(performance.now() - start)}ms`);
}
