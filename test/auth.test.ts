import assert from "node:assert/strict";
import { test } from "node:test";
import { authorize, MIN_TOKEN_LENGTH, requireToken, secretProblem } from "../src/auth.ts";

// A throwaway token for tests only, shaped like `openssl rand -hex 32`: the hex digits 0-f four times over.
// Built rather than written as a literal so secret scanners do not mistake it for a real key.
const TOKEN = Array.from({ length: 64 }, (_, i) => (i % 16).toString(16)).join("");
const BASE = "https://worker.example";
const TOOLS_LIST = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });

interface Env {
  MCP_AUTH_TOKEN?: string;
}

/** The wrapped handler plus a record of what reached the inner handler and what was logged. */
function harness() {
  const seen: { url: string; method: string; body: string; auth: string | null }[] = [];
  const logs: string[] = [];
  const handler = requireToken<Env, undefined>(
    (env) => env.MCP_AUTH_TOKEN,
    async (request) => {
      seen.push({
        url: request.url,
        method: request.method,
        body: await request.text(),
        auth: request.headers.get("Authorization"),
      });
      return new Response("served", { status: 200 });
    },
    (message) => logs.push(message),
  );
  const call = (request: Request, env: Env = { MCP_AUTH_TOKEN: TOKEN }) => handler(request, env, undefined);
  return { call, seen, logs };
}

function post(path: string, headers: Record<string, string> = {}): Request {
  return new Request(`${BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
    body: TOOLS_LIST,
  });
}

/** Status, every header and the body, for comparing refusals exactly. */
async function snapshot(response: Response) {
  return { status: response.status, headers: [...response.headers], body: await response.text() };
}

const DENIAL = { status: 404, headers: [], body: "" };

test("a correct bearer token reaches the handler unchanged", async () => {
  const { call, seen } = harness();
  const response = await call(post("/mcp", { Authorization: `Bearer ${TOKEN}` }));
  assert.equal(response.status, 200);
  assert.deepEqual(seen, [{ url: `${BASE}/mcp`, method: "POST", body: TOOLS_LIST, auth: `Bearer ${TOKEN}` }]);
});

test("the Bearer scheme is matched without regard to case", async () => {
  const { call } = harness();
  assert.equal((await call(post("/mcp", { Authorization: `bearer ${TOKEN}` }))).status, 200);
});

test("a correct path token reaches the handler at /mcp, with the token stripped", async () => {
  const { call, seen } = harness();
  const response = await call(post(`/mcp/${TOKEN}?x=1`));
  assert.equal(response.status, 200);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, `${BASE}/mcp?x=1`);
  assert.ok(!seen[0].url.includes(TOKEN));
  assert.equal(seen[0].method, "POST");
  assert.equal(seen[0].body, TOOLS_LIST, "the body survives the rewrite");
});

test("an OPTIONS preflight with a path token is served; without a token it is refused", async () => {
  const { call, seen } = harness();
  const preflight = (path: string) =>
    new Request(`${BASE}${path}`, {
      method: "OPTIONS",
      headers: { Origin: "https://example.org", "Access-Control-Request-Method": "POST" },
    });
  assert.equal((await call(preflight(`/mcp/${TOKEN}`))).status, 200);
  assert.deepEqual(await snapshot(await call(preflight("/mcp"))), DENIAL);
  assert.equal(seen.length, 1);
});

test("wrong, missing, empty and near-miss tokens are all refused", async () => {
  const { call, seen } = harness();
  const nearMiss = `${TOKEN.slice(0, -1)}0`;
  const requests = [
    post("/mcp"),
    post("/mcp", { Authorization: "" }),
    post("/mcp", { Authorization: "Bearer " }),
    post("/mcp", { Authorization: `Bearer ${nearMiss}` }),
    post("/mcp", { Authorization: `Bearer ${TOKEN}x` }),
    post("/mcp", { Authorization: `Bearer ${TOKEN.slice(1)}` }),
    post("/mcp", { Authorization: TOKEN }), // no scheme
    post("/mcp", { Authorization: `Basic ${TOKEN}` }),
    post("/mcp", { Authorization: `Bearer ${TOKEN.toUpperCase()}` }),
    post("/mcp/"),
    post(`/mcp/${nearMiss}`),
    post(`/mcp/${TOKEN}/`),
    post(`/mcp/${TOKEN}/extra`),
    post(`/${TOKEN}/mcp`),
    post(`/${TOKEN}`),
    post(`/mcp?token=${TOKEN}`),
  ];
  for (const request of requests) {
    assert.deepEqual(await snapshot(await call(request)), DENIAL, `${request.url} ${request.headers.get("Authorization")}`);
  }
  assert.equal(seen.length, 0);
});

test("tokens of other lengths are refused without throwing", async () => {
  for (const candidate of ["a", TOKEN.repeat(10), "x".repeat(10_000), "é".repeat(64)]) {
    const decision = await authorize(post("/mcp", { Authorization: `Bearer ${candidate}` }), TOKEN);
    assert.deepEqual(decision, { ok: false, reason: "denied" });
  }
});

test("the root path and other paths are refused like everything else", async () => {
  const { call, seen } = harness();
  for (const path of ["/", "/favicon.ico", "/.well-known/oauth-protected-resource", "/sse"]) {
    assert.deepEqual(await snapshot(await call(new Request(`${BASE}${path}`))), DENIAL, path);
  }
  assert.equal(seen.length, 0);
});

test("an authenticated request to another path is passed on for the MCP handler to answer", async () => {
  const { call, seen } = harness();
  assert.equal((await call(new Request(`${BASE}/`, { headers: { Authorization: `Bearer ${TOKEN}` } }))).status, 200);
  assert.equal(seen[0].url, `${BASE}/`);
});

test("an unset, empty, short or malformed secret fails closed and says why in the log", async () => {
  const cases: [Env, RegExp][] = [
    [{}, /not set/],
    [{ MCP_AUTH_TOKEN: "" }, /not set/],
    [{ MCP_AUTH_TOKEN: "zq9-tiny" }, /shorter than 32/],
    [{ MCP_AUTH_TOKEN: `${TOKEN}/` }, /may contain only/],
  ];
  for (const [env, why] of cases) {
    const { call, seen, logs } = harness();
    const presented = env.MCP_AUTH_TOKEN ?? "";
    // Even a request presenting exactly the configured value, by either method, is refused.
    assert.deepEqual(await snapshot(await call(post("/mcp", { Authorization: `Bearer ${presented}` }), env)), DENIAL);
    assert.deepEqual(await snapshot(await call(post(`/mcp/${presented}`), env)), DENIAL);
    assert.deepEqual(await snapshot(await call(post("/mcp"), env)), DENIAL);
    assert.equal(seen.length, 0);
    assert.equal(logs.length, 3);
    assert.match(logs[0], why);
    assert.match(logs[0], /wrangler secret put MCP_AUTH_TOKEN/);
    if (presented !== "") assert.ok(!logs[0].includes(presented), "the log never contains the secret");
  }
});

test("a wrong token is not logged", async () => {
  const { call, logs } = harness();
  await call(post("/mcp", { Authorization: "Bearer wrong" }));
  assert.deepEqual(logs, []);
});

test("every refusal is the same response, whatever the reason", async () => {
  const { call } = harness();
  const refusals = await Promise.all([
    call(post("/mcp")),
    call(post("/mcp", { Authorization: "Bearer wrong" })),
    call(post(`/mcp/${"0".repeat(64)}`)),
    call(new Request(`${BASE}/`)),
    call(new Request(`${BASE}/mcp`, { method: "OPTIONS" })),
    call(post("/mcp", { Authorization: `Bearer ${TOKEN}` }), {}),
    call(post("/mcp", { Authorization: `Bearer ${TOKEN}` }), { MCP_AUTH_TOKEN: "" }),
  ]);
  for (const response of refusals) assert.deepEqual(await snapshot(response), DENIAL);
});

test("local development uses the same check, with a throwaway token from .dev.vars", async () => {
  // wrangler dev loads .dev.vars into env exactly as a deployed secret would be; there is no bypass.
  const devToken = "dev_".padEnd(MIN_TOKEN_LENGTH, "x");
  const { call } = harness();
  const env = { MCP_AUTH_TOKEN: devToken };
  assert.equal((await call(post("/mcp", { Authorization: `Bearer ${devToken}` }), env)).status, 200);
  assert.deepEqual(await snapshot(await call(post("/mcp"), env)), DENIAL);
});

test("secretProblem accepts a token from openssl rand -hex 32 or base64url", () => {
  assert.equal(secretProblem(TOKEN), undefined);
  assert.equal(secretProblem("Ab-_".repeat(11)), undefined);
  assert.equal(secretProblem("x".repeat(MIN_TOKEN_LENGTH - 1)), "MCP_AUTH_TOKEN is shorter than 32 characters");
});
