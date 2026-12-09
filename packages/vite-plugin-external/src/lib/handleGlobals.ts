import type { Rolldown } from "vite";

type GlobalsOption = Rolldown.OutputOptions["globals"];

export function createGlobalsFn(
  globalObject: Record<string, string>,
  originalGlobals?: GlobalsOption,
): (id: string) => string {
  return (id: string): string => {
    const mapped = globalObject[id];
    if (mapped !== undefined) return mapped;

    if (typeof originalGlobals === "function") {
      return originalGlobals(id);
    }
    if (originalGlobals && typeof originalGlobals === "object") {
      return originalGlobals[id] as string;
    }
    return undefined as unknown as string;
  };
}
