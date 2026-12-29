// @sc-hmr-loader
const HMR_TOKEN = __SC_HMR_TOKEN__;

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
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

const isAbortError = (err) => err?.name === "AbortError";

const isComponent = (value) =>
  typeof value === "function" ||
  (typeof value === "object" && value !== null && "$$typeof" in value);

const hasSpicetifyGlobals = (S) => Boolean(S?.React && S?.ReactJSX && S?.ReactDOM);

const formatProbeError = (res, err) => {
  if (res) return `HTTP ${res.status} ${res.statusText || ""}`.trim();
  return err?.message || "Network error";
};

const waitForServer = async (signal, maxAttempts = 60) => {
  let delayMs = 500;
  let lastReason = "";

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException("Aborted", "AbortError");
    }

    let reason = "";
    try {
      const res = await fetch(_VITE_CLIENT_LINK, {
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
        `[SC] Waiting for Vite dev server at ${_VITE_CLIENT_LINK} (${reason}). To remove this custom app, run: ${__SC_REMOVE_CMD__}`,
      );
    }

    await sleep(delayMs, signal);
    delayMs = Math.min(delayMs * 1.5, 5000);
  }

  throw new Error(
    `Timed out waiting for Vite dev server at ${_VITE_CLIENT_LINK} (${lastReason || "unreachable"}).`,
  );
};

const waitForSpicetify = async (signal, maxAttempts = 1200) => {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const S = window.Spicetify;
    if (hasSpicetifyGlobals(S)) return S;
    await sleep(50, signal);
  }
  throw new Error("Timed out waiting for Spicetify React globals");
};

const ensureViteClient = async () => {
  const clients = (window.__SC_VITE_CLIENTS__ = window.__SC_VITE_CLIENTS__ || {});
  if (clients[_VITE_CLIENT_LINK]) return;
  await import(_VITE_CLIENT_LINK);
  clients[_VITE_CLIENT_LINK] = true;
};

const loadRemoteHost = async (bustCache = false, signal) => {
  await waitForServer(signal);
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException("Aborted", "AbortError");
  }
  await ensureViteClient();
  await waitForSpicetify(signal);
  const target = withToken(_HOST_LINK, bustCache ? { t: String(Date.now()) } : undefined);
  return (await import(target)).default;
};

const centerStyle = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: "12px",
  height: "100%",
  width: "100%",
  padding: "24px",
  textAlign: "center",
};

const errorPreStyle = {
  maxWidth: "720px",
  margin: 0,
  padding: "12px 16px",
  borderRadius: "8px",
  background: "rgba(0, 0, 0, 0.25)",
  textAlign: "left",
  fontSize: "12px",
  whiteSpace: "pre-wrap",
  wordBreak: "break-word",
};

const retryButtonStyle = {
  padding: "8px 16px",
  borderRadius: "999px",
  border: "none",
  cursor: "pointer",
  fontWeight: 600,
};

const RemoteCustomApp = () => {
  const React = window.Spicetify.React;
  const rc = React.createElement;
  const [Host, setHost] = React.useState(null);
  const [error, setError] = React.useState(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const abortRef = React.useRef(null);

  const load = React.useCallback((bustCache = false) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsLoading(true);
    setError(null);
    loadRemoteHost(bustCache, controller.signal)
      .then((hostComponent) => {
        if (controller.signal.aborted) return;
        if (isComponent(hostComponent)) {
          setHost(() => hostComponent);
        } else {
          setError("Failed to resolve Vite custom-app dev host.");
        }
      })
      .catch((err) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        console.error("[SC] Failed to load custom app:", err);
        setError(err?.stack || err?.message || "Failed to connect to Vite dev server.");
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setIsLoading(false);
        }
      });
  }, []);

  React.useEffect(() => {
    load(false);
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [load]);

  if (isLoading) {
    return rc(
      "div",
      { style: centerStyle },
      rc("strong", null, "Loading app..."),
      rc("span", null, `Make sure the Vite dev server is running at ${_VITE_CLIENT_LINK}.`),
    );
  }

  if (error || !Host) {
    return rc(
      "div",
      { style: centerStyle },
      rc("strong", null, "Failed to load app"),
      rc("span", null, "Check the console for detailed error messages."),
      rc("pre", { style: errorPreStyle }, error || "Vite dev host unavailable."),
      rc("button", { type: "button", style: retryButtonStyle, onClick: () => load(true) }, "Try Again"),
    );
  }

  return rc(Host);
};

var render = () => window.Spicetify.React.createElement(RemoteCustomApp);
