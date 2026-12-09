import { defineConfig } from "vite";
import { spicetify } from "@spicemod/creator/vite";

export default defineConfig({
  plugins: [
    spicetify({
      type: "{{template}}",
      // Marketplace setup: {{docs-link}}guides/publishing-to-marketplace/
      // marketplace: {
      //   enabled: true,
      //   description: "My Spicetify custom app",
      //   preview: "assets/preview.png",
      //   tags: ["custom-app"],
      // },
    }),
  ],
});
