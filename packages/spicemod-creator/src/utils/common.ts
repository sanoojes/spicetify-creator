import path from "node:path";

import pc from "picocolors";
export { pc };

export const normalizePosix = (dir: string) => path.posix.normalize(dir.replace(/\\/g, "/"));

export function urlSlugify(text: string) {
  return text
    .toString()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[^\w-]+/g, "")
    .replace(/--+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function varSlugify(text: string) {
  return text
    .toString()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "_")
    .replace(/[^\w]/g, "")
    .replace(/__+/g, "_")
    .replace(/^[0-9]/, (val) => `_${val}`);
}
