import { createMcpHandler } from "agents/mcp/server";
import { createServer, parsePlan } from "./server.ts";
import type { Upstream } from "./upstream.ts";

/** The Worker's bindings that this code reads. */
export interface Env {
  /** "paid" turns on tools that need the Workers paid plan's limits; anything else means free. Set in wrangler.jsonc. */
  SWU_PLAN?: string;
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
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    if (url.pathname === "/") {
      return new Response("SWU deck-building MCP server. Connect an MCP client to /mcp", {
        headers: { "Content-Type": "text/plain" },
      });
    }
    const plan = parsePlan(env.SWU_PLAN);
    return createMcpHandler(() => createServer(workerUpstream(ctx), { plan }))(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
