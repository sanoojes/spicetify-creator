import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { log } from "@clack/prompts";

import {
  CONFIG_REF_LINK,
  DISCORD_LINK,
  DOCS_LINK,
  GITHUB_LINK,
  SPICETIFY_DEV_LINK,
  SPICETIFY_LINK,
} from "@/constants";
import type { Options } from "@/create";
import type { FileAction, FileMapping, FileRegistry, FileSlice } from "@/create/types/file";
import { urlSlugify } from "@/utils/common";
import { mkdirp, replace, resolveTemplateFile } from "@/utils/fs";

const ext = (lang: Options["language"], jsx: boolean = false) =>
  lang === "ts" ? `ts${jsx ? "x" : ""}` : `js${jsx ? "x" : ""}`;

const kv = ({ name, language, framework, linter, packageManager, template }: Options) => ({
  "{{project-name}}": name,
  "{{project-url}}": `/${urlSlugify(name)}`,
  "{{framework}}": framework,
  "{{linter}}": linter,
  "{{lint-section}}":
    linter === "none"
      ? ""
      : `\n### \`lint\`\n\nChecks your code for errors and formatting issues using ${linter}.\n`,
  "{{package-manager}}": packageManager,
  "{{template}}": template,
  "{{language}}": ext(language),
  "{{entry-ext}}": `${ext(language)}${framework === "react" ? "x" : ""}`,
  "{{docs-link}}": DOCS_LINK,
  "{{get-started-link}}": DOCS_LINK,
  "{{discord-link}}": DISCORD_LINK,
  "{{github-link}}": GITHUB_LINK,
  "{{spicetify-link}}": SPICETIFY_LINK,
  "{{spicetify-dev-link}}": SPICETIFY_DEV_LINK,
  "{{config-reference-link}}": CONFIG_REF_LINK,
});

const action: FileAction = {
  modify(c, opts) {
    return replace(c, kv(opts));
  },
};

const SHARED_FILES: FileSlice = (opts) => {
  const isShared = true;
  const files = [
    {
      from: "README.template.md",
      to: "README.md",
      action,
      isShared,
    },
    { from: "DOT-gitignore", to: ".gitignore", isShared },
    {
      from: `vite.config.${ext(opts.language)}`,
      to: `vite.config.${ext(opts.language)}`,
      action,
      isShared,
    },
  ];

  if (opts.template === "custom-app") {
    files.push({
      from: `css/app.module.css`,
      to: `src/css/app.module.css`,
      action,
      isShared,
    });
    files.push({
      from: `icon.svg`,
      to: `src/icon.svg`,
      action,
      isShared,
    });
    files.push({
      from: `icon-active.svg`,
      to: `src/icon-active.svg`,
      action,
      isShared,
    });
    files.push({
      from: "app.css",
      to: "src/extension/app.css",
      action,
      isShared,
    });
  } else {
    files.push({
      from: "app.css",
      to: "src/app.css",
      action,
      isShared,
    });
    if (opts.template === "theme") {
      files.push({
        from: "color.ini",
        to: "src/color.ini",
        isShared,
      });
    }
  }

  return files;
};
const LANGUAGE_FILES: FileRegistry<Options["language"]> = {
  js: [{ from: "jsconfig.json", to: "jsconfig.json", isShared: true }],
  ts: [
    { from: "tsconfig.json", to: "tsconfig.json", isShared: true },
    { from: "tsconfig.app.json", to: "tsconfig.app.json", isShared: true },
    { from: "tsconfig.node.json", to: "tsconfig.node.json", isShared: true },
  ],
};

const FRAMEWORKS: FileRegistry<Options["framework"]> = {
  react: ({ language, template }) => {
    const react: FileSlice = [
      {
        from: `src/app.${ext(language, true)}`,
        to: `src/app.${ext(language, true)}`,
        action,
      },
      {
        from: `src/components/Onboarding.${ext(language, true)}`,
        to: `src/components/Onboarding.${ext(language, true)}`,
        action,
      },
    ];

    if (template === "custom-app") {
      react.push({
        from: `src/extension/index.${ext(language, true)}`,
        to: `src/extension/index.${ext(language, true)}`,
        action,
      });
    }

    return react;
  },
  vanilla: ({ language, template }) => {
    const vanilla: FileSlice = [
      { from: `src/app.${ext(language)}`, to: `src/app.${ext(language)}`, action },
      {
        from: `src/components/Onboarding.${ext(language)}`,
        to: `src/components/Onboarding.${ext(language)}`,
        action,
      },
    ];

    if (template === "custom-app") {
      throw new Error("vanilla doesn't exist for custom-app");
    }

    return vanilla;
  },
};

const LINTERS: FileRegistry<Options["linter"]> = {
  biome: [{ from: "biome.json", to: "biome.json", isShared: true }],
  eslint: ({ language }) => [
    { from: `eslint.config.${ext(language)}`, to: `eslint.config.${ext(language)}` },
  ],
  oxlint: [{ from: "DOT-oxlintrc.json", to: ".oxlintrc.json", isShared: true }],
};

const getFiles = (options: Options) => {
  const resolve = (slice?: FileSlice) =>
    typeof slice === "function" ? slice(options) : (slice ?? []);

  const files: FileMapping[] = [
    ...resolve(SHARED_FILES),
    ...resolve(LANGUAGE_FILES[options.language]),
    ...resolve(FRAMEWORKS[options.framework]),
    ...resolve(LINTERS[options.linter]),
  ];

  return files;
};

export function setupTemplateFiles(options: Options, targetDir: string) {
  const { template, language, framework } = options;

  const templateRoot = resolveTemplateFile(`templates/${template}`);
  const fromDir = join(templateRoot, language, framework);

  for (const file of getFiles(options)) {
    const src = file.isShared ? join(templateRoot, "shared", file.from) : join(fromDir, file.from);
    const dest = join(targetDir, file.to);

    if (!existsSync(src)) {
      log.warn(`[Template] Source missing: ${src}`);
      continue;
    }

    mkdirp(dirname(dest));

    let content = readFileSync(src, "utf8");
    if (file.action?.modify) {
      content = file.action.modify(content, options);
    }

    writeFileSync(dest, content, "utf8");
  }
}
