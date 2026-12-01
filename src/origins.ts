// Browser Origins the MCP handler accepts. createMcpHandler (agents/mcp/server) answers a request
// whose Origin header is not a localhost name or the Worker's own *.workers.dev hostname with 403
// "Invalid Origin"; requests without an Origin (Claude Code, claude.ai's servers) are never
// affected. ALLOWED_ORIGIN_HOSTNAMES lets the owner add browser-based clients by hostname.
// Pure logic, so it runs under plain Node in tests.
import { localhostAllowedOrigins } from "@modelcontextprotocol/server";

/** A hostname as an Origin carries it: "app.example.com", "localhost", "[::1]". No scheme, port or path. */
const HOSTNAME = /^(?:\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*)$/;

/**
 * The hostnames in ALLOWED_ORIGIN_HOSTNAMES (comma-separated, any case and spacing), or undefined
 * when it is unset or holds none, which keeps the handler's own default. "*" and anything that is
 * not a plain hostname are left out and logged (never the whole value: it is not secret, but a
 * log line is no place to echo configuration). "*" would accept every web page's Origin; every
 * request still needs the token, but an explicit list keeps the Origin check meaningful, so it is
 * not accepted from the variable.
 */
export function parseOriginHostnames(value: unknown, log: (message: string) => void = console.error): string[] | undefined {
  if (typeof value !== "string") return undefined;
  const out: string[] = [];
  for (const raw of value.split(",")) {
    const h = raw.trim().toLowerCase();
    if (!h) continue;
    if (h === "*") log('ALLOWED_ORIGIN_HOSTNAMES: "*" is not accepted; list each hostname. Ignoring it.');
    else if (!HOSTNAME.test(h))
      log(`ALLOWED_ORIGIN_HOSTNAMES: "${h}" is not a plain hostname (no scheme, port, path or wildcard). Ignoring it.`);
    else if (!out.includes(h)) out.push(h);
  }
  return out.length ? out : undefined;
}

/**
 * The allowedOriginHostnames option for createMcpHandler: undefined (the handler's default,
 * exactly as before) when no extra hostname is configured; otherwise that default, which the option
 * replaces rather than extends (localhost names, and the Worker's own hostname on workers.dev),
 * plus the configured hostnames.
 */
export function allowedOrigins(extra: string[] | undefined, requestUrl: string): string[] | undefined {
  if (!extra?.length) return undefined;
  const host = new URL(requestUrl).hostname;
  const own = host.endsWith(".workers.dev") ? [host] : [];
  return [...new Set([...localhostAllowedOrigins(), ...own, ...extra])];
}
