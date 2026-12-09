import { execFile } from "node:child_process";
import { lookup } from "node:dns/promises";
import { URL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

async function getProxy(): Promise<string | undefined> {
  const envProxy = process.env.https_proxy || process.env.HTTPS_PROXY;
  if (envProxy) {
    return envProxy;
  }

  try {
    const { stdout } = await execFileAsync("npm", ["config", "get", "https-proxy"]);
    const httpsProxy = stdout.trim();
    return httpsProxy && httpsProxy !== "null" && httpsProxy !== "undefined"
      ? httpsProxy
      : undefined;
  } catch {
    return;
  }
}

export async function getOnline(): Promise<boolean> {
  try {
    await lookup("registry.yarnpkg.com");
    return true;
  } catch {
    const proxy = await getProxy();
    if (!proxy) {
      return false;
    }

    let url: URL;
    try {
      url = new URL(proxy);
    } catch {
      return false;
    }
    const { hostname } = url;
    if (!hostname) {
      return false;
    }

    try {
      await lookup(hostname);
      return true;
    } catch {
      return false;
    }
  }
}
