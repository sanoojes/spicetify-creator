#!/usr/bin/env node
const args = new Set(process.argv.slice(2));
if (args.has("--no-color")) {
  process.env.NO_COLOR = "1";
}
if (args.has("--debug") || args.has("-d")) {
  process.env.IS_DEV = "true";
}
if (args.has("--quiet") || args.has("-q")) {
  process.env.SC_QUIET = "true";
}

const { runCli } = await import("@/cli");
runCli(process.argv);
