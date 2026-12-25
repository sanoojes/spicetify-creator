#!/usr/bin/env node
for (const arg of process.argv.slice(2)) {
  if (arg === "--") break;
  if (arg === "--no-color") {
    process.env.NO_COLOR = "1";
  } else if (arg === "--debug") {
    process.env.IS_DEV = "true";
  } else if (arg === "--quiet") {
    process.env.SC_QUIET = "true";
  } else if (/^-[a-zA-Z]+$/.test(arg)) {
    if (arg.includes("d")) process.env.IS_DEV = "true";
    if (arg.includes("q")) process.env.SC_QUIET = "true";
  }
}

const { runCli } = await import("@/cli");
runCli(process.argv);
