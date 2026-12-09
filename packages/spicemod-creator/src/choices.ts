export const templateTypes = ["extension", "theme", "custom-app"] as const;
export type TemplateType = (typeof templateTypes)[number];

export const linterTypes = ["oxlint", "biome", "eslint", "none"] as const;
export type LinterType = (typeof linterTypes)[number];

export const languageTypes = ["ts", "js"] as const;
export type LanguageType = (typeof languageTypes)[number];

export const frameworkTypes = ["react", "vanilla"] as const;
export type FrameworkType = (typeof frameworkTypes)[number];

export const packageManagers = ["npm", "pnpm", "yarn", "bun"] as const;
export type PackageManagerType = (typeof packageManagers)[number];
