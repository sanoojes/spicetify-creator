import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { resolveSpicetifyConfig } from "@/config";
import {
  collectWorkspaceManifestFragments,
  composeManifestDocument,
  generateMarketplaceManifest,
  MARKETPLACE_FRAGMENT_FILE,
  parsePackageAuthors,
  resolveMarketplaceEntry,
  validateMarketplaceManifestFile,
} from "@/marketplace";
import { createTempDirManager } from "@/utils/tests/helpers/tempDir";

const tempDirManager = createTempDirManager("sc-marketplace-test-");

function createTempRepo(files: Record<string, string>): string {
  return tempDirManager.createTempProject(files, true);
}

afterEach(() => {
  tempDirManager.cleanup();
});

describe("marketplace/manifest", () => {
  it("parses package.json string and object authors cleanly", () => {
    expect(
      parsePackageAuthors({
        author: "Alice <alice@example.com> (https://github.com/alice)",
        contributors: [{ name: "Bob", url: "https://github.com/bob" }, { name: "Alice" }],
      }),
    ).toEqual([
      { name: "Alice", url: "https://github.com/alice" },
      { name: "Bob", url: "https://github.com/bob" },
    ]);
  });

  it("resolves subfolder extension paths relative to git repo root", () => {
    const repoRoot = createTempRepo({
      "packages/cool-ext/package.json": JSON.stringify({
        name: "cool-ext",
        description: "Hides clutter from Spotify",
        author: "Dev <dev@example.com> (https://github.com/dev)",
        keywords: ["clean", "ui"],
      }),
      "packages/cool-ext/src/app.ts": "console.log('hi');",
      "packages/cool-ext/README.md": "# Cool Ext",
      "packages/cool-ext/assets/preview.png": "png-bytes",
      "packages/cool-ext/dist/cool-ext.js": "// built bundle",
    });

    const pkgRoot = join(repoRoot, "packages/cool-ext");
    const cfg = resolveSpicetifyConfig(pkgRoot, {
      type: "extension",
      format: "cjs",
      marketplace: true,
    });

    const result = resolveMarketplaceEntry({
      config: cfg,
      viteRoot: pkgRoot,
    });

    expect(result.errors).toEqual([]);
    expect(result.repoRoot).toBe(repoRoot);
    expect(result.outFileAbs).toBe(join(repoRoot, "manifest.json"));
    expect(result.entry).toEqual({
      name: "cool-ext",
      description: "Hides clutter from Spotify",
      preview: "packages/cool-ext/assets/preview.png",
      main: "packages/cool-ext/dist/cool-ext.js",
      readme: "packages/cool-ext/README.md",
      authors: [{ name: "Dev", url: "https://github.com/dev" }],
      tags: ["clean", "ui"],
    });
  });

  it("resolves theme manifest and rejects GitHub RAW links in include", () => {
    const repoRoot = createTempRepo({
      "package.json": JSON.stringify({
        name: "midnight-theme",
        description: "Dark theme for Spotify",
      }),
      "src/app.ts": "console.log('theme');",
      "src/app.css": "body { color: #fff; }",
      "src/color.ini": "[Base]\nmain = 111111\n",
      "README.md": "# Midnight",
      "preview.png": "img",
      "dist/user.css": "body{}",
    });

    const invalidCfg = resolveSpicetifyConfig(repoRoot, {
      type: "theme",
      marketplace: {
        include: ["https://raw.githubusercontent.com/user/repo/main/dist/theme.js"],
      },
    });
    const invalidRes = resolveMarketplaceEntry({ config: invalidCfg, viteRoot: repoRoot });
    expect(invalidRes.errors.join("\n")).toMatch(/GitHub RAW URLs do not work/);

    const validCfg = resolveSpicetifyConfig(repoRoot, {
      type: "theme",
      marketplace: {
        include: ["https://user.github.io/repo/dist/theme.js"],
      },
    });
    const validRes = resolveMarketplaceEntry({ config: validCfg, viteRoot: repoRoot });
    expect(validRes.errors).toEqual([]);
    expect(validRes.entry).toEqual({
      name: "midnight-theme",
      description: "Dark theme for Spotify",
      preview: "preview.png",
      readme: "README.md",
      usercss: "dist/user.css",
      schemes: "src/color.ini",
      include: ["https://user.github.io/repo/dist/theme.js"],
    });
  });

  it("merges multi-entry manifests in monorepos and validates files on disk", () => {
    const repoRoot = createTempRepo({
      "ext-a/package.json": JSON.stringify({ name: "ext-a", description: "Ext A" }),
      "ext-a/src/app.ts": "export {};",
      "ext-a/README.md": "# A",
      "ext-a/preview.png": "a",
      "ext-a/dist/ext-a.js": "// a",
      "ext-b/package.json": JSON.stringify({ name: "ext-b", description: "Ext B" }),
      "ext-b/src/app.ts": "export {};",
      "ext-b/README.md": "# B",
      "ext-b/preview.png": "b",
      "ext-b/dist/ext-b.js": "// b",
    });

    const cfgA = resolveSpicetifyConfig(join(repoRoot, "ext-a"), {
      type: "extension",
      format: "cjs",
      marketplace: { mode: "merge" },
    });
    const genA = generateMarketplaceManifest({ config: cfgA, viteRoot: join(repoRoot, "ext-a") });
    expect(genA.errors).toEqual([]);

    const cfgB = resolveSpicetifyConfig(join(repoRoot, "ext-b"), {
      type: "extension",
      format: "cjs",
      marketplace: { mode: "merge" },
    });
    const genB = generateMarketplaceManifest({ config: cfgB, viteRoot: join(repoRoot, "ext-b") });
    expect(genB.errors).toEqual([]);

    const manifestPath = join(repoRoot, "manifest.json");
    expect(existsSync(manifestPath)).toBe(true);
    const written = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown[];
    expect(Array.isArray(written)).toBe(true);
    expect(written).toHaveLength(2);

    // Updating ext-a replaces in place rather than duplicating
    const reup = composeManifestDocument(
      {
        name: "ext-a",
        description: "Updated Ext A",
        preview: "ext-a/preview.png",
        main: "ext-a/dist/ext-a.js",
        readme: "ext-a/README.md",
      },
      manifestPath,
      { mode: "merge" },
    );
    expect(Array.isArray(reup)).toBe(true);
    expect((reup as Array<{ description: string }>)[0]?.description).toBe("Updated Ext A");

    const check = validateMarketplaceManifestFile(manifestPath, repoRoot);
    expect(check.valid).toBe(true);
    expect(check.entriesCount).toBe(2);
    expect(check.errors).toEqual([]);

    // Removing a referenced file causes validation failure
    rmSync(join(repoRoot, "ext-b/preview.png"));
    const failedCheck = validateMarketplaceManifestFile(manifestPath, repoRoot);
    expect(failedCheck.valid).toBe(false);
    expect(failedCheck.errors[0]).toMatch(/\[1\]\.preview/);
  });

  it("supports configurable baseUrl (e.g. /spice subpath) for extensions and themes and enforces strict schemas", () => {
    const extRepo = createTempRepo({
      "package.json": JSON.stringify({ name: "pages-ext", description: "Hosted extension" }),
      "src/app.ts": "console.log('ext');",
      "README.md": "# Pages Ext",
      "preview.png": "png",
    });

    const extCfg = resolveSpicetifyConfig(extRepo, {
      type: "extension",
      format: "cjs",
      marketplace: {
        baseUrl: "https://user.github.io/pages-ext/spice/",
        // Ensure wrong-type fields trigger a warning instead of leaking into manifest
        usercss: "ignored.css",
      },
    });
    const extRes = resolveMarketplaceEntry({ config: extCfg, viteRoot: extRepo });
    expect(extRes.errors).toEqual([]);
    expect(extRes.warnings.join("\n")).toMatch(/Ignoring marketplace\.usercss/);
    expect(extRes.entry).toEqual({
      name: "pages-ext",
      description: "Hosted extension",
      preview: "preview.png",
      readme: "README.md",
      main: "https://user.github.io/pages-ext/spice/pages-ext.js",
    });

    const themeRepo = createTempRepo({
      "package.json": JSON.stringify({ name: "pages-theme", description: "Hosted theme" }),
      "src/app.ts": "console.log('theme');",
      "src/app.css": "body {}",
      "src/color.ini": "[Base]\ntext = ffffff\nmain = 121212\n",
      "README.md": "# Pages Theme",
      "preview.png": "png",
    });

    const rawBaseCfg = resolveSpicetifyConfig(themeRepo, {
      type: "theme",
      format: "cjs",
      marketplace: {
        baseUrl: "https://raw.githubusercontent.com/user/pages-theme/main/dist",
      },
    });
    const rawBaseRes = resolveMarketplaceEntry({ config: rawBaseCfg, viteRoot: themeRepo });
    expect(rawBaseRes.errors.join("\n")).toMatch(/GitHub RAW URLs do not work/);

    const themeCfg = resolveSpicetifyConfig(themeRepo, {
      type: "theme",
      format: "cjs",
      marketplace: {
        baseUrl: "https://user.github.io/pages-theme/spice",
      },
    });
    const themeRes = resolveMarketplaceEntry({ config: themeCfg, viteRoot: themeRepo });
    expect(themeRes.errors).toEqual([]);
    expect(themeRes.entry).toEqual({
      name: "pages-theme",
      description: "Hosted theme",
      preview: "preview.png",
      readme: "README.md",
      usercss: "https://user.github.io/pages-theme/spice/user.css",
      schemes: "src/color.ini",
      include: ["https://user.github.io/pages-theme/spice/theme.js"],
    });

    const invalidManifestPath = join(themeRepo, "bad-manifest.json");
    writeFileSync(
      invalidManifestPath,
      JSON.stringify({
        name: "mixed-entry",
        description: "Invalid hybrid",
        preview: "preview.png",
        readme: "README.md",
        usercss: "dist/user.css",
        schemes: "src/color.ini",
        main: "dist/ext.js",
      }),
    );
    const badCheck = validateMarketplaceManifestFile(invalidManifestPath, themeRepo);
    expect(badCheck.valid).toBe(false);

    // Default esm (.mjs) outputs emit zero format warnings
    const esmExtCfg = resolveSpicetifyConfig(extRepo, {
      type: "extension",
      marketplace: {
        baseUrl: "https://user.github.io/pages-ext/spice",
      },
    });
    const esmExtRes = resolveMarketplaceEntry({ config: esmExtCfg, viteRoot: extRepo });
    expect(esmExtRes.errors).toEqual([]);
    expect(esmExtRes.warnings).toEqual([]);
    expect(esmExtRes.entry).toMatchObject({
      main: "https://user.github.io/pages-ext/spice/pages-ext.mjs",
    });
  });

  it("collects workspace fragments deterministically and rejects duplicate (type, name)", () => {
    const repoRoot = createTempRepo({
      "package.json": JSON.stringify({
        name: "mono",
        private: true,
        workspaces: ["packages/*"],
      }),
      "packages/ext-b/assets/preview.png": "png",
      "packages/ext-b/README.md": "# Ext B",
      "packages/ext-b/dist/ext-b.mjs": "export {};",
      [`packages/ext-b/dist/${MARKETPLACE_FRAGMENT_FILE}`]: JSON.stringify({
        name: "shared",
        description: "Extension",
        preview: "packages/ext-b/assets/preview.png",
        readme: "packages/ext-b/README.md",
        main: "packages/ext-b/dist/ext-b.mjs",
      }),
      "packages/theme-a/assets/preview.png": "png",
      "packages/theme-a/README.md": "# Theme A",
      "packages/theme-a/dist/user.css": "body{}",
      "packages/theme-a/src/color.ini": "[Base]\nmain = 111111\n",
      [`packages/theme-a/dist/${MARKETPLACE_FRAGMENT_FILE}`]: JSON.stringify({
        name: "shared",
        description: "Theme",
        preview: "packages/theme-a/assets/preview.png",
        readme: "packages/theme-a/README.md",
        usercss: "packages/theme-a/dist/user.css",
        schemes: "packages/theme-a/src/color.ini",
      }),
      "packages/app-z/assets/preview.png": "png",
      "packages/app-z/README.md": "# App Z",
      [`packages/app-z/dist/${MARKETPLACE_FRAGMENT_FILE}`]: JSON.stringify({
        name: "App Z",
        description: "Custom App",
        preview: "packages/app-z/assets/preview.png",
        readme: "packages/app-z/README.md",
      }),
    });

    const outFileAbs = join(repoRoot, "manifest.json");
    const collected = collectWorkspaceManifestFragments({ repoRoot, outFileAbs });
    expect(collected.errors).toEqual([]);
    expect(collected.fragmentFiles).toHaveLength(3);
    const parsed = JSON.parse(readFileSync(outFileAbs, "utf8")) as Array<{
      name: string;
      main?: string;
      usercss?: string;
    }>;
    // Sorted by type (extension, theme, custom-app) then name
    expect(parsed.map((e) => e.name)).toEqual(["shared", "shared", "App Z"]);
    expect(parsed[0]?.main).toBe("packages/ext-b/dist/ext-b.mjs");
    expect(parsed[1]?.usercss).toBe("packages/theme-a/dist/user.css");

    // Duplicate (type, name) across two fragments fails clearly
    writeFileSync(
      join(repoRoot, `packages/ext-b/dist/${MARKETPLACE_FRAGMENT_FILE}`),
      JSON.stringify([
        {
          name: "shared",
          description: "Dup 1",
          preview: "packages/ext-b/assets/preview.png",
          readme: "packages/ext-b/README.md",
          main: "packages/ext-b/dist/ext-b.mjs",
        },
        {
          name: "shared",
          description: "Dup 2",
          preview: "packages/ext-b/assets/preview.png",
          readme: "packages/ext-b/README.md",
          main: "packages/ext-b/dist/ext-b.mjs",
        },
      ]),
    );
    const dup = collectWorkspaceManifestFragments({ repoRoot, outFileAbs, write: false });
    expect(dup.errors.join("\n")).toMatch(/duplicate extension entry "shared"/);
  });

  it("enforces https://-only remote URLs and rejects Windows drive-relative paths", () => {
    const repoRoot = createTempRepo({
      "package.json": JSON.stringify({ name: "sec-ext", description: "Security check" }),
      "src/app.ts": "export {};",
      "README.md": "# Sec",
      "preview.png": "png",
      "dist/sec-ext.mjs": "export {};",
    });

    const httpMainCfg = resolveSpicetifyConfig(repoRoot, {
      type: "extension",
      marketplace: { main: "http://example.com/ext.js" },
    });
    expect(
      resolveMarketplaceEntry({ config: httpMainCfg, viteRoot: repoRoot }).errors.join("\n"),
    ).toMatch(/https:\/\//);

    const httpBaseCfg = resolveSpicetifyConfig(repoRoot, {
      type: "extension",
      marketplace: { baseUrl: "http://example.com/spice" },
    });
    expect(
      resolveMarketplaceEntry({ config: httpBaseCfg, viteRoot: repoRoot }).errors.join("\n"),
    ).toMatch(/https:\/\//);

    const badManifest = join(repoRoot, "bad-win-path.json");
    writeFileSync(
      badManifest,
      JSON.stringify({
        name: "win-path",
        description: "Drive-relative path",
        preview: "C:assets/preview.png",
        readme: "README.md",
        main: "dist/sec-ext.mjs",
      }),
    );
    const check = validateMarketplaceManifestFile(badManifest, repoRoot);
    expect(check.valid).toBe(false);
    expect(check.errors.join("\n")).toMatch(/Windows drive prefix/);
  });

  it("sorts merged manifest entries deterministically, cleans temp files, and escapes glob chars in outDir", () => {
    const repoRoot = createTempRepo({
      "package.json": JSON.stringify({ name: "mono", private: true, workspaces: ["packages/*"] }),
      "packages/app/preview.png": "png",
      "packages/app/README.md": "# App",
      [`packages/app/dist(1)/${MARKETPLACE_FRAGMENT_FILE}`]: JSON.stringify({
        name: "app-b",
        description: "App",
        preview: "packages/app/preview.png",
        readme: "packages/app/README.md",
      }),
    });

    const manifestPath = join(repoRoot, "manifest.json");
    writeFileSync(
      manifestPath,
      JSON.stringify([
        {
          name: "ext-z",
          description: "Ext Z",
          preview: "packages/app/preview.png",
          readme: "packages/app/README.md",
          main: "https://example.com/z.mjs",
        },
        {
          name: "theme-a",
          description: "Theme A",
          preview: "packages/app/preview.png",
          readme: "packages/app/README.md",
          usercss: "https://example.com/user.css",
          schemes: "https://example.com/color.ini",
        },
      ]),
    );

    const merged = composeManifestDocument(
      {
        name: "ext-a",
        description: "Ext A",
        preview: "packages/app/preview.png",
        readme: "packages/app/README.md",
        main: "https://example.com/a.mjs",
      },
      manifestPath,
      { mode: "merge" },
    );
    expect(Array.isArray(merged)).toBe(true);
    expect((merged as Array<{ name: string }>).map((e) => e.name)).toEqual([
      "ext-a",
      "ext-z",
      "theme-a",
    ]);

    const collected = collectWorkspaceManifestFragments({
      repoRoot,
      outFileAbs: manifestPath,
      outDir: "dist(1)",
      write: true,
    });
    expect(collected.errors).toEqual([]);
    expect(collected.fragmentFiles).toHaveLength(1);
    expect(readdirSync(repoRoot).some((name) => name.includes(".tmp-"))).toBe(false);
  });
});
