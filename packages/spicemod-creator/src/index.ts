export type { ResolvedSpicetifyConfig } from "@/config/schema";
export {
  collectWorkspaceManifestFragments,
  composeManifestDocument,
  generateMarketplaceManifest,
  MARKETPLACE_FRAGMENT_FILE,
  resolveMarketplaceEntry,
  validateMarketplaceManifestFile,
} from "@/marketplace";
export type {
  GenerateMarketplaceManifestOptions,
  GenerateMarketplaceManifestResult,
  MarketplaceValidationResult,
  ResolveMarketplaceInput,
  ResolveMarketplaceResult,
} from "@/marketplace";
export { SPICETIFY_EXTERNALS, spicetify } from "@/vite";
export type {
  MarketplaceAuthor,
  MarketplaceCustomAppManifest,
  MarketplaceExtensionManifest,
  MarketplaceManifestEntry,
  MarketplaceManifestFile,
  MarketplaceManifestMode,
  MarketplacePluginOptions,
  MarketplaceThemeManifest,
  SpicetifyExternalValue,
  SpicetifyExternals,
  SpicetifyOutputFormat,
  SpicetifyPluginOptions,
  SpicetifyType,
} from "@/vite";
