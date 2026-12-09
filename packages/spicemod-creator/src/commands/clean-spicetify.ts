import { Command } from "commander";

import { CHECK, CROSS, DOCS_LINK } from "@/constants";
import { env } from "@/env";
import { pc, urlSlugify } from "@/utils/common";
import { resolveViteSpicetifyProject } from "@/utils/vite-config";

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

export const cleanSpicetify = new Command("clean-spicetify")
  .description(
    "Remove HMR extensions, themes, and custom apps added by Spicemod Creator from Spicetify",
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
  .action(async (opts) => {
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

    try {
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
        if (!env.quiet) {
          console.log(pc.blue("No HMR artifacts found to clean."));
        }
        return;
      }

      if (!env.quiet) {
        console.log(pc.yellow(`Removing: ${allNames.join(", ")}...`));
      }
      removeCollectedArtifacts(artifacts, configuredExtensions, configuredCustomApps, {
        cleanupHmrExtension,
        cleanupHmrCustomApp,
        cleanupHmrTheme,
      });

      const applyResult = runSpice(["apply"]);
      if (applyResult.error || applyResult.status !== 0) {
        const reason =
          applyResult.stderr || applyResult.error?.message || `exit code ${applyResult.status}`;
        throw new Error(`Failed to apply Spicetify config: ${reason}`);
      }

      if (!env.quiet) {
        console.log(pc.green(`${CHECK} Cleanup successful.`));
      }
    } catch (e) {
      console.error(pc.red(`${CROSS} Cleanup failed: `), e);
      process.exitCode = 1;
    }
  });
