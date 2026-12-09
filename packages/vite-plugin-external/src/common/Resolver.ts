import fs from "node:fs";
import path from "node:path";

import type { ExternalES, ExternalIIFE, ExternalMetadata } from "../types/_resolverInfo";
import type { External, ExternalEsConfig, ExternalEsExports, ExternalFn } from "../types/deps";
import type { Interceptor } from "../types/options";
import {
  debounce,
  flattenId,
  outputFileSync,
  readJson,
  writeJsonSync,
  type DebouncedFn,
  type Logger,
} from "../utils";
import { METADATA_FILENAME, METADATA_FLUSH_DEBOUNCE_MS } from "./constants";
import { ExternalError } from "./ExternalError";
import { isValidEsUrl, isValidExternal } from "./ExternalHook";

export class Resolver {
  readonly stashMap = new Map<string, ExternalIIFE | ExternalES>();
  private readonly hooks: ExternalFn[] = [];
  private readonly writtenContent = new Map<string, string>();
  private dirty = false;
  private cacheDir: string;
  private cwd: string;
  private readonly logger?: Logger;
  private readonly debouncedFlush: DebouncedFn<() => void>;

  constructor(cacheDir: string, cwd = process.cwd(), logger?: Logger) {
    this.cacheDir = cacheDir;
    this.cwd = cwd;
    this.logger = logger;
    this.debouncedFlush = debounce(() => {
      this.writeMetadataSync();
    }, METADATA_FLUSH_DEBOUNCE_MS);
  }

  configure(cacheDir: string, cwd: string): void {
    this.cacheDir = cacheDir;
    this.cwd = cwd;
  }

  useHook(hook: ExternalFn): void {
    this.hooks.push(hook);
  }

  resetHooks(): void {
    this.hooks.length = 0;
  }

  getMetadataPath(): string {
    return path.join(this.cacheDir, METADATA_FILENAME);
  }

  async loadMetadata(): Promise<ExternalMetadata | undefined> {
    return readJson<ExternalMetadata>(this.getMetadataPath());
  }

  scheduleFlushMetadata(): void {
    this.dirty = true;
    this.debouncedFlush();
  }

  flushMetadata(): void {
    if (!this.dirty) return;
    this.debouncedFlush.flush();
  }

  private writeMetadataSync(): void {
    if (!this.dirty || this.stashMap.size === 0) return;
    const metadata: ExternalMetadata = {
      externalized: Object.fromEntries(this.stashMap),
    };
    writeJsonSync(this.getMetadataPath(), metadata);
    this.dirty = false;
    this.logger?.debug(`Flushed metadata to ${this.getMetadataPath()}`);
  }

  private writeShimIfChanged(stashPath: string, content: string): void {
    const prev = this.writtenContent.get(stashPath);
    if (prev === content && fs.existsSync(stashPath)) return;
    outputFileSync(stashPath, content);
    this.writtenContent.set(stashPath, content);
  }

  private formatEsImportUrl(rawUrl: string, stashPath: string): string {
    if (!isValidEsUrl(rawUrl)) {
      throw new ExternalError(`Invalid ES external URL: "${rawUrl}"`);
    }
    if (rawUrl.startsWith("./") || rawUrl.startsWith("../")) {
      const absTarget = path.resolve(this.cwd, rawUrl);
      const rel = path.relative(path.dirname(stashPath), absTarget).replaceAll("\\", "/");
      return rel.startsWith(".") ? rel : `./${rel}`;
    }
    return rawUrl;
  }

  private buildEsShimCode(importUrl: string, exportsMode: ExternalEsExports): string {
    const q = JSON.stringify(importUrl);
    switch (exportsMode) {
      case "none":
        return `import ${q};\n`;
      case "named":
        return `export * from ${q};\n`;
      case "default":
        return `export { default } from ${q};\n`;
      case "auto":
      default:
        return [
          `export * from ${q};`,
          `import * as __ext_ns from ${q};`,
          `export default "default" in __ext_ns ? __ext_ns.default : __ext_ns;`,
          "",
        ].join("\n");
    }
  }

  stash(id: string, external: External): string {
    if (!isValidExternal(external)) {
      throw new ExternalError(`Invalid external target for "${id}": ${String(external)}`);
    }

    const stashPath = path.join(this.cacheDir, `${flattenId(id)}.js`);

    if (typeof external === "string") {
      const content = `module.exports = ${external};\n`;
      this.writeShimIfChanged(stashPath, content);
      this.stashMap.set(id, {
        format: "iife",
        moduleId: id,
        stashPath,
        globalName: external,
      });
    } else {
      const esConfig: ExternalEsConfig = external;
      const exportsMode: ExternalEsExports = esConfig.exports ?? "auto";
      const importUrl = this.formatEsImportUrl(esConfig.url, stashPath);
      const content = this.buildEsShimCode(importUrl, exportsMode);
      this.writeShimIfChanged(stashPath, content);
      this.stashMap.set(id, {
        format: "es",
        moduleId: id,
        stashPath,
        url: esConfig.url,
        exports: exportsMode,
      });
    }

    this.scheduleFlushMetadata();
    return stashPath;
  }

  match(id: string, importer?: string, isResolved = false): External | boolean | undefined {
    for (const hook of this.hooks) {
      const matched = hook(id, importer, isResolved);
      if (matched !== undefined) return matched;
    }
    return undefined;
  }

  resolve(id: string, importer?: string, isResolved = false): string | boolean {
    const matched = this.match(id, importer, isResolved);
    if (matched === undefined || matched === false) return false;
    if (matched === true) return true;
    return this.stash(id, matched);
  }

  async resolveWithInterceptor(
    id: string,
    importer: string | undefined,
    isResolved: boolean,
    interceptor?: Interceptor,
  ): Promise<string | boolean | undefined> {
    const matched = this.match(id, importer, isResolved);
    const externalVal = typeof matched === "boolean" ? undefined : matched;

    if (interceptor) {
      const custom = await interceptor(id, importer, externalVal, {
        resolve: (targetId, ext) => this.stash(targetId, ext),
      });
      if (custom != null) return custom;
    }

    if (matched === undefined || matched === false) return false;
    if (matched === true) return true;
    return this.stash(id, matched);
  }
}
