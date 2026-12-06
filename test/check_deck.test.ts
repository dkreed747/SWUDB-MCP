// check_deck end to end: card pool legality (rotation, suspensions) on top of the deck checks.
// Fixtures are live swu-db responses for these decks, trimmed to the fields the report uses.
import assert from "node:assert/strict";
import { test } from "node:test";
import { API } from "../src/swudb.ts";
import { assertGolden, callTool, fakeUpstream, fixture, hang, json, type Reply } from "./helpers.ts";

const none = json({ total_cards: 0, data: [] });
const OUT = `${API}/cards/search?q=-format%3Apremier*`;
const SUSPENDED = `${API}/cards/search?q=suspended%3Apremier*`;
const REPRINTS = `${API}/cards/search?q=format%3Apremier*`;

// Tarfful (HMW_010) on Origin Tree (HMW_024): 50 cards and a 10-card sideboard, all legal.
const tarfful = {
  name: "Tarfful",
  leader: "HMW_010",
  base: "HMW_024",
  deck: [
    ...["135", "140", "120", "122", "147", "261", "117", "255", "254", "129", "138", "130", "257", "116", "139", "121"].map((n) => ({
      id: `HMW_${n}`,
      count: 3,
    })),
    { id: "HMW_115", count: 2 },
  ],
  sideboard: ["149", "150", "151", "136", "148"].map((n) => ({ id: `HMW_${n}`, count: 2 })),
};

const tarffulRoutes = (out: Reply = fixture("swudb/search-out-tarfful.json"), suspended: Reply = none) => ({
  [`${API}/cards/hmw`]: fixture("swudb/cards-hmw-deck.json"),
  [OUT]: out,
  [SUSPENDED]: suspended,
});

test("check_deck: a legal deck passes the card pool check in three requests", async (t) => {
  const fake = fakeUpstream(t, tarffulRoutes());
  const res = await callTool(fake.upstream, "check_deck", tarfful);
  assert.equal(res.isError, false);
  assert.match(res.text, /^# Tarfful \(Premier check\)\nLEGAL \(not checked: leader or base text that changes deck-building rules\)\n\nLeader: HMW_010 /);
  assert.doesNotMatch(res.text, /ERROR|WARN|SUSPENDED|NOT IN/);
  // One set dump, then one search each for the deck's names that are out of the pool / suspended.
  assert.equal(fake.calls.length, 3);
  assert.equal(fake.calls[0], `${API}/cards/hmw`);
  const searches = fake.calls.slice(1).map((u) => new URL(u).searchParams.get("q") ?? "");
  assert.deepEqual(searches.map((q) => q.split(" (")[0]).sort(), ["-format:premier", "suspended:premier"]);
  // Names with an apostrophe are searched by the part without it (Ben Kenobi's subtitle is not searched).
  assert.match(searches[0], /^\S+ \(name:"Arena Reek" or .*name:"Ben Kenobi" or .* or name:"Tarfful"\)$/);
});

// The whole report of a real 50-card legal deck, its analysis included (card data: swu-db's HMW set).
test("check_deck: the analysis of a legal 50-card deck", async (t) => {
  const res = await callTool(fakeUpstream(t, tarffulRoutes()).upstream, "check_deck", tarfful);
  assert.equal(res.isError, false);
  assertGolden("check_deck_tarfful.txt", res.text);
});

test("check_deck include_text prints rules text under each deck and sideboard row", async (t) => {
  const plain = await callTool(fakeUpstream(t, tarffulRoutes()).upstream, "check_deck", tarfful);
  const res = await callTool(fakeUpstream(t, tarffulRoutes()).upstream, "check_deck", { ...tarfful, include_text: true });
  assert.equal(res.isError, false);
  assert.match(res.text, /\n3x HMW_261 \| Ben Kenobi, Don't Be Afraid \| .* \| stats -2\n {4}When Played: You may exhaust a unit with 3 or less power\. \/ On Attack: /);
  assert.match(res.text, /\n3x HMW_135 \| Arena Reek, .* \| stats 0\n {4}\(no rules text\)\n/);
  assert.match(res.text, /\n## Sideboard\n2x HMW_149 \| Log Trap \| .*\n {4}Attack with a friendly unit\. /);
  // Keyword reminder text is left out (get_mechanics has it); other parentheses stay.
  assert.match(res.text, /\n3x HMW_120 \| Auzituck Avenger \| .*\n {4}Raid 2 \/ Restore 2\n/);
  assert.match(res.text, /\n3x HMW_129 \| Child of Dathomir \| .*\n {4}While you control 3 or more units \(including this one\)/);
  // Without rules text the report is the same rows, one line each.
  const rows = (s: string) => s.split("\n").filter((l) => !l.startsWith("    "));
  assert.deepEqual(rows(res.text), rows(plain.text));
});

test("check_deck names rotated and suspended cards with the reason, in leader, deck and sideboard", async (t) => {
  const fake = fakeUpstream(t, {
    [`${API}/cards/ash`]: fixture("swudb/cards-ash-deck.json"),
    [`${API}/cards/hmw`]: fixture("swudb/cards-hmw-deck.json"),
    [`${API}/cards/sor`]: fixture("swudb/cards-sor-legality.json"),
    [OUT]: fixture("swudb/search-out-bad.json"),
    [SUSPENDED]: fixture("swudb/search-suspended-bad.json"),
    [REPRINTS]: fixture("swudb/search-reprints-bad.json"),
  });
  const res = await callTool(fake.upstream, "check_deck", {
    name: "Bad",
    leader: "ASH_011",
    base: "HMW_024",
    deck: [
      { id: "ASH_052", count: 3 },
      { id: "SOR_113", count: 3 },
      { id: "SOR_237", count: 3 },
      { id: "HMW_135", count: 3 },
    ],
    sideboard: [{ id: "SOR_059", count: 1 }],
  });
  assert.equal(res.isError, false);
  const lines = res.text.split("\n");
  const has = (l: string) => assert.ok(lines.includes(l), `missing line: ${l}\n---\n${res.text}`);
  has("ILLEGAL: 4 problem(s)");
  has("  ERROR: Cad Bane, Still Faster Than You (ASH_011, leader) is suspended in Premier: not allowed while the suspension lasts. Replace it.");
  has("  ERROR: Chimaera, A Frightening Reality (ASH_052, main deck) is suspended in Premier: not allowed while the suspension lasts. Replace it.");
  has("  ERROR: 2-1B Surgical Droid (SOR_059, sideboard) has rotated out of Premier (not in the Premier card pool, no legal reprint). Replace it.");
  // swu-db lists this old printing as not legal although LAW_253 reprints it; the card is legal.
  has("  WARN: Alliance X-Wing (SOR_237) is legal through its reprint LAW_253, but swu-db lists this printing as not Premier-legal; use LAW_253 if a deck site objects.");
  assert.match(res.text, /\nLeader: ASH_011 \| Cad Bane, Still Faster Than You \| .* \| \$0\.08 \| SUSPENDED\n {4}Action/);
  assert.match(res.text, /\n3x ASH_052 \| Chimaera, .* \| OFF-ASPECT \+2 \| SUSPENDED\n/);
  assert.match(res.text, /\n## Sideboard\n1x SOR_059 \| 2-1B Surgical Droid \| .* \| NOT IN PREMIER POOL\n/);
  // An old printing of a card reprinted in a legal set (Homestead Militia, also JTL_113) is legal.
  // Deck rows carry no rarity or price (get_card has both); the leader's row above keeps them.
  assert.match(res.text, /\n3x SOR_113 \| Homestead Militia \| [^\n$]* \| stats -1\n/);
  assert.doesNotMatch(res.text, /\n3x SOR_113 .*\| Common \|/);
  assert.doesNotMatch(res.text, /SOR_113,|SOR_113\)/);
  // The reprint search asks only about the printings flagged as out of the pool.
  const reprintQ = fake.calls.map((u) => new URL(u).searchParams.get("q")).find((q) => q?.startsWith("format:"));
  assert.equal(reprintQ, 'format:premier (name:"2-1B Surgical Droid" or name:"Alliance X-Wing")');
  assert.equal(fake.calls.length, 6);
});

for (const [what, reply, reason] of [
  ["fails", { status: 502, body: "Internal server error" } as Reply, /swu-db 502: Internal server error/],
  ["times out", hang(), /swu-db\.com did not respond within 0\.05 seconds/],
] as const) {
  test(`check_deck says legality was not checked when the lookup ${what}, and still reports the rest`, async (t) => {
    const fake = fakeUpstream(t, tarffulRoutes(reply), { timeoutMs: 50 });
    const res = await callTool(fake.upstream, "check_deck", tarfful);
    assert.equal(res.isError, false);
    assert.match(
      res.text,
      /^# Tarfful \(Premier check\)\nNOT FULLY CHECKED: no problems found, but Premier rotation and suspensions were not checked\n {2}WARN: Premier rotation and suspensions were NOT checked: the lookup failed \(/,
    );
    assert.match(res.text, reason);
    assert.doesNotMatch(res.text, /LEGAL by the checks/);
    assert.match(res.text, /\nMain deck: 50 cards \| Sideboard: 10\n/);
    assert.match(res.text, /\n## Main deck\n3x HMW_135 /);
    const exported = await callTool(fakeUpstream(t, tarffulRoutes(reply), { timeoutMs: 50 }).upstream, "check_deck", { ...tarfful, export: true });
    assert.match(exported.text, /\n## SWUDB import JSON\n\{"metadata"/);
  });
}

test("check_deck stays ILLEGAL for other problems when the legality lookup fails", async (t) => {
  const fake = fakeUpstream(t, tarffulRoutes(none, { status: 500, body: "oops" }));
  const res = await callTool(fake.upstream, "check_deck", { ...tarfful, deck: tarfful.deck.slice(1) });
  assert.match(res.text, /\nILLEGAL: 1 problem\(s\)\n {2}ERROR: Main deck has 47 cards; .*\n {2}WARN: Premier rotation and suspensions were NOT checked: /);
});

test("check_deck checks an Eternal list against the Eternal pool", async (t) => {
  const fake = fakeUpstream(t, {
    [`${API}/cards/hmw`]: fixture("swudb/cards-hmw-deck.json"),
    [`${API}/cards/search?q=-format%3Aeternal*`]: none,
    [`${API}/cards/search?q=suspended%3Aeternal*`]: none,
  });
  const res = await callTool(fake.upstream, "check_deck", { ...tarfful, format: "eternal" });
  assert.match(res.text, /^# Tarfful \(Eternal check\)\nLEGAL \(/);
  assert.doesNotMatch(res.text, /Premier/);
});

// The Tarfful deck again, partly by name in every accepted form, mixed with ids.
const tarffulByName = {
  ...tarfful,
  leader: "tarfful",
  base: "Origin Tree", // a bare base name; swu-db has it as "Origin Tree, Kashyyyk"
  deck: [
    { id: "HMW_135", count: 3 },
    { name: "Assault Frigate", count: 3 },
    { id: "hmw-120", count: 3 },
    { id: "Boga, Loyal Varactyl", count: 3 },
    { id: "HMW_147", count: 3 },
    { id: "Ben Kenobi, Don’t Be Afraid", count: 3 }, // curly apostrophe; swu-db has a straight one
    { id: "chewbacca | resourceful wookiee", count: 3 },
    { id: "HMW_255", count: 3 },
    { id: "HMW_254", count: 3 },
    { id: "HMW_129", count: 3 },
    { id: "Commander Gree", count: 3 },
    { id: "HMW_130", count: 3 },
    { id: "EWOK ARCHERS", count: 3 },
    { name: "Ewok Brigade", count: 3 },
    { id: "HMW_139", count: 3 },
    { id: "Hijacked AT-ST", count: 3 },
    { id: "Leia Organa | These are My Friends", count: 2 },
  ],
  sideboard: [
    { id: "Log Trap", count: 2 },
    { id: "HMW_150", count: 2 },
    { id: "Overgrowth", count: 2 },
    { name: "Lifetree Caravan", count: 2 },
    { id: "Local Support", count: 2 },
  ],
};
const NAMES = `${API}/cards/search?q=%28name*`;
const importJson = (text: string) => text.slice(text.indexOf("## SWUDB import JSON"));

test("check_deck accepts names in every form, mixed with ids, and shows the ids they became", async (t) => {
  const byId = await callTool(fakeUpstream(t, tarffulRoutes()).upstream, "check_deck", { ...tarfful, export: true });
  const fake = fakeUpstream(t, { ...tarffulRoutes(), [NAMES]: fixture("swudb/search-names-tarfful.json") });
  const res = await callTool(fake.upstream, "check_deck", { ...tarffulByName, export: true });
  assert.equal(res.isError, false);
  // Same cards as the deck given by id: same report, same import JSON.
  assert.equal(res.text, byId.text);
  assert.match(importJson(res.text), /"leader":\{"id":"HMW_010","count":1\},"base":\{"id":"HMW_024","count":1\},"deck":\[\{"id":"HMW_135","count":3\},\{"id":"HMW_140","count":3\},/);
  assert.match(res.text, /\n3x HMW_261 \| Ben Kenobi, Don't Be Afraid \|/);
  assert.match(res.text, /\n3x HMW_117 \| Chewbacca, Resourceful Wookiee \|/);
  // One search for all 15 names next to the one set fetch, then the two legality searches.
  assert.equal(fake.calls.length, 4);
  const q = new URL(fake.calls.find((u) => u.includes("q=%28name")) ?? "").searchParams.get("q");
  assert.match(q ?? "", /^\(name:"tarfful" or name:"Origin Tree" or name:"Assault Frigate" or name:"Boga" or name:"Ben Kenobi" or /);
});

test("check_deck accepts names in deck_json too", async (t) => {
  const fake = fakeUpstream(t, { ...tarffulRoutes(), [NAMES]: fixture("swudb/search-names-tarfful.json") });
  const { name, ...deck } = tarffulByName;
  const res = await callTool(fake.upstream, "check_deck", { deck_json: JSON.stringify({ metadata: { name }, ...deck }), export: true });
  assert.match(res.text, /^# Tarfful \(Premier check\)\nLEGAL \(/);
  assert.match(importJson(res.text), /"leader":\{"id":"HMW_010","count":1\},"base":\{"id":"HMW_024","count":1\}/);
});

test("check_deck accepts names with any spacing around the comma or pipe, a comma inside the name included", async (t) => {
  const data = ["search-han-solo", "search-nevarro-city", "search-every-day"].flatMap((f) => JSON.parse(fixture(`swudb/${f}.json`).body).data);
  const routes = () => ({ [NAMES]: json({ total_cards: data.length, data }), [OUT]: none, [SUSPENDED]: none });
  const deck = (leader: string, base: string, event: string, sideEvent: string) => ({
    name: "Spacing",
    leader,
    base,
    deck: [{ id: event, count: 3 }],
    sideboard: [{ name: sideEvent, count: 1 }],
  });
  const wellSpaced = fakeUpstream(t, routes());
  const want = await callTool(wellSpaced.upstream, "check_deck", deck("Han Solo, Worth the Risk", "Nevarro City, Restored", "Every Day, More Lies", "Every Day, More Lies"));
  assert.match(want.text, /\nLeader: SHD_013 \| Han Solo, Worth the Risk \|/);
  assert.match(want.text, /\nBase: ASH_020 \| Nevarro City, Restored, Nevarro \|/);
  assert.match(want.text, /\n3x LAW_204 \| Every Day, More Lies \|/);
  for (const args of [
    deck("Han Solo,Worth the Risk", "Nevarro City,Restored", "Every Day,More Lies", "Every Day ,More Lies"),
    deck("Han Solo , Worth the Risk", "Nevarro City ,Restored|Nevarro", "Every  Day , More Lies", "Every Day,  More Lies"),
    deck("Han  Solo |Worth the Risk", "Nevarro City,Restored | Nevarro", "Every Day,More Lies", "Every Day,More Lies"),
  ]) {
    const fake = fakeUpstream(t, routes());
    const res = await callTool(fake.upstream, "check_deck", args);
    assert.equal(res.text, want.text, args.leader);
    // The same searches as the well-spaced spelling (in the same letter case): no extra request, no other term.
    assert.deepEqual(fake.calls, wellSpaced.calls, args.leader);
  }
});

test("check_deck prices the whole deck with leader and base, and names the cards that carry the cost", async (t) => {
  const res = await callTool(fakeUpstream(t, tarffulRoutes()).upstream, "check_deck", tarfful);
  const line =
    "Price (estimate, swu-db market, USD): $27.74 for the whole deck with leader and base (main $25.55, sideboard $2.06, leader + base $0.13). Priciest: 3x Hijacked AT-ST $6.81 (25%); 3x C-3P0, Captivating Storyteller $6.12 (22%).";
  assert.ok(res.text.split("\n").includes(line), res.text);
  // The summary keeps the same line.
  const summary = await callTool(fakeUpstream(t, tarffulRoutes()).upstream, "check_deck", { ...tarfful, detail: "summary" });
  assert.ok(summary.text.split("\n").includes(line));
  // prices: true puts each row's market price back, before its stats; rows have none otherwise.
  assert.doesNotMatch(res.text, /\n3x HMW_121 .*\$/);
  const priced = await callTool(fakeUpstream(t, tarffulRoutes()).upstream, "check_deck", { ...tarfful, prices: true });
  assert.match(priced.text, /\n3x HMW_121 \| Hijacked AT-ST \| .*, WALKER \| \$2\.27 \| stats \+2\n/);
  assert.match(priced.text, /\n## Sideboard\n2x HMW_149 \| Log Trap \| .* \| TRICK \| \$0\.25\n/);
});

test("check_deck: ambiguous and unknown names list what to use instead; id-shaped names and bare base names resolve", async (t) => {
  const fake = fakeUpstream(t, {
    [`${API}/cards/hmw`]: fixture("swudb/cards-hmw-deck.json"),
    [`${API}/cards/ig`]: none, // "IG-88" reads like set IG, card 88; there is no such set
    [`${API}/cards/ig/88`]: fixture("swudb/card-not-found.json", 404),
    [NAMES]: fixture("swudb/search-names-problems.json"),
    [`${API}/cards/search?q=name%3A%22IG-88%22*`]: fixture("swudb/search-ig-88.json"),
    [OUT]: fixture("swudb/search-out-problems.json"),
    [SUSPENDED]: none,
    [REPRINTS]: fixture("swudb/search-reprints-problems.json"),
    [`${API}/catalog/card-names`]: fixture("swudb/catalog-card-names.json"),
    // The close names' cards: swu-db's search for "Chewbacca" also finds Chewbacca's Bowcaster.
    [`${API}/cards/search?q=name%3A%22Chewbacca%22&order=setnumber`]: fixture("swudb/search-names-problems.json"),
  });
  const res = await callTool(fake.upstream, "check_deck", {
    name: "Problems",
    leader: "IG-88",
    base: "Sundari",
    deck: [
      { id: "Chewbacca", count: 3 },
      { id: "Ewok", count: 1 },
      { id: "Chewbaca", count: 1 },
      { id: "HMW_135", count: 3 },
    ],
    export: true,
  });
  assert.equal(res.isError, false);
  const lines = res.text.split("\n");
  const has = (l: string) => assert.ok(lines.includes(l), `missing line: ${l}\n---\n${res.text}`);
  // A bare name picks the card that fits where it is used: IG-88 the leader, Sundari the base.
  assert.match(res.text, /\nLeader: SOR_012 \| IG-88, Ruthless Bounty Hunter \| Leader \|/);
  assert.match(res.text, /\nBase: TWI_020 \| Sundari, Mandalore \| Base \|/);
  // Seven Chewbacca units: the leaders of that name are left out, since this is the main deck.
  has(
    '  ERROR: "Chewbacca" matches 7 different cards; give one of these ids instead: HMW_117 Chewbacca, Resourceful Wookiee (Unit, cost 3); IBH_003 Chewbacca, Rrruuuurrr (Unit, cost 5); IC27_162 Chewbacca, Cool Backpack (Unit, cost 6); JTL_103 Chewbacca, Faithful First Mate (Unit, cost 5); LAW_034 Chewbacca, Mighty Rescuer (Unit, cost 4); SHD_050 Chewbacca, Pykesbane (Unit, cost 8); SOR_196 Chewbacca, Loyal Companion (Unit, cost 5).',
  );
  has(
    '  ERROR: No card named "Ewok". Similar names: ASH_166 Ewok Warrior (Unit, cost 2); HMW_116 Ewok Brigade (Unit, cost 2); HMW_177 Adamant Ewoks (Unit, cost 2); HMW_257 Ewok Archers (Unit, cost 3). Check the spelling, or give the card\'s id.',
  );
  // A name no search found gets close names from swu-db's name list: offered, not substituted.
  // A bare close name stands for its cards, with ids: the ones that can go in the main deck.
  has(
    '  ERROR: No card named "Chewbaca". Did you mean: HMW_117 Chewbacca, Resourceful Wookiee (Unit, cost 3); IBH_003 Chewbacca, Rrruuuurrr (Unit, cost 5); IC27_162 Chewbacca, Cool Backpack (Unit, cost 6); JTL_103 Chewbacca, Faithful First Mate (Unit, cost 5); LAW_034 Chewbacca, Mighty Rescuer (Unit, cost 4); SHD_050 Chewbacca, Pykesbane (Unit, cost 8); and 2 more? Check the spelling, or give the card\'s id.',
  );
  assert.equal(fake.calls.filter((u) => u.endsWith("/catalog/card-names")).length, 1);
  // Unresolved names stay out of the import JSON, which takes ids only.
  assert.match(
    importJson(res.text),
    /"leader":\{"id":"SOR_012","count":1\},"base":\{"id":"TWI_020","count":1\},"deck":\[\{"id":"HMW_135","count":3\}\],/,
  );
});

test("check_deck and compare_deck: a misspelt leader is offered as leader cards with ids (live Mace Windu data)", async (t) => {
  // Live: "Mace Windoo" was offered "Mace Windu" (itself ambiguous: two leaders) and "Mace Windu's
  // Lightsaber" (not a leader). The catalog and search fixtures are swu-db's live answers, trimmed.
  const fake = fakeUpstream(t, {
    ...tarffulRoutes(),
    [`${API}/cards/search?q=name%3A%22Mace+Windoo%22&order=setnumber`]: none,
    [`${API}/cards/search?q=name%3A%22Mace+Windu%22&order=setnumber`]: fixture("swudb/search-mace-windu.json"),
    [`${API}/catalog/card-names`]: fixture("swudb/catalog-card-names.json"),
  });
  const leaderProblem = async (leader: string) => {
    const res = await callTool(fake.upstream, "check_deck", { ...tarfful, leader });
    return res.text.split("\n").find((l) => l.startsWith("  ERROR: Leader:"));
  };
  const BACKUP = "IC27_004 Mace Windu, Here With Backup (Leader, cost 6)";
  const VAAPAD = "TWI_013 Mace Windu, Vaapad Form Master (Leader, cost 7)";
  assert.equal(
    await leaderProblem("Mace Windoo, Here with Bakup"),
    `  ERROR: Leader: No card named "Mace Windoo, Here with Bakup". Did you mean: ${BACKUP}? Check the spelling, or give the card's id.`,
  );
  assert.equal(
    await leaderProblem("Mace Windoo"),
    `  ERROR: Leader: No card named "Mace Windoo". Did you mean: ${BACKUP}; ${VAAPAD}? Check the spelling, or give the card's id.`,
  );
  // The name is right, so the first search finds the cards: listed as similar names.
  assert.equal(
    await leaderProblem("Mace Windu, Here with Bakup"),
    `  ERROR: Leader: No card named "Mace Windu, Here with Bakup". Similar names: ${BACKUP}; ${VAAPAD}. Check the spelling, or give the card's id.`,
  );
  const compare = await callTool(fake.upstream, "compare_deck", { ...tarfful, leader: "Mace Windoo" });
  assert.equal(
    compare.text,
    `Error: Leader: No card named "Mace Windoo". Did you mean: ${BACKUP}; ${VAAPAD}? Check the spelling, or give the card's id.`,
  );
});

test("check_deck with a leader that did not resolve: no aspect-dependent lines, no import JSON with an invented id", async (t) => {
  const fake = fakeUpstream(t, {
    ...tarffulRoutes(),
    [`${API}/cards/search?q=name%3A%22Mace+Windoo%22&order=setnumber`]: none,
    [`${API}/cards/search?q=name%3A%22Mace+Windu%22&order=setnumber`]: fixture("swudb/search-mace-windu.json"),
    [`${API}/catalog/card-names`]: fixture("swudb/catalog-card-names.json"),
  });
  const res = await callTool(fake.upstream, "check_deck", { ...tarfful, leader: "Mace Windoo, Here with Bakup" });
  assert.equal(res.isError, false, res.text);
  // Against the base alone, Command cards would all look off-aspect: no penalties are claimed.
  assert.doesNotMatch(res.text, /OFF-ASPECT|aspect penalty\.|Play-cost curve|Off-aspect:|Splash targets|Turn-1 units|Top end|MACE WINDOO/);
  assert.match(
    res.text,
    /\nAspects unknown: the leader was not found, so aspect penalties, the play-cost curve, splash targets \(off-aspect cards\), turn-1 units and the top end are left out\.\n/,
  );
  // Aspect-independent lines stay; the printed curve is the only curve here.
  assert.match(res.text, /\nCost curve \(printed cost\): /);
  assert.match(res.text, /\nTypes: Unit: /);
  // No pointer to an export that could not be made.
  assert.doesNotMatch(res.text, /SWUDB import JSON/);
  assertGolden("check_deck_unknown_leader.txt", res.text);
  const exported = await callTool(fake.upstream, "check_deck", { ...tarfful, leader: "Mace Windoo, Here with Bakup", export: true });
  assert.match(exported.text, /\n## SWUDB import JSON\nLeft out: the leader was not found, and an import needs real ids\. Fix it and run check_deck again\.$/);
});

test("check_deck export: the SWUDB import JSON only when asked, a one-line pointer otherwise", async (t) => {
  const plain = await callTool(fakeUpstream(t, tarffulRoutes()).upstream, "check_deck", tarfful);
  assert.match(plain.text, /\n\nSWUDB import JSON: call again with export: true\.$/);
  assert.doesNotMatch(plain.text, /"metadata"/);
  const res = await callTool(fakeUpstream(t, tarffulRoutes()).upstream, "check_deck", { ...tarfful, export: true });
  const json = JSON.parse(res.text.split("\n## SWUDB import JSON\n")[1]);
  assert.deepEqual(json.leader, { id: "HMW_010", count: 1 });
  assert.equal(json.deck.reduce((a: number, e: { count: number }) => a + e.count, 0), 50);
  assert.equal(json.sideboard.length, 5);
  // Everything before the export is the same report.
  assert.equal(res.text.split("\n\n## SWUDB import JSON\n")[0], plain.text.replace(/\n\nSWUDB import JSON: .*$/, ""));
});

test("check_deck detail: summary keeps the verdict and the numbers, without rows, leader text and the 4+ listing", async (t) => {
  const full = await callTool(fakeUpstream(t, tarffulRoutes()).upstream, "check_deck", tarfful);
  const res = await callTool(fakeUpstream(t, tarffulRoutes()).upstream, "check_deck", { ...tarfful, detail: "summary" });
  assert.equal(res.isError, false);
  assert.match(res.text, /^# Tarfful \(Premier check, summary\)\nLEGAL \(.*\)\n\nLeader: HMW_010 Tarfful, Fighting From the Shadowlands \| Base: HMW_024 Origin Tree, Kashyyyk\n/);
  assert.doesNotMatch(res.text, /## Main deck|## Sideboard|Units costing 4\+|Keywords:|Top traits:|\n {4}[A-Z(]/);
  // Every numeric line of the full report is in the summary, unchanged.
  for (const prefix of ["Aspects provided:", "Main deck:", "Play-cost curve", "  cost ", "Types:", "Splash targets", "Sideboard off-aspect:", "Turn-1 units", "Top end", "Copies:", "Run at 1x", "Unit stats", "Price ("]) {
    const line = full.text.split("\n").find((l) => l.startsWith(prefix));
    assert.ok(line, prefix);
    assert.ok(res.text.split("\n").includes(line), prefix);
  }
  assert.ok(res.text.length < full.text.length / 2, `${res.text.length} of ${full.text.length}`);
  // Problems stay in a summary.
  const bad = await callTool(fakeUpstream(t, tarffulRoutes()).upstream, "check_deck", { ...tarfful, deck: tarfful.deck.slice(1), detail: "summary" });
  assert.match(bad.text, /\nILLEGAL: 1 problem\(s\)\n {2}ERROR: Main deck has 47 cards; /);
});

test("check_deck rejects a card entry with neither id nor name", async (t) => {
  const res = await callTool(fakeUpstream(t, {}).upstream, "check_deck", {
    leader: "HMW_010",
    base: "HMW_024",
    deck: [{ count: 3 }],
  });
  assert.deepEqual(res, { text: 'Error: Each card entry needs an id or a name: {"count":3}.', isError: true });
});
