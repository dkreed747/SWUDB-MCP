// Shared test helpers: a fake upstream (fetch + cache) and a way to call MCP tools in-process.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import type { TestContext } from "node:test";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { createServer, type ServerOptions } from "../src/server.ts";
import type { Upstream } from "../src/upstream.ts";

const FIXTURES = new URL("./fixtures/", import.meta.url);
const GOLDEN = new URL("./golden/", import.meta.url);

/** What the fake fetch answers for one URL. */
export type Reply = { status?: number; body: string } | { hang: true };

/** Raw text of test/fixtures/<name>, e.g. fixture("swudb/sets.json"). */
export function fixture(name: string, status = 200): Reply {
  return { status, body: readFileSync(new URL(name, FIXTURES), "utf8") };
}

/** A JSON body built inline. */
export function json(value: unknown, status = 200): Reply {
  return { status, body: JSON.stringify(value) };
}

/** Never answers; rejects only when the request is aborted (i.e. on timeout). */
export function hang(): Reply {
  return { hang: true };
}

/** In-memory stand-in for the Workers Cache API, keyed by URL. */
export function memoryCache() {
  const store = new Map<string, string>();
  return {
    store,
    async match(req: Request | string) {
      const body = store.get(typeof req === "string" ? req : req.url);
      return body === undefined ? undefined : new Response(body);
    },
    async put(req: Request | string, res: Response) {
      store.set(typeof req === "string" ? req : req.url, await res.text());
    },
  };
}

/**
 * A fake Upstream. `routes` maps a full URL to a Reply; a key containing `*` is a glob
 * (`*` matches anything). Every request is recorded in `calls`. A request with no route
 * rejects, and if `t` is given the test also fails afterwards, so a client that swallows
 * the error cannot hide it. Pass `cache: memoryCache()` to exercise caching.
 */
export function fakeUpstream(
  t: TestContext | undefined,
  routes: Record<string, Reply>,
  opts: { cache?: ReturnType<typeof memoryCache>; timeoutMs?: number } = {},
) {
  const calls: string[] = [];
  const unmatched: string[] = [];
  const table = Object.entries(routes).map(([key, reply]) => ({ key, reply, re: glob(key) }));
  const fetch = (url: string, init: RequestInit): Promise<Response> => {
    calls.push(url);
    const route = table.find((r) => (r.re ? r.re.test(url) : r.key === url));
    if (!route) {
      unmatched.push(url);
      return Promise.reject(new Error(`fakeUpstream: no route for ${url}`));
    }
    const reply = route.reply;
    if ("hang" in reply) {
      return new Promise((_, reject) => {
        // AbortSignal.timeout's timer does not keep Node alive; a real socket would.
        const keepAlive = setInterval(() => {}, 1000);
        init.signal?.addEventListener("abort", () => {
          clearInterval(keepAlive);
          reject(init.signal?.reason);
        });
      });
    }
    return Promise.resolve(new Response(reply.body, { status: reply.status ?? 200 }));
  };
  t?.after(() => assert.deepEqual(unmatched, [], "requests with no route in fakeUpstream"));
  // Background work (cache writes); `await Promise.all(background)` to let it finish.
  const background: Promise<unknown>[] = [];
  const upstream: Upstream = {
    fetch,
    cache: opts.cache,
    timeoutMs: opts.timeoutMs,
    waitUntil: (p) => background.push(p),
  };
  return { upstream, calls, unmatched, background };
}

function glob(key: string): RegExp | undefined {
  if (!key.includes("*")) return undefined;
  const src = key.split("*").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^${src.join(".*")}$`);
}

/** Result of a tool call, flattened to its text. */
export interface ToolResult {
  text: string;
  isError: boolean;
}

/**
 * Call one MCP tool exactly as a client would: a fresh server per call (as the Worker does),
 * connected over an in-memory transport, so input validation and result shapes are real.
 */
export async function callTool(
  up: Upstream,
  name: string,
  args: Record<string, unknown> = {},
  opts: ServerOptions = {},
): Promise<ToolResult> {
  const result = await rpc(up, "tools/call", { name, arguments: args }, opts);
  return {
    text: result.content.map((c: any) => c.text).join("\n"),
    isError: result.isError === true,
  };
}

/** tools/list, for pinning names, descriptions and input schemas. Free mode unless opts say otherwise. */
export async function listTools(up: Upstream, opts: ServerOptions = {}): Promise<any[]> {
  return (await rpc(up, "tools/list", {}, opts)).tools;
}

/** Any MCP request (prompts/list, resources/read, ...) over the in-memory transport; its result. */
export async function mcpRequest(up: Upstream, method: string, params: unknown = {}, opts: ServerOptions = {}): Promise<any> {
  return rpc(up, method, params, opts);
}

/** The server's initialize result: serverInfo, capabilities, instructions. */
export async function initializeResult(up: Upstream, opts: ServerOptions = {}): Promise<any> {
  let init: any;
  await rpc(up, "tools/list", {}, opts, (r) => {
    init = r;
  });
  return init;
}

/** The instructions the server sends in its initialize result (undefined if none). */
export async function serverInstructions(up: Upstream, opts: ServerOptions = {}): Promise<string | undefined> {
  return (await initializeResult(up, opts))?.instructions;
}

async function rpc(
  up: Upstream,
  method: string,
  params: unknown,
  opts: ServerOptions = {},
  onInit?: (result: any) => void,
): Promise<any> {
  const server = createServer(up, opts);
  const [client, serverSide] = InMemoryTransport.createLinkedPair();
  const waiting = new Map<number, (m: any) => void>();
  client.onmessage = (m: any) => waiting.get(m.id)?.(m);
  await server.connect(serverSide);
  await client.start();
  const request = (id: number, method: string, params: unknown) =>
    new Promise<any>((resolve) => {
      waiting.set(id, resolve);
      client.send({ jsonrpc: "2.0", id, method, params: params as any });
    });
  try {
    const init = await request(1, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    onInit?.(init.result);
    await client.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    const res = await request(2, method, params);
    if (res.error) throw new Error(`${method} failed: ${JSON.stringify(res.error)}`);
    return res.result;
  } finally {
    await client.close();
  }
}

/**
 * Compare `actual` with test/golden/<name> (stored with one trailing newline added).
 * Run `UPDATE_GOLDEN=1 npm test` to (re)write the files, then review them with git diff.
 */
export function assertGolden(name: string, actual: string) {
  const file = new URL(name, GOLDEN);
  if (process.env.UPDATE_GOLDEN) {
    writeFileSync(file, `${actual}\n`);
    return;
  }
  assert.equal(`${actual}\n`, readFileSync(file, "utf8"), `output differs from test/golden/${name}`);
}
