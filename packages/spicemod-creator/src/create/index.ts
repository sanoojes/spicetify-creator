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
import { env } from "@/env";
import { frameworkOptions, getTemplateOptions, languageOptions, linterOptions } from "@/metadata";
import { pc, urlSlugify } from "@/utils/common";
import { mkdirp } from "@/utils/fs";
import { tryGitInit } from "@/utils/git";
import { getOnline } from "@/utils/is-online";
import {
  getPackageManager,
  installPackages,
  type PackageManagerType,
  packageManagers,
} from "@/utils/package-manager";
import { normalizePosix } from "@/utils/path";
import { updateTypes } from "@/utils/update-types";

export type Options = {
  name: string;
  install: boolean;
  yes?: boolean;
  nonInteractive?: boolean;
  disableGit: boolean;
  template: TemplateType;
  language: LanguageType;
  linter: LinterType;
  framework: FrameworkType;
  packageManager: PackageManagerType;
};

type CreateChoices = {
  directory: string;
  template: TemplateType;
  framework: FrameworkType;
  language: LanguageType;
  linter: LinterType;
  packageManager: PackageManagerType;
  disableGit: boolean;
};

class PromptCancelledError extends Error {
  constructor() {
    super("Operation cancelled.");
  }
}

function assertNotCancelled<T>(value: T): Exclude<T, symbol> {
  if (p.isCancel(value)) {
    throw new PromptCancelledError();
  }
  return value as Exclude<T, symbol>;
}

function listConflictingFiles(root: string): string[] {
  return readdirSync(root).filter(
    (file) => !VALID_PROJECT_FILES.has(file) && !file.endsWith(".iml"),
  );
}

function formatConflictList(root: string, conflicts: string[]): string {
  return conflicts
    .map((file) => {
      const stats = lstatSync(join(root, file), { throwIfNoEntry: false });
      if (!stats) return file;
      return stats.isDirectory() ? ` ${pc.blue(file)}/` : ` ${file}`;
    })
    .join("\n");
}

async function validateTargetDirectory(
  directory: string,
  options: { dirCheck: boolean; force?: boolean; nonInteractive: boolean },
): Promise<boolean> {
  if (!options.dirCheck || options.force || !directory) return true;

  const root = resolve(directory);
  const rootStats = lstatSync(root, { throwIfNoEntry: false });
  if (!rootStats) return true;

  const name = basename(root);
  if (!rootStats.isDirectory()) {
    throw new Error(`Target path ${pc.green(name)} already exists and is not a directory.`);
  }

  const conflicts = listConflictingFiles(root);
  if (conflicts.length === 0) return true;

  if (options.nonInteractive) {
    throw new Error(
      `Target directory "${name}" is not empty. Re-run with --force to overwrite conflicting files.`,
    );
  }

  p.log.warn(`The directory ${pc.green(name)} contains files that could conflict:`);
  p.note(formatConflictList(root, conflicts), "Potential Conflicts");

  const overwrite = assertNotCancelled(
    await p.confirm({
      message: `Directory is not empty. ${pc.yellow("Overwrite and continue?")}`,
      initialValue: false,
    }),
  );

  return overwrite;
}

async function resolveDirectory(
  cwd: Path,
  skipPrompts: boolean,
  nonInteractive: boolean,
): Promise<string> {
  if (cwd) return normalizePosix(cwd);
  if (skipPrompts || nonInteractive) return "./";

  const defaultPath = "./";
  return assertNotCancelled(
    await p.text({
      message: "Where would you like your project to be created?",
      placeholder: `  (hit Enter to use '${defaultPath}')`,
      defaultValue: defaultPath,
    }),
  );
}

async function resolveTemplateChoice(
  options: CreateOptions,
  skipPrompts: boolean,
): Promise<TemplateType> {
  if (options.type) return options.type;
  if (skipPrompts) return "extension";

  return assertNotCancelled(
    await p.select({
      message: "Select which type you want to create",
      options: getTemplateOptions(),
    }),
  );
}

async function resolveFrameworkChoice(
  template: TemplateType,
  options: CreateOptions,
  skipPrompts: boolean,
): Promise<FrameworkType> {
  if (template === "custom-app") {
    if (options.framework && options.framework !== "react") {
      p.log.warn(
        `Custom apps only support "react"; overriding --framework ${options.framework} with "react".`,
      );
    }
    return "react";
  }
  if (options.framework) return options.framework;
  if (skipPrompts) return "react";

  return assertNotCancelled(
    await p.select<FrameworkType>({
      message: "Select which framework you want to choose",
      options: frameworkOptions,
    }),
  );
}

async function resolveLanguageChoice(
  options: CreateOptions,
  skipPrompts: boolean,
): Promise<LanguageType> {
  if (options.language) return options.language;
  if (skipPrompts) return "ts";

  return assertNotCancelled(
    await p.select<LanguageType>({
      message: "Select which language you want to choose",
      initialValue: "ts",
      options: languageOptions,
    }),
  );
}

async function resolveLinterChoice(
  options: CreateOptions,
  skipPrompts: boolean,
): Promise<LinterType> {
  if (options.linter) return options.linter;
  if (skipPrompts) return "oxlint";

  return assertNotCancelled(
    await p.select({
      message: "Select which linter you want to choose",
      options: linterOptions,
    }),
  );
}

async function resolvePackageManagerChoice(
  options: CreateOptions,
  skipPrompts: boolean,
): Promise<PackageManagerType> {
  if (options.packageManager) return options.packageManager;
  const initialPackageManager = getPackageManager();
  if (skipPrompts) return initialPackageManager;

  return assertNotCancelled(
    await p.select({
      message: "Select which package manager you want to choose to install packages",
      options: [
        initialPackageManager,
        ...packageManagers.filter((pm) => pm !== initialPackageManager),
      ].map((value) => ({
        value,
        label: value,
      })),
      initialValue: initialPackageManager,
    }),
  );
}

async function resolveDisableGitChoice(
  options: CreateOptions,
  nonInteractive: boolean,
): Promise<boolean> {
  if (!options.git) return true;
  if (nonInteractive) return false;

  return !assertNotCancelled(
    await p.confirm({
      message: "Initialize a Git repository?",
      initialValue: true,
    }),
  );
}

async function collectCreateChoices(
  cwd: Path,
  options: CreateOptions,
  nonInteractive: boolean,
): Promise<CreateChoices | undefined> {
  const skipPrompts = Boolean(options.yes);
  const directory = await resolveDirectory(cwd, skipPrompts, nonInteractive);
  const canProceed = await validateTargetDirectory(directory, {
    dirCheck: options.dirCheck,
    force: options.force,
    nonInteractive,
  });
  if (!canProceed) {
    throw new PromptCancelledError();
  }

  const template = await resolveTemplateChoice(options, skipPrompts);
  const framework = await resolveFrameworkChoice(template, options, skipPrompts);
  const language = await resolveLanguageChoice(options, skipPrompts);
  const linter = await resolveLinterChoice(options, skipPrompts);
  const packageManager = await resolvePackageManagerChoice(options, skipPrompts);
  const disableGit = await resolveDisableGitChoice(options, nonInteractive);

  return { directory, template, framework, language, linter, packageManager, disableGit };
}

async function resolveProjectName(
  projectPath: string,
  options: CreateOptions,
  nonInteractive: boolean,
): Promise<string> {
  const defaultPkgName = urlSlugify(basename(projectPath)) || "spicetify-app";

  if (options.name) {
    const validationError = validateProjectName(options.name);
    if (validationError) {
      throw new Error(validationError);
    }
    return options.name;
  }
  if (nonInteractive) {
    return defaultPkgName;
  }

  return assertNotCancelled(
    await p.text({
      message: "Confirm or enter the package name:",
      initialValue: defaultPkgName,
      validate: validateProjectName,
    }),
  );
}

export async function createProject(cwd: Path, options: CreateOptions): Promise<boolean> {
  const nonInteractive = Boolean(options.yes) || options.input === false || !process.stdin.isTTY;

  let choices: CreateChoices | undefined;
  let projectName: string;
  try {
    choices = await collectCreateChoices(cwd, options, nonInteractive);
    if (!choices) return false;
    projectName = await resolveProjectName(resolve(choices.directory), options, nonInteractive);
  } catch (error) {
    if (error instanceof PromptCancelledError) {
      p.cancel("Operation cancelled.");
      return false;
    }
    throw error;
  }

  const projectPath = resolve(choices.directory);
  const opts: Options = {
    name: projectName,
    template: choices.template,
    language: choices.language,
    linter: choices.linter,
    framework: choices.framework,
    packageManager: choices.packageManager,
    disableGit: choices.disableGit,
    install: options.install,
    yes: options.yes,
    nonInteractive,
  };

  const initialCwd = process.cwd();
  const installed = await create(projectPath, opts);
  if (installed === undefined) {
    return false;
  }

  if (!env.quiet) {
    p.log.success("Project created");
    printGettingStarted(initialCwd, projectPath, opts.packageManager, installed);
  }
  return true;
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

function initializeProjectGit(cwd: string, disableGit: boolean): void {
  if (disableGit) {
    if (!env.quiet) p.log.info("Skipping git initialization");
    return;
  }

  if (tryGitInit(cwd)) {
    if (!env.quiet) p.log.success("Initialized a git repository");
  } else {
    p.log.error("Failed to initialize git repository");
  }
}

async function create(cwd: string, options: Options): Promise<boolean | undefined> {
  const s = env.quiet ? null : p.spinner();
  let spinnerActive = false;
  try {
    s?.start(`Scaffolding ${options.template} files...`);
    spinnerActive = Boolean(s);
    mkdirp(cwd);
    setupTemplateFiles(options, cwd);
    const pkgJSON = createPackageJSON(options);
    writePackageJSON(pkgJSON, cwd);
    s?.stop("Scaffolded project files");
    spinnerActive = false;

    const typeErrors = await updateTypes(false, cwd);
    if (typeErrors.length > 0) {
      p.log.error(`Failed to update Spicetify types:\n${typeErrors.join("\n")}`);
      p.log.warn("Run `sc update-types` inside the project to retry.");
    }

    const installed = await promptPackageInstallation(cwd, options, pkgJSON);
    if (installed === undefined) {
      return undefined;
    }

    initializeProjectGit(cwd, options.disableGit);
    return installed;
  } catch (e) {
    if (spinnerActive) {
      s?.stop("Failed to scaffold project files");
    }
    const message = e instanceof Error ? e.message : String(e);
    p.log.error(`Failed to scaffold ${options.template}: ${message}\n`);
    throw e;
  }
}

function formatDeps(deps: Record<string, string>): string {
  return Object.entries(deps)
    .map(([name, version]) => `${pc.bold(name)}@${pc.blue(version)}`)
    .join("\n");
}

function logInstalledDeps(pkg: PackageJSON): void {
  if (env.quiet) return;
  if (pkg.dependencies && Object.keys(pkg.dependencies).length > 0) {
    p.note(formatDeps(pkg.dependencies), "Dependencies");
  }
  if (pkg.devDependencies && Object.keys(pkg.devDependencies).length > 0) {
    p.note(formatDeps(pkg.devDependencies), "Dev Dependencies");
  }
  p.log.info("Dependencies installed successfully.");
}

async function runPackageInstall(
  cwd: string,
  options: Options,
  pkg: PackageJSON,
): Promise<boolean> {
  const prevCwd = process.cwd();
  try {
    if (!env.quiet) p.log.info(`Installing dependencies with ${options.packageManager}...`);
    const isOnline = await getOnline();
    chdir(cwd);
    try {
      await installPackages(options.packageManager, isOnline);
    } finally {
      chdir(prevCwd);
    }
    logInstalledDeps(pkg);
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    p.log.error(`Failed to install dependencies: ${message}`);
    return false;
  }
}

async function promptPackageInstallation(
  cwd: string,
  options: Options,
  pkg: PackageJSON,
): Promise<boolean | undefined> {
  if (!options.install) return false;

  const nonInteractive = Boolean(options.yes || options.nonInteractive);
  const shouldInstall = nonInteractive
    ? true
    : await p.confirm({
        message: `Install dependencies using ${options.packageManager}?`,
        initialValue: true,
      });

  if (p.isCancel(shouldInstall)) {
    p.cancel("Operation cancelled.");
    return undefined;
  }

  if (!shouldInstall) {
    if (!env.quiet) {
      p.log.info(`Skipping install. You can run '${options.packageManager} install' later.`);
    }
    return false;
  }

  return await runPackageInstall(cwd, options, pkg);
}
