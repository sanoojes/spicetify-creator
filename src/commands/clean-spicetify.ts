import { Command } from "commander";
import { getSpicetifyConfig, runSpice } from "@/utils/spicetify";
import { pc, urlSlugify } from "@/utils/common";
import { CHECK, CROSS } from "@/constants";
import { loadConfig, getEnName } from "@/config";

function getHmrExtensions(port: number): string {
  return port === 54321 ? "sc-live-reload-helper.js" : `sc-live-reload-helper-${port}.js`;
}

function getHmrCustomAppId(name: string, port: number): string {
  const slugified = urlSlugify(getEnName(name));
  return port === 54321 ? slugified : `${slugified}-${port}`;
}

export const cleanSpicetify = new Command("clean-spicetify")
  .description("Remove HMR extensions and custom apps added by Spicetify Creator from Spicetify")
  .option("-a, --all", "Clean all possible HMR artifacts")
  .action(async (opts) => {
    const all = opts.all ?? false;

    try {
      const spiceConfig = await getSpicetifyConfig();
      const extensions = new Set(spiceConfig.AdditionalOptions.extensions);
      const customApps = new Set(
        spiceConfig.AdditionalOptions.custom_apps.split("|").filter(Boolean),
      );

      const toRemove: string[] = [];

      if (all) {
        for (let port = 54321; port <= 54330; port++) {
          const extName = getHmrExtensions(port);
          if (extensions.has(extName)) {
            toRemove.push(extName);
          }
        }
      } else {
        const watcher = await loadConfig(async (config) => {
          const serverPort = config.serverConfig?.port ?? 54321;

          const extName = getHmrExtensions(serverPort);
          if (extensions.has(extName)) {
            toRemove.push(extName);
          }

          if (config.template === "custom-app") {
            const customAppId = getHmrCustomAppId(getEnName(config.name), serverPort);
            if (customApps.has(customAppId)) {
              toRemove.push(customAppId);
            }
          }

          return undefined;
        });
        await watcher.unwatch();
      }

      if (toRemove.length === 0) {
        console.log(pc.blue("No HMR artifacts found to clean."));
        return;
      }

      console.log(pc.yellow(`Removing: ${toRemove.join(", ")}...`));

      for (const item of toRemove) {
        if (extensions.has(item)) {
          runSpice(["config", "extensions", `${item}-`]);
        } else {
          runSpice(["config", "custom_apps", `${item}-`]);
        }
      }
      runSpice(["apply"]);

      console.log(pc.green(`${CHECK} Cleanup successful.`));
      process.exit(0);
    } catch (e) {
      console.error(pc.red(`${CROSS} Cleanup failed: `), e);
      process.exit(1);
    }
  });
