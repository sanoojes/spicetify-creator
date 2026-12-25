import type { ColorIniParseResult } from "@/utils/colorIni";

export function getMissingColorSchemeWarning(
  configuredScheme: string | undefined,
  parseResult: ColorIniParseResult,
  displayFilePath: string,
): string | null {
  if (!configuredScheme || !parseResult.ok) return null;
  const availableSchemes = Object.keys(parseResult.schemes);
  if (availableSchemes.length === 0 || Object.hasOwn(parseResult.schemes, configuredScheme)) {
    return null;
  }
  return `Configured colorScheme "${configuredScheme}" not found in ${displayFilePath} (available: ${availableSchemes.join(", ")}).`;
}
