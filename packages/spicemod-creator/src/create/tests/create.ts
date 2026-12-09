import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { version } from "@package.json" with { type: "json" };
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Options } from "@/create";
import { createPackageJSON, validateProjectName } from "@/create/package";
import { setupTemplateFiles } from "@/create/template";

const logWarnMock = vi.hoisted(() => vi.fn());

vi.mock("@clack/prompts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@clack/prompts")>();
  return {
    ...actual,
    log: {
      ...actual.log,
      warn: logWarnMock,
    },
  };
});

const tempDirs: string[] = [];

function makeTempDir(prefix = "sc-create-test-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function baseOptions(overrides: Partial<Options> = {}): Options {
  return {
    name: "my-spicetify-app",
    install: false,
    disableGit: true,
    template: "extension",
    language: "ts",
    framework: "react",
    linter: "oxlint",
    packageManager: "bun",
    ...overrides,
  };
}

afterEach(() => {
  logWarnMock.mockReset();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("create/package", () => {
  it("pins @spicemod/creator to ^version and places typescript in devDependencies", () => {
    const pkg = createPackageJSON(baseOptions({ language: "ts", packageManager: "bun" }));

    expect(pkg.devDependencies?.["@spicemod/creator"]).toBe(`^${version}`);
    expect(pkg.devDependencies?.typescript).toBe("^6");
    expect(pkg.devDependencies?.["@types/bun"]).toBeDefined();
    expect(pkg.peerDependencies).toBeUndefined();
    expect(pkg.scripts?.preview).toBe("sc preview --build");
    expect(pkg.scripts?.["preview:clear"]).toBe("sc preview --clear");
  });

  it("assigns eslint dependencies accurately for ts/js and react/vanilla", () => {
    const jsVanilla = createPackageJSON(
      baseOptions({
        language: "js",
        framework: "vanilla",
        linter: "eslint",
        packageManager: "npm",
      }),
    );
    expect(jsVanilla.devDependencies?.eslint).toBeDefined();
    expect(jsVanilla.devDependencies?.["typescript-eslint"]).toBeUndefined();
    expect(jsVanilla.devDependencies?.["eslint-plugin-react"]).toBeUndefined();

    const tsVanilla = createPackageJSON(
      baseOptions({
        language: "ts",
        framework: "vanilla",
        linter: "eslint",
        packageManager: "npm",
      }),
    );
    expect(tsVanilla.devDependencies?.["typescript-eslint"]).toBeDefined();
    expect(tsVanilla.devDependencies?.["eslint-plugin-react"]).toBeUndefined();

    const tsReact = createPackageJSON(
      baseOptions({ language: "ts", framework: "react", linter: "eslint", packageManager: "npm" }),
    );
    expect(tsReact.devDependencies?.["typescript-eslint"]).toBeDefined();
    expect(tsReact.devDependencies?.["eslint-plugin-react"]).toBeDefined();
  });

  it("validates package names", () => {
    expect(validateProjectName("valid-name")).toBeUndefined();
    expect(validateProjectName("@scope/pkg-name")).toBeUndefined();
    expect(validateProjectName("")).toBe("Project name is required");
    expect(validateProjectName("Invalid Name")).toMatch(/Invalid project name/);
  });
});

describe("create/template", () => {
  it("scaffolds all supported template/language/framework/linter matrix without missing files", () => {
    const cases: Array<Partial<Options> & { expectedFiles: string[] }> = [
      {
        template: "extension",
        language: "ts",
        framework: "react",
        linter: "oxlint",
        expectedFiles: [
          "README.md",
          ".gitignore",
          ".oxlintrc.json",
          "vite.config.ts",
          "tsconfig.json",
          "src/app.tsx",
          "src/components/Onboarding.tsx",
        ],
      },
      {
        template: "extension",
        language: "js",
        framework: "vanilla",
        linter: "eslint",
        expectedFiles: [
          ".gitignore",
          "eslint.config.js",
          "vite.config.js",
          "jsconfig.json",
          "src/app.js",
          "src/components/Onboarding.js",
        ],
      },
      {
        template: "theme",
        language: "ts",
        framework: "vanilla",
        linter: "biome",
        expectedFiles: [
          "biome.json",
          "vite.config.ts",
          "src/app.ts",
          "src/app.css",
          "src/color.ini",
        ],
      },
      {
        template: "custom-app",
        language: "js",
        framework: "react",
        linter: "eslint",
        expectedFiles: [
          "eslint.config.js",
          "vite.config.js",
          "jsconfig.json",
          "src/app.jsx",
          "src/extension/index.jsx",
          "src/css/app.module.css",
          "src/icon.svg",
          "src/icon-active.svg",
        ],
      },
      {
        template: "custom-app",
        language: "ts",
        framework: "react",
        linter: "none",
        expectedFiles: [
          "vite.config.ts",
          "tsconfig.app.json",
          "src/app.tsx",
          "src/extension/index.tsx",
        ],
      },
    ];

    for (const testCase of cases) {
      const dir = makeTempDir();
      const opts = baseOptions(testCase);
      setupTemplateFiles(opts, dir);

      expect(logWarnMock).not.toHaveBeenCalled();
      for (const relFile of testCase.expectedFiles) {
        const fullPath = join(dir, relFile);
        expect(existsSync(fullPath)).toBe(true);
        if (relFile.startsWith("src/") && !relFile.endsWith(".svg")) {
          const content = readFileSync(fullPath, "utf8");
          expect(content).not.toMatch(/\{\{[^}]+\}\}/);
          if (
            relFile.startsWith("src/components/Onboarding.") ||
            (testCase.template === "custom-app" && relFile.startsWith("src/app."))
          ) {
            expect(content).toContain("https://spicetify-creator.sanooj.uk/");
            expect(content).toContain("https://spicetify.app/docs/development");
          }
        }
      }

      const readme = readFileSync(join(dir, "README.md"), "utf8");
      expect(readme).toContain(opts.name);
      expect(readme).not.toContain("{{project-name}}");
      expect(readme).not.toMatch(/\{\{[^}]+\}\}/);
      expect(readme).toContain("https://spicetify-creator.sanooj.uk/");
      expect(readme).toContain("https://spicetify.app/docs/development");
      expect(readme).toContain("### `preview`");
      expect(readme).toContain("### `preview:clear`");
      expect(readme).toContain("### `update-types`");
      expect(readme).toContain("### `clean-spice`");
      if (opts.linter === "none") {
        expect(readme).not.toContain("### `lint`");
      } else {
        expect(readme).toContain("### `lint`");
      }
      if (opts.template === "theme") {
        expect(readme).toContain("color.ini");
      }
      if (opts.template === "custom-app") {
        expect(readme).toContain("icon.svg");
        expect(readme).toContain("app.module.css");
      }

      const viteConfig = readFileSync(join(dir, `vite.config.${opts.language}`), "utf8");
      expect(viteConfig).not.toMatch(/\{\{[^}]+\}\}/);
      expect(viteConfig).toContain(
        "https://spicetify-creator.sanooj.uk/guides/publishing-to-marketplace/",
      );
      expect(viteConfig).toContain("marketplace:");

      if (opts.language === "js") {
        const jsconfig = readFileSync(join(dir, "jsconfig.json"), "utf8");
        expect(jsconfig).not.toContain("@spicemod/creator/client");
      }
      if (opts.language === "js" && opts.linter === "eslint") {
        const eslintConfig = readFileSync(join(dir, "eslint.config.js"), "utf8");
        expect(eslintConfig).not.toContain("typescript-eslint");
      }
    }
  });
});
