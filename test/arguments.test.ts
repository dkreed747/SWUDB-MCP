// Unknown arguments: every tool rejects an argument it does not define, naming it, instead of
// silently dropping it (get_meta {leader} used to answer for the whole field as if filtered).
import assert from "node:assert/strict";
import { test } from "node:test";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { unknownArgsMessage } from "../src/schema.ts";
import { createServer } from "../src/server.ts";
import { API } from "../src/swudb.ts";
import { callTool, fakeUpstream, fixture, listTools } from "./helpers.ts";

const PREFIX = "Input validation error: Invalid arguments for tool";

test("every tool, in both modes, rejects an unknown argument by name before any request", async (t) => {
  // No routes: any upstream request would fail the test.
  const up = fakeUpstream(t, {}).upstream;
  const tools = await listTools(up, { plan: "paid" });
  assert.equal(tools.length, 15);
  for (const tool of tools) {
    assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
    const res = await callTool(up, tool.name, { bogus_arg: 1 }, { plan: "paid" });
    assert.equal(res.isError, true, tool.name);
    assert.ok(res.text.startsWith(`${PREFIX} ${tool.name}: `), `${tool.name}: ${res.text}`);
    assert.match(res.text, /Unknown argument "bogus_arg"; nothing was run\. /, tool.name);
    const valid = Object.keys(tool.inputSchema.properties ?? {});
    assert.ok(res.text.includes(valid.length ? `Valid arguments: ${valid.join(", ")}.` : "This tool takes no arguments."), `${tool.name}: ${res.text}`);
  }
});

test("get_meta {leader} and get_card {card_id} name the argument and what to use instead", async (t) => {
  const up = fakeUpstream(t, {}).upstream;
  const meta = await callTool(up, "get_meta", { leader: "IC27_004" });
  assert.equal(meta.isError, true);
  assert.equal(
    meta.text,
    `${PREFIX} get_meta: Unknown argument "leader" (get_meta has no leader filter: search takes part of a leader's name; get_archetype or get_matchups take one leader); nothing was run. Valid arguments: format, window, start_date, end_date, sort, placement, leader_aspect, base_aspect, search, min_decks, limit, offset.`,
  );
  const card = await callTool(up, "get_card", { card_id: "HMW_010" });
  assert.equal(card.text, `${PREFIX} get_card: Unknown argument "card_id" (did you mean "id"?); nothing was run. Valid arguments: id, name.`);
  const typo = await callTool(up, "get_archetype", { leader: "HMW_010", windw: "previous" });
  assert.match(typo.text, /Unknown argument "windw" \(did you mean "window"\?\)/);
  // An entry inside check_deck's deck list is checked the same way.
  const entry = await callTool(up, "check_deck", { leader: "HMW_010", base: "HMW_024", deck: [{ id: "HMW_135", qty: 3 }] });
  assert.equal(entry.isError, true);
  assert.match(entry.text, /deck\.0: Unknown argument "qty"; nothing was run\. Valid arguments: id, name, count\./);
});

test("unknownArgsMessage: several keys, hints, and no guess where none is close", () => {
  assert.equal(
    unknownArgsMessage(["set_code", "zzz"], ["set", "keyword"]),
    'Unknown arguments "set_code" (did you mean "set"?), "zzz"; nothing was run. Valid arguments: set, keyword.',
  );
  // "leader" is not a spelling of leader_aspect: no guess.
  assert.equal(unknownArgsMessage(["leader"], ["leader_aspect", "search"]), 'Unknown argument "leader"; nothing was run. Valid arguments: leader_aspect, search.');
  assert.equal(unknownArgsMessage(["x"], []), 'Unknown argument "x"; nothing was run. This tool takes no arguments.');
});

test("documented calls still work, and _meta beside the arguments is not an unknown argument", async (t) => {
  const fake = fakeUpstream(t, { [`${API}/cards/search?*`]: fixture("swudb/search-dogfight.json") });
  const server = createServer(fake.upstream);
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
    await request(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
    await client.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    const res = await request(2, "tools/call", {
      name: "search_cards",
      arguments: { query: "name:dogfight", order: "setnumber", limit: 5, include_text: false },
      _meta: { progressToken: "p1" },
    });
    assert.equal(res.error, undefined);
    assert.equal(res.result.isError, undefined);
    assert.match(res.result.content[0].text, /^\d+ match\(es\) for "name:dogfight"/);
  } finally {
    await client.close();
  }
});
