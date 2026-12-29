// Reads process.env directly without loading `.env` files so importing the library or
// Vite plugin has no side effects and `SPICETIFY_BIN` can never be hijacked by a repo `.env`.
export const env = {
  get isDev() {
    return process.env.IS_DEV === "true";
  },
  get spicetifyBin() {
    return process.env.SPICETIFY_BIN || "spicetify";
  },
  get skipSpicetify() {
    return process.env.SPICETIFY_SKIP === "true" || !!process.env.CI;
  },
  get CI() {
    return !!process.env.CI;
  },
  get npm_config_user_agent(): string | undefined {
    return process.env.npm_config_user_agent;
  },
  get noClear() {
    return process.env.NO_CLEAR === "true";
  },
  get quiet() {
    return process.env.SC_QUIET === "true" || process.env.QUIET === "true";
  },
  get verbose() {
    return process.env.SC_VERBOSE === "true" || process.env.VERBOSE === "true";
  },
};
