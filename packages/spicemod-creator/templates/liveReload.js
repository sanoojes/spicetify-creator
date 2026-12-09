(() => {
  const VITE_CLIENT_URL = __SC_VITE_CLIENT_URL__;
  const ENTRY_URL = __SC_ENTRY_URL__;
  const REMOVE_CMD = __SC_REMOVE_CMD__;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const waitForServer = async () => {
    let warned = false;
    while (true) {
      try {
        const res = await fetch(VITE_CLIENT_URL, { mode: "cors", cache: "no-store" });
        if (res.ok) return;
      } catch {}
      if (!warned) {
        warned = true;
        console.warn(
          `[SC] Waiting for Vite dev server at ${VITE_CLIENT_URL}. To remove this helper, run: ${REMOVE_CMD}`,
        );
      }
      await sleep(1000);
    }
  };

  const waitForSpicetify = async (maxAttempts = 1200) => {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const S = window.Spicetify;
      if (S?.React && S?.ReactJSX && S?.ReactDOM) return;
      await sleep(50);
    }
    throw new Error("Timed out waiting for Spicetify React globals");
  };

  const inject = async () => {
    try {
      await waitForServer();
      const clients = (window.__SC_VITE_CLIENTS__ = window.__SC_VITE_CLIENTS__ || {});
      if (!clients[VITE_CLIENT_URL]) {
        await import(VITE_CLIENT_URL);
        clients[VITE_CLIENT_URL] = true;
      }
      await waitForSpicetify();
      await import(ENTRY_URL);
    } catch (err) {
      console.error(`[SC] Failed to load dev entry at ${ENTRY_URL}:`, err);
      window.Spicetify?.showNotification?.(
        "⚠️ Failed to load dev entry (check console for details)",
        true,
      );
    }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", inject, { once: true });
  } else {
    inject();
  }
})();
