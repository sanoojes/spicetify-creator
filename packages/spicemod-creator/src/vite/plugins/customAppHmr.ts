import { relative, resolve } from "node:path";

import { normalizePath, type Plugin } from "vite";

import type { ResolvedSpicetifyConfig } from "@/config/schema";

const VIRTUAL_CUSTOM_APP_ID = "virtual:spicemod-custom-app";
const RESOLVED_VIRTUAL_CUSTOM_APP_ID = `\0${VIRTUAL_CUSTOM_APP_ID}`;
export const VIRTUAL_CUSTOM_APP_BROWSER_PATH = "/@spicemod/custom-app.js";

const RESOLVE_CUSTOM_APP_RE =
  /^(?:virtual:spicemod-custom-app|\/@spicemod\/custom-app\.js)(?:\?.*)?$/;
const LOAD_CUSTOM_APP_RE = /^\0virtual:spicemod-custom-app$/;

export function createCustomAppRenderFooter(globalName: string): string {
  return `var render=()=>Spicetify.React.createElement(typeof ${globalName}==="function"||${globalName}?.$$typeof?${globalName}:${globalName}?.default??${globalName}?.render);`;
}

function renderVirtualCustomAppModule(entryPath: string, displayEntryPath: string): string {
  const entryLiteral = JSON.stringify(entryPath);
  const missingMessageLiteral = JSON.stringify(
    `Custom app entry "${displayEntryPath}" must export a default or render React component.`,
  );

  return `import * as initialEntryMod from ${entryLiteral};

const getReact = () => window.Spicetify.React;

const isComponent = (value) =>
  typeof value === "function" ||
  (typeof value === "object" && value !== null && "$$typeof" in value);

const resolveExport = (mod) => {
  const app = mod?.default ?? mod?.render;
  if (isComponent(app)) return { app, error: null };
  console.error("[SC]", ${missingMessageLiteral});
  return { app: null, error: ${missingMessageLiteral} };
};

let state = { ...resolveExport(initialEntryMod), key: 0 };
const listeners = new Set();

const ErrorView = ({ message, onRetry }) => {
  const h = getReact().createElement;
  return h(
    "div",
    {
      style: {
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: "12px",
        height: "100%",
        padding: "24px",
        textAlign: "center",
      },
    },
    h("strong", null, "Failed to load app"),
    h(
      "pre",
      {
        style: {
          maxWidth: "720px",
          margin: 0,
          padding: "12px 16px",
          borderRadius: "8px",
          background: "rgba(0, 0, 0, 0.25)",
          textAlign: "left",
          fontSize: "12px",
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
        },
      },
      message,
    ),
    onRetry
      ? h(
          "button",
          {
            type: "button",
            onClick: onRetry,
            style: {
              padding: "8px 16px",
              borderRadius: "999px",
              border: "none",
              cursor: "pointer",
              fontWeight: 600,
            },
          },
          "Try Again",
        )
      : null,
  );
};

let ErrorBoundary;
function getErrorBoundary(React) {
  if (ErrorBoundary) return ErrorBoundary;
  ErrorBoundary = class extends React.Component {
    state = { error: null };

    static getDerivedStateFromError(error) {
      return { error: error?.stack || error?.message || "Runtime error in custom app." };
    }

    componentDidCatch(error) {
      console.error("[SC] Custom app crashed:", error);
    }

    render() {
      if (this.state.error) {
        return React.createElement(ErrorView, {
          message: this.state.error,
          onRetry: () => this.setState({ error: null }),
        });
      }
      return this.props.children;
    }
  };
  return ErrorBoundary;
}

export default function SpicemodCustomAppHost() {
  const React = getReact();
  const [view, setView] = React.useState(state);

  React.useEffect(() => {
    setView(state);
    listeners.add(setView);
    return () => {
      listeners.delete(setView);
    };
  }, []);

  if (view.error || !view.app) {
    return React.createElement(ErrorView, {
      message: view.error || ${missingMessageLiteral},
    });
  }

  return React.createElement(
    getErrorBoundary(React),
    { key: view.key },
    React.createElement(view.app),
  );
}

if (import.meta.hot) {
  import.meta.hot.accept(${entryLiteral}, (nextMod) => {
    if (!nextMod) return;
    state = { ...resolveExport(nextMod), key: state.key + 1 };
    for (const listener of listeners) listener(state);
  });
}
`;
}

export function customAppHmrPlugin(
  getConfig: () => ResolvedSpicetifyConfig,
  getRoot: () => string,
): Plugin {
  return {
    name: "spicetify:custom-app-hmr",
    apply: "serve",
    applyToEnvironment(environment) {
      return environment.name === "client";
    },
    resolveId: {
      filter: { id: RESOLVE_CUSTOM_APP_RE },
      handler() {
        return getConfig().type === "custom-app" ? RESOLVED_VIRTUAL_CUSTOM_APP_ID : null;
      },
    },
    load: {
      filter: { id: LOAD_CUSTOM_APP_RE },
      handler() {
        const cfg = getConfig();
        if (cfg.type !== "custom-app") return null;

        const absEntryPath = resolve(getRoot(), cfg.entry.app);
        const entryPath = normalizePath(absEntryPath);
        const displayEntryPath = normalizePath(relative(getRoot(), absEntryPath)) || entryPath;
        return renderVirtualCustomAppModule(entryPath, displayEntryPath);
      },
    },
  };
}
