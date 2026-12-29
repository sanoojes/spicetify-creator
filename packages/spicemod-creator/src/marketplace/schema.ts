import * as v from "valibot";

const NonEmptyStringSchema = v.pipe(v.string(), v.trim(), v.minLength(1));

export function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function isHttpsUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function isGitHubRawUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    if (parsed.hostname === "raw.githubusercontent.com") return true;
    if (
      (parsed.hostname === "github.com" || parsed.hostname === "www.github.com") &&
      /\/[^/]+\/[^/]+\/raw\//.test(parsed.pathname)
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

const WINDOWS_DRIVE_RE = /^[a-zA-Z]:/;

const HttpsUrlSchema = v.pipe(
  NonEmptyStringSchema,
  v.check(isHttpsUrl, "Must be a valid https:// URL."),
);

const MarketplaceResourceSchema = v.pipe(
  NonEmptyStringSchema,
  v.check((val) => !val.includes("://") || isHttpsUrl(val), "Remote URLs must use https://."),
  v.check(
    (val) => isHttpsUrl(val) || !val.includes("\\"),
    "Relative path must use forward slashes ('/').",
  ),
  v.check(
    (val) => isHttpsUrl(val) || !WINDOWS_DRIVE_RE.test(val),
    "Relative path must not start with a Windows drive prefix.",
  ),
  v.check(
    (val) => isHttpsUrl(val) || !val.startsWith("/"),
    "Relative path must not start with '/'.",
  ),
  v.check(
    (val) => isHttpsUrl(val) || !val.split("/").includes(".."),
    "Relative path must not contain '..' traversal segments.",
  ),
);

export const MarketplaceIncludeUrlSchema = v.pipe(
  HttpsUrlSchema,
  v.check(
    (val) => !isGitHubRawUrl(val),
    "GitHub RAW URLs do not work for theme 'include' or hosted baseUrl; use a GitHub Pages or CDN URL instead.",
  ),
);

const MarketplaceAuthorSchema = v.object({
  name: NonEmptyStringSchema,
  url: v.optional(HttpsUrlSchema),
});

export type MarketplaceAuthor = v.InferOutput<typeof MarketplaceAuthorSchema>;

const MarketplaceCommonFields = {
  name: NonEmptyStringSchema,
  description: NonEmptyStringSchema,
  preview: MarketplaceResourceSchema,
  readme: MarketplaceResourceSchema,
  branch: v.optional(NonEmptyStringSchema),
  authors: v.optional(v.array(MarketplaceAuthorSchema)),
  tags: v.optional(v.array(NonEmptyStringSchema)),
};

export const MarketplaceExtensionManifestSchema = v.strictObject(
  {
    ...MarketplaceCommonFields,
    main: MarketplaceResourceSchema,
  },
  "Invalid Extension Marketplace manifest entry.",
);

export const MarketplaceThemeManifestSchema = v.strictObject(
  {
    ...MarketplaceCommonFields,
    usercss: MarketplaceResourceSchema,
    schemes: MarketplaceResourceSchema,
    include: v.optional(v.array(MarketplaceIncludeUrlSchema)),
  },
  "Invalid Theme Marketplace manifest entry.",
);

export const MarketplaceCustomAppManifestSchema = v.strictObject(
  {
    ...MarketplaceCommonFields,
  },
  "Invalid Custom App Marketplace manifest entry.",
);

export type MarketplaceExtensionManifest = v.InferOutput<typeof MarketplaceExtensionManifestSchema>;
export type MarketplaceThemeManifest = v.InferOutput<typeof MarketplaceThemeManifestSchema>;
export type MarketplaceCustomAppManifest = v.InferOutput<typeof MarketplaceCustomAppManifestSchema>;

export type MarketplaceManifestEntry =
  | MarketplaceExtensionManifest
  | MarketplaceThemeManifest
  | MarketplaceCustomAppManifest;

export type MarketplaceManifestFile = MarketplaceManifestEntry | MarketplaceManifestEntry[];

/**
 * Picks the exact strict Valibot entry schema by inspecting type-specific fields so
 * cross-type fields or invalid entries never silently fall back to custom-app.
 */
export function parseMarketplaceEntry(
  entry: unknown,
): v.SafeParseResult<
  | typeof MarketplaceThemeManifestSchema
  | typeof MarketplaceExtensionManifestSchema
  | typeof MarketplaceCustomAppManifestSchema
> {
  if (typeof entry === "object" && entry !== null && !Array.isArray(entry)) {
    if ("usercss" in entry || "schemes" in entry || "include" in entry) {
      return v.safeParse(MarketplaceThemeManifestSchema, entry);
    }
    if ("main" in entry) {
      return v.safeParse(MarketplaceExtensionManifestSchema, entry);
    }
  }
  return v.safeParse(MarketplaceCustomAppManifestSchema, entry);
}

const MarketplaceManifestEntrySchema = v.union([
  MarketplaceThemeManifestSchema,
  MarketplaceExtensionManifestSchema,
  MarketplaceCustomAppManifestSchema,
]);

const MarketplaceModeSchema = v.picklist(["single", "merge", "fragment"]);
export type MarketplaceManifestMode = v.InferOutput<typeof MarketplaceModeSchema>;

export const MarketplaceOptionsSchema = v.object({
  enabled: v.boolean(),
  name: v.optional(NonEmptyStringSchema),
  description: v.optional(NonEmptyStringSchema),
  preview: v.optional(NonEmptyStringSchema),
  main: v.optional(NonEmptyStringSchema),
  usercss: v.optional(NonEmptyStringSchema),
  schemes: v.optional(NonEmptyStringSchema),
  readme: v.optional(NonEmptyStringSchema),
  include: v.optional(v.array(NonEmptyStringSchema)),
  baseUrl: v.optional(NonEmptyStringSchema),
  branch: v.optional(v.union([NonEmptyStringSchema, v.boolean()])),
  authors: v.optional(v.array(MarketplaceAuthorSchema)),
  tags: v.optional(v.array(NonEmptyStringSchema)),
  outFile: v.optional(NonEmptyStringSchema),
  mode: v.optional(MarketplaceModeSchema),
  entries: v.optional(v.array(MarketplaceManifestEntrySchema)),
  strict: v.optional(v.boolean()),
  rootDir: v.optional(NonEmptyStringSchema),
});

export type ResolvedMarketplaceOptions = v.InferOutput<typeof MarketplaceOptionsSchema>;

export type MarketplacePluginOptions = Omit<ResolvedMarketplaceOptions, "enabled"> & {
  enabled?: boolean;
};
