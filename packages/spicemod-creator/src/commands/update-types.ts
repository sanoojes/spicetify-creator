import { Command } from "commander";

import { CROSS, DOCS_LINK } from "@/constants";
import { pc } from "@/utils/common";

export const updateTypesCommand = new Command("update-types")
  .description("Download latest Spicetify TypeScript declarations into src/types/spicetify.d.ts")
  .addHelpText(
    "after",
    `
Examples:
  $ sc update-types

Docs: ${DOCS_LINK}project-structure/#spicetify-types`,
  )
  .action(async () => {
    try {
      const { updateTypes } = await import("@/utils/update-types");
      await updateTypes();
    } catch (error) {
      console.error(
        pc.red(
          `${CROSS} Failed to update types: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
      process.exitCode = 1;
    }
  });
