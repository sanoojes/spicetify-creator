import type { Plugin } from "esbuild";
import { CHECK } from "@/constants";
import { formatBuildSummary } from "@/esbuild/format";
import { getFormattedErrors } from "./buildErrorReporter";
import { pc } from "@/utils/common";
import { logger } from "@/utils/logger";
import type { BuildCache } from "@/esbuild";

type LoggerOptions = {
  cache: BuildCache;
};
export const buildLogger = ({ cache }: LoggerOptions): Plugin => ({
  name: "spice_internal__build-logger",
  setup(build) {
    let isFirstBuild = true;
    let buildStartTime: number;

    build.onStart(() => {
      buildStartTime = performance.now();

      if (!isFirstBuild) {
        logger.clear();
        logger.info(pc.dim("Rebuilding..."));
      } else {
        logger.info(pc.dim("Build started..."));
      }
    });

    build.onEnd(async (result) => {
      if (result.errors.length > 0) {
        const formattedErrors = await getFormattedErrors(result.errors);
        logger.error(pc.red("Build failed.\n") + formattedErrors);
        return;
      }

      let moduleCount = 0;
      try {
        if (result.metafile) {
          const outputs = result.metafile.outputs;
          moduleCount = Object.keys(result.metafile.inputs).length;
          const details = formatBuildSummary(cache.files);
          logger.info(details);
        }
      } catch {
        // metafile may be invalid on certain errors
      }

      logger.info(`${CHECK} ${moduleCount} modules transformed.`);
      logger.info(pc.green(`${CHECK} built in ${getTime(buildStartTime)}.`));

      isFirstBuild = false;
    });
  },
});

function getTime(start: number) {
  const ms = performance.now() - start;
  return ms > 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`;
}
