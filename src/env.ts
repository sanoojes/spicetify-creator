import "dotenv/config";

export const env = {
  get isDev() {
    return process.env.IS_DEV === "true";
  },
  get spicetifyBin() {
    return process.env.SPICETIFY_BIN || process.env.SPICE_BIN || "spicetify";
  },
  get skipSpicetify() {
    return process.env.SPICETIFY_SKIP === "true" || !!process.env.CI;
  },
  get CI() {
    return !!process.env.CI;
  },
  get npm_config_user_agent(): string | undefined {
    return process.env.npm_config_user_agent || process.env.NPM_CONFIG_USER_AGENT;
  },
  get noClear() {
    return process.env.NO_CLEAR === "true" || process.env.NOCLEAR === "true";
  },
};
