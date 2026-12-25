import { execFile } from "node:child_process";
import { lookup } from "node:dns/promises";
import { URL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const EMPTY_PROXY_VALUES = new Set(["", "null", "undefined"]);

function parseProxyHostname(proxy: string): string | undefined {
  const candidate = proxy.includes("://") ? proxy : `http://${proxy}`;
  try {
    return new URL(candidate).hostname || undefined;
  } catch {
    return undefined;
  }
}

async function getProxy(): Promise<string | undefined> {
  const envProxy =
    process.env.https_proxy ||
    process.env.HTTPS_PROXY ||
    process.env.http_proxy ||
    process.env.HTTP_PROXY ||
    process.env.all_proxy ||
    process.env.ALL_PROXY;
  if (envProxy) {
    return envProxy.trim() || undefined;
  }

  try {
    const { stdout } = await execFileAsync("npm", ["config", "get", "https-proxy"]);
    const httpsProxy = stdout.trim();
    return EMPTY_PROXY_VALUES.has(httpsProxy) ? undefined : httpsProxy;
  } catch {
    return undefined;
  }
}

export async function getOnline(): Promise<boolean> {
  try {
    await lookup("registry.yarnpkg.com");
    return true;
  } catch {
    // Fall through to proxy check
  }

  const proxy = await getProxy();
  if (!proxy) return false;

  const hostname = parseProxyHostname(proxy);
  if (!hostname) return false;

  try {
    await lookup(hostname);
    return true;
  } catch {
    return false;
  }
}
