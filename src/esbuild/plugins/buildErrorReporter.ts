import type { Plugin, BuildResult, Message } from "esbuild";
import { formatMessages } from "esbuild";
import type { HMRMessage } from "@/dev/server/types";
import { logger } from "@/utils/logger";
import { pc } from "@/utils/common";

export type BuildErrorReporterOptions = {
  server?: { broadcast: (data: HMRMessage) => void };
};

function formatErrorForFrontend(errors: Message[]): Message[] {
  return errors.map((err) => {
    const formatted: Message = {
      id: err.id,
      text: err.text,
      location: err.location
        ? {
            ...err.location,
            lineText: err.location.lineText,
          }
        : null,
      notes: err.notes,
      pluginName: err.pluginName,
      detail: err.detail,
    };
    return formatted;
  });
}

async function formatErrorForConsole(errors: Message[]): Promise<string> {
  const formatted = await formatMessages(errors, {
    kind: "error",
    color: true,
  });
  return formatted.join("\n");
}

export function buildErrorReporter({ server }: BuildErrorReporterOptions): Plugin {
  return {
    name: "spice_internal__build-error-reporter",

    setup(build) {
      build.onEnd(async (result: BuildResult) => {
        const errors = result.errors;
        const warnings = result.warnings;

        if (errors.length === 0) {
          server?.broadcast({
            type: "build-success",
            errors: [],
            warnings: warnings,
          });
          return;
        }

        const formattedErrors = formatErrorForFrontend(errors);

        logger.debug(pc.cyan("[buildErrorReporter] Broadcasting error to WebSocket clients"));

        server?.broadcast({
          type: "build-error",
          errors: formattedErrors,
          warnings: warnings,
        });
      });
    },
  };
}

export async function getFormattedErrors(errors: Message[]): Promise<string> {
  return formatErrorForConsole(errors);
}
