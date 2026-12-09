import { defineConfig } from "vite";
import { spicetify } from "@spicemod/creator/vite";

export default defineConfig({
  plugins: [
    spicetify({
      type: "{{template}}",
      colorScheme: "Base",
      // Marketplace setup: {{docs-link}}guides/publishing-to-marketplace/
      // marketplace: {
      //   enabled: true,
      //   description: "My Spicetify theme",
      //   preview: "assets/preview.png",
      //   // Host theme.js / user.css on GitHub Pages under a custom subpath like /spice
      //   // baseUrl: "https://<username>.github.io/<repo>/spice",
      //   tags: ["theme"],
      // },
    }),
  ],
});
