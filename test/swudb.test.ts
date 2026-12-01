import assert from "node:assert/strict";
import { test } from "node:test";
import { API, ApiError, api, resolveCards, searchCards, TimeoutError } from "../src/swudb.ts";
import { callTool, fakeUpstream, fixture, hang, json, memoryCache } from "./helpers.ts";

test("api returns parsed JSON and sends the expected request", async (t) => {
  const fake = fakeUpstream(t, { [`${API}/sets`]: fixture("swudb/sets.json") });
  const sets = await api("/sets", fake.upstream);
  assert.equal(sets.length, 4);
  assert.equal(sets[0].setId, "LOF");
  assert.deepEqual(fake.calls, [`${API}/sets`]);
});

test("a cache hit avoids a second fetch", async (t) => {
  const cache = memoryCache();
  const fake = fakeUpstream(t, { [`${API}/sets`]: fixture("swudb/sets.json") }, { cache });
  const first = await api("/sets", fake.upstream);
  await Promise.all(fake.background);
  assert.ok(cache.store.has(`${API}/sets`));
  const second = await api("/sets", fake.upstream);
  assert.deepEqual(second, first);
  assert.equal(fake.calls.length, 1);
});

test("404 and 5xx become ApiError with the status and body", async (t) => {
  const fake = fakeUpstream(t, {
    [`${API}/cards/sor/999`]: fixture("swudb/card-not-found.json", 404),
    [`${API}/sets`]: { status: 500, body: "Internal server error" },
  });
  await assert.rejects(api("/cards/sor/999", fake.upstream), (e) => {
    assert.ok(e instanceof ApiError);
    assert.equal(e.status, 404);
    assert.equal(e.message, 'swu-db 404: {"error": "No card found for that set and card number."}');
    return true;
  });
  await assert.rejects(api("/sets", fake.upstream), { status: 500, message: "swu-db 500: Internal server error" });
});

test("searchCards maps 404/400 to no results and 5xx to a query-syntax hint", async (t) => {
  const fake = fakeUpstream(t, {
    [`${API}/cards/search?q=nothing`]: json({ error: "none" }, 404),
    [`${API}/cards/search?q=%28broken`]: { status: 502, body: "Internal server error" },
  });
  assert.deepEqual(await searchCards("nothing", undefined, undefined, fake.upstream), []);
  await assert.rejects(searchCards("(broken", undefined, undefined, fake.upstream), {
    status: 502,
    message: "swu-db 502: Internal server error (swu-db could not run this query; check the query syntax)",
  });
});

test("a non-JSON body becomes ApiError 502", async (t) => {
  const fake = fakeUpstream(t, { [`${API}/sets`]: { body: "<html>maintenance</html>" } });
  await assert.rejects(api("/sets", fake.upstream), {
    status: 502,
    message: "swu-db returned non-JSON: <html>maintenance</html>",
  });
});

test("a hung upstream times out with a TimeoutError", async (t) => {
  const fake = fakeUpstream(t, { [`${API}/sets`]: hang() }, { timeoutMs: 20 });
  await assert.rejects(api("/sets", fake.upstream), (e) => {
    assert.ok(e instanceof TimeoutError);
    assert.ok(!(e instanceof ApiError));
    assert.match(e.message, /^swu-db\.com did not respond within 0\.02 seconds/);
    return true;
  });
});

test("timeouts reach the model as an Error: message from every tool", async (t) => {
  const fake = fakeUpstream(t, { [`${API}/*`]: hang() }, { timeoutMs: 20 });
  const expected =
    "Error: swu-db.com did not respond within 0.02 seconds; it may be slow or briefly down. Retrying shortly is reasonable.";
  const calls: [string, Record<string, unknown>][] = [
    ["list_sets", {}],
    ["search_cards", { query: "dogfight" }],
    ["get_card", { id: "SOR_010" }],
    ["check_deck", { leader: "SOR_010", base: "SOR_026", deck: [{ id: "SOR_128", count: 3 }] }],
  ];
  for (const [name, args] of calls) {
    assert.deepEqual(await callTool(fake.upstream, name, args), { text: expected, isError: true }, name);
  }
});

test("resolveCards uses the set dump, then single lookups for the rest", async (t) => {
  const fake = fakeUpstream(t, {
    [`${API}/cards/sor`]: fixture("swudb/cards-sor.json"),
    [`${API}/cards/sor/999`]: fixture("swudb/card-not-found.json", 404),
  });
  const found = await resolveCards(["SOR_010", "sor-26", "SOR_999", "not an id"], fake.upstream);
  assert.deepEqual([...found.keys()].sort(), ["SOR_010", "SOR_026"]);
  assert.deepEqual(fake.calls, [`${API}/cards/sor`, `${API}/cards/sor/999`]);
});

test("resolveCards finds token ids, from the set dump or one by one", async (t) => {
  const fake = fakeUpstream(t, {
    [`${API}/cards/hmw`]: fixture("swudb/cards-hmw.json"),
    [`${API}/cards/hmw/T05`]: json({ Set: "HMW", Number: "T05", Name: "Beast", Type: "Token Unit" }),
  });
  const found = await resolveCards(["HMW_T03", "hmw-t4", "HMW_T05", "HMW_047"], fake.upstream);
  assert.deepEqual([...found.keys()].sort(), ["HMW_047", "HMW_T03", "HMW_T04", "HMW_T05"]);
  assert.deepEqual(fake.calls, [`${API}/cards/hmw`, `${API}/cards/hmw/T05`]);
});
