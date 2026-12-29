import { fileURLToPath, URL } from "node:url";

import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "@package.json": fileURLToPath(new URL("./package.json", import.meta.url)),
    },
  },
  test: {
    name: "@spicemod/creator",
    include: ["**/tests/**/*.ts"],
    exclude: ["**/node_modules/**", "**/dist/**", "**/templates/**", "**/tests/helpers/**"],
    expect: {
      requireAssertions: true,
    },
  },
});
