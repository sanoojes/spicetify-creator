import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import starlightChangelogs from "starlight-changelogs";
import starlightMdTxt from "starlight-md-txt";
import starlightThemeBlack from "starlight-theme-black";

export default defineConfig({
  site: "https://spicetify-creator.sanooj.uk",
  integrations: [
    starlight({
      title: "@spicemod/creator",
      description:
        "CLI and Vite 8 plugin for building Spicetify extensions, themes, and custom apps.",
      plugins: [
        starlightMdTxt({
          includeDrafts: false,
          format: ".md",
          alternateLink: true,
          absoluteLinks: true,
        }),
        starlightChangelogs(),
        starlightThemeBlack({
          navLinks: [
            { label: "Docs", link: "/getting-started/" },
            { label: "Guides", link: "/guides/extensions/" },
            { label: "Reference", link: "/reference/cli/" },
            { label: "Changelog", link: "/changelog/" },
          ],
        }),
      ],
      social: [
        {
          icon: "github",
          label: "GitHub",
          href: "https://github.com/sanoojes/spicetify-creator",
        },
        {
          icon: "npm",
          label: "npm",
          href: "https://www.npmjs.com/package/@spicemod/creator",
        },
        {
          icon: "discord",
          label: "Discord",
          href: "https://discord.gg/YGkktjdYV8",
        },
      ],
      sidebar: [
        {
          label: "Start",
          items: [
            { label: "Getting Started", slug: "getting-started" },
            { label: "Structure", slug: "project-structure" },
          ],
        },
        {
          label: "Guides",
          items: [
            { label: "Extensions", slug: "guides/extensions" },
            { label: "Themes", slug: "guides/themes" },
            { label: "Custom Apps", slug: "guides/custom-apps" },
            { label: "Dev & HMR", slug: "guides/dev-and-hmr" },
            { label: "Building", slug: "guides/building-and-spicetify" },
            { label: "Marketplace", slug: "guides/publishing-to-marketplace" },
          ],
        },
        {
          label: "Reference",
          items: [
            { label: "CLI", slug: "reference/cli" },
            { label: "Vite Plugin", slug: "reference/vite-plugin" },
            { label: "Environment", slug: "reference/environment" },
          ],
        },
        {
          label: "Changelog",
          items: [{ label: "Changelog", link: "/changelog/" }],
        },
      ],
    }),
  ],
});
