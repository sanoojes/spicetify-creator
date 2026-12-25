import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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
  it("returns errors and calls spinner error when download fails", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sc-types-fail-"));
    tempDirs.push(dir);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(null, { status: 503, statusText: "Service Unavailable" }),
    );

    const errors = await updateTypes(false, dir);

    expect(errors).toEqual(["spicetify.d.ts: HTTP Error: 503 Service Unavailable"]);
    expect(spinnerMock.error).toHaveBeenCalledWith("Failed to create types");
    expect(spinnerMock.stop).not.toHaveBeenCalled();
  });

  it("writes transformed types on success", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sc-types-ok-"));
    tempDirs.push(dir);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("const React: any;\nconst ReactDOM: any;", { status: 200 }),
    );

    const errors = await updateTypes(false, dir);

    expect(errors).toEqual([]);
    expect(spinnerMock.stop).toHaveBeenCalledWith("Created Types!");
    expect(readFileSync(join(dir, "src/types/spicetify.d.ts"), "utf8")).toContain(
      'const React: typeof import("react");',
    );
  });
});
