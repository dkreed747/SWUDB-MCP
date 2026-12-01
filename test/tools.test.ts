// Characterization tests: pin each tool's current output for a fixed upstream response.
// If a change alters output on purpose, run `UPDATE_GOLDEN=1 npm test` and review the
// diff under test/golden/.
import assert from "node:assert/strict";
import { test } from "node:test";
import { API } from "../src/swudb.ts";
import { assertGolden, callTool, fakeUpstream, fixture, json, listTools } from "./helpers.ts";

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

test("search_cards merges reprints of one card into one row (Homestead Militia)", async (t) => {
  const fake = fakeUpstream(t, { [`${API}/cards/search?*`]: fixture("swudb/search-homestead-militia.json") });
  const res = await callTool(fake.upstream, "search_cards", { query: 'name:"Homestead Militia"', include_text: false });
  assert.deepEqual(fake.calls, [`${API}/cards/search?q=name%3A%22Homestead+Militia%22`]);
  assert.equal(
    res.text,
    [
      '1 match(es) for "name:"Homestead Militia"" (3 printings; reprints of one card share a row, all_printings lists each), showing 1-1',
      "IC27_090 | Homestead Militia | Unit | Command | cost 3 | 3/4 | Ground | FRINGE, TROOPER | Common | $0.23 | also printed as SOR_113, JTL_113",
    ].join("\n"),
  );
});

test("search_cards with all_printings lists each printing", async (t) => {
  const fake = fakeUpstream(t, { [`${API}/cards/search?*`]: fixture("swudb/search-homestead-militia.json") });
  const res = await callTool(fake.upstream, "search_cards", { query: 'name:"Homestead Militia"', all_printings: true });
  const rows = res.text.split("\n").filter((l) => !l.startsWith(" "));
  assert.equal(rows[0], '3 match(es) for "name:"Homestead Militia"", showing 1-3');
  assert.deepEqual(rows.slice(1).map((r) => r.split(" | ")[0]), ["IC27_090", "SOR_113", "JTL_113"]);
  assert.doesNotMatch(res.text, /also printed/);
});

test("search_cards keeps same-name cards of different types apart (Snapshot Reflexes)", async (t) => {
  const fake = fakeUpstream(t, { [`${API}/cards/search?*`]: fixture("swudb/search-snapshot-reflexes.json") });
  const res = await callTool(fake.upstream, "search_cards", { query: 'name:"Snapshot Reflexes"', include_text: false });
  assert.match(res.text, /^2 match\(es\) for "name:"Snapshot Reflexes"", showing 1-2\n/);
  assert.match(res.text, /\nSOR_215 \| Snapshot Reflexes \| Event \|/);
  assert.match(res.text, /\nSHD_223 \| Snapshot Reflexes \| Upgrade \|/);
});

test("search_cards pages by merged rows without splitting or repeating a card", async (t) => {
  const fake = fakeUpstream(t, { [`${API}/cards/search?*`]: fixture("swudb/search-militia-or-dogfight.json") });
  const query = 'name:"Homestead Militia" or name:Dogfight';
  const page = async (offset: number) =>
    (await callTool(fake.upstream, "search_cards", { query, limit: 1, offset, include_text: false })).text;
  const note = "(5 printings; reprints of one card share a row, all_printings lists each)";
  assert.equal(
    await page(0),
    `2 match(es) for "${query}" ${note}, showing 1-1\nIC27_094 | Dogfight | Event | Command | cost 1 | TACTIC | Uncommon | $0.13 | also printed as JTL_123`,
  );
  assert.match(await page(1), /^2 match\(es\) .*, showing 2-2\nIC27_090 \| Homestead Militia .* also printed as SOR_113, JTL_113$/);
  assert.equal(await page(2), `2 match(es) for "${query}" ${note}; offset 2 is past the end.`);
});

test("get_card by id lists the card's other printings (JTL_113)", async (t) => {
  const fake = fakeUpstream(t, {
    [`${API}/cards/jtl/113`]: fixture("swudb/card-jtl-113.json"),
    [`${API}/cards/search?q=name%3A%22Homestead+Militia%22&order=setnumber`]: fixture("swudb/search-homestead-militia.json"),
  });
  const res = await callTool(fake.upstream, "get_card", { id: "JTL_113" });
  assert.equal(res.isError, false);
  assert.match(res.text, /^JTL_113 \| Homestead Militia \|/);
  assert.match(res.text, /\n {4}Also printed as: IC27_090, SOR_113\n/);
});

test("get_card by name shows a reprinted card once", async (t) => {
  const fake = fakeUpstream(t, {
    [`${API}/cards/search?q=name%3A%22Homestead+Militia%22&order=setnumber`]: fixture("swudb/search-homestead-militia.json"),
  });
  const res = await callTool(fake.upstream, "get_card", { name: "Homestead Militia" });
  assert.equal(res.isError, false);
  assert.equal(res.text.match(/Homestead Militia \|/g)?.length, 1);
  assert.match(res.text, /^IC27_090 .*\n(.*\n)* {4}Also printed as: SOR_113, JTL_113\n/);
});

test("search_cards shows the Beast token once, with its stats and no price", async (t) => {
  const fake = fakeUpstream(t, { [`${API}/cards/search?*`]: fixture("swudb/search-beast.json") });
  const res = await callTool(fake.upstream, "search_cards", { query: "name:beast" });
  assert.match(res.text, /^5 match\(es\) for "name:beast" \(7 printings; /);
  assert.match(res.text, /\nHMW_T03 \| Beast \| Token Unit \| 3\/3 \| CREATURE \| also printed as HMW_T04, HMW_T05\n {4}\(no rules text\)\n/);
  assert.doesNotMatch(res.text, /HMW_T04 \|/);
});

test("search_cards with v:all shows the Beast token's six printings as one row", async (t) => {
  const fake = fakeUpstream(t, { [`${API}/cards/search?*`]: fixture("swudb/search-beast-token-all.json") });
  const res = await callTool(fake.upstream, "search_cards", { query: "name:beast type:token v:all" });
  assert.equal(
    res.text,
    [
      '1 match(es) for "name:beast type:token v:all" (6 printings; reprints of one card share a row, all_printings lists each), showing 1-1',
      "HMW_T03 | Beast | Token Unit | 3/3 | CREATURE | also printed as HMW_T04, HMW_T05, HMW_T08 (Hyperspace), HMW_T09 (Hyperspace), HMW_T10 (Hyperspace)",
      "    (no rules text)",
    ].join("\n"),
  );
  const all = await callTool(fake.upstream, "search_cards", { query: "name:beast type:token v:all", all_printings: true, include_text: false });
  assert.match(all.text, /\nHMW_T08 \| Beast \| Token Unit \| 3\/3 \| CREATURE \| Hyperspace printing\n/);
});

test("get_card accepts a token id (HMW_T03)", async (t) => {
  const fake = fakeUpstream(t, {
    [`${API}/cards/hmw/T03`]: fixture("swudb/card-hmw-t03.json"),
    [`${API}/cards/search?q=name%3A%22Beast%22&order=setnumber`]: fixture("swudb/search-beast-quoted.json"),
  });
  const res = await callTool(fake.upstream, "get_card", { id: "hmw-t3" });
  assert.equal(res.isError, false);
  assert.deepEqual(fake.calls, [`${API}/cards/hmw/T03`, `${API}/cards/search?q=name%3A%22Beast%22&order=setnumber`]);
  assert.equal(
    res.text,
    [
      "HMW_T03 | Beast | Token Unit | 3/3 | CREATURE",
      "    (no rules text)",
      "    Also printed as: HMW_T04, HMW_T05",
      "    Art: https://cdn.swu-db.com/images/cards/HMW/T03.png",
    ].join("\n"),
  );
});

test("get_card shows the token a card creates (Eravana -> Beast)", async (t) => {
  const fake = fakeUpstream(t, {
    [`${API}/cards/hmw/47`]: fixture("swudb/card-hmw-047.json"),
    [`${API}/cards/search?q=name%3A%22Eravana%22&order=setnumber`]: fixture("swudb/search-eravana.json"),
    [`${API}/cards/search?q=type%3Atoken+name%3A%22Beast%22&order=setnumber`]: fixture("swudb/search-token-beast.json"),
  });
  const res = await callTool(fake.upstream, "get_card", { id: "HMW_047" });
  assert.equal(res.isError, false);
  assert.equal(fake.calls.length, 3);
  assert.match(res.text, /\n {4}Token: HMW_T03 \| Beast \| Token Unit \| 3\/3 \| CREATURE\n {8}\(no rules text\)$/);
});

test("get_card by id", async (t) => {
  const fake = fakeUpstream(t, {
    [`${API}/cards/sor/10`]: fixture("swudb/card-sor-010.json"),
    [`${API}/cards/search?q=name%3A%22Darth+Vader%22&order=setnumber`]: fixture("swudb/search-darth-vader.json"),
  });
  const res = await callTool(fake.upstream, "get_card", { id: "sor-010" });
  assert.equal(res.isError, false);
  assertGolden("get_card.txt", res.text);
});

test("get_card keeps the cost on a labelled epic action (LAW_013)", async (t) => {
  const fake = fakeUpstream(t, {
    [`${API}/cards/law/13`]: fixture("swudb/card-law-013.json"),
    [`${API}/cards/search?q=name%3A%22Chewbacca%22&order=setnumber`]: fixture("swudb/search-chewbacca.json"),
    [`${API}/cards/search?q=type%3Atoken+name%3A%22Credit%22&order=setnumber`]: fixture("swudb/search-token-credit.json"),
  });
  const res = await callTool(fake.upstream, "get_card", { id: "LAW_013" });
  assert.equal(res.isError, false);
  assert.match(
    res.text,
    /\n {4}Token: LAW_T01 \| Credit \| Credit Token \| SUPPLY\n {8}While paying resources, you may defeat this token\. If you do, pay 1 less\.$/,
  );
  assert.match(res.text, /\n {4}Epic Action \[C=4\]: Deploy this leader\.\n/);
  assert.doesNotMatch(res.text, /Epic Action: Epic Action/);
});

test("get_card says when a card has no rules text (LOF_093)", async (t) => {
  const fake = fakeUpstream(t, {
    [`${API}/cards/lof/93`]: fixture("swudb/card-lof-093.json"),
    [`${API}/cards/search?q=name%3A%22Gungi%22&order=setnumber`]: fixture("swudb/search-gungi.json"),
  });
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
  const fake = fakeUpstream(t, {
    [`${API}/sets`]: fixture("swudb/sets-all.json"),
    [`${API}/cards/search?q=-format%3Apremier`]: fixture("swudb/search-not-premier.json"),
  });
  const res = await callTool(fake.upstream, "list_sets");
  assert.equal(res.isError, false);
  assert.deepEqual(fake.calls.sort(), [`${API}/cards/search?q=-format%3Apremier`, `${API}/sets`]);
  assertGolden("list_sets.txt", res.text);
});

test("list_sets still lists sets when the legality search fails", async (t) => {
  const fake = fakeUpstream(t, {
    [`${API}/sets`]: fixture("swudb/sets-all.json"),
    [`${API}/cards/search?q=-format%3Apremier`]: { status: 502, body: "Internal server error" },
  });
  const res = await callTool(fake.upstream, "list_sets");
  assert.equal(res.isError, false);
  assert.match(res.text, /^Main sets, oldest first:\nSOR \| Spark of Rebellion \| 252 cards \| released 2024-03-08\n/);
  assert.doesNotMatch(res.text, /\| (not )?Premier legal/);
  assert.match(res.text, /Premier legality is unavailable right now/);
});

test("check_deck", async (t) => {
  const fake = fakeUpstream(t, {
    [`${API}/cards/sor`]: fixture("swudb/cards-sor.json"),
    [`${API}/cards/sor/999`]: fixture("swudb/card-not-found.json", 404),
    [`${API}/cards/search?q=-format%3Apremier*`]: fixture("swudb/search-out-vader.json"),
    [`${API}/cards/search?q=suspended%3Apremier*`]: json({ total_cards: 0, data: [] }),
    [`${API}/cards/search?q=format%3Apremier*`]: fixture("swudb/search-reprints-vader.json"),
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
