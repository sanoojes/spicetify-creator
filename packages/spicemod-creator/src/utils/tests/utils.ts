import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const envState = vi.hoisted(() => ({
  npm_config_user_agent: undefined as string | undefined,
}));

const execFileMock = vi.hoisted(() => vi.fn());
const lookupMock = vi.hoisted(() => vi.fn());

vi.mock("@/env", () => ({
  env: envState,
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    execFile: execFileMock,
  };
});

vi.mock("node:dns/promises", () => ({
  lookup: lookupMock,
}));

import { getOnline } from "@/utils/is-online";
import { getPackageManager } from "@/utils/package-manager";
import { assertSpiceSuccess } from "@/utils/spicetify/backupState";

const PROXY_ENV_KEYS = [
  "https_proxy",
  "HTTPS_PROXY",
  "http_proxy",
  "HTTP_PROXY",
  "all_proxy",
  "ALL_PROXY",
] as const;

let savedProxyEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  savedProxyEnv = {};
  for (const key of PROXY_ENV_KEYS) {
    savedProxyEnv[key] = process.env[key];
    delete process.env[key];
  }
  envState.npm_config_user_agent = undefined;
  execFileMock.mockReset();
  lookupMock.mockReset();
});

afterEach(() => {
  for (const key of PROXY_ENV_KEYS) {
    if (savedProxyEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedProxyEnv[key];
  }
  vi.restoreAllMocks();
});

describe("utils/is-online", () => {
  it.each(["", "null\n", "undefined\n"])(
    "treats npm https-proxy value %j as offline",
    async (value) => {
      lookupMock.mockRejectedValue(new Error("ENOTFOUND"));
      execFileMock.mockImplementationOnce(
        (_cmd: string, _args: string[], cb: (err: null, res: { stdout: string }) => void) => {
          cb(null, { stdout: value });
        },
      );
      expect(await getOnline()).toBe(false);
    },
  );

  it("falls back to http_proxy and all_proxy when resolving proxy hostname", async () => {
    process.env.http_proxy = "http://http-proxy.local:8080";
    lookupMock
      .mockRejectedValueOnce(new Error("ENOTFOUND"))
      .mockResolvedValueOnce({ address: "127.0.0.1", family: 4 });
    expect(await getOnline()).toBe(true);
    expect(lookupMock).toHaveBeenLastCalledWith("http-proxy.local");

    delete process.env.http_proxy;
    process.env.all_proxy = "socks5://all-proxy.local:1080";
    lookupMock
      .mockRejectedValueOnce(new Error("ENOTFOUND"))
      .mockResolvedValueOnce({ address: "127.0.0.1", family: 4 });
    expect(await getOnline()).toBe(true);
    expect(lookupMock).toHaveBeenLastCalledWith("all-proxy.local");
  });
});

describe("utils/package-manager", () => {
  it("detects bun, pnpm, yarn, and npm from user agent", () => {
    const cases = [
      ["bun/1.2.0 npm/? node/v22.0.0", "bun"],
      ["pnpm/9.0.0 npm/? node/v22.0.0", "pnpm"],
      ["yarn/4.0.0 npm/? node/v22.0.0", "yarn"],
      ["npm/10.0.0 node/v22.0.0", process.versions.bun ? "bun" : "npm"],
    ] as const;

    for (const [ua, expected] of cases) {
      envState.npm_config_user_agent = ua;
      expect(getPackageManager()).toBe(expected);
    }
  });
});

describe("utils/spicetify/backupState assertSpiceSuccess", () => {
  it("preserves ENOENT code and mentions SPICETIFY_BIN", () => {
    const enoent = Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
    let caught: NodeJS.ErrnoException | undefined;

    try {
      assertSpiceSuccess(["apply"], {
        status: null,
        stdout: "",
        stderr: "",
        error: enoent,
      } as never);
    } catch (err) {
      caught = err as NodeJS.ErrnoException;
    }

    expect(caught?.code).toBe("ENOENT");
    expect(caught?.message).toContain("spicetify apply");
    expect(caught?.message).toContain("SPICETIFY_BIN");
  });

  it("includes command and stderr on non-zero exit", () => {
    expect(() =>
      assertSpiceSuccess(["config", "current_theme", "foo"], {
        status: 1,
        stdout: "",
        stderr: "invalid theme",
      } as never),
    ).toThrow(/spicetify config current_theme foo.*invalid theme/);
  });
});
