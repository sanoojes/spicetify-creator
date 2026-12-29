import { describe, expect, it } from "vitest";

import {
  formatColorIniDiagnostic,
  normalizeHexColor,
  parseColorIni,
  renderSchemeCss,
} from "@/utils/colorIni";

function parseFixture(source: string) {
  return parseColorIni(source, "/repo/src/color.ini");
}

describe("utils/colorIni", () => {
  it("normalizes 3, 4, 6, and 8-digit hex colors with or without #", () => {
    expect(normalizeHexColor("#f0a")).toEqual({ hex: "ff00aa", rgb: [255, 0, 170] });
    expect(normalizeHexColor("1234")).toEqual({ hex: "11223344", rgb: [17, 34, 51] });
    expect(normalizeHexColor("1DB954")).toEqual({ hex: "1db954", rgb: [29, 185, 84] });
    expect(normalizeHexColor("#121212CC")).toEqual({ hex: "121212cc", rgb: [18, 18, 18] });
    expect("error" in normalizeHexColor("12345")).toBe(true);
    expect("error" in normalizeHexColor("zzzzzz")).toBe(true);
  });

  it("parses multi-scheme color.ini files, strips comments, skips xrdb, and renders CSS vars", () => {
    const result = parseFixture(`
; Full line comment
# Hash comment

[Dark] ; inline header comment
text = FFF ; inline value comment
main = #121212
card = 282828CC
xrdb_ignored = \${xrdb:color0}

[Light]
text = 000000
main = ffffff
`);

    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]?.message).toMatch(/Skipping xrdb line/);
    expect(result.schemes).toEqual({
      Dark: {
        text: "ffffff",
        main: "121212",
        card: "282828cc",
      },
      Light: {
        text: "000000",
        main: "ffffff",
      },
    });

    const css = renderSchemeCss(result.schemes.Dark!);
    expect(css).toContain("--spice-text: #ffffff;");
    expect(css).toContain("--spice-rgb-text: 255, 255, 255;");
    expect(css).toContain("--spice-card: #282828cc;");
    expect(css).toContain("--spice-rgb-card: 40, 40, 40;");
  });

  it("collects exact line and column errors for malformed INI syntax and invalid colors", () => {
    const result = parseFixture(`
orphan = 123456
[Unclosed
[   ]
[Valid]
= 111111
bad$key = 111111
empty_val =
bad_hex = 12G
no_equals_here
`);

    expect(result.ok).toBe(false);
    expect(result.errors.map((e) => ({ line: e.line, msg: e.message }))).toEqual([
      { line: 2, msg: 'Color key "orphan" appears outside of any [SchemeName] section.' },
      { line: 3, msg: 'Invalid section header "[Unclosed". Expected "[SchemeName]".' },
      { line: 4, msg: 'Invalid section header "[   ]". Expected "[SchemeName]".' },
      { line: 6, msg: 'Missing color key before "=".' },
      {
        line: 7,
        msg: 'Invalid color key "bad$key". Keys may only contain letters, digits, "-" and "_".',
      },
      { line: 8, msg: 'Missing hex color value for "empty_val".' },
      {
        line: 9,
        msg: 'Key "bad_hex": Invalid hex color "12G". Expected 3, 4, 6, or 8 hex digits (optionally prefixed with #).',
      },
      {
        line: 10,
        msg: 'Unexpected line "no_equals_here". Expected "key = value" or a "[SchemeName]" header.',
      },
    ]);
    expect(formatColorIniDiagnostic(result.errors[0]!, "/repo")).toBe(
      'src/color.ini:2:1 - Color key "orphan" appears outside of any [SchemeName] section.',
    );
  });

  it("handles prototype-named sections safely and reports empty-section warning on header line", () => {
    const result = parseFixture("\n[constructor]\ntext = FFFFFF\n\n[__proto__]\n");

    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.schemes["constructor" as string]?.text).toBe("ffffff");
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatchObject({
      line: 5,
      message: 'Color scheme "[__proto__]" defines no color keys.',
    });
  });

  it("rejects very long whitespace-heavy section headers in linear time", () => {
    const start = performance.now();
    const result = parseFixture(`[${" ".repeat(50_000)}text = FFFFFF`);
    const elapsedMs = performance.now() - start;

    expect(result.ok).toBe(false);
    expect(elapsedMs).toBeLessThan(200);
  });
});
