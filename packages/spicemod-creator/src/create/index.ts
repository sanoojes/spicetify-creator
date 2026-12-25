import { lstatSync, readdirSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { chdir } from "node:process";

import * as p from "@clack/prompts";

import type { FrameworkType, LanguageType, LinterType, TemplateType } from "@/choices";
import type { CreateOptions, Path } from "@/commands/create";
import { DOCS_LINK, SPICETIFY_LINK, VALID_PROJECT_FILES } from "@/constants";
import { createPackageJSON, validateProjectName, writePackageJSON } from "@/create/package";
import { setupTemplateFiles } from "@/create/template";
import type { PackageJSON } from "@/create/types/package";
import { frameworkOptions, getTemplateOptions, languageOptions, linterOptions } from "@/metadata";
import { normalizePosix, pc, urlSlugify } from "@/utils/common";
import { mkdirp } from "@/utils/fs";
import { tryGitInit } from "@/utils/git";
import { getOnline } from "@/utils/is-online";
import {
  getPackageManager,
  installPackages,
  type PackageManagerType,
  packageManagers,
} from "@/utils/package-manager";
import { updateTypes } from "@/utils/update-types";

export type Options = {
  name: string;
  install: boolean;
  yes?: boolean;
  disableGit: boolean;
  template: TemplateType;
  language: LanguageType;
  linter: LinterType;
  framework: FrameworkType;
  packageManager: PackageManagerType;
};

export async function createProject(cwd: Path, options: CreateOptions) {
  const skipPrompts = Boolean(options.yes);

  const { directory, template, language, linter, framework, packageManager, disableGit } =
    await p.group(
      {
        directory: async () => {
          if (cwd) return normalizePosix(cwd);
          if (skipPrompts) return "./";

          const defaultPath = "./";
          return await p.text({
            message: "Where would you like your project to be created?",
            placeholder: `  (hit Enter to use '${defaultPath}')`,
            defaultValue: defaultPath,
          });
        },

        force: async ({ results: { directory } }) => {
          if (skipPrompts || !options.dirCheck || !directory) return;

          const root = resolve(directory);
          const rootStats = lstatSync(root, { throwIfNoEntry: false });
          if (!rootStats) return;

          const name = basename(root);
          if (!rootStats.isDirectory()) {
            p.cancel(`Target path ${pc.green(name)} already exists and is not a directory.`);
            process.exit(1);
          }

          const conflicts = readdirSync(root).filter(
            (file) => !VALID_PROJECT_FILES.has(file) && !file.endsWith(".iml"),
          );

          if (conflicts.length === 0) return;

          p.log.warn(`The directory ${pc.green(name)} contains files that could conflict:`);

          const conflictList = conflicts
            .map((file) => {
              const stats = lstatSync(join(root, file), { throwIfNoEntry: false });
              if (!stats) return file;
              return stats.isDirectory() ? ` ${pc.blue(file)}/` : ` ${file}`;
            })
            .join("\n");

          p.note(conflictList, "Potential Conflicts");

          const force = await p.confirm({
            message: `Directory is not empty. ${pc.yellow("Overwrite and continue?")}`,
            initialValue: false,
          });

          if (p.isCancel(force) || !force) {
            p.cancel("Operation cancelled.");
            process.exit(0);
          }
        },

        template: async () => {
          if (options.type) return options.type;
          if (skipPrompts) return "extension";

          return await p.select({
            message: "Select which type you want to create",
            options: getTemplateOptions(),
          });
        },

        framework: async ({ results }) => {
          if (results.template === "custom-app") {
            if (options.framework && options.framework !== "react") {
              p.log.warn(
                `Custom apps only support "react"; overriding --framework ${options.framework} with "react".`,
              );
            }
            return "react";
          }
          if (options.framework) return options.framework;
          if (skipPrompts) return "react";

          return await p.select<FrameworkType>({
            message: "Select which framework you want to choose",
            options: frameworkOptions,
          });
        },

        language: async () => {
          if (options.language) return options.language;
          if (skipPrompts) return "ts";
          return await p.select<LanguageType>({
            message: "Select which language you want to choose",
            initialValue: "ts",
            options: languageOptions,
          });
        },

        linter: async () => {
          if (options.linter) return options.linter;
          if (skipPrompts) return "oxlint";
          return await p.select({
            message: "Select which linter you want to choose",
            options: linterOptions,
          });
        },

        packageManager: async () => {
          if (options.packageManager) return options.packageManager;
          const initialPackageManager = getPackageManager();
          if (skipPrompts) return initialPackageManager;

          return await p.select({
            message: "Select which package manager you want to choose to install packages",
            options: [
              initialPackageManager,
              ...packageManagers.filter((pm) => pm !== initialPackageManager),
            ].map((value) => ({
              value,
              label: value,
            })),
            initialValue: initialPackageManager,
          });
        },

        disableGit: async () => {
          if (!options.git) return true;
          if (skipPrompts) return false;

          return !(await p.confirm({
            message: "Initialize a Git repository?",
            initialValue: true,
          }));
        },
      },
      {
        onCancel: () => {
          p.cancel("Operation cancelled.");
          process.exit(0);
        },
      },
    );

  const projectPath = resolve(directory);
  const defaultPkgName = urlSlugify(basename(projectPath)) || "spicetify-app";

  let projectName: string;
  if (options.name) {
    const validationError = validateProjectName(options.name);
    if (validationError) {
      p.cancel(validationError);
      process.exit(1);
    }
    projectName = options.name;
  } else if (skipPrompts) {
    projectName = defaultPkgName;
  } else {
    const promptedName = await p.text({
      message: "Confirm or enter the package name:",
      initialValue: defaultPkgName,
      validate: validateProjectName,
    });

    if (p.isCancel(promptedName)) {
      p.cancel("Operation cancelled.");
      process.exit(0);
    }
    projectName = promptedName;
  }

  const opts: Options = {
    name: projectName,
    template,
    language,
    linter,
    framework: framework as FrameworkType,
    packageManager,
    disableGit,
    install: options.install,
    yes: options.yes,
  };

  const initialCwd = process.cwd();
  let installed: boolean;
  try {
    installed = await create(projectPath, opts);
  } catch {
    process.exit(1);
  }

  p.log.success("Project created");
  printGettingStarted(initialCwd, projectPath, opts.packageManager, installed);
}

function printGettingStarted(
  initialCwd: string,
  projectPath: string,
  packageManager: PackageManagerType,
  installed: boolean,
) {
  const relDir = normalizePosix(relative(initialCwd, projectPath));
  const steps: string[] = [];

  if (relDir && relDir !== ".") {
    steps.push(`cd ${relDir.includes(" ") ? `"${relDir}"` : relDir}`);
  }
  if (!installed) {
    steps.push(`${packageManager} install`);
  }
  steps.push(`${packageManager} run dev`);

  const lines = [
    ...steps.map((cmd, idx) => `${idx + 1}. ${pc.cyan(cmd)}`),
    "",
    `${pc.bold("Build:")} ${pc.cyan(`${packageManager} run build`)}`,
    `${pc.bold("Update types:")} ${pc.cyan("sc update-types")}`,
    `${pc.bold("Docs:")} ${pc.underline(DOCS_LINK)}`,
    `${pc.bold("Spicetify:")} ${pc.underline(SPICETIFY_LINK)}`,
  ];

  p.note(lines.join("\n"), "Getting Started");
}

async function create(cwd: string, options: Options): Promise<boolean> {
  const prevCwd = process.cwd();
  const s = p.spinner();
  let spinnerActive = false;
  try {
    s.start(`Scaffolding ${options.template} files...`);
    spinnerActive = true;
    mkdirp(cwd);
    setupTemplateFiles(options, cwd);
    const pkgJSON = createPackageJSON(options);
    writePackageJSON(pkgJSON, cwd);
    s.stop("Scaffolded project files");
    spinnerActive = false;

    const typeErrors = await updateTypes(false, cwd);
    if (typeErrors.length > 0) {
      p.log.error(`Failed to update Spicetify types:\n${typeErrors.join("\n")}`);
      p.log.warn("Run `sc update-types` inside the project to retry.");
    }

    chdir(cwd);
    const installed = await promptPackageInstallation(options, pkgJSON);

    if (options.disableGit) {
      p.log.info("Skipping git initialization");
      return installed;
    }

    const res = tryGitInit(cwd);
    if (res) {
      p.log.success("Initialized a git repository");
    } else {
      p.log.error("Failed to initialize git repository");
    }

    return installed;
  } catch (e) {
    if (spinnerActive) {
      s.stop("Failed to scaffold project files");
    }
    const message = e instanceof Error ? e.message : String(e);
    p.log.error(`Failed to scaffold ${options.template}: ${message}\n`);
    p.cancel("Exiting...");
    throw e;
  } finally {
    chdir(prevCwd);
  }
}

async function promptPackageInstallation(options: Options, pkg: PackageJSON): Promise<boolean> {
  if (!options.install) return false;

  const shouldInstall = options.yes
    ? true
    : await p.confirm({
        message: `Install dependencies using ${options.packageManager}?`,
        initialValue: true,
      });

  if (p.isCancel(shouldInstall)) {
    p.cancel("Operation cancelled.");
    process.exit(0);
  }

  if (!shouldInstall) {
    p.log.info(`Skipping install. You can run '${options.packageManager} install' later.`);
    return false;
  }

  try {
    p.log.info(`Installing dependencies with ${options.packageManager}...`);

    const isOnline = await getOnline();
    await installPackages(options.packageManager, isOnline);

    const formatDeps = (deps: Record<string, string>) => {
      return Object.entries(deps)
        .map(([name, version]) => `${pc.bold(name)}@${pc.blue(version)}`)
        .join("\n");
    };

    if (pkg.dependencies && Object.keys(pkg.dependencies).length > 0) {
      p.note(formatDeps(pkg.dependencies), "Dependencies");
    }
    if (pkg.devDependencies && Object.keys(pkg.devDependencies).length > 0) {
      p.note(formatDeps(pkg.devDependencies), "Dev Dependencies");
    }

    p.log.info("Dependencies installed successfully.");
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    p.log.error(`Failed to install dependencies: ${message}`);
    return false;
  }
}
