import * as p from "@clack/prompts";
import { name, version } from "@package.json" with { type: "json" };
import pc from "picocolors";

type MaybePromise = () => Promise<void> | void;
type Options = {
  outro?: boolean;
  message?: (opts: { name: string; version: string }) => string;
};

export const runCommand = async (
  action: MaybePromise,
  options: Options = {
    outro: false,
    message: undefined,
  },
) => {
  try {
    p.intro(
      options.message ? options.message({ name, version }) : `${name} ${pc.gray(`(v${version})`)}`,
    );

    await action();

    if (options.outro) p.outro("You're all set!");
  } catch (e) {
    p.log.error(e instanceof Error ? (e.stack ?? String(e)) : String(e));
    p.log.message();
    p.cancel("Operation failed.");
    process.exitCode = 1;
  }
};
