import type { External, ExternalFn, Externals, ExternalsItem } from "../types/deps";
import { isAsyncFunction, isPlainObject } from "../utils";
import { ExternalError } from "./ExternalError";

function compileItem(item: ExternalsItem): ExternalFn {
  if (typeof item === "function") {
    if (isAsyncFunction(item)) {
      throw new ExternalError("Async external predicate functions are not supported.");
    }
    return item;
  }

  if (typeof item === "string") {
    return (id) => (id === item ? item : undefined);
  }

  if (item instanceof RegExp) {
    return (id) => {
      item.lastIndex = 0;
      return item.test(id) ? id : undefined;
    };
  }

  if (isPlainObject(item)) {
    const map = new Map<string, External>(Object.entries(item));
    return (id) => map.get(id);
  }

  throw new ExternalError(`Invalid external item: expected string, RegExp, function, or record.`);
}

export function compileExternals(externals: Externals | undefined): ExternalFn[] {
  if (externals == null) return [];
  const list = Array.isArray(externals) ? externals : [externals];
  return list.map(compileItem);
}

export function isValidEsUrl(url: string): boolean {
  if (url.startsWith("/") || url.startsWith("./") || url.startsWith("../")) return true;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function isValidExternal(value: unknown): value is External {
  if (typeof value === "string") return value.length > 0;
  if (isPlainObject(value) && value.format === "es" && typeof value.url === "string") {
    return isValidEsUrl(value.url);
  }
  return false;
}
