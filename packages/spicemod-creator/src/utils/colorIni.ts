import { relative } from "node:path";

import { normalizePosix } from "@/utils/path";

type ColorIniScheme = Record<string, string>;
type ColorIniSchemes = Record<string, ColorIniScheme>;

type ColorIniDiagnostic = {
  line: number;
  column: number;
  message: string;
  rawLine?: string;
  filePath?: string;
};

export type ColorIniParseResult = {
  ok: boolean;
  schemes: ColorIniSchemes;
  errors: ColorIniDiagnostic[];
  warnings: ColorIniDiagnostic[];
};

const VALID_KEY_RE = /^[a-zA-Z0-9_-]+$/;
const SECTION_HEADER_RE = /^\[([^\]]+)\](?:[ \t]*[;#].*)?$/;
const XRDB_RE = /\bxrdb\b|\$\{xrdb:/i;

export function normalizeHexColor(
  rawValue: string,
): { hex: string; rgb: [number, number, number] } | { error: string } {
  const cleaned = rawValue.trim().replace(/^#/, "");
  if (!cleaned || !/^[0-9a-fA-F]+$/.test(cleaned)) {
    return {
      error: `Invalid hex color "${rawValue}". Expected 3, 4, 6, or 8 hex digits (optionally prefixed with #).`,
    };
  }

  let normalized = cleaned;
  if (cleaned.length === 3 || cleaned.length === 4) {
    normalized = cleaned
      .split("")
      .map((ch) => ch + ch)
      .join("");
  } else if (cleaned.length !== 6 && cleaned.length !== 8) {
    return {
      error: `Invalid hex color "${rawValue}" (${cleaned.length} digits). Expected 3, 4, 6, or 8 hex digits.`,
    };
  }

  const r = Number.parseInt(normalized.slice(0, 2), 16);
  const g = Number.parseInt(normalized.slice(2, 4), 16);
  const b = Number.parseInt(normalized.slice(4, 6), 16);

  return {
    hex: normalized.toLowerCase(),
    rgb: [r, g, b],
  };
}

type ColorIniParserState = {
  schemes: ColorIniSchemes;
  sectionLines: Map<string, number>;
  errors: ColorIniDiagnostic[];
  warnings: ColorIniDiagnostic[];
  currentSection?: string;
  filePath?: string;
};

function parseColorIniSection(
  trimmed: string,
  line: number,
  rawLine: string,
  state: ColorIniParserState,
): void {
  const match = trimmed.match(SECTION_HEADER_RE);
  if (!match?.[1]) {
    state.errors.push({
      line,
      column: rawLine.indexOf("[") + 1,
      message: `Invalid section header "${trimmed}". Expected "[SchemeName]".`,
      rawLine,
      filePath: state.filePath,
    });
    return;
  }

  const sectionName = match[1].trim();
  if (!sectionName) {
    state.errors.push({
      line,
      column: rawLine.indexOf("[") + 1,
      message: `Invalid section header "${trimmed}". Expected "[SchemeName]".`,
      rawLine,
      filePath: state.filePath,
    });
    return;
  }
  state.currentSection = sectionName;
  if (Object.hasOwn(state.schemes, sectionName)) {
    state.warnings.push({
      line,
      column: rawLine.indexOf("[") + 1,
      message: `Duplicate section "[${sectionName}]" merges with the earlier definition.`,
      rawLine,
      filePath: state.filePath,
    });
    return;
  }

  state.schemes[sectionName] = Object.create(null);
  state.sectionLines.set(sectionName, line);
}

function parseColorIniEntry(
  trimmed: string,
  line: number,
  rawLine: string,
  state: ColorIniParserState,
): void {
  const pushError = (column: number, message: string) => {
    state.errors.push({ line, column, message, rawLine, filePath: state.filePath });
  };

  const eqIdx = rawLine.indexOf("=");
  if (eqIdx === -1) {
    pushError(
      1,
      `Unexpected line "${trimmed}". Expected "key = value" or a "[SchemeName]" header.`,
    );
    return;
  }

  const key = rawLine.slice(0, eqIdx).trim();
  const rawRight = rawLine.slice(eqIdx + 1);
  const rawVal = rawRight.split(";", 1)[0]!.trim();
  const valueCol = eqIdx + 2 + Math.max(0, rawRight.search(/\S/));

  if (!state.currentSection) {
    pushError(1, `Color key "${key || "(empty)"}" appears outside of any [SchemeName] section.`);
    return;
  }
  if (!key) {
    pushError(1, `Missing color key before "=".`);
    return;
  }
  if (!VALID_KEY_RE.test(key)) {
    pushError(
      Math.max(1, rawLine.indexOf(key) + 1),
      `Invalid color key "${key}". Keys may only contain letters, digits, "-" and "_".`,
    );
    return;
  }
  if (!rawVal) {
    pushError(valueCol, `Missing hex color value for "${key}".`);
    return;
  }

  const parsedHex = normalizeHexColor(rawVal);
  if ("error" in parsedHex) {
    pushError(valueCol, `Key "${key}": ${parsedHex.error}`);
    return;
  }

  state.schemes[state.currentSection]![key] = parsedHex.hex;
}

function appendColorIniWarnings(state: ColorIniParserState): void {
  const { schemes, errors, warnings, filePath } = state;
  if (Object.keys(schemes).length === 0 && errors.length === 0) {
    warnings.push({
      line: 1,
      column: 1,
      message: "No [SchemeName] sections found in color.ini.",
      filePath,
    });
    return;
  }

  for (const [name, values] of Object.entries(schemes)) {
    if (Object.keys(values).length === 0) {
      warnings.push({
        line: state.sectionLines.get(name) ?? 1,
        column: 1,
        message: `Color scheme "[${name}]" defines no color keys.`,
        filePath,
      });
    }
  }
}

export function parseColorIni(source: string, filePath?: string): ColorIniParseResult {
  const state: ColorIniParserState = {
    schemes: Object.create(null),
    sectionLines: new Map(),
    errors: [],
    warnings: [],
    filePath,
  };

  const lines = source.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const rawLine = lines[index] ?? "";
    const line = index + 1;
    const trimmed = rawLine.trim();

    if (!trimmed || trimmed.startsWith(";") || trimmed.startsWith("#")) {
      continue;
    }
    if (trimmed.startsWith("[")) {
      parseColorIniSection(trimmed, line, rawLine, state);
      continue;
    }
    if (XRDB_RE.test(trimmed)) {
      state.warnings.push({
        line,
        column: 1,
        message: `Skipping xrdb line "${trimmed}" (xrdb values are not resolved during browser HMR).`,
        rawLine,
        filePath,
      });
      continue;
    }

    parseColorIniEntry(trimmed, line, rawLine, state);
  }

  appendColorIniWarnings(state);

  return {
    ok: state.errors.length === 0,
    schemes: state.schemes,
    errors: state.errors,
    warnings: state.warnings,
  };
}

export function renderSchemeCss(scheme: ColorIniScheme): string {
  const declarations: string[] = [];
  for (const [key, hex] of Object.entries(scheme)) {
    const parsed = normalizeHexColor(hex);
    if ("error" in parsed) continue;
    declarations.push(`  --spice-${key}: #${parsed.hex};`);
    declarations.push(`  --spice-rgb-${key}: ${parsed.rgb.join(", ")};`);
  }
  return declarations.length > 0 ? `:root {\n${declarations.join("\n")}\n}\n` : "";
}

export function formatColorIniDiagnostic(diag: ColorIniDiagnostic, root?: string): string {
  const loc = diag.filePath
    ? `${root ? normalizePosix(relative(root, diag.filePath)) || diag.filePath : diag.filePath}:${diag.line}:${diag.column}`
    : `line ${diag.line}:${diag.column}`;
  return `${loc} - ${diag.message}`;
}
