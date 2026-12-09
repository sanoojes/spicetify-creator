import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { dist, replace } from "@/utils/fs";

describe("utils/fs", () => {
  describe("replace", () => {
    it("replaces all keys in the record", () => {
      const content = "Hello {{name}}";
      const kv = { "{{name}}": "Name" };
      expect(replace(content, kv)).toBe("Hello Name");
    });

    it("returns original content when replacements are empty", () => {
      expect(replace("Hello {{name}}", {})).toBe("Hello {{name}}");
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
});
