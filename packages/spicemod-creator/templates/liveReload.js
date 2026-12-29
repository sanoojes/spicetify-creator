// @sc-hmr-loader
(() => {
  const VITE_CLIENT_URL = __SC_VITE_CLIENT_URL__;
  const ENTRY_URL = __SC_ENTRY_URL__;
  const REMOVE_CMD = __SC_REMOVE_CMD__;
  const HMR_TOKEN = __SC_HMR_TOKEN__;

  const controller = new AbortController();
  const { signal } = controller;

  const abort = () => controller.abort();
  window.addEventListener("pagehide", abort, { once: true });

  const isAbortError = (err) => err?.name === "AbortError";

  const sleep = (ms) =>
    new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
        return;
      }
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });

  const withToken = (url, extraParams) => {
    const parsed = new URL(url, window.location.href);
    if (HMR_TOKEN && parsed.pathname.startsWith("/@spicemod/")) {
      parsed.searchParams.set("token", HMR_TOKEN);
    }
    if (extraParams) {
      for (const [key, value] of Object.entries(extraParams)) {
        parsed.searchParams.set(key, value);
      }
    }
    return parsed.toString();
  };

  const hasSpicetifyGlobals = (S) => Boolean(S?.React && S?.ReactJSX && S?.ReactDOM);

  const formatProbeError = (res, err) => {
    if (res) return `HTTP ${res.status} ${res.statusText || ""}`.trim();
    return err?.message || "Network error";
  };

  const waitForServer = async (maxAttempts = 60) => {
    let delayMs = 500;
    let lastReason = "";

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (signal.aborted) {
        throw signal.reason ?? new DOMException("Aborted", "AbortError");
      }

      let reason = "";
      try {
        const res = await fetch(VITE_CLIENT_URL, {
          mode: "cors",
          cache: "no-store",
          signal,
        });
        if (res.ok) return;
        reason = formatProbeError(res);
      } catch (err) {
        if (isAbortError(err)) throw err;
        reason = formatProbeError(null, err);
      }

      if (reason !== lastReason || attempt % 10 === 0) {
        lastReason = reason;
        console.warn(
          `[SC] Waiting for Vite dev server at ${VITE_CLIENT_URL} (${reason}). To remove this helper, run: ${REMOVE_CMD}`,
        );
      }

      await sleep(delayMs);
      delayMs = Math.min(delayMs * 1.5, 5000);
    }

    throw new Error(
      `Timed out waiting for Vite dev server at ${VITE_CLIENT_URL} (${lastReason || "unreachable"}).`,
    );
  };

  const waitForSpicetify = async (maxAttempts = 1200) => {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (hasSpicetifyGlobals(window.Spicetify)) return;
      await sleep(50);
    }
    throw new Error("Timed out waiting for Spicetify React globals");
  };

  const ensureViteClient = async () => {
    const clients = (window.__SC_VITE_CLIENTS__ = window.__SC_VITE_CLIENTS__ || {});
    if (clients[VITE_CLIENT_URL]) return;
    await import(VITE_CLIENT_URL);
    clients[VITE_CLIENT_URL] = true;
  };

  const importEntryWithRetry = async (maxAttempts = 5) => {
    let delayMs = 1000;
    let lastError;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const target =
        attempt === 0 ? withToken(ENTRY_URL) : withToken(ENTRY_URL, { t: String(Date.now()) });
      try {
        await import(target);
        return;
      } catch (err) {
        lastError = err;
        if (attempt === maxAttempts - 1 || signal.aborted) break;
        console.warn(
          `[SC] Retrying dev entry ${ENTRY_URL} (${attempt + 1}/${maxAttempts}):`,
          err?.message || err,
        );
        await sleep(delayMs);
        delayMs = Math.min(delayMs * 2, 10000);
      }
    }

    throw lastError;
  };

  const inject = async () => {
    try {
      await waitForServer();
      await ensureViteClient();
      await waitForSpicetify();
      await importEntryWithRetry();
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return;
      console.error(`[SC] Failed to load dev entry at ${ENTRY_URL}:`, err);
      window.Spicetify?.showNotification?.(
        "⚠️ Failed to load dev entry (check console for details)",
        true,
      );
    } finally {
      window.removeEventListener("pagehide", abort);
    }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", inject, { once: true });
  } else {
    inject();
  }
})();
