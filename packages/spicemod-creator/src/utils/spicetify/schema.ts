import * as v from "valibot";

const pipeListSchema = v.pipe(
  v.string(),
  v.transform((input) => input.split("|").filter(Boolean)),
);

export const SpicetifyConfigSchema = v.object({
  Setting: v.object({
    spotify_path: v.optional(v.string(), ""),
    prefs_path: v.optional(v.string(), ""),
    inject_theme_js: v.optional(v.string(), "1"),
    inject_css: v.optional(v.string(), "1"),
    current_theme: v.optional(v.string(), "SpicetifyDefault"),
    color_scheme: v.optional(v.string(), ""),
    always_enable_devtools: v.optional(v.string(), "0"),
  }),
  AdditionalOptions: v.object({
    experimental_features: v.optional(v.string(), "0"),
    extensions: v.optional(pipeListSchema, ""),
    custom_apps: v.optional(pipeListSchema, ""),
  }),
  Backup: v.optional(
    v.object({
      version: v.optional(v.string(), ""),
      with: v.optional(v.string(), ""),
    }),
    {},
  ),
});
export type SpicetifyConfig = v.InferOutput<typeof SpicetifyConfigSchema>;
