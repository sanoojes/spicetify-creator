import { docsLoader } from "@astrojs/starlight/loaders";
import { docsSchema } from "@astrojs/starlight/schema";
import { defineCollection } from "astro:content";
import { changelogsLoader } from "starlight-changelogs/loader";
import { ExtendDocsSchema } from "starlight-theme-black/schema";

export const collections = {
  docs: defineCollection({
    loader: docsLoader(),
    schema: docsSchema({ extend: ExtendDocsSchema }),
  }),
  changelogs: defineCollection({
    loader: changelogsLoader([
      {
        provider: "changeset",
        base: "changelog",
        changelog: "../../packages/spicemod-creator/CHANGELOG.md",
      },
    ]),
  }),
};
