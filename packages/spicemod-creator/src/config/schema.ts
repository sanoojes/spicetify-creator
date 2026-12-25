import * as v from "valibot";
import type { ExternalEsConfig } from "vite-plugin-external";

import { CUSTOM_APP_NAME_LOCALES } from "@/constants";
import { MarketplaceOptionsSchema, type MarketplacePluginOptions } from "@/marketplace/schema";

export type SpicetifyExternalValue = string | ExternalEsConfig;
export type SpicetifyExternals = Record<string, SpicetifyExternalValue>;

const spicetifyTypes = ["extension", "theme", "custom-app"] as const;
export type SpicetifyType = (typeof spicetifyTypes)[number];

const outputFormats = ["esm", "cjs"] as const;
export type SpicetifyOutputFormat = (typeof outputFormats)[number];

const ServerConfigSchema = v.object({
  port: v.optional(v.number()),
});

type SpicetifyServerConfig = v.InferOutput<typeof ServerConfigSchema>;

const NonEmptyStringSchema = v.pipe(v.string(), v.minLength(1));

const EntryFileSchema = NonEmptyStringSchema;

const ThemeEntrySchema = v.object({
  js: EntryFileSchema,
  css: EntryFileSchema,
});

const CustomAppEntrySchema = v.object({
  extension: v.optional(EntryFileSchema),
  app: EntryFileSchema,
});

const LocaleNameSchema = v.intersect([
  v.object({
    en: NonEmptyStringSchema,
  }),
  v.record(v.picklist(CUSTOM_APP_NAME_LOCALES), v.string()),
]);

const ExtensionSchema = v.object({
  type: v.literal("extension"),
  name: NonEmptyStringSchema,
  entry: EntryFileSchema,
});

const ThemeSchema = v.object({
  type: v.literal("theme"),
  name: NonEmptyStringSchema,
  entry: ThemeEntrySchema,
  schemes: v.optional(EntryFileSchema),
  colorScheme: v.optional(NonEmptyStringSchema),
});

const CustomAppSchema = v.object({
  type: v.literal("custom-app"),
  name: v.union(
    [NonEmptyStringSchema, LocaleNameSchema],
    "Name must be a string or a translations object containing the required 'en' locale.",
  ),
  icon: v.object({
    default: NonEmptyStringSchema,
    active: v.optional(v.string()),
  }),
  entry: CustomAppEntrySchema,
});

const TypeSpecificSchema = v.variant("type", [ExtensionSchema, ThemeSchema, CustomAppSchema]);

const CommonSchema = v.object({
  outDir: v.optional(v.string()),
  format: v.picklist(outputFormats),
  react: v.boolean(),
  externals: v.record(
    v.string(),
    v.union([
      v.string(),
      v.object({
        format: v.literal("es"),
        url: v.string(),
        exports: v.optional(v.picklist(["auto", "named", "default", "none"])),
      }),
    ]),
  ),
  copy: v.boolean(),
  apply: v.boolean(),
  verbose: v.optional(v.boolean()),
  serverConfig: ServerConfigSchema,
  marketplace: v.optional(MarketplaceOptionsSchema),
});

export const ResolvedConfigSchema = v.intersect([CommonSchema, TypeSpecificSchema]);
export type ResolvedSpicetifyConfig = v.InferOutput<typeof ResolvedConfigSchema>;

export type SpicetifyPluginOptions = {
  type?: SpicetifyType;
  name?:
    | string
    | ({ en: string } & Partial<Record<(typeof CUSTOM_APP_NAME_LOCALES)[number], string>>);
  entry?: string | { js: string; css: string } | { extension?: string; app: string };
  outDir?: string;
  format?: SpicetifyOutputFormat;
  icon?: { default: string; active?: string };
  react?: boolean;
  externals?: SpicetifyExternals;
  copy?: boolean;
  apply?: boolean;
  verbose?: boolean;
  schemes?: string;
  colorScheme?: string;
  serverConfig?: SpicetifyServerConfig;
  marketplace?: boolean | MarketplacePluginOptions;
};
