import { readFileSync } from "node:fs";

import { frameworkTypes, languageTypes, linterTypes, templateTypes } from "@/choices";
import { resolveTemplateFile } from "@/utils/fs";

type MetaEntry = {
  title: string;
  description?: string;
};

function toOptions<T extends string>(keys: readonly T[], meta: Record<T, MetaEntry>) {
  return keys.map((value) => ({
    value,
    label: meta[value].title,
    hint: meta[value].description,
  }));
}

let cachedTemplateOptions: ReturnType<typeof toOptions<(typeof templateTypes)[number]>> | undefined;

export function getTemplateOptions() {
  if (cachedTemplateOptions) return cachedTemplateOptions;

  cachedTemplateOptions = templateTypes.map((value) => {
    const metaFile = resolveTemplateFile(`templates/${value}/meta.json`);
    const { title, description } = JSON.parse(readFileSync(metaFile, "utf8")) as MetaEntry;

    return {
      value,
      label: title,
      hint: description,
    };
  });

  return cachedTemplateOptions;
}

export const linterOptions = toOptions(linterTypes, {
  oxlint: {
    title: "Oxlint",
    description: "high-performance linter - http://oxc.rs",
  },
  biome: {
    title: "Biome",
    description: "Fast formatter and linter - https://biomejs.dev",
  },
  eslint: {
    title: "ESLint",
    description: "Industry standard, highly extensible - https://eslint.org",
  },
  none: {
    title: "None",
    description: "Skip linting for this project",
  },
});

export const languageOptions = toOptions(languageTypes, {
  ts: {
    title: "Typescript",
    description: "with types (Recommended)",
  },
  js: {
    title: "Javascript",
    description: "with JSDOC",
  },
});

export const frameworkOptions = toOptions(frameworkTypes, {
  react: {
    title: "ReactJS",
    description: "js framework - https://react.dev",
  },
  vanilla: {
    title: "Vanilla",
    description: "ya know it",
  },
});

export const liveReloadFilePath = resolveTemplateFile("templates/liveReload.js");
export const hmrCustomAppFilePath = resolveTemplateFile("templates/hmrCustomApp.js");
export const devRootFilePath = resolveTemplateFile("templates/devRoot.html");
