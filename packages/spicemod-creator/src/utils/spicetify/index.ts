import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { parse } from "ini";
import * as v from "valibot";

import { env } from "@/env";
import { type SpicetifyConfig, SpicetifyConfigSchema } from "@/utils/spicetify/schema";

const validatedBins = new Set<string>();
const cachedDataPaths = new Map<string, string>();
const cachedConfigPaths = new Map<string, string>();

export function runSpice(args: string[]) {
  if (env.skipSpicetify) {
    throw new Error("Spicetify operations are disabled in CI");
  }
  validateSpicetify(env.spicetifyBin);
  return spawnSync(env.spicetifyBin, args, { encoding: "utf-8" });
}

export const getCustomAppsDir = () => join(getSpiceDataPath(), "CustomApps");
export const getExtensionDir = () => join(getSpiceDataPath(), "Extensions");
export const getThemesDir = () => join(getSpiceDataPath(), "Themes");

function getSpiceConfigPath(): string {
  if (env.skipSpicetify) {
    throw new Error("Spicetify operations are disabled in CI");
  }
  const bin = env.spicetifyBin;
  const cached = cachedConfigPaths.get(bin);
  if (cached) return cached;

  const { stdout, stderr, status, error } = runSpice(["path", "-c"]);
  if (error || status !== 0) {
    throw new Error(
      `Failed to locate Spicetify config: ${stderr || error?.message || `exit code ${status}`}`,
    );
  }
  const configPath = stdout.trim();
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

  const { stdout, stderr, status, error } = runSpice(["path", "userdata"]);
  if (error || status !== 0) {
    throw new Error(
      `Failed to locate Spicetify userdata: ${stderr || error?.message || `exit code ${status}`}`,
    );
  }
  const dataPath = stdout.trim();
  cachedDataPaths.set(bin, dataPath);
  return dataPath;
}

function validateSpicetify(bin: string) {
  if (env.skipSpicetify || validatedBins.has(bin)) {
    return;
  }
  const result = spawnSync(bin, ["--version"], { encoding: "utf-8" });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error(`Invalid spicetify binary "${bin}": ${result.stderr || "unknown error"}`);
  }
  validatedBins.add(bin);
}
