// ALLOWED_ORIGIN_HOSTNAMES: unset keeps createMcpHandler's own Origin default exactly; a list adds
// hostnames to that default; "*" and anything but a plain hostname are refused and logged.
import assert from "node:assert/strict";
import { test } from "node:test";
import { allowedOrigins, parseOriginHostnames } from "../src/origins.ts";

test("parseOriginHostnames: unset, empty and blank mean none, so the handler default stays", () => {
  for (const v of [undefined, null, "", "  ", " , ,", 7]) assert.equal(parseOriginHostnames(v, () => assert.fail("no log")), undefined);
});

test("parseOriginHostnames: a comma-separated list, any case and spacing, without duplicates", () => {
  assert.deepEqual(parseOriginHostnames(" App.Example.com ,inspector.example.org,app.example.com", () => {}), ["app.example.com", "inspector.example.org"]);
  assert.deepEqual(parseOriginHostnames("localhost,[::1]", () => {}), ["localhost", "[::1]"]);
});

test('parseOriginHostnames: "*", schemes, ports, paths and wildcards are left out and logged', () => {
  const logs: string[] = [];
  const out = parseOriginHostnames("*, https://a.example.com, b.example.com:8080, c.example.com/x, *.example.com, ok.example.com", (m) => logs.push(m));
  assert.deepEqual(out, ["ok.example.com"]);
  assert.equal(logs.length, 5);
  assert.match(logs[0], /"\*" is not accepted/);
  assert.equal(parseOriginHostnames("*", () => {}), undefined); // "*" alone: the default, not "allow all"
});

test("allowedOrigins: none configured is undefined (the handler's own default); a list extends that default", () => {
  assert.equal(allowedOrigins(undefined, "https://swu.example.workers.dev/mcp"), undefined);
  assert.equal(allowedOrigins([], "https://swu.example.workers.dev/mcp"), undefined);
  // The option replaces the default, so the default's localhost names and workers.dev hostname are kept.
  assert.deepEqual(allowedOrigins(["app.example.com"], "https://swu.example.workers.dev/mcp"), [
    "localhost",
    "127.0.0.1",
    "[::1]",
    "swu.example.workers.dev",
    "app.example.com",
  ]);
  assert.deepEqual(allowedOrigins(["app.example.com"], "https://mcp.example.net/mcp"), ["localhost", "127.0.0.1", "[::1]", "app.example.com"]);
});
