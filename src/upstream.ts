// Shared HTTP plumbing for upstream JSON APIs. Everything that touches the network
// goes through an Upstream, so tests can hand in a fake fetch and cache and run
// under plain Node (where `caches` does not exist).
import { VERSION } from "./version.ts";

/** What an upstream client needs from its environment. Built once per request in index.ts. */
export interface Upstream {
  /** Plain fetch. In the Worker this wraps the global fetch; tests pass a fake. */
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** Response cache (the Workers Cache API). Omit to skip caching. */
  cache?: Pick<Cache, "match" | "put">;
  /** Keeps background work (cache writes) alive after the response, e.g. ctx.waitUntil. */
  waitUntil?: (p: Promise<unknown>) => void;
  /** Per-request timeout in ms. Defaults to TIMEOUT_MS. */
  timeoutMs?: number;
}

export const TIMEOUT_MS = 10_000;
export const UA = `swu-mcp/${VERSION} (personal deck-building connector)`;

/** Upstream answered with a non-2xx status or an unreadable body. */
export class ApiError extends Error {
  status: number;
  /** The Retry-After header of the response, when upstream sent one (e.g. with a 429). */
  retryAfter?: string;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Upstream did not answer within the timeout. Deliberately not an ApiError. */
export class TimeoutError extends Error {}

/**
 * GET JSON with caching where a cache is given.
 * `name` prefixes error messages (e.g. "swu-db 404: ..."); `host` names the site in timeout messages.
 * `timeoutMs` sets this call's timeout when the Upstream does not set one (tests set one to stay fast).
 */
export async function getJson(
  url: string,
  up: Upstream,
  opts: { name: string; host: string; ttl: number; timeoutMs?: number },
): Promise<any> {
  const key = new Request(url);
  let cache = up.cache;
  try {
    const hit = await cache?.match(key);
    if (hit) return await hit.json();
  } catch {
    cache = undefined;
  }
  const ms = up.timeoutMs ?? opts.timeoutMs ?? TIMEOUT_MS;
  const signal = AbortSignal.timeout(ms);
  let res: Response;
  let body: string;
  try {
    res = await up.fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal });
    body = await res.text();
  } catch (e) {
    if (signal.aborted)
      throw new TimeoutError(
        `${opts.host} did not respond within ${ms / 1000} seconds; it may be slow or briefly down. Retrying shortly is reasonable.`,
      );
    throw e;
  }
  if (!res.ok) {
    const err = new ApiError(res.status, `${opts.name} ${res.status}: ${body.slice(0, 200)}`);
    err.retryAfter = res.headers.get("Retry-After") ?? undefined;
    throw err;
  }
  let json: any;
  try {
    json = JSON.parse(body);
  } catch {
    throw new ApiError(502, `${opts.name} returned non-JSON: ${body.slice(0, 200)}`);
  }
  if (cache) {
    const put = cache
      .put(
        key,
        new Response(body, {
          headers: { "Content-Type": "application/json", "Cache-Control": `max-age=${opts.ttl}` },
        }),
      )
      .catch(() => {});
    up.waitUntil?.(put);
  }
  return json;
}
