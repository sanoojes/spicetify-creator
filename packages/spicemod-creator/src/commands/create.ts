import { Command, Option } from "commander";
import * as v from "valibot";

import {
  frameworkTypes,
  languageTypes,
  linterTypes,
  packageManagers,
  templateTypes,
} from "@/choices";
import { DOCS_LINK } from "@/constants";
import { pc } from "@/utils/common";
import { logger } from "@/utils/logger";
import { runCommand } from "@/utils/run-command";
import { safeParse } from "@/utils/schema";

const PathSchema = v.optional(v.string());
const OptionsSchema = v.strictObject({
  name: v.optional(v.string()),
  yes: v.optional(v.boolean()),
  input: v.optional(v.boolean()),
  force: v.optional(v.boolean()),
  install: v.boolean(),
  git: v.boolean(),
  dirCheck: v.boolean(),
  language: v.optional(v.picklist(languageTypes)),
  type: v.optional(v.picklist(templateTypes)),
  framework: v.optional(v.picklist(frameworkTypes)),
  linter: v.optional(v.picklist(linterTypes)),
  packageManager: v.optional(v.picklist(packageManagers)),
});

export type Path = v.InferOutput<typeof PathSchema>;
export type CreateOptions = v.InferOutput<typeof OptionsSchema>;

const typeOption = new Option("-t, --type <name>", "Project type to create").choices(templateTypes);

const linterOption = new Option("--linter <name>", "Linter to use").choices(linterTypes);

const langOption = new Option("--language <lang>", "Language to use").choices(languageTypes);

const frameworkOption = new Option("--framework <name>", "Framework to use").choices(
  frameworkTypes,
);

const packageManagerOption = new Option(
  "--pm, --package-manager <name>",
  "Package manager to use",
).choices(packageManagers);

function getMissingNonInteractiveFlags(path: Path, options: CreateOptions): string[] {
  const missing: string[] = [];
  if (!path) missing.push("[path]");
  if (!options.name) missing.push("--name");
  if (!options.type) missing.push("--type");
  if (options.type !== "custom-app" && !options.framework) missing.push("--framework");
  if (!options.language) missing.push("--language");
  if (!options.linter) missing.push("--linter");
  if (!options.packageManager) missing.push("--package-manager");
  return missing;
}

export const create = new Command("create")
  .description("Scaffolds a new spicetify project")
  .argument("[path]", "Where the project will be created")
  .option("-n, --name <name>", "Package name for the project")
  .option("-y, --yes", "Accept defaults without prompting")
  .option("--no-input", "Disable interactive prompts (requires --yes or all required flags)")
  .option("-f, --force", "Allow overwriting files in a non-empty target directory")
  .addOption(typeOption)
  .addOption(langOption)
  .addOption(frameworkOption)
  .addOption(linterOption)
  .addOption(packageManagerOption)
  .option("--no-git", "Skip initializing a git repository")
  .option("--no-install", "Skip installing packages")
  .option("--no-dir-check", "Even if the folder is not empty, no prompt will be shown")
  .addHelpText(
    "after",
    `
Examples:
  $ sc create my-extension
  $ sc create my-theme -y -t theme --language ts --framework react
  $ sc create my-app -y -t custom-app --linter biome --pm bun

Docs: ${DOCS_LINK}getting-started/`,
  )
  .action(async (path, opts) => {
    try {
      const cwd = safeParse(PathSchema, path);
      const options = safeParse(OptionsSchema, opts);
      const isNonInteractive = !process.stdin.isTTY || options.input === false;

      if (isNonInteractive && !options.yes) {
        const missing = getMissingNonInteractiveFlags(cwd, options);
        if (missing.length > 0) {
          console.error(
            pc.red(
              `Interactive prompts are disabled in non-TTY / --no-input mode. Missing required options: ${missing.join(", ")}. Supply them or pass -y, --yes to accept defaults (see \`sc create --help\`).`,
            ),
          );
          process.exitCode = 1;
          return;
        }
      }

      const { createProject } = await import("@/create");
      const { env } = await import("@/env");
      const p = await import("@clack/prompts");
      let created = false;

      await runCommand(
        async () => {
          created = await createProject(cwd, options);
        },
        {
          outro: false,
          message: (cmdOpts) =>
            `Welcome to ${cmdOpts.name} CLI ${pc.gray(`(v${cmdOpts.version})`)}`,
        },
      );

      if (created && !env.quiet) {
        p.outro("You're all set!");
      }
    } catch (error) {
      logger.error(
        `\nAn unexpected error occurred: ${error instanceof Error ? error.message : String(error)}`,
      );
      process.exitCode = 1;
    }
  });
