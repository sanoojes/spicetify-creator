import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

import type { LogLevel } from "./types/options";

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

export function isAsyncFunction(value: unknown): boolean {
  return typeof value === "function" && value.constructor?.name === "AsyncFunction";
}

export function isAbsoluteURL(url: string): boolean {
  try {
    const parsed = new URL(url);
    return Boolean(parsed.protocol);
  } catch {
    return false;
  }
}

export function flattenId(id: string): string {
  return id.replace(/[/:\\.\s]+/g, "_");
}

export function getDepsCacheDir(root: string, cacheDir?: string): string {
  const base = cacheDir ? path.resolve(root, cacheDir) : path.resolve(root, "node_modules/.vite");
  return path.join(base, "deps");
}

export interface DebouncedFn<T extends (...args: never[]) => void> {
  (...args: Parameters<T>): void;
  flush: () => void;
  cancel: () => void;
}

export function debounce<T extends (...args: never[]) => void>(fn: T, ms: number): DebouncedFn<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastArgs: Parameters<T> | undefined;

  const invoke = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (lastArgs !== undefined) {
      const args = lastArgs;
      lastArgs = undefined;
      fn(...args);
    }
  };

  const debounced = (...args: Parameters<T>) => {
    lastArgs = args;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(invoke, ms);
    timer.unref?.();
  };

  debounced.flush = invoke;
  debounced.cancel = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    lastArgs = undefined;
  };

  return debounced;
}

export function outputFileSync(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

export function writeJsonSync(filePath: string, data: unknown): void {
  outputFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`);
}

export async function readJson<T>(filePath: string): Promise<T | undefined> {
  try {
    const raw = await fsp.readFile(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

export async function removePath(target: string): Promise<void> {
  await fsp.rm(target, { recursive: true, force: true });
}

export interface Logger {
  error: (msg: string) => void;
  warn: (msg: string) => void;
  debug: (msg: string) => void;
}

const LOG_PRIORITY: Record<LogLevel, number> = {
  silent: 0,
  error: 1,
  warn: 2,
  debug: 3,
};

export function createLogger(prefix: string, getLevel: () => LogLevel): Logger {
  const canLog = (level: Exclude<LogLevel, "silent">): boolean =>
    LOG_PRIORITY[getLevel()] >= LOG_PRIORITY[level];

  return {
    error(msg) {
      if (canLog("error")) console.error(`[${prefix}] ${msg}`);
    },
    warn(msg) {
      if (canLog("warn")) console.warn(`[${prefix}] ${msg}`);
    },
    debug(msg) {
      if (canLog("debug")) console.debug(`[${prefix}] ${msg}`);
    },
  };
}
