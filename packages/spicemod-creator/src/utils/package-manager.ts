import { spawn } from "node:child_process";
import { basename } from "node:path";
import { createInterface } from "node:readline";

import { log } from "@clack/prompts";
import pc from "picocolors";

import { packageManagers, type PackageManagerType } from "@/choices";
import { env } from "@/env";

export { packageManagers };
export type { PackageManagerType };

export function getPackageManager(): PackageManagerType {
  const userAgent = env.npm_config_user_agent ?? "";
  const detected = (["bun", "pnpm", "yarn"] as const).find((pm) => userAgent.startsWith(pm));
  if (detected) return detected;

  if (process.versions.bun || basename(process.argv[0] ?? "") === "bun") {
    return "bun";
  }

  return "npm";
}
export async function installPackages(
  packageManager: PackageManagerType,
  isOnline: boolean,
): Promise<void> {
  const args: string[] = ["install"];
  if (!isOnline) {
    log.warn(pc.yellow("You appear to be offline.\nFalling back to the local cache."));
    args.push("--offline");
  }
  return new Promise((resolve, reject) => {
    const child = spawn(packageManager, args, {
      stdio: ["inherit", "pipe", "pipe"],
      shell: process.platform === "win32",
      env: {
        ...process.env,
        ADBLOCK: "1",
        NODE_ENV: "development",
        DISABLE_OPENCOLLECTIVE: "1",
      },
    });

    createInterface({ input: child.stdout }).on("line", (line) => {
      log.message(line);
    });

    createInterface({ input: child.stderr }).on("line", (line) => {
      log.error(line);
    });

    child.on("error", reject);

    child.on("close", (code) => {
      log.message();
      if (code !== 0) {
        reject(
          new Error(`Command failed with exit code ${code}: ${packageManager} ${args.join(" ")}`),
        );
        return;
      }
      resolve();
    });
  });
}
