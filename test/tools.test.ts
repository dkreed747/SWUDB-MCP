// Characterization tests: pin each tool's current output for a fixed upstream response.
// If a change alters output on purpose, run `UPDATE_GOLDEN=1 npm test` and review the
// diff under test/golden/.
import assert from "node:assert/strict";
import { test } from "node:test";
import { API } from "../src/swudb.ts";
import { assertGolden, callTool, fakeUpstream, fixture, listTools } from "./helpers.ts";

test("tools/list: names, descriptions and input schemas", async (t) => {
  const fake = fakeUpstream(t, {});
  assertGolden("tools-list.json", JSON.stringify(await listTools(fake.upstream), null, 2));
});

test("search_cards", async (t) => {
  const fake = fakeUpstream(t, { [`${API}/cards/search?*`]: fixture("swudb/search-dogfight.json") });
  const res = await callTool(fake.upstream, "search_cards", { query: "name:dogfight", order: "setnumber" });
  assert.equal(res.isError, false);
  assert.deepEqual(fake.calls, [`${API}/cards/search?q=name%3Adogfight&order=setnumber`]);
  assertGolden("search_cards.txt", res.text);
});

test("get_card by id", async (t) => {
  const fake = fakeUpstream(t, { [`${API}/cards/sor/10`]: fixture("swudb/card-sor-010.json") });
  const res = await callTool(fake.upstream, "get_card", { id: "sor-010" });
  assert.equal(res.isError, false);
  assertGolden("get_card.txt", res.text);
});

test("get_card keeps the cost on a labelled epic action (LAW_013)", async (t) => {
  const fake = fakeUpstream(t, { [`${API}/cards/law/13`]: fixture("swudb/card-law-013.json") });
  const res = await callTool(fake.upstream, "get_card", { id: "LAW_013" });
  assert.equal(res.isError, false);
  assert.match(res.text, /\n {4}Epic Action \[C=4\]: Deploy this leader\.\n/);
  assert.doesNotMatch(res.text, /Epic Action: Epic Action/);
});

test("get_card says when a card has no rules text (LOF_093)", async (t) => {
  const fake = fakeUpstream(t, { [`${API}/cards/lof/93`]: fixture("swudb/card-lof-093.json") });
  const res = await callTool(fake.upstream, "get_card", { id: "LOF_093" });
  assert.equal(res.isError, false);
  assert.match(res.text, /^LOF_093 \| Gungi, Finding Himself \| Unit .*\n {4}\(no rules text\)\n/);
});

test("get_card for an unknown id", async (t) => {
  const fake = fakeUpstream(t, { [`${API}/cards/sor/999`]: fixture("swudb/card-not-found.json", 404) });
  const res = await callTool(fake.upstream, "get_card", { id: "SOR_999" });
  assert.deepEqual(res, { text: "Error: Card SOR_999 not found.", isError: true });
});

test("list_sets", async (t) => {
  const fake = fakeUpstream(t, { [`${API}/sets`]: fixture("swudb/sets.json") });
  const res = await callTool(fake.upstream, "list_sets");
  assert.equal(res.isError, false);
  assertGolden("list_sets.txt", res.text);
});

test("check_deck", async (t) => {
  const fake = fakeUpstream(t, {
    [`${API}/cards/sor`]: fixture("swudb/cards-sor.json"),
    [`${API}/cards/sor/999`]: fixture("swudb/card-not-found.json", 404),
  });
  const res = await callTool(fake.upstream, "check_deck", {
    name: "Vader aggro",
    leader: "SOR_010",
    base: "SOR_026",
    deck: [
      { id: "SOR_128", count: 3 },
      { id: "SOR_129", count: 3 },
      { id: "SOR_130", count: 4 },
      { id: "SOR_095", count: 2 },
      { id: "SOR_999", count: 1 },
    ],
    sideboard: [{ id: "SOR_129", count: 1 }],
  });
  assert.equal(res.isError, false);
  assertGolden("check_deck.txt", res.text);
});
