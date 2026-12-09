import { defineConfig } from "vite";
import { spicetify } from "@spicemod/creator/vite";

export default defineConfig({
  plugins: [
    spicetify({
      type: "{{template}}",
      // Marketplace setup: {{docs-link}}guides/publishing-to-marketplace/
      // marketplace: {
      //   enabled: true,
      //   description: "My Spicetify extension",
      //   preview: "assets/preview.png",
      //   // Optional: host built files on GitHub Pages under a custom subpath like /spice
      //   // baseUrl: "https://<username>.github.io/<repo>/spice",
      //   tags: ["extension"],
      // },
    }),
  ],
});
