import * as v from "valibot";
import type { ExternalEsConfig } from "vite-plugin-external";

import { CUSTOM_APP_NAME_LOCALES } from "@/constants";
import { MarketplaceOptionsSchema, type MarketplacePluginOptions } from "@/marketplace/schema";
import { urlSlugify, varSlugify } from "@/utils/common";

export type SpicetifyExternalValue = string | ExternalEsConfig;
export type SpicetifyExternals = Record<string, SpicetifyExternalValue>;

const spicetifyTypes = ["extension", "theme", "custom-app"] as const;
export type SpicetifyType = (typeof spicetifyTypes)[number];

const outputFormats = ["esm", "cjs"] as const;
export type SpicetifyOutputFormat = (typeof outputFormats)[number];

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

const ServerConfigSchema = v.object({
  port: v.optional(
    v.pipe(
      v.number(),
      v.check(
        (n) => Number.isInteger(n) && n >= 1 && n <= 65535,
        "Port must be an integer between 1 and 65535.",
      ),
    ),
  ),
});

type SpicetifyServerConfig = v.InferOutput<typeof ServerConfigSchema>;

const NonEmptyStringSchema = v.pipe(v.string(), v.trim(), v.minLength(1));

const SlugifiableNameSchema = v.pipe(
  NonEmptyStringSchema,
  v.check(
    (val) => urlSlugify(val).length > 0 && varSlugify(val).length > 0,
    "Name must contain at least one ASCII letter or digit so a valid slug/identifier can be generated.",
  ),
);

const ColorSchemeSchema = v.pipe(
  NonEmptyStringSchema,
  v.check(
    (val) => !val.startsWith("-") && !CONTROL_CHAR_RE.test(val),
    'colorScheme must not start with "-" or contain control characters.',
  ),
);

const EntryFileSchema = NonEmptyStringSchema;

const ThemeEntrySchema = v.object({
  js: EntryFileSchema,
  css: EntryFileSchema,
});

const CustomAppEntrySchema = v.object({
  extension: v.optional(v.union([EntryFileSchema, v.array(EntryFileSchema)])),
  subfiles: v.optional(v.array(EntryFileSchema)),
  app: EntryFileSchema,
});

const LocaleNameSchema = v.intersect([
  v.object({
    en: SlugifiableNameSchema,
  }),
  v.record(v.picklist(CUSTOM_APP_NAME_LOCALES), v.string()),
]);

const ExtensionSchema = v.object({
  type: v.literal("extension"),
  name: SlugifiableNameSchema,
  entry: EntryFileSchema,
});

const ThemeSchema = v.object({
  type: v.literal("theme"),
  name: SlugifiableNameSchema,
  entry: ThemeEntrySchema,
  schemes: v.optional(EntryFileSchema),
  colorScheme: v.optional(ColorSchemeSchema),
});

const CustomAppSchema = v.object({
  type: v.literal("custom-app"),
  name: v.union(
    [SlugifiableNameSchema, LocaleNameSchema],
    "Name must be a string containing at least one ASCII letter or digit, or a translations object with a valid 'en' locale.",
  ),
  icon: v.object({
    default: NonEmptyStringSchema,
    active: v.optional(NonEmptyStringSchema),
  }),
  entry: CustomAppEntrySchema,
});

const TypeSpecificSchema = v.variant("type", [ExtensionSchema, ThemeSchema, CustomAppSchema]);

const CommonSchema = v.object({
  outDir: v.optional(NonEmptyStringSchema),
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
  entry?:
    | string
    | { js: string; css: string }
    | { extension?: string | string[]; subfiles?: string[]; app: string };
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
