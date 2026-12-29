import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  assertSafeChildDir,
  HMR_LOADER_MARKER,
  HMR_TOKEN_PLACEHOLDER,
  isPathInsideDir,
  normalizePosix,
  validateColorScheme,
} from "@/utils/path";

describe("utils/path", () => {
  it("exports shared HMR marker and token constants", () => {
    expect(HMR_LOADER_MARKER).toBe("// @sc-hmr-loader");
    expect(HMR_TOKEN_PLACEHOLDER).toBe("__SC_HMR_TOKEN__");
  });

  it("normalizes Windows separators to POSIX forward slashes", () => {
    expect(normalizePosix("src\\components\\Helper.ts")).toBe("src/components/Helper.ts");
  });

  it("checks containment accurately including ..foo files and root boundaries", () => {
    const root = resolve("/tmp/sc-root-check");
    expect(isPathInsideDir(root, join(root, "..foo.ts"))).toBe(true);
    expect(isPathInsideDir(root, join(root, "src/..bar.js"))).toBe(true);
    expect(isPathInsideDir(root, join(root, "src/app.ts"))).toBe(true);
    expect(isPathInsideDir(root, root)).toBe(false);
    expect(isPathInsideDir(root, root, true)).toBe(true);
    expect(isPathInsideDir(root, resolve(root, ".."))).toBe(false);
    expect(isPathInsideDir(root, resolve(root, "../escape.ts"))).toBe(false);
  });

  it("guards assertSafeChildDir against traversal, separators, whitespace, and control chars", () => {
    const parent = resolve("/tmp/sc-parent");
    expect(assertSafeChildDir(parent, "my-app")).toBe(resolve(parent, "my-app"));
    expect(assertSafeChildDir(parent, "my-ext.mjs")).toBe(resolve(parent, "my-ext.mjs"));

    for (const bad of [
      "",
      "   ",
      " padded",
      "padded ",
      ".",
      "..",
      "a/b",
      "a\\b",
      "bad\0name",
      "bad\nname",
      "bad\x1fname",
      "bad\x7fname",
    ]) {
      expect(() => assertSafeChildDir(parent, bad)).toThrow(/Invalid directory name/);
    }
  });

  it("validates color_scheme values safely", () => {
    expect(validateColorScheme("Dark")).toBe("Dark");
    expect(validateColorScheme("Catppuccin Mocha")).toBe("Catppuccin Mocha");

    for (const bad of ["", "   ", "-flag", "--option", "bad\0scheme", "bad\nscheme", "bad\x7f"]) {
      expect(() => validateColorScheme(bad)).toThrow(/Invalid color_scheme/);
    }
  });
});
