import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

const spinnerMock = vi.hoisted(() => ({
  start: vi.fn(),
  stop: vi.fn(),
  error: vi.fn(),
  cancel: vi.fn(),
  message: vi.fn(),
  clear: vi.fn(),
  isCancelled: false,
}));

const logMock = vi.hoisted(() => ({
  error: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("@clack/prompts", () => ({
  spinner: () => spinnerMock,
  log: logMock,
}));

import { updateTypes } from "@/utils/update-types";

const makeUnrelatedResponse = () =>
  new Response("declare const unrelated: string;", { status: 200 });

const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  spinnerMock.start.mockReset();
  spinnerMock.stop.mockReset();
  spinnerMock.error.mockReset();
  spinnerMock.cancel.mockReset();
  spinnerMock.message.mockReset();
  spinnerMock.clear.mockReset();
  logMock.error.mockReset();
  logMock.warn.mockReset();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("updateTypes", () => {
  it("returns errors and calls spinner error when all download URLs fail", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sc-types-fail-"));
    tempDirs.push(dir);

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 503, statusText: "Service Unavailable" }))
      .mockResolvedValueOnce(new Response(null, { status: 502, statusText: "Bad Gateway" }));

    const errors = await updateTypes(false, dir);

    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("HTTP Error: 503 Service Unavailable");
    expect(errors[0]).toContain("HTTP Error: 502 Bad Gateway");
    expect(spinnerMock.error).toHaveBeenCalledWith("Failed to create types");
    expect(spinnerMock.stop).not.toHaveBeenCalled();
  });

  it("falls back to jsDelivr when raw GitHub fails and writes transformed types", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sc-types-ok-"));
    tempDirs.push(dir);

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce(
        new Response("const React: any;\nconst ReactDOM: any;", { status: 200 }),
      );

    const errors = await updateTypes(false, dir);

    expect(errors).toEqual([]);
    expect(fetchSpy).toHaveBeenNthCalledWith(
      1,
      "https://raw.githubusercontent.com/spicetify/cli/refs/heads/main/globals.d.ts",
      expect.any(Object),
    );
    expect(fetchSpy).toHaveBeenNthCalledWith(
      2,
      "https://cdn.jsdelivr.net/gh/spicetify/cli@refs/heads/main/globals.d.ts",
      expect.any(Object),
    );
    expect(spinnerMock.stop).toHaveBeenCalledWith("Created Types!");
    expect(readFileSync(join(dir, "src/types/spicetify.d.ts"), "utf8")).toContain(
      'const React: typeof import("react");',
    );
    expect(logMock.warn).toHaveBeenCalledWith(expect.stringContaining("const ReactJSX: any;"));
  });

  it("rejects oversized responses via Content-Length and streamed chunks", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sc-types-size-"));
    tempDirs.push(dir);
    const chunk = new Uint8Array(3 * 1024 * 1024);

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response("tiny", {
          status: 200,
          headers: { "content-length": String(6 * 1024 * 1024) },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(chunk);
              controller.enqueue(chunk);
              controller.close();
            },
          }),
          { status: 200 },
        ),
      );

    const errors = await updateTypes(false, dir);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/too large/i);
    expect(errors[0]).toMatch(/byte limit/i);
    expect(existsSync(join(dir, "src/types/spicetify.d.ts"))).toBe(false);
  });

  it("fails instead of writing unpatched types when no React replacements match", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sc-types-nomatch-"));
    tempDirs.push(dir);
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(makeUnrelatedResponse())
      .mockResolvedValueOnce(makeUnrelatedResponse());

    const errors = await updateTypes(false, dir);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/Expected Spicetify React declarations/);
    expect(existsSync(join(dir, "src/types/spicetify.d.ts"))).toBe(false);
  });
});
