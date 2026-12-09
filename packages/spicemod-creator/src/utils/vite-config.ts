import { existsSync } from "node:fs";
import { resolve } from "node:path";

import type { ResolvedConfig } from "vite";

import type { ResolvedSpicetifyConfig } from "@/config/schema";

const VITE_CONFIG_EXTENSIONS = ["ts", "mts", "cts", "js", "mjs", "cjs"] as const;

function hasViteConfig(root: string, configFile?: string): boolean {
  if (configFile) return existsSync(resolve(root, configFile));
  return VITE_CONFIG_EXTENSIONS.some((ext) => existsSync(resolve(root, `vite.config.${ext}`)));
}

export async function resolveViteSpicetifyProject(
  root: string,
  command: "build" | "serve",
  options: {
    configFile?: string;
    mode?: string;
    outDir?: string;
    defaultEnv?: string;
  } = {},
): Promise<
  { resolvedVite: ResolvedConfig; meta: ResolvedSpicetifyConfig | undefined } | undefined
> {
  if (!hasViteConfig(root, options.configFile)) {
    return undefined;
  }

  const [{ resolveConfig }, { getResolvedSpicetifyMetadata }] = await Promise.all([
    import("vite"),
    import("@/vite"),
  ]);

  const resolvedVite = await resolveConfig(
    {
      root,
      ...(options.configFile ? { configFile: options.configFile } : {}),
      ...(options.mode ? { mode: options.mode } : {}),
      ...(options.outDir ? { build: { outDir: options.outDir } } : {}),
    },
    command,
    options.defaultEnv,
    options.defaultEnv,
  );

  const meta =
    getResolvedSpicetifyMetadata(resolvedVite.root) ?? getResolvedSpicetifyMetadata(root);
  return { resolvedVite, meta };
}
