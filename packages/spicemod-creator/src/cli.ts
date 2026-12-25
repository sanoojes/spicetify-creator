import { version } from "@package.json" with { type: "json" };
import { Command } from "commander";

import { cleanSpicetify } from "@/commands/clean-spicetify";
import { create } from "@/commands/create";
import { manifestCommand } from "@/commands/manifest";
import { previewCommand } from "@/commands/preview";
import { updateTypesCommand } from "@/commands/update-types";
import { DOCS_LINK, GITHUB_LINK } from "@/constants";
import { env } from "@/env";
import { logger } from "@/utils/logger";

export function runCli(argv: string[] = process.argv): void {
  const command = new Command();
  command
    .name("sc")
    .description("CLI and Vite 8 plugin tools for Spicetify extensions, themes, and custom apps")
    .version(version)
    .option("-d, --debug", "Enable verbose debug logging")
    .option("-v, --verbose", "Log internal Spicetify commands and their output")
    .option("-q, --quiet", "Suppress non-essential output")
    .option("--no-color", "Disable colored terminal output")
    .showSuggestionAfterError(true)
    .hook("preAction", () => {
      if (env.isDev) {
        logger.debug(`Env: ${JSON.stringify(env, null, 2)}\n`);
      }
    })
    .addCommand(create.alias("init"))
    .addCommand(cleanSpicetify.alias("clean-spice"))
    .addCommand(manifestCommand)
    .addCommand(previewCommand)
    .addCommand(updateTypesCommand)
    .addHelpText(
      "after",
      `
Examples:
  $ sc create my-extension
  $ sc create my-theme -y -t theme --language ts --framework react
  $ sc preview --build
  $ sc preview --clear
  $ sc manifest --check
  $ sc clean-spicetify --all

Docs: ${DOCS_LINK}reference/cli/
Issues: ${GITHUB_LINK}/issues`,
    );

  command.parse(argv);
}
