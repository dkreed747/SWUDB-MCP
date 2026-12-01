import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server.ts";
import type { Upstream } from "./upstream.ts";

/** Real network and edge cache for one request. */
function workerUpstream(ctx: ExecutionContext): Upstream {
  return {
    fetch: (url, init) => fetch(url, init),
    cache: typeof caches === "undefined" ? undefined : (caches as any).default,
    waitUntil: (p) => ctx.waitUntil(p),
  };
}

export default {
  fetch(request: Request, env: unknown, ctx: ExecutionContext) {
    const url = new URL(request.url);
    if (url.pathname === "/") {
      return new Response("SWU deck-building MCP server. Connect an MCP client to /mcp", {
        headers: { "Content-Type": "text/plain" },
      });
    }
    return createMcpHandler(() => createServer(workerUpstream(ctx)))(request, env as any, ctx);
  },
} satisfies ExportedHandler;
