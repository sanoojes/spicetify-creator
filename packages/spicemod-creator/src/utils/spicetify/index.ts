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

export function runSpice(args: string[]) {
  if (env.skipSpicetify) {
    throw new Error("Spicetify operations are disabled in CI");
  }
  validateSpicetify(env.spicetifyBin);
  spiceLogger.info(pc.dim(`→ ${env.spicetifyBin} ${args.join(" ")}`));
  return spawnSync(env.spicetifyBin, args, { encoding: "utf-8" });
}

export const getCustomAppsDir = () => join(getSpiceDataPath(), "CustomApps");
export const getExtensionDir = () => join(getSpiceDataPath(), "Extensions");
export const getThemesDir = () => join(getSpiceDataPath(), "Themes");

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

function getSpiceConfigPath(): string {
  if (env.skipSpicetify) {
    throw new Error("Spicetify operations are disabled in CI");
  }
  const bin = env.spicetifyBin;
  const cached = cachedConfigPaths.get(bin);
  if (cached) return cached;

  const args = ["path", "-c"];
  const result = runSpice(args);
  if (result.error || result.status !== 0) {
    throw formatSpiceCommandError(bin, args, result);
  }
  const configPath = result.stdout.trim();
  cachedConfigPaths.set(bin, configPath);
  return configPath;
}

export async function getSpicetifyConfig(): Promise<SpicetifyConfig> {
  const configPath = getSpiceConfigPath();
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

function getSpiceDataPath(): string {
  if (env.skipSpicetify) {
    throw new Error("Spicetify operations are disabled in CI");
  }
  const bin = env.spicetifyBin;
  const cached = cachedDataPaths.get(bin);
  if (cached) return cached;

  const args = ["path", "userdata"];
  const result = runSpice(args);
  if (result.error || result.status !== 0) {
    throw formatSpiceCommandError(bin, args, result);
  }
  const dataPath = result.stdout.trim();
  cachedDataPaths.set(bin, dataPath);
  return dataPath;
}

function validateSpicetify(bin: string) {
  if (env.skipSpicetify || validatedBins.has(bin)) {
    return;
  }
  const args = ["--version"];
  spiceLogger.info(pc.dim(`→ ${bin} ${args.join(" ")}`));
  const result = spawnSync(bin, args, { encoding: "utf-8" });

  if (result.error || result.status !== 0) {
    throw formatSpiceCommandError(bin, args, result);
  }
  validatedBins.add(bin);
}
