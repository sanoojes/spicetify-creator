import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { log, spinner } from "@clack/prompts";

import { env } from "@/env";
import { logger } from "@/utils/logger";

const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

type Download = {
  from: string | string[];
  to: string;
  action?: (content: string) => string | Promise<string>;
};

const SPICETIFY_REPLACEMENTS: ReadonlyArray<readonly [string, string]> = [
  ["const React: any;", 'const React: typeof import("react");'],
  ["const ReactDOM: any;", 'const ReactDOM: typeof import("react-dom/client");'],
  ["const ReactJSX: any;", 'const ReactJSX: typeof import("react/jsx-runtime");'],
  ["const ReactDOMServer: any;", 'const ReactDOMServer: typeof import("react-dom/server");'],
];

function patchSpicetifyTypes(content: string): string {
  let result = content;
  let matched = 0;
  const unmatched: string[] = [];

  for (const [pattern, replacement] of SPICETIFY_REPLACEMENTS) {
    if (result.includes(pattern)) {
      result = result.replace(pattern, replacement);
      matched += 1;
    } else {
      unmatched.push(pattern);
    }
  }

  if (matched === 0) {
    throw new Error(
      "Expected Spicetify React declarations were not found; upstream globals.d.ts format may have changed.",
    );
  }

  if (unmatched.length > 0) {
    const warning = `spicetify.d.ts: could not apply replacement(s): ${unmatched.join(", ")}`;
    logger.warn(warning);
    log.warn(warning);
  }

  return result;
}

const downloads: Record<string, Download> = {
  spicetify: {
    from: [
      "https://raw.githubusercontent.com/spicetify/cli/refs/heads/main/globals.d.ts",
      "https://cdn.jsdelivr.net/gh/spicetify/cli@refs/heads/main/globals.d.ts",
    ],
    to: "./src/types/spicetify.d.ts",
    action: patchSpicetifyTypes,
  },
};

async function readResponseTextWithLimit(res: Response, maxBytes: number): Promise<string> {
  const contentLength = res.headers.get("content-length");
  if (contentLength !== null) {
    const parsedLength = Number(contentLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      throw new Error(`Response too large (${parsedLength} bytes; max ${maxBytes} bytes).`);
    }
  }

  if (!res.body) {
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength > maxBytes) {
      throw new Error(`Response too large (${bytes.byteLength} bytes; max ${maxBytes} bytes).`);
    }
    return new TextDecoder("utf-8").decode(bytes);
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  while (true) {
    // eslint-disable-next-line no-await-in-loop -- stream chunks must be consumed sequentially
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      // eslint-disable-next-line no-await-in-loop -- cancel before aborting stream read
      await reader.cancel().catch(() => {});
      throw new Error(`Response exceeded ${maxBytes} byte limit.`);
    }
    chunks.push(value);
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8").decode(combined);
}

export async function updateTypes(
  isUpdating = true,
  cwd: string = process.cwd(),
): Promise<string[]> {
  const s = env.quiet ? null : spinner();

  s?.start(`${isUpdating ? "Updating" : "Creating"} Types...`);

  const results = await Promise.all(
    Object.entries(downloads).map(([name, download]) =>
      downloadFile(name, download, isUpdating, cwd),
    ),
  );
  const errors = results.filter((error): error is string => error !== null);

  if (errors.length > 0) {
    s?.error(isUpdating ? "Failed to update types" : "Failed to create types");
    if (isUpdating) {
      for (const error of errors) {
        log.error(error);
      }
      process.exitCode = 1;
    }
    return errors;
  }

  s?.stop(`${isUpdating ? "Updated" : "Created"} Types!`);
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
      let text = await readResponseTextWithLimit(res, MAX_RESPONSE_BYTES);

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
