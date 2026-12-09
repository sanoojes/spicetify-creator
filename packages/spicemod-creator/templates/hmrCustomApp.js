const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const waitForServer = async () => {
  let warned = false;
  while (true) {
    try {
      const res = await fetch(_VITE_CLIENT_LINK, { mode: "cors", cache: "no-store" });
      if (res.ok) return;
    } catch {}
    if (!warned) {
      warned = true;
      console.warn(
        `[SC] Waiting for Vite dev server at ${_VITE_CLIENT_LINK}. To remove this custom app, run: ${__SC_REMOVE_CMD__}`,
      );
    }
    await sleep(1000);
  }
};

const waitForSpicetify = async (maxAttempts = 1200) => {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const S = window.Spicetify;
    if (S?.React && S?.ReactJSX && S?.ReactDOM) return S;
    await sleep(50);
  }
  throw new Error("Timed out waiting for Spicetify React globals");
};

const loadRemoteHost = async (bustCache = false) => {
  await waitForServer();
  await import(_VITE_CLIENT_LINK);
  await waitForSpicetify();
  const target = bustCache ? `${_HOST_LINK}?t=${Date.now()}` : _HOST_LINK;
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

const RemoteCustomApp = () => {
  const React = window.Spicetify.React;
  const rc = React.createElement;
  const [Host, setHost] = React.useState(null);
  const [error, setError] = React.useState(null);
  const [isLoading, setIsLoading] = React.useState(true);

  const load = React.useCallback((bustCache = false) => {
    setIsLoading(true);
    setError(null);
    loadRemoteHost(bustCache)
      .then((hostComponent) => {
        if (typeof hostComponent === "function") {
          setHost(() => hostComponent);
        } else {
          setError("Failed to resolve Vite custom-app dev host.");
        }
      })
      .catch((err) => {
        console.error("[SC] Failed to load custom app:", err);
        setError(err?.stack || err?.message || "Failed to connect to Vite dev server.");
      })
      .finally(() => {
        setIsLoading(false);
      });
  }, []);

  React.useEffect(() => {
    load(false);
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
      rc(
        "pre",
        { style: { maxWidth: "720px", whiteSpace: "pre-wrap", wordBreak: "break-word" } },
        error || "Vite dev host unavailable.",
      ),
      rc("button", { type: "button", onClick: () => load(true) }, "Try Again"),
    );
  }

  return rc(Host);
};

var render = () => window.Spicetify.React.createElement(RemoteCustomApp);
