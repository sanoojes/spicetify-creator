import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { urlSlugify } from "@/utils/common";
import { dist, mkdirp, replace } from "@/utils/fs";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("utils/fs", () => {
  describe("replace", () => {
    it("matches longer keys before prefix keys", () => {
      const content = "{{name}} and {{name-full}}";
      const kv = {
        "{{name}}": "Short",
        "{{name-full}}": "Full Name",
      };
      expect(replace(content, kv)).toBe("Short and Full Name");
    });
  });

  describe("mkdirp", () => {
    it("throws when a regular file exists at the target path", () => {
      const dir = mkdtempSync(join(tmpdir(), "sc-mkdirp-test-"));
      tempDirs.push(dir);
      const filePath = join(dir, "blocker");
      writeFileSync(filePath, "not a directory");

      expect(() => mkdirp(filePath)).toThrow();
    });
  });

  describe("dist", () => {
    it("adds dist/ when immediate parent folder is not dist", () => {
      const mockUrl = "file:///project/src/index.ts";
      const result = dist("templates", mockUrl);
      expect(result).toBe(fileURLToPath("file:///project/src/dist/templates"));
    });

    it("does not duplicate dist/ when running from dist bundle", () => {
      const mockUrl = "file:///project/dist/index.mjs";
      const result = dist("templates", mockUrl);
      expect(result).toBe(fileURLToPath("file:///project/dist/templates"));
    });

    it("does not treat ancestor directories containing dist as dist bundle", () => {
      const mockUrl = "file:///dist-workspace/project/src/index.ts";
      const result = dist("templates", mockUrl);
      expect(result).toBe(fileURLToPath("file:///dist-workspace/project/src/dist/templates"));
    });
  });

  describe("urlSlugify", () => {
    it("trims leading and trailing hyphens after slugifying", () => {
      expect(urlSlugify("--Hello World!--")).toBe("hello-world");
    });
  });
});
