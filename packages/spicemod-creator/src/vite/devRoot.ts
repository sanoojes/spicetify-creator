import { readFileSync } from "node:fs";

import { getEnName } from "@/config";
import type { ResolvedSpicetifyConfig } from "@/config/schema";
import { DOCS_LINK, GITHUB_LINK, SPICETIFY_DEV_LINK } from "@/constants";
import { devRootFilePath } from "@/metadata";
import { replace } from "@/utils/replace";

let cachedDevRootTemplate: string | undefined;

function getDevRootTemplate(): string {
  if (!cachedDevRootTemplate) {
    cachedDevRootTemplate = readFileSync(devRootFilePath, "utf8");
  }
  return cachedDevRootTemplate;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderDevRoot(config?: ResolvedSpicetifyConfig): string {
  const projectLabel = config ? `${config.type} · ${getEnName(config.name)}` : "Running";

  return replace(getDevRootTemplate(), {
    __SC_PROJECT_BADGE__: escapeHtml(projectLabel),
    __SC_DEV_DOCS_LINK__: new URL("guides/dev-and-hmr/", DOCS_LINK).href,
    __SC_DOCS_LINK__: DOCS_LINK,
    __SC_SPICETIFY_DEV_LINK__: SPICETIFY_DEV_LINK,
    __SC_GITHUB_LINK__: GITHUB_LINK,
  });
}
