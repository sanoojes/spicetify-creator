import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { log, spinner } from "@clack/prompts";

import { logger } from "@/utils/logger";

type Download = {
  from: string | string[];
  to: string;
  action?: (content: string) => string | Promise<string>;
};

const downloads: Record<string, Download> = {
  spicetify: {
    from: [
      "https://raw.githubusercontent.com/spicetify/cli/refs/heads/main/globals.d.ts",
      "https://cdn.jsdelivr.net/gh/spicetify/cli@refs/heads/main/globals.d.ts",
    ],
    to: "./src/types/spicetify.d.ts",
    action: (content) =>
      content
        .replace("const React: any;", 'const React: typeof import("react");')
        .replace("const ReactDOM: any;", 'const ReactDOM: typeof import("react-dom/client");')
        .replace("const ReactJSX: any;", 'const ReactJSX: typeof import("react/jsx-runtime");')
        .replace(
          "const ReactDOMServer: any;",
          'const ReactDOMServer: typeof import("react-dom/server");',
        ),
  },
};

export async function updateTypes(
  isUpdating = true,
  cwd: string = process.cwd(),
): Promise<string[]> {
  const s = spinner();

  s.start(`${isUpdating ? "Updating" : "Creating"} Types...`);

  const results = await Promise.all(
    Object.entries(downloads).map(([name, download]) =>
      downloadFile(name, download, isUpdating, cwd),
    ),
  );
  const errors = results.filter((error): error is string => error !== null);

  if (errors.length > 0) {
    s.error(isUpdating ? "Failed to update types" : "Failed to create types");
    if (isUpdating) {
      for (const error of errors) {
        log.error(error);
      }
      process.exitCode = 1;
    }
    return errors;
  }

  s.stop(`${isUpdating ? "Updated" : "Created"} Types!`);
  return [];
}

async function downloadFile(
  name: string,
  { from, to, action }: Download,
  isUpdating: boolean,
  cwd: string,
): Promise<string | null> {
  const urls = Array.isArray(from) ? from : [from];
  const failures: string[] = [];

  for (const url of urls) {
    try {
      // eslint-disable-next-line no-await-in-loop -- fallback URLs must be tried sequentially
      const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) {
        throw new Error(`HTTP Error: ${res.status} ${res.statusText}`);
      }

      // eslint-disable-next-line no-await-in-loop
      let text = await res.text();

      if (action) {
        // eslint-disable-next-line no-await-in-loop
        text = await action(text);
      }

      const fullPath = join(cwd, to);
      // eslint-disable-next-line no-await-in-loop
      await mkdir(dirname(fullPath), { recursive: true });
      // eslint-disable-next-line no-await-in-loop
      await writeFile(fullPath, text, "utf8");

      const actionLog = isUpdating ? "updated" : "created";
      logger.log(`${name}.d.ts ${actionLog} (${url} -> ${fullPath})`);
      return null;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      failures.push(`${url}: ${message}`);
    }
  }

  return `${name}.d.ts: ${failures.join("; ")}`;
}
