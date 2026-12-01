// get_mechanics: a set's keywords and tokens, or one keyword. Fixtures are real swu-db responses
// trimmed to a few cards; the wave fixtures are the searches the tool made against those cards.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Card } from "../src/deck.ts";
import { keywordsOf, keywordTerm, mainSets, pickReminder, remindersOn } from "../src/mechanics.ts";
import { API } from "../src/swudb.ts";
import { assertGolden, callTool, fakeUpstream, fixture, hang, json } from "./helpers.ts";

const q = (query: string) => `${API}/cards/search?${new URLSearchParams({ q: query })}`;
const cards = (name: string): Card[] =>
  JSON.parse(readFileSync(new URL(`./fixtures/swudb/${name}`, import.meta.url), "utf8")).data;
const byId = (cs: Card[], id: string) => cs.find((c) => `${c.Set}_${c.Number}` === id) as Card;

// The exact requests for HMW: three at once, then the oldest main set, then every other earlier
// main set for the keywords SOR did not have. This pins the request budget.
const HMW_CALLS = [
  `${API}/sets`,
  q("s:hmw"),
  q("type:token"),
  q("s:sor (k:raid or k:fortify or k:restore or k:hidden or k:sentinel)"),
  q("(s:shd or s:twi or s:jtl or s:lof or s:ibh or s:sec or s:law or s:ts26 or s:ash) (k:fortify or k:hidden)"),
];
const hmwRoutes = {
  [HMW_CALLS[0]]: fixture("swudb/sets-all.json"),
  [HMW_CALLS[1]]: fixture("swudb/mech-s-hmw.json"),
  [HMW_CALLS[2]]: fixture("swudb/mech-tokens.json"),
  [HMW_CALLS[3]]: fixture("swudb/mech-hmw-sor.json"),
  [HMW_CALLS[4]]: fixture("swudb/mech-hmw-rest.json"),
};

test("a set that introduced a keyword: HMW and Fortify", async (t) => {
  const fake = fakeUpstream(t, hmwRoutes);
  const res = await callTool(fake.upstream, "get_mechanics", { set: "HMW" });
  assert.equal(res.isError, false);
  assert.deepEqual(fake.calls.slice(0, 3).sort(), HMW_CALLS.slice(0, 3).sort());
  assert.deepEqual(fake.calls.slice(3), HMW_CALLS.slice(3));
  assert.match(
    res.text,
    /Keywords new in HMW \(no card in an earlier main set has them\):\n- Fortify, 3 card\(s\); reminder text quoted from HMW_081 Alliance Shield Generator: "Fortify \(Attach this to your base, not a unit\.\)"\n\n/,
  );
  assert.match(res.text, /\n- Hidden \(first in LOF\), 1 card\(s\);/);
  assert.match(res.text, /\n- Raid \(first in SOR\), 2 card\(s\); reminder text quoted from HMW_052 A'Koba: "Raid 1 \(This unit gets \+1\/\+0 while attacking\.\)"/);
  // Beast is printed three times (T03-T05) and listed once; Weakness is new, Shield is not.
  assert.equal(res.text.match(/\| Beast \|/g)?.length, 1);
  assert.match(res.text, /- HMW_T03 \| Beast \| Token Unit \| 3\/3 \| CREATURE \| new in HMW \| same token as HMW_T04, HMW_T05:/);
  assert.match(res.text, /- HMW_T02 \| Weakness .*\| new in HMW:/);
  assert.match(res.text, /- HMW_T01 \| Shield .*\| also in earlier sets \(first in SOR\):/);
  assert.match(res.text, /Derived from swu-db card data at request time/);
  assertGolden("get_mechanics.txt", res.text);
});

test("set codes work in any letter case and ask upstream the same thing", async (t) => {
  const fake = fakeUpstream(t, hmwRoutes);
  const upper = await callTool(fake.upstream, "get_mechanics", { set: "HMW" });
  const lower = await callTool(fake.upstream, "get_mechanics", { set: " hmw " });
  const mixed = await callTool(fake.upstream, "get_mechanics", { set: "Hmw" });
  assert.equal(lower.text, upper.text);
  assert.equal(mixed.text, upper.text);
  assert.equal(new Set(fake.calls).size, HMW_CALLS.length);
});

test("a set that introduced no keyword: LAW", async (t) => {
  const calls = [
    `${API}/sets`,
    q("s:law"),
    q("type:token"),
    q("s:sor (k:sentinel or k:raid or k:hidden)"),
    q("(s:shd or s:twi or s:jtl or s:lof or s:ibh or s:sec) k:hidden"),
  ];
  const files = ["sets-all.json", "mech-s-law.json", "mech-tokens.json", "mech-law-sor.json", "mech-law-rest.json"];
  const fake = fakeUpstream(t, Object.fromEntries(calls.map((u, i) => [u, fixture(`swudb/${files[i]}`)])));
  const res = await callTool(fake.upstream, "get_mechanics", { set: "law" });
  assert.equal(res.isError, false);
  assert.deepEqual(fake.calls.slice(3), calls.slice(3));
  assert.match(res.text, /Keywords new in LAW \(no card in an earlier main set has them\):\n- none\n/);
  assert.match(res.text, /\n- Hidden \(first in LOF\), 1 card\(s\);/);
  assert.match(res.text, /- LAW_T01 \| Credit \| Credit Token \| SUPPLY \| new in LAW: "While paying resources/);
});

test("the first main set makes no requests for earlier sets", async (t) => {
  const sor = cards("mech-hmw-sor.json").filter((c) => c.Set === "SOR");
  const fake = fakeUpstream(t, {
    [`${API}/sets`]: fixture("swudb/sets-all.json"),
    [q("s:sor")]: json({ total_cards: sor.length, data: sor }),
    [q("type:token")]: fixture("swudb/mech-tokens.json"),
  });
  const res = await callTool(fake.upstream, "get_mechanics", { set: "SOR" });
  assert.equal(fake.calls.length, 3);
  assert.match(res.text, /Keywords new in SOR \(SOR is the first main set, so every keyword it uses is new\):\n- /);
});

test("reminder text: valued keywords, and cards that print the keyword without it", () => {
  const hmw = cards("mech-s-hmw.json");
  // HMW_037 prints "Fortify" with no parenthetical; the quote comes from a card that has one.
  assert.deepEqual(remindersOn(byId(hmw, "HMW_037"), "Fortify"), []);
  const r = pickReminder([byId(hmw, "HMW_037"), byId(hmw, "HMW_081")], "Fortify");
  assert.equal(r?.line, "Fortify (Attach this to your base, not a unit.)");
  assert.equal(`${r?.card.Set}_${r?.card.Number}`, "HMW_081");
  // The value stays in the quote; it is only ignored when grouping wordings.
  const raid = remindersOn(byId(hmw, "HMW_052"), "Raid");
  assert.deepEqual(
    raid.map((x) => [x.line, x.wording]),
    [["Raid 1 (This unit gets +1/+0 while attacking.)", "this unit gets +#/+# while attacking."]],
  );
  // A keyword is matched at the start of a line only, not inside other text.
  const fake = { Set: "X", Number: "1", Name: "x", Type: "Unit", FrontText: "Bounty - Draw a card. (When this unit is defeated or captured, your opponent collects its bounty.)\nThis unit gains Raid 2. (It gets +2/+0.)" };
  assert.equal(remindersOn(fake, "Bounty")[0]?.line.startsWith("Bounty - Draw a card."), true);
  assert.deepEqual(remindersOn(fake, "Raid"), []);
  assert.equal(pickReminder([fake], "Sentinel"), undefined);
});

test("the junk keywords Keyword and Keywords are ignored", async (t) => {
  const kw = cards("mech-k-keyword.json");
  assert.deepEqual(keywordsOf(byId(kw, "JTL_047")), ["Grit", "Restore", "Sentinel", "Shielded"]);
  assert.deepEqual(keywordsOf(byId(kw, "JTL_053")), ["Sentinel"]);
  const fake = fakeUpstream(t, {
    [`${API}/sets`]: fixture("swudb/sets-all.json"),
    [q("k:keyword")]: fixture("swudb/mech-k-keyword.json"),
    [`${API}/catalog/keywords`]: fixture("swudb/mech-catalog-keywords.json"),
  });
  const res = await callTool(fake.upstream, "get_mechanics", { keyword: "Keyword" });
  assert.equal(res.isError, true);
  assert.equal(
    res.text,
    'Error: No keyword "Keyword" on any card. Keywords swu-db lists: Ambush, Bounty, Coordinate, Exploit, Fortify, Grit, Hidden, Overwhelm, Piloting, Plot, Raid, Restore, Saboteur, Sentinel, Shielded, Smuggle, Support.',
  );
});

test("a keyword on its own: first set, reminder text, other wordings, counts per set", async (t) => {
  const fake = fakeUpstream(t, {
    [`${API}/sets`]: fixture("swudb/sets-all.json"),
    [q("k:fortify")]: fixture("swudb/mech-k-fortify.json"),
  });
  const res = await callTool(fake.upstream, "get_mechanics", { keyword: "FORTIFY" });
  assert.equal(res.isError, false);
  assert.deepEqual(fake.calls.sort(), [`${API}/sets`, q("k:fortify")].sort());
  assertGolden("get_mechanics_keyword.txt", res.text);
  // A value or cost after the keyword is dropped: "Raid 2" asks for Raid.
  const again = await callTool(fake.upstream, "get_mechanics", { keyword: "Fortify (attach this...)" });
  assert.equal(again.text, res.text);
});

test("an unknown keyword suggests the keywords it is part of", async (t) => {
  const fake = fakeUpstream(t, {
    [`${API}/sets`]: fixture("swudb/sets-all.json"),
    [q("k:fort")]: fixture("swudb/mech-k-fortify.json"),
  });
  const res = await callTool(fake.upstream, "get_mechanics", { keyword: "fort" });
  assert.deepEqual(res, { isError: true, text: 'Error: No keyword "fort". Did you mean: Fortify?' });
});

test("unknown set codes and promo sets name the main sets", async (t) => {
  const fake = fakeUpstream(t, {
    [`${API}/sets`]: fixture("swudb/sets-all.json"),
    [q("s:xyz")]: json({ total_cards: 0, data: [] }),
    [q("s:hmwp")]: json({ total_cards: 0, data: [] }),
    [q("type:token")]: fixture("swudb/mech-tokens.json"),
  });
  const mains = "SOR, SHD, TWI, JTL, LOF, IBH, SEC, LAW, TS26, ASH, HMW, IC27";
  assert.deepEqual(await callTool(fake.upstream, "get_mechanics", { set: "xyz" }), {
    isError: true,
    text: `Error: Unknown set code "xyz". Main sets: ${mains}. list_sets lists every set.`,
  });
  assert.deepEqual(await callTool(fake.upstream, "get_mechanics", { set: "HMWP" }), {
    isError: true,
    text: `Error: HMWP (Homeworlds - OP Promo) is not a main set; it is a promo set for HMW. get_mechanics covers main sets: ${mains}.`,
  });
  const bad = await callTool(fake.upstream, "get_mechanics", { set: "s:hmw or" });
  assert.equal(bad.isError, true);
  assert.match(bad.text, /is not a set code/);
});

test("set or keyword, exactly one", async (t) => {
  const fake = fakeUpstream(t, {});
  assert.deepEqual(await callTool(fake.upstream, "get_mechanics", {}), {
    isError: true,
    text: 'Error: Give set (e.g. "HMW") or keyword (e.g. "Fortify").',
  });
  assert.deepEqual(await callTool(fake.upstream, "get_mechanics", { set: "HMW", keyword: "Raid" }), {
    isError: true,
    text: "Error: Give set or keyword, not both.",
  });
  assert.deepEqual(fake.calls, []);
});

test("upstream failures and timeouts are reported as errors", async (t) => {
  const down = fakeUpstream(t, { [`${API}/*`]: { status: 503, body: "Service Unavailable" } });
  const res = await callTool(down.upstream, "get_mechanics", { set: "HMW" });
  assert.equal(res.isError, true);
  assert.match(res.text, /^Error: swu-db 503: Service Unavailable/);
  // A failure in a later search fails the call rather than calling every keyword new.
  const late = fakeUpstream(t, { ...hmwRoutes, [HMW_CALLS[4]]: { status: 500, body: "Internal server error" } });
  const res2 = await callTool(late.upstream, "get_mechanics", { set: "HMW" });
  assert.equal(res2.isError, true);
  assert.match(res2.text, /^Error: swu-db 500/);

  const slow = fakeUpstream(t, { [`${API}/*`]: hang() }, { timeoutMs: 20 });
  for (const args of [{ set: "HMW" }, { keyword: "Fortify" }]) {
    assert.deepEqual(await callTool(slow.upstream, "get_mechanics", args), {
      isError: true,
      text: "Error: swu-db.com did not respond within 0.02 seconds; it may be slow or briefly down. Retrying shortly is reasonable.",
    });
  }
});

test("helpers: main sets by release date, k: terms safe inside an or-group", () => {
  const sets = JSON.parse(readFileSync(new URL("./fixtures/swudb/sets-all.json", import.meta.url), "utf8"));
  const main = mainSets(Array.isArray(sets) ? sets : sets.data);
  assert.deepEqual(
    main.map((s) => s.id),
    ["SOR", "SHD", "TWI", "JTL", "LOF", "IBH", "SEC", "LAW", "TS26", "ASH", "HMW", "IC27"],
  );
  assert.equal(keywordTerm("Fortify"), "k:fortify");
  assert.equal(keywordTerm("Rebel's Ploy"), "k:rebel");
});
