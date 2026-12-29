import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { parse } from "ini";
import * as v from "valibot";

import { env } from "@/env";
import { pc } from "@/utils/common";
import { createLogger } from "@/utils/logger";
import { type SpicetifyConfig, SpicetifyConfigSchema } from "@/utils/spicetify/schema";

const spiceLogger = createLogger("spicetify");
const validatedBins = new Set<string>();
const cachedDataPaths = new Map<string, string>();
const cachedConfigPaths = new Map<string, string>();

const WIN_CMD_WRAPPER_RE = /\.(?:cmd|bat)$/i;
const WIN_SHELL_META_RE = /["&|<>^%!\r\n]/;

type SpiceRunOptions = {
  internal?: boolean;
  verbose?: boolean;
};

function getCacheKey(bin: string): string {
  return `${bin}\0${process.env.SPICETIFY_CONFIG ?? ""}`;
}

function isSpiceVerbose(override?: boolean): boolean {
  return override ?? env.verbose;
}

function logSpiceCommand(bin: string, args: string[], options?: SpiceRunOptions): void {
  if (env.quiet) return;
  if (options?.internal && !isSpiceVerbose(options?.verbose)) return;
  spiceLogger.info(pc.dim(`→ ${bin} ${args.join(" ")}`));
}

function logSpiceOutput(result: ReturnType<typeof spawnSync>, verbose: boolean): void {
  if (!verbose || env.quiet) return;
  const stdout = typeof result.stdout === "string" ? result.stdout.trim() : "";
  const stderr = typeof result.stderr === "string" ? result.stderr.trim() : "";
  if (stdout) spiceLogger.info(pc.dim(stdout));
  if (stderr) spiceLogger.info(pc.dim(stderr));
}

function spawnSpice(bin: string, args: string[]) {
  if (process.platform === "win32" && WIN_CMD_WRAPPER_RE.test(bin)) {
    for (const arg of args) {
      if (WIN_SHELL_META_RE.test(arg)) {
        throw new Error(
          `Refusing to invoke Windows batch wrapper "${bin}" with unsafe argument characters.`,
        );
      }
    }
    return spawnSync("cmd.exe", ["/d", "/s", "/c", bin, ...args], { encoding: "utf-8" });
  }
  return spawnSync(bin, args, { encoding: "utf-8" });
}

export function runSpice(args: string[], options?: SpiceRunOptions) {
  if (env.skipSpicetify) {
    throw new Error("Spicetify operations are disabled in CI");
  }
  const verbose = isSpiceVerbose(options?.verbose);
  validateSpicetify(env.spicetifyBin, verbose);
  logSpiceCommand(env.spicetifyBin, args, options);
  const result = spawnSpice(env.spicetifyBin, args);
  logSpiceOutput(result, verbose);
  return result;
}

export const getCustomAppsDir = (verbose?: boolean) =>
  join(getSpiceDataPath(verbose), "CustomApps");
export const getExtensionDir = (verbose?: boolean) => join(getSpiceDataPath(verbose), "Extensions");
export const getThemesDir = (verbose?: boolean) => join(getSpiceDataPath(verbose), "Themes");

function formatSpiceCommandError(
  bin: string,
  args: string[],
  result: ReturnType<typeof spawnSync>,
): Error {
  const errCode = (result.error as NodeJS.ErrnoException | undefined)?.code;
  const cmd = `${bin} ${args.join(" ")}`;
  if (errCode === "ENOENT") {
    const err = new Error(
      `Spicetify CLI not found ("${bin}"). Install Spicetify or set SPICETIFY_BIN to its path.`,
      { cause: result.error },
    );
    (err as NodeJS.ErrnoException).code = "ENOENT";
    return err;
  }

  const stderr = typeof result.stderr === "string" ? result.stderr.trim() : "";
  const stdout = typeof result.stdout === "string" ? result.stdout.trim() : "";
  const detail = stderr || stdout || result.error?.message || `exit code ${result.status}`;
  return new Error(`Spicetify command failed (${cmd}): ${detail}`, {
    cause: result.error,
  });
}

function getSpiceConfigPath(verbose?: boolean): string {
  if (env.skipSpicetify) {
    throw new Error("Spicetify operations are disabled in CI");
  }
  const bin = env.spicetifyBin;
  const cacheKey = getCacheKey(bin);
  const cached = cachedConfigPaths.get(cacheKey);
  if (cached) return cached;

  const args = ["path", "-c"];
  const result = runSpice(args, { internal: true, verbose });
  if (result.error || result.status !== 0) {
    throw formatSpiceCommandError(bin, args, result);
  }
  const configPath = result.stdout.trim();
  cachedConfigPaths.set(cacheKey, configPath);
  return configPath;
}

export async function getSpicetifyConfig(verbose?: boolean): Promise<SpicetifyConfig> {
  const configPath = getSpiceConfigPath(verbose);
  const text = await readFile(configPath, "utf-8");
  const rawConfig = parse(text);
  const result = v.safeParse(SpicetifyConfigSchema, rawConfig);
  if (result.success) {
    return result.output;
  }
  throw new Error("Spicetify Config Validation Failed", {
    cause: v.flatten(result.issues),
  });
}

function getSpiceDataPath(verbose?: boolean): string {
  if (env.skipSpicetify) {
    throw new Error("Spicetify operations are disabled in CI");
  }
  const bin = env.spicetifyBin;
  const cacheKey = getCacheKey(bin);
  const cached = cachedDataPaths.get(cacheKey);
  if (cached) return cached;

  const args = ["path", "userdata"];
  const result = runSpice(args, { internal: true, verbose });
  if (result.error || result.status !== 0) {
    throw formatSpiceCommandError(bin, args, result);
  }
  const dataPath = result.stdout.trim();
  cachedDataPaths.set(cacheKey, dataPath);
  return dataPath;
}

function validateSpicetify(bin: string, verbose = env.verbose) {
  if (env.skipSpicetify || validatedBins.has(bin)) {
    return;
  }
  const args = ["--version"];
  logSpiceCommand(bin, args, { internal: true, verbose });
  const result = spawnSpice(bin, args);
  logSpiceOutput(result, verbose);

  if (result.error || result.status !== 0) {
    throw formatSpiceCommandError(bin, args, result);
  }
  validatedBins.add(bin);
}
