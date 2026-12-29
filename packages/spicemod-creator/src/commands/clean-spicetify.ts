import { Command } from "commander";
import * as v from "valibot";

import { CHECK, CROSS, DOCS_LINK } from "@/constants";
import { env } from "@/env";
import { pc, urlSlugify } from "@/utils/common";
import { HMR_LOADER_MARKER } from "@/utils/path";
import { safeParse } from "@/utils/schema";
import { formatSpicetifyError } from "@/utils/spicetify/backupState";
import { resolveViteSpicetifyProject } from "@/utils/vite-config";

const CleanSpicetifyOptionsSchema = v.object({
  all: v.optional(v.boolean()),
});

type CleanSpicetifyOptions = v.InferOutput<typeof CleanSpicetifyOptionsSchema>;

type CleanupArtifacts = {
  extensions: string[];
  customApps: string[];
  themes: string[];
};

type HmrArtifactFinders = {
  findHmrExtensions: (configuredExtensions: Set<string>, slug?: string) => string[];
  findMarkedHmrCustomApps: (slug?: string) => string[];
  findMarkedHmrThemes: (slug?: string) => string[];
};

function collectAllHmrArtifacts(
  configuredExtensions: Set<string>,
  { findHmrExtensions, findMarkedHmrCustomApps, findMarkedHmrThemes }: HmrArtifactFinders,
): CleanupArtifacts {
  return {
    extensions: findHmrExtensions(configuredExtensions),
    customApps: findMarkedHmrCustomApps(),
    themes: findMarkedHmrThemes(),
  };
}

async function collectCurrentHmrArtifacts(
  configuredExtensions: Set<string>,
  { findHmrExtensions, findMarkedHmrCustomApps, findMarkedHmrThemes }: HmrArtifactFinders,
): Promise<CleanupArtifacts> {
  const { getEnName } = await import("@/config");

  const cwd = process.cwd();
  const project = await resolveViteSpicetifyProject(cwd, "serve");
  const meta = project?.meta;
  if (!meta) {
    throw new Error("Could not find spicetify() plugin in vite.config");
  }

  const slug = urlSlugify(getEnName(meta.name));
  if (meta.type === "custom-app") {
    return {
      extensions: [],
      customApps: findMarkedHmrCustomApps(slug),
      themes: [],
    };
  }

  if (meta.type === "theme") {
    return {
      extensions: findHmrExtensions(configuredExtensions, slug),
      customApps: [],
      themes: findMarkedHmrThemes(slug),
    };
  }

  return {
    extensions: findHmrExtensions(configuredExtensions, slug),
    customApps: [],
    themes: [],
  };
}

function removeCollectedArtifacts(
  artifacts: CleanupArtifacts,
  configuredExtensions: Set<string>,
  configuredCustomApps: Set<string>,
  cleaners: {
    cleanupHmrExtension: (ext: string, opts: { apply?: boolean; removeConfig?: boolean }) => void;
    cleanupHmrCustomApp: (id: string, opts: { apply?: boolean; removeConfig?: boolean }) => void;
    cleanupHmrTheme: (id: string, opts: { apply?: boolean; restoreConfig?: boolean }) => void;
  },
): void {
  for (const extName of artifacts.extensions) {
    cleaners.cleanupHmrExtension(extName, {
      apply: false,
      removeConfig: configuredExtensions.has(extName),
    });
  }
  for (const customAppId of artifacts.customApps) {
    cleaners.cleanupHmrCustomApp(customAppId, {
      apply: false,
      removeConfig: configuredCustomApps.has(customAppId),
    });
  }
  for (const themeId of artifacts.themes) {
    cleaners.cleanupHmrTheme(themeId, {
      apply: false,
      restoreConfig: true,
    });
  }
}

function logMessage(message: string): void {
  if (!env.quiet) console.log(message);
}

export async function runCleanSpicetify(opts: CleanSpicetifyOptions = {}): Promise<void> {
  if (env.skipSpicetify) {
    throw new Error("Spicetify cleanup is disabled because SPICETIFY_SKIP or CI is set.");
  }

  const [
    { getSpicetifyConfig, runSpice },
    {
      cleanupHmrCustomApp,
      cleanupHmrExtension,
      cleanupHmrTheme,
      findHmrExtensions,
      findMarkedHmrCustomApps,
      findMarkedHmrThemes,
    },
  ] = await Promise.all([import("@/utils/spicetify"), import("@/utils/hmr")]);

  const spiceConfig = await getSpicetifyConfig();
  const configuredExtensions = new Set(spiceConfig.AdditionalOptions.extensions);
  const configuredCustomApps = new Set(spiceConfig.AdditionalOptions.custom_apps);

  const finders: HmrArtifactFinders = {
    findHmrExtensions,
    findMarkedHmrCustomApps,
    findMarkedHmrThemes,
  };
  const artifacts = opts.all
    ? collectAllHmrArtifacts(configuredExtensions, finders)
    : await collectCurrentHmrArtifacts(configuredExtensions, finders);

  const allNames = [...artifacts.extensions, ...artifacts.customApps, ...artifacts.themes];
  if (allNames.length === 0) {
    logMessage(pc.blue(`No marked HMR artifacts (${HMR_LOADER_MARKER}) found to clean.`));
    return;
  }

  logMessage(pc.yellow(`Removing: ${allNames.join(", ")}...`));
  removeCollectedArtifacts(artifacts, configuredExtensions, configuredCustomApps, {
    cleanupHmrExtension,
    cleanupHmrCustomApp,
    cleanupHmrTheme,
  });

  const applyResult = runSpice(["apply"]);
  if (applyResult.error || applyResult.status !== 0) {
    const applyErr = applyResult.error as NodeJS.ErrnoException | undefined;
    if (applyErr?.code === "ENOENT") {
      throw applyErr;
    }
    const reason =
      applyResult.stderr?.trim() || applyResult.error?.message || `exit code ${applyResult.status}`;
    throw new Error(`"${env.spicetifyBin} apply" failed: ${reason}`);
  }

  logMessage(pc.green(`${CHECK} Cleanup successful.`));
}

export const cleanSpicetify = new Command("clean-spicetify")
  .description(
    `Remove marked HMR (${HMR_LOADER_MARKER}) extensions, themes, and custom apps added by Spicemod Creator from Spicetify`,
  )
  .option("-a, --all", "Clean all possible HMR artifacts")
  .addHelpText(
    "after",
    `
Examples:
  $ sc clean-spicetify
  $ sc clean-spicetify --all

Docs: ${DOCS_LINK}guides/dev-and-hmr/#manual-cleanup`,
  )
  .action(async (rawOpts) => {
    try {
      const opts = safeParse(CleanSpicetifyOptionsSchema, rawOpts);
      await runCleanSpicetify(opts);
    } catch (e) {
      console.error(pc.red(`${CROSS} Cleanup failed: ${formatSpicetifyError(e)}`));
      process.exitCode = 1;
    }
  });
