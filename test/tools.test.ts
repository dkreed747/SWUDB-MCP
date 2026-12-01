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
  const rows = res.text.split("\n").filter((l) => l && !l.startsWith(" "));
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

const HAN = `${API}/cards/search?q=name%3A%22Han+Solo%22&order=setnumber`;
const firstLines = (text: string) => text.split("\n").filter((l) => l && !l.startsWith(" "));

test("get_card by name with a subtitle: 'Name, Subtitle' and 'Name | Subtitle', any case, one search", async (t) => {
  const lower = HAN.replace("Han+Solo", "han+solo");
  const upper = HAN.replace("Han+Solo", "HAN+SOLO");
  const fake = fakeUpstream(t, {
    [HAN]: fixture("swudb/search-han-solo.json"),
    [lower]: fixture("swudb/search-han-solo.json"),
    [upper]: fixture("swudb/search-han-solo.json"),
  });
  for (const name of ["Han Solo, Worth the Risk", "han solo | worth the risk", "HAN SOLO, WORTH THE RISK", " Han Solo|Worth the Risk "]) {
    const res = await callTool(fake.upstream, "get_card", { name });
    assert.equal(res.isError, false, name);
    assert.deepEqual(firstLines(res.text), ["SHD_013 | Han Solo, Worth the Risk | Leader | Aggression/Heroism | cost 5 | 3/6 | Ground | UNDERWORLD | Common | unique | $0.06"], name);
  }
  // The name part only, as a bare name would search; no token search, since the text names none.
  assert.deepEqual(fake.calls, [HAN, lower, upper, HAN]);
});

test("get_card by a bare name still returns every card whose name contains it", async (t) => {
  const fake = fakeUpstream(t, { [HAN]: fixture("swudb/search-han-solo.json") });
  const res = await callTool(fake.upstream, "get_card", { name: "Han Solo" });
  assert.equal(res.isError, false);
  assert.deepEqual(
    firstLines(res.text).map((l) => l.split(" | ").slice(0, 2).join(" | ")),
    ["JTL_017 | Han Solo, Never Tell Me the Odds", "SHD_013 | Han Solo, Worth the Risk", "SOR_017 | Han Solo, Audacious Smuggler", "SOR_198 | Han Solo, Reluctant Hero"],
  );
  assert.deepEqual(fake.calls, [HAN]);
});

test("get_card by a bare name with more than 8 matches lists the rest by id, exact names and leaders first", async (t) => {
  const card = (set: string, n: number, name: string, subtitle: string, type: string) => ({
    Set: set, Number: String(n).padStart(3, "0"), Name: name, Subtitle: subtitle, Type: type, Cost: "3", VariantType: "Normal",
  });
  // swu-db's set-code order, with a partial match and the leaders late in it.
  const data = [
    card("ASH", 1, "Han Solo's Blaster", "", "Upgrade"),
    ...Array.from({ length: 8 }, (_, i) => card("HMW", 100 + i, "Han Solo", `Unit ${i}`, "Unit")),
    card("JTL", 17, "Han Solo", "Never Tell Me the Odds", "Leader"),
    card("SOR", 17, "Han Solo", "Audacious Smuggler", "Leader"),
    card("SOR", 198, "Han Solo", "Reluctant Hero", "Unit"),
  ];
  const fake = fakeUpstream(t, { [HAN]: json({ total_cards: data.length, data }) });
  const res = await callTool(fake.upstream, "get_card", { name: "Han Solo" });
  assert.equal(res.isError, false, res.text);
  const [head, ...rows] = firstLines(res.text);
  assert.equal(
    head,
    "12 cards matched; the first 8 are shown in full below (exact name first, leaders first). The other 4, by id for get_card: HMW_106 Han Solo, Unit 6 (Unit, cost 3); HMW_107 Han Solo, Unit 7 (Unit, cost 3); SOR_198 Han Solo, Reluctant Hero (Unit, cost 3); ASH_001 Han Solo's Blaster (Upgrade, cost 3).",
  );
  assert.deepEqual(
    rows.map((l) => l.split(" | ")[0]),
    ["JTL_017", "SOR_017", "HMW_100", "HMW_101", "HMW_102", "HMW_103", "HMW_104", "HMW_105"],
  );
  assert.deepEqual(fake.calls, [HAN]);
});

test("get_card by name with a subtitle no card has lists the subtitles that exist, with ids", async (t) => {
  const fake = fakeUpstream(t, {
    [HAN]: fixture("swudb/search-han-solo.json"),
    [HAN.replace("Han+Solo", "Han+Soloist")]: json({ total_cards: 0, data: [] }),
    [`${API}/catalog/card-names`]: fixture("swudb/catalog-card-names.json"),
  });
  const res = await callTool(fake.upstream, "get_card", { name: "Han Solo, No Such Subtitle" });
  assert.equal(res.isError, true);
  assert.equal(
    res.text,
    'Error: No Han Solo has the subtitle "No Such Subtitle". Cards named Han Solo: JTL_017 Han Solo, Never Tell Me the Odds (Leader, cost 5); SHD_013 Han Solo, Worth the Risk (Leader, cost 5); SOR_017 Han Solo, Audacious Smuggler (Leader, cost 6); SOR_198 Han Solo, Reluctant Hero (Unit, cost 7).',
  );
  const none = await callTool(fake.upstream, "get_card", { name: "Han Soloist, Worth the Risk" });
  assert.equal(none.text, "Error: Card not found: Han Soloist, Worth the Risk. Did you mean: Han Solo, Worth the Risk?");
});

test("get_card offers close names for a misspelt name, from one request for swu-db's name list, and picks none", async (t) => {
  const TARFUL = `${API}/cards/search?q=name%3A%22Tarful%22&order=setnumber`;
  const NAMES = `${API}/catalog/card-names`;
  const fake = fakeUpstream(t, { [TARFUL]: json({ total_cards: 0, data: [] }), [NAMES]: fixture("swudb/catalog-card-names.json") });
  const full = await callTool(fake.upstream, "get_card", { name: "Tarful, Fighting From the Shadowlands" });
  assert.equal(full.isError, true);
  assert.equal(full.text, "Error: Card not found: Tarful, Fighting From the Shadowlands. Did you mean: Tarfful, Fighting From the Shadowlands?");
  assert.deepEqual(fake.calls, [TARFUL, NAMES]);
  const bare = await callTool(fake.upstream, "get_card", { name: "Tarful" });
  assert.equal(bare.text, "Error: Card not found: Tarful. Did you mean: Tarfful?");
  const nothing = fakeUpstream(t, {
    [`${API}/cards/search?q=name%3A%22Xqzvw%22&order=setnumber`]: json({ total_cards: 0, data: [] }),
    [NAMES]: fixture("swudb/catalog-card-names.json"),
  });
  assert.equal((await callTool(nothing.upstream, "get_card", { name: "Xqzvw" })).text, "Error: Card not found: Xqzvw.");
  // Without the name list the answer is as before.
  const down = fakeUpstream(t, { [TARFUL]: json({ total_cards: 0, data: [] }), [NAMES]: { status: 503, body: "down" } });
  assert.equal((await callTool(down.upstream, "get_card", { name: "Tarful" })).text, "Error: Card not found: Tarful.");
});

test("get_card by name with an apostrophe and a subtitle searches the part without the apostrophe", async (t) => {
  const SEARCH = `${API}/cards/search?q=name%3A%22s+Firespray%22&order=setnumber`;
  const fake = fakeUpstream(t, {
    [SEARCH]: fixture("swudb/search-s-firespray.json"),
    [`${API}/cards/search?q=type%3Atoken+name%3A%22Credit%22&order=setnumber`]: fixture("swudb/search-token-credit.json"),
  });
  const res = await callTool(fake.upstream, "get_card", { name: "Fett’s Firespray | in pursuit" }); // curly apostrophe
  assert.equal(res.isError, false);
  assert.match(res.text, /^LAW_252 \| Fett's Firespray, In Pursuit \| Unit \|/);
  assert.match(res.text, /\n {4}Token: \S+ \| Credit \|/);
  assert.equal(firstLines(res.text).length, 1);
  const bad = await callTool(fake.upstream, "get_card", { name: "Fett's Firespray, Out of Pursuit" });
  assert.match(bad.text, /^Error: No Fett's Firespray has the subtitle "Out of Pursuit"\. Cards named Fett's Firespray: HMW_053 Fett's Firespray, Settling the Score \(Unit, cost \d+\); JTL_240 .*; LAW_252 .*; SOR_184 .*\.$/);
  assert.doesNotMatch(bad.text, /Relentless/);
  assert.equal(fake.calls[0], SEARCH);
});

test("get_card by a name that itself holds a comma, with or without its subtitle", async (t) => {
  const fake = fakeUpstream(t, {
    [`${API}/cards/search?q=name%3A%22Nevarro+City%22&order=setnumber`]: fixture("swudb/search-nevarro-city.json"),
    [`${API}/cards/search?q=name%3A%22Every+Day%22&order=setnumber`]: fixture("swudb/search-every-day.json"),
  });
  const ids = async (name: string) => firstLines((await callTool(fake.upstream, "get_card", { name })).text).map((l) => l.split(" | ")[0]);
  // A base given without its subtitle, as meta data has it, and with it.
  assert.deepEqual(await ids("Nevarro City, Restored"), ["ASH_020"]);
  assert.deepEqual(await ids("Nevarro City, restored | NEVARRO"), ["ASH_020"]);
  assert.deepEqual(await ids("Nevarro City | Nevarro"), ["SHD_022"]);
  assert.deepEqual(await ids("Every Day, more lies"), ["LAW_204"]);
});

test("get_card by name with any spacing around the comma or pipe, a comma inside the name included", async (t) => {
  const NEVARRO = `${API}/cards/search?q=name%3A%22Nevarro+City%22&order=setnumber`;
  const EVERY_DAY = `${API}/cards/search?q=name%3A%22Every+Day%22&order=setnumber`;
  const fake = fakeUpstream(t, {
    [HAN]: fixture("swudb/search-han-solo.json"),
    [NEVARRO]: fixture("swudb/search-nevarro-city.json"),
    [EVERY_DAY]: fixture("swudb/search-every-day.json"),
  });
  const cases: [string, string, string][] = [
    ["Han Solo,Worth the Risk", "SHD_013", HAN],
    ["Han Solo ,Worth the Risk", "SHD_013", HAN],
    ["Han Solo , Worth the Risk", "SHD_013", HAN],
    ["Han  Solo,   Worth  the Risk", "SHD_013", HAN],
    ["Han Solo |Worth the Risk", "SHD_013", HAN],
    ["Every Day,More Lies", "LAW_204", EVERY_DAY],
    ["Every Day ,  more lies", "LAW_204", EVERY_DAY],
    ["Nevarro City,Restored", "ASH_020", NEVARRO],
    ["Nevarro City ,Restored|Nevarro", "ASH_020", NEVARRO],
    ["Nevarro City,Nevarro", "SHD_022", NEVARRO],
  ];
  for (const [name, id, url] of cases) {
    const res = await callTool(fake.upstream, "get_card", { name });
    assert.equal(res.isError, false, name);
    assert.deepEqual(firstLines(res.text).map((l) => l.split(" | ")[0]), [id], name);
    // The same one search as the well-spaced spelling makes.
    assert.equal(fake.calls.at(-1), url, name);
  }
  assert.deepEqual(fake.calls, cases.map((c) => c[2]));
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

test("search_cards with no match says when the query names an unknown set, type or format", async (t) => {
  const EMPTY = json({ total_cards: 0, data: [] });
  const SETS = `${API}/sets`;
  const q = (query: string) => `${API}/cards/search?${new URLSearchParams({ q: query })}`;
  const fake = fakeUpstream(t, {
    [q("s:hwm type:leader")]: EMPTY,
    [q("set:HMW type:leaders")]: EMPTY,
    [q("s:sorop")]: EMPTY,
    [q("name:zzz format:standard")]: EMPTY,
    [q("name:zzz")]: EMPTY,
    [q("-s:hwm name:zzz")]: EMPTY,
    [SETS]: fixture("swudb/sets-all.json"),
  });
  const main = "Main sets: SOR, SHD, TWI, JTL, LOF, IBH, SEC, LAW, TS26, ASH, HMW, IC27. list_sets lists every set.";
  const set = await callTool(fake.upstream, "search_cards", { query: "s:hwm type:leader" });
  assert.equal(set.isError, false);
  // Worded like get_mechanics' answer to an unknown set.
  assert.equal(set.text, `No cards matched: s:hwm type:leader\nUnknown set code "HWM": swu-db has no such set. ${main}`);
  assert.deepEqual(fake.calls, [q("s:hwm type:leader"), SETS]);
  const type = await callTool(fake.upstream, "search_cards", { query: "set:HMW type:leaders" });
  assert.equal(type.text, "No cards matched: set:HMW type:leaders\ntype:leaders is not a card type; type takes unit, event, upgrade, leader, base, token (singular).");
  // A real set with nothing in normal printings (a promo set) is not called unknown.
  assert.equal((await callTool(fake.upstream, "search_cards", { query: "s:sorop" })).text, "No cards matched: s:sorop");
  const format = await callTool(fake.upstream, "search_cards", { query: "name:zzz format:standard" });
  assert.equal(format.text, "No cards matched: name:zzz format:standard\nformat:standard is not a format; use premier, eternal, future.");
  // No set named, or only a negated one: no hint and no extra request.
  const before = fake.calls.filter((u) => u === SETS).length;
  assert.equal((await callTool(fake.upstream, "search_cards", { query: "name:zzz" })).text, "No cards matched: name:zzz");
  assert.equal((await callTool(fake.upstream, "search_cards", { query: "-s:hwm name:zzz" })).text, "No cards matched: -s:hwm name:zzz");
  assert.equal(fake.calls.filter((u) => u === SETS).length, before);
});
