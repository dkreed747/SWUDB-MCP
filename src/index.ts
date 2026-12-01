import { createMcpHandler } from "agents/mcp/server";
import { requireToken } from "./auth.ts";
import { allowedOrigins, parseOriginHostnames } from "./origins.ts";
import { createServer, parsePlan } from "./server.ts";
import type { Upstream } from "./upstream.ts";

/** The Worker's bindings that this code reads. */
export interface Env {
  /** "paid" turns on tools that need the Workers paid plan's limits; anything else means free. Set in wrangler.jsonc. */
  SWU_PLAN?: string;
  /**
   * Hostnames of browser-based MCP clients to accept, comma-separated (see origins.ts). Unset or
   * empty: only requests without an Origin header, or from localhost or the Worker's own
   * workers.dev hostname, as before. Browsers can only authenticate with the /mcp/<token> path.
   */
  ALLOWED_ORIGIN_HOSTNAMES?: string;
  /** The token every request must present (see auth.ts). A Worker secret, or .dev.vars locally; never a var. */
  MCP_AUTH_TOKEN?: string;
}

/** Real network and edge cache for one request. */
function workerUpstream(ctx: ExecutionContext): Upstream {
  return {
    fetch: (url, init) => fetch(url, init),
    cache: typeof caches === "undefined" ? undefined : (caches as any).default,
    waitUntil: (p) => ctx.waitUntil(p),
  };
}

export default {
  // Authentication runs first, so nothing below (not even CORS preflight answers) is reachable without the token.
  fetch: requireToken<Env, ExecutionContext>(
    (env) => env.MCP_AUTH_TOKEN,
    (request, env, ctx) => {
      const plan = parsePlan(env.SWU_PLAN);
      const allowedOriginHostnames = allowedOrigins(parseOriginHostnames(env.ALLOWED_ORIGIN_HOSTNAMES), request.url);
      return createMcpHandler(() => createServer(workerUpstream(ctx), { plan }), { allowedOriginHostnames })(request, env, ctx);
    },
  ),
} satisfies ExportedHandler<Env>;
