import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

import { describe, expect, it, vi } from "vitest";

import { hmrCustomAppFilePath, liveReloadFilePath } from "@/metadata";
import { HMR_LOADER_MARKER, HMR_TOKEN_PLACEHOLDER } from "@/utils/path";
import { replace } from "@/utils/replace";

const TEST_TOKEN = "0123456789abcdef0123456789abcdef";
const CLIENT_URL = "http://localhost:54321/@vite/client";
const HOST_URL = "http://localhost:54321/@spicemod/custom-app.js";

type BrowserHarness = {
  delays: number[];
  warnings: unknown[][];
  errors: unknown[][];
  notifications: Array<{ message: string; isError?: boolean }>;
  importedUrls: string[];
  listeners: Map<string, Set<EventListener>>;
  removedListeners: string[];
  spicetifyClients: Record<string, boolean>;
  context: Record<string, unknown>;
  triggerEvent: (name: string) => void;
};

function createBrowserHarness(options: {
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  importImpl?: (url: string) => Promise<unknown>;
  hasSpicetify?: boolean;
  readyState?: string;
  onTimer?: (cb: () => void, ms: number) => void;
}): BrowserHarness {
  const delays: number[] = [];
  const warnings: unknown[][] = [];
  const errors: unknown[][] = [];
  const notifications: Array<{ message: string; isError?: boolean }> = [];
  const importedUrls: string[] = [];
  const listeners = new Map<string, Set<EventListener>>();
  const removedListeners: string[] = [];
  const spicetifyClients: Record<string, boolean> = {};

  let nextTimerId = 1;
  const activeTimers = new Map<number, ReturnType<typeof setImmediate>>();

  const addEventListener = (name: string, listener: EventListener) => {
    let bucket = listeners.get(name);
    if (!bucket) {
      bucket = new Set();
      listeners.set(name, bucket);
    }
    bucket.add(listener);
  };

  const removeEventListener = (name: string, listener: EventListener) => {
    removedListeners.push(name);
    listeners.get(name)?.delete(listener);
  };

  const triggerEvent = (name: string) => {
    const bucket = [...(listeners.get(name) ?? [])];
    for (const listener of bucket) {
      listeners.get(name)?.delete(listener);
      listener(new Event(name));
    }
  };

  const win: Record<string, unknown> = {
    location: { href: "https://xpui.app.spotify.com/index.html" },
    __SC_VITE_CLIENTS__: spicetifyClients,
    addEventListener,
    removeEventListener,
    Spicetify:
      options.hasSpicetify === false
        ? undefined
        : {
            React: { createElement: () => null },
            ReactJSX: {},
            ReactDOM: {},
            showNotification: (message: string, isError?: boolean) => {
              notifications.push({ message, isError });
            },
          },
  };

  const context: Record<string, unknown> = {
    window: win,
    document: {
      readyState: options.readyState ?? "complete",
      addEventListener,
    },
    console: {
      warn: (...args: unknown[]) => warnings.push(args),
      error: (...args: unknown[]) => errors.push(args),
    },
    URL,
    AbortController,
    DOMException,
    Date,
    fetch:
      options.fetchImpl ?? (async () => ({ ok: true, status: 200, statusText: "OK" }) as Response),
    setTimeout: (cb: () => void, ms: number) => {
      delays.push(ms);
      const id = nextTimerId++;
      if (options.onTimer) {
        setImmediate(() => options.onTimer!(cb, ms));
        return id;
      }
      const handle = setImmediate(() => {
        activeTimers.delete(id);
        cb();
      });
      activeTimers.set(id, handle);
      return id;
    },
    clearTimeout: (id: number) => {
      const handle = activeTimers.get(id);
      if (handle) {
        clearImmediate(handle);
        activeTimers.delete(id);
      }
    },
    __scImport: async (url: string) => {
      importedUrls.push(url);
      if (options.importImpl) return options.importImpl(url);
      return { default: () => null };
    },
  };

  return {
    delays,
    warnings,
    errors,
    notifications,
    importedUrls,
    listeners,
    removedListeners,
    spicetifyClients,
    context,
    triggerEvent,
  };
}

function flushMicrotasks(turns = 30): Promise<void> {
  return new Promise((resolve) => {
    let remaining = turns;
    const step = () => {
      remaining -= 1;
      if (remaining <= 0) {
        resolve();
        return;
      }
      setImmediate(step);
    };
    setImmediate(step);
  });
}

function loadCustomAppTemplate(harness: BrowserHarness) {
  const raw = readFileSync(hmrCustomAppFilePath, "utf8");
  const rendered = replace(raw, {
    _HOST_LINK: JSON.stringify(HOST_URL),
    _VITE_CLIENT_LINK: JSON.stringify(CLIENT_URL),
    __SC_REMOVE_CMD__: JSON.stringify("spicetify config custom_apps demo- && spicetify apply"),
    [HMR_TOKEN_PLACEHOLDER]: JSON.stringify(TEST_TOKEN),
  }).replaceAll("import(", "__scImport(");

  return runInNewContext(
    `${rendered}\n({ withToken, isComponent, waitForServer, ensureViteClient, loadRemoteHost, render });`,
    harness.context,
  ) as {
    withToken: (url: string, extraParams?: Record<string, string>) => string;
    isComponent: (value: unknown) => boolean;
    waitForServer: (signal?: AbortSignal, maxAttempts?: number) => Promise<void>;
    ensureViteClient: () => Promise<void>;
    loadRemoteHost: (bustCache?: boolean, signal?: AbortSignal) => Promise<unknown>;
    render: () => unknown;
  };
}

function runLiveReloadTemplate(harness: BrowserHarness, entryUrl: string): void {
  const raw = readFileSync(liveReloadFilePath, "utf8");
  const rendered = replace(raw, {
    __SC_VITE_CLIENT_URL__: JSON.stringify(CLIENT_URL),
    __SC_ENTRY_URL__: JSON.stringify(entryUrl),
    __SC_REMOVE_CMD__: JSON.stringify("spicetify config extensions sc-demo.js- && spicetify apply"),
    [HMR_TOKEN_PLACEHOLDER]: JSON.stringify(TEST_TOKEN),
  }).replaceAll("import(", "__scImport(");

  runInNewContext(rendered, harness.context);
}

describe("HMR loader templates", () => {
  it("starts both templates with HMR_LOADER_MARKER and contains HMR_TOKEN_PLACEHOLDER", () => {
    for (const filePath of [hmrCustomAppFilePath, liveReloadFilePath]) {
      const source = readFileSync(filePath, "utf8");
      expect(source.split(/\r?\n/, 1)[0]?.trim()).toBe(HMR_LOADER_MARKER);
      expect(source).toContain(HMR_TOKEN_PLACEHOLDER);
    }
  });

  it("hmrCustomApp.js appends token only to /@spicemod/* URLs and validates React components", () => {
    const harness = createBrowserHarness({});
    const mod = loadCustomAppTemplate(harness);

    expect(mod.withToken(HOST_URL)).toBe(`${HOST_URL}?token=${TEST_TOKEN}`);
    expect(mod.withToken(HOST_URL, { t: "123" })).toBe(`${HOST_URL}?token=${TEST_TOKEN}&t=123`);
    expect(mod.withToken(CLIENT_URL)).toBe(CLIENT_URL);
    expect(mod.withToken("http://localhost:54321/src/app.tsx")).toBe(
      "http://localhost:54321/src/app.tsx",
    );

    expect(mod.isComponent(() => null)).toBe(true);
    expect(mod.isComponent({ $$typeof: Symbol.for("react.memo"), type: () => null })).toBe(true);
    expect(mod.isComponent({ $$typeof: Symbol.for("react.forward_ref"), render: () => null })).toBe(
      true,
    );
    expect(mod.isComponent(null)).toBe(false);
    expect(mod.isComponent("text")).toBe(false);
    expect(mod.isComponent({ render: () => null })).toBe(false);
  });

  it("hmrCustomApp.js retries waitForServer with backoff, throttles warnings, and supports AbortController", async () => {
    let calls = 0;
    const harness = createBrowserHarness({
      fetchImpl: async () => {
        calls += 1;
        if (calls <= 2) throw new Error("ECONNREFUSED");
        if (calls <= 12) return { ok: false, status: 503, statusText: "Unavailable" } as Response;
        return { ok: true, status: 200, statusText: "OK" } as Response;
      },
    });
    const mod = loadCustomAppTemplate(harness);

    await mod.waitForServer(undefined, 20);
    expect(calls).toBe(13);
    expect(harness.delays.slice(0, 4)).toEqual([500, 750, 1125, 1687.5]);
    expect(Math.max(...harness.delays)).toBe(5000);
    // Warned on attempt 0 (ECONNREFUSED), attempt 2 (reason changed to 503), and attempt 10 (periodic throttle).
    expect(harness.warnings).toHaveLength(3);
    expect(String(harness.warnings[0]?.[0])).toContain("ECONNREFUSED");
    expect(String(harness.warnings[1]?.[0])).toContain("HTTP 503 Unavailable");

    const controller = new AbortController();
    const abortHarness = createBrowserHarness({
      fetchImpl: async () => {
        throw new Error("offline");
      },
      onTimer: () => {
        controller.abort();
      },
    });
    const abortMod = loadCustomAppTemplate(abortHarness);
    await expect(abortMod.waitForServer(controller.signal, 10)).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  it("hmrCustomApp.js dedupes window.__SC_VITE_CLIENTS__ and loads tokenized host", async () => {
    const harness = createBrowserHarness({});
    const mod = loadCustomAppTemplate(harness);

    await mod.ensureViteClient();
    await mod.ensureViteClient();
    expect(harness.importedUrls).toEqual([CLIENT_URL]);
    expect(harness.spicetifyClients[CLIENT_URL]).toBe(true);

    await mod.loadRemoteHost(false);
    expect(harness.importedUrls).toEqual([CLIENT_URL, `${HOST_URL}?token=${TEST_TOKEN}`]);
  });

  it("liveReload.js retries initial entry import with backoff and removes pagehide listener", async () => {
    let entryAttempts = 0;
    const entryUrl = "http://localhost:54321/src/app.ts";
    const harness = createBrowserHarness({
      importImpl: async (url) => {
        if (url === CLIENT_URL) return {};
        entryAttempts += 1;
        if (entryAttempts < 3) throw new Error(`transient-${entryAttempts}`);
        return {};
      },
    });

    runLiveReloadTemplate(harness, entryUrl);
    await flushMicrotasks();

    expect(entryAttempts).toBe(3);
    expect(harness.importedUrls[0]).toBe(CLIENT_URL);
    expect(harness.importedUrls[1]).toBe(entryUrl);
    expect(harness.importedUrls[2]).toMatch(/^http:\/\/localhost:54321\/src\/app\.ts\?t=\d+$/);
    expect(harness.delays).toEqual([1000, 2000]);
    expect(harness.warnings).toHaveLength(2);
    expect(harness.notifications).toEqual([]);
    expect(harness.removedListeners).toContain("pagehide");
  });

  it("liveReload.js bounds entry import retries, appends token for /@spicemod/*, and notifies on failure", async () => {
    const entryUrl = "http://localhost:54321/@spicemod/custom-entry.js";
    const harness = createBrowserHarness({
      importImpl: async (url) => {
        if (url === CLIENT_URL) return {};
        throw new Error("permanent-boom");
      },
    });

    runLiveReloadTemplate(harness, entryUrl);
    await flushMicrotasks(50);

    expect(harness.importedUrls[0]).toBe(CLIENT_URL);
    expect(harness.importedUrls[1]).toBe(`${entryUrl}?token=${TEST_TOKEN}`);
    expect(harness.importedUrls[2]).toMatch(
      new RegExp(
        `^http://localhost:54321/@spicemod/custom-entry\\.js\\?token=${TEST_TOKEN}&t=\\d+$`,
      ),
    );
    expect(harness.importedUrls.filter((u) => u !== CLIENT_URL)).toHaveLength(5);
    expect(harness.delays).toEqual([1000, 2000, 4000, 8000]);
    expect(harness.errors).toHaveLength(1);
    expect(harness.notifications).toHaveLength(1);
    expect(harness.notifications[0]?.isError).toBe(true);
    expect(harness.removedListeners).toContain("pagehide");
  });

  it("liveReload.js cancels polling cleanly when pagehide fires", async () => {
    const seenSignals: Array<AbortSignal | undefined> = [];
    const fetchSpy = vi.fn(async (_url: string, init?: RequestInit) => {
      seenSignals.push(init?.signal ?? undefined);
      throw new Error("offline");
    });
    const harness = createBrowserHarness({
      fetchImpl: fetchSpy,
      onTimer: () => {
        harness.triggerEvent("pagehide");
      },
    });

    runLiveReloadTemplate(harness, "http://localhost:54321/src/app.ts");
    await flushMicrotasks();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(seenSignals[0]?.aborted).toBe(true);
    expect(harness.errors).toEqual([]);
    expect(harness.notifications).toEqual([]);
    expect(harness.removedListeners).toContain("pagehide");
  });
});
