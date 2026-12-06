// compare_deck: the pure comparison (reprints, main deck / sideboard crossover, copy counts) and
// the tool over an in-memory MCP round trip, against the Tarfful archetype detail fixture. Its
// swu-db card lookups are served from the trimmed name-search fixture, split into sets here.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { compareSection, deckCards, fieldCards, registerCompareTool, usualCopies } from "../src/compare.ts";
import type { Card } from "../src/deck.ts";
import { API, asCards } from "../src/swudb.ts";
import { clearMetaMemo, META_API } from "../src/swumetastats.ts";
import type { Upstream } from "../src/upstream.ts";
import { assertGolden, fakeUpstream, fixture, json, listTools, type Reply, type ToolResult } from "./helpers.ts";

beforeEach(() => clearMetaMemo());

// ---- The pure comparison ---------------------------------------------------------------------

const card = (set: string, num: string, Name: string, Subtitle?: string, VariantType = "Normal"): Card => ({
  Set: set,
  Number: num,
  Name,
  Subtitle,
  Type: "Unit",
  VariantType,
});
const use = (cardName: string, raw3: number, raw2: number, raw1: number) => ({ cardName, raw3, raw2, raw1 });

const CARDS = new Map(
  [
    card("SOR", "010", "Darth Vader", "Dark Lord"),
    card("SOR", "300", "Darth Vader", "Dark Lord", "Hyperspace"),
    card("TWI", "200", "Darth Vader", "Dark Lord"),
    card("SOR", "095", "Battlefield Marine"),
    card("SOR", "128", "Death Star Stormtrooper"),
    card("SOR", "129", "Admiral Ozzel", "Overconfident"),
  ].map((c) => [`${c.Set}_${c.Number}`, c]),
);

test("deckCards merges reprints and variants by name and subtitle, main deck and sideboard apart", () => {
  const { cards, unknown } = deckCards(
    {
      leader: "SOR_001",
      base: "SOR_020",
      deck: [
        { id: "SOR_010", count: 1 },
        { id: "sor-300", count: 1 },
        { id: "SOR_095", count: 3 },
        { id: "XYZ_001", count: 2 },
      ],
      sideboard: [{ id: "TWI_200", count: 1 }],
    },
    CARDS,
  );
  assert.deepEqual(cards, [
    { key: "darthvaderdarklord", name: "Darth Vader | Dark Lord", ids: ["SOR_010", "SOR_300", "TWI_200"], main: 2, side: 1 },
    { key: "battlefieldmarine", name: "Battlefield Marine", ids: ["SOR_095"], main: 3, side: 0 },
  ]);
  assert.deepEqual(unknown, ["XYZ_001"]);
});

test("usualCopies is the most common count, every one of them on a tie", () => {
  assert.deepEqual(usualCopies(use("a", 13, 4, 0)), [3]);
  assert.deepEqual(usualCopies(use("a", 3, 11, 1)), [2]);
  assert.deepEqual(usualCopies(use("a", 0, 2, 2)), [2, 1]);
  assert.deepEqual(usualCopies(use("a", 4, 1, 4)), [3, 1]);
  assert.deepEqual(usualCopies(use("a", 0, 0, 5)), [1]);
});

test("compareSection: a count tied for most common is usual; below means below every tied count", () => {
  const deck = (n: number, side = false) =>
    deckCards({ leader: "x", base: "y", deck: side ? [] : [{ id: "SOR_095", count: n }], sideboard: side ? [{ id: "SOR_095", count: n }] : [] }, CARDS).cards;
  const core = fieldCards({ Core: [use("Battlefield Marine", 0, 9, 9)] });
  for (const n of [1, 2]) {
    const m = compareSection(deck(n), core, [], false, new Map());
    assert.deepEqual([m.missing, m.copies], [[], []], `${n}x`);
  }
  assert.equal(compareSection(deck(3), core, [], false, new Map()).copies.length, 1);
  // Tied at 3 and 1: 2 is not below every usual count, so it is unlike the usual, not short.
  const split = fieldCards({ Core: [use("Battlefield Marine", 9, 0, 9)] });
  const two = compareSection(deck(2), split, [], false, new Map());
  assert.deepEqual([two.missing.length, two.copies.length], [0, 1]);
  // The sideboard groups copy counts as the main deck does: a popular card at another count is not flex.
  const side = fieldCards({ Popular: [use("Battlefield Marine", 0, 1, 10)] });
  const s = compareSection(deck(2, true), side, [], true, new Map());
  assert.deepEqual([s.copies.map((r) => r.yours), s.flex], [[2], []]);
});

test("compareSection: short and missing core/popular cards, copy counts, flex, unlisted, crossover", () => {
  const groups = {
    Core: [use("Darth Vader | Dark Lord", 18, 1, 0), use("Battlefield Marine", 17, 2, 0)],
    Popular: [use("Death Star Stormtrooper", 2, 10, 0), use("Admiral Ozzel | Overconfident", 12, 0, 0), use("Unplayed Popular", 11, 0, 0)],
    Flex: [use("Some Flex", 0, 3, 1), use("Zero Row", 0, 0, 0)],
  };
  const side = { Core: [], Popular: [use("Battlefield Marine", 0, 0, 11)], Flex: [] };
  const deck = deckCards(
    {
      leader: "SOR_001",
      base: "SOR_020",
      // Vader at its usual 3 only through a reprint and a variant; Marine short (2 of 3);
      // Stormtrooper 3 where 2 is usual; Ozzel only in the sideboard.
      deck: [
        { id: "SOR_010", count: 1 },
        { id: "SOR_300", count: 1 },
        { id: "TWI_200", count: 1 },
        { id: "SOR_095", count: 2 },
        { id: "SOR_128", count: 3 },
      ],
      sideboard: [
        { id: "SOR_129", count: 2 },
        { id: "SOR_095", count: 1 },
      ],
    },
    CARDS,
  ).cards;
  const main = fieldCards(groups);
  assert.equal(main.length, 6); // the row no deck plays is dropped
  const m = compareSection(deck, main, fieldCards(side), false, new Map());
  assert.deepEqual(m.core, { total: 2, played: 2 });
  assert.deepEqual(m.popular, { total: 3, played: 1 });
  assert.deepEqual(
    m.missing.map((r) => [r.field.use.cardName, r.yours, r.other]),
    [
      ["Battlefield Marine", 2, 1],
      ["Admiral Ozzel | Overconfident", 0, 2],
      ["Unplayed Popular", 0, 0],
    ],
  );
  assert.deepEqual(
    m.copies.map((r) => [r.field.use.cardName, r.yours]),
    [["Death Star Stormtrooper", 3]],
  );
  assert.deepEqual(m.flex, []);
  assert.deepEqual(m.unlisted, []);
  assert.equal(m.cards, 3);

  // The sideboard: the Marine is sideboarded by the field too; Ozzel is a main-deck card there.
  const s = compareSection(deck, fieldCards(side), main, true, new Map());
  assert.deepEqual(s.popular, { total: 1, played: 1 });
  assert.deepEqual(s.missing, []);
  assert.deepEqual(
    s.unlisted.map((u) => [u.card.name, u.other?.use.cardName, u.other?.tier]),
    [["Admiral Ozzel | Overconfident", "Admiral Ozzel | Overconfident", "popular"]],
  );
});

test("compareSection matches a name Meta Stats cut short, and a resolved id when names differ", () => {
  const deck = deckCards({ leader: "x", base: "y", deck: [{ id: "SOR_129", count: 3 }, { id: "SOR_128", count: 1 }] }, CARDS).cards;
  const field = fieldCards({ Core: [use("Admiral Ozzel | Overconf…", 18, 0, 0)], Popular: [use("Death Star Storm Trooper", 0, 0, 12)] });
  const ids = new Map([["Death Star Storm Trooper", { id: "SOR_128" }]]);
  const m = compareSection(deck, field, [], false, ids);
  assert.deepEqual(m.missing, []);
  assert.deepEqual(m.unlisted, []);
  assert.deepEqual(m.popular, { total: 1, played: 1 });
});

// ---- The tool --------------------------------------------------------------------------------

const NOW = new Date("2026-12-01T12:00:00Z");
const BOUNDS = `${META_API}/api/meta-boundaries?format=Premier`;
const PREV = "format=Premier&startDate=2026-11-09&endDate=2026-11-27";
const TARFFUL = "Tarfful%20%7C%20Fighting%20From%20the%20Shadowlands";
const DETAIL_PREV = `${META_API}/api/archetypes/${TARFFUL}/Vigilance%2030%20HP?${PREV}`;
const BASES_PREV = `${META_API}/api/archetypes?${PREV}&leaderAspect=command%2Cheroism`;

async function call(up: Upstream, args: Record<string, unknown>): Promise<ToolResult> {
  const server = new McpServer({ name: "test", version: "0" });
  registerCompareTool(server, up, { now: () => NOW });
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
    const res = await request(2, "tools/call", { name: "compare_deck", arguments: args });
    if (res.error) throw new Error(JSON.stringify(res.error));
    return { text: res.result.content.map((c: any) => c.text).join("\n"), isError: res.result.isError === true };
  } finally {
    await client.close();
  }
}

const body = (r: Reply) => JSON.parse((r as { body: string }).body);
const NAMED = asCards(body(fixture("swumetastats/swudb-names-meta.json")));
const HMW_DECK = asCards(body(fixture("swudb/cards-hmw-deck.json")));
const one = (r: Reply): Card => asCards(body(r))[0];

/** /cards/{set} for one set, from the name-search fixture; HMW also gets the leader, bases, Chewbacca and a Hyperspace Overgrowth. */
function sets(): Record<string, Reply> {
  const hmw = [
    ...NAMED.filter((c) => c.Set === "HMW"),
    one(fixture("swumetastats/swudb-card-hmw-010.json")),
    one(fixture("swumetastats/swudb-card-hmw-021.json")),
    ...HMW_DECK.filter((c) => c.Number === "117" || c.Number === "024"),
    // Hand-made: a variant printing of Overgrowth (HMW_151), to show printings merge.
    { ...(NAMED.find((c) => c.Name === "Overgrowth") as Card), Number: "351", VariantType: "Hyperspace" },
  ];
  const out: Record<string, Reply> = { [`${API}/cards/hmw`]: json(hmw) };
  for (const s of ["LAW", "LOF", "JTL", "SEC", "ASH"]) out[`${API}/cards/${s.toLowerCase()}`] = json(NAMED.filter((c) => c.Set === s));
  return out;
}

const routes = (extra: Record<string, Reply> = {}): Record<string, Reply> => ({
  [BOUNDS]: fixture("swumetastats/boundaries-premier.json"),
  [`${API}/cards/search?q=name*`]: fixture("swumetastats/swudb-names-meta.json"),
  [`${META_API}/api/cards?type=leaders`]: fixture("swumetastats/leaders.json"),
  [`${META_API}/api/cards?type=bases`]: fixture("swumetastats/bases.json"),
  [`${API}/cards/hmw/10`]: fixture("swumetastats/swudb-card-hmw-010.json"),
  [`${API}/cards/hmw/21`]: fixture("swumetastats/swudb-card-hmw-021.json"),
  [DETAIL_PREV]: fixture("swumetastats/meta-detail-tarfful-prev.json"),
  [BASES_PREV]: fixture("swumetastats/meta-archetypes-command-heroism-prev.json"),
  ...sets(),
  ...extra,
});

const DECK = {
  name: "Kashyyyk Tarfful",
  leader: "HMW_010",
  base: "HMW_021",
  deck: [
    { id: "HMW_038", count: 3 }, // Bestial Bond, core 3x
    { id: "HMW_151", count: 2 }, // Overgrowth, core 3x: 2 + 1 Hyperspace
    { id: "HMW_351", count: 1 },
    { id: "LAW_039", count: 1 }, // Latts Razzi, core usually 3x: short
    { id: "LOF_070", count: 3 },
    { id: "JTL_096", count: 3 },
    { id: "HMW_035", count: 2 }, // Hunter, usually 3x
    { id: "ASH_109", count: 3 },
    { id: "SEC_051", count: 2 },
    { id: "SEC_098", count: 3 },
    { id: "ASH_062", count: 2 },
    { id: "HMW_078", count: 2 },
    { id: "LAW_133", count: 3 }, // Lost and Forgotten, usually 2x
    { name: "Wookiee Rangers", count: 3 },
    { id: "LAW_041", count: 2 },
    { id: "HMW_124", count: 2 },
    { id: "HMW_036", count: 2 },
    { id: "LOF_100", count: 2 },
    { id: "LAW_149", count: 2 }, // Rey, flex
    { id: "LOF_091", count: 1 }, // Craving Power, flex
    { id: "JTL_112", count: 2 }, // Eager Escort Fighter: sideboarded by the field, never main-decked
    { id: "HMW_117", count: 1 }, // Chewbacca: in no deck of the sample
  ],
  sideboard: [
    { id: "SEC_078", count: 2 }, // Hyperspace Disaster: main deck in 56%, sideboard in 61%
    { id: "ASH_133", count: 1 },
    { id: "LAW_039", count: 1 }, // Latts Razzi: main-decked by the field, not sideboarded
  ],
};

test("compare_deck against all decks of its archetype (golden)", async (t) => {
  const fake = fakeUpstream(t, routes());
  const res = await call(fake.upstream, { ...DECK, window: "previous" });
  assert.equal(res.isError, false, res.text);
  // No more than check_deck and get_archetype fetch: no list of the leader's bases when the archetype has decks.
  assert.ok(fake.calls.includes(DETAIL_PREV));
  assert.ok(!fake.calls.includes(BASES_PREV));
  assert.match(res.text, /^Deck "Kashyyyk Tarfful" against Tarfful \| Fighting From the Shadowlands \(HMW_010\) \/ Vigilance 30 HP\n/);
  assert.match(res.text, /\nBase: Kachirho \(HMW_021\), counted by SWU Meta Stats in the group "Vigilance 30 HP"; the comparison covers the whole group\.\n/);
  // A variant printing counts with the normal one: Overgrowth is at its usual 3 and listed nowhere.
  assert.doesNotMatch(res.text, /Overgrowth/);
  assert.match(res.text, /\n {2}Latts Razzi \| Deadly Whipmaster \(LAW_039\) \| yours 1x \(1x in your sideboard\) \| 94% of decks \| 3x 72%, 2x 22%\n/);
  assert.match(res.text, /\n {2}Hyperspace Disaster \(SEC_078\) \| yours none \(2x in your sideboard\) \| 56% of decks/);
  assert.match(res.text, /\n {2}Eager Escort Fighter \(JTL_112\) \| yours 2x \| sideboard: 28% of decks \| 3x 6%, 2x 22%\n/);
  assert.match(res.text, /\n {2}Chewbacca \| Resourceful Wookiee \(HMW_117\) \| yours 1x\n/);
  // The summary names the cards only this deck plays, not just their count.
  assert.match(res.text, /2 are flex and 2 are yours alone, in no sampled deck's main deck: Eager Escort Fighter; Chewbacca \| Resourceful Wookiee\.\n/);
  // Exactly 50% is SWU Meta Stats' flex: the heading says so.
  assert.match(res.text, /\nMain deck, your flex cards \(in 50% of decks or less\):\n {2}Rey \| Skywalker \(LAW_149\) \| yours 2x \| 50% of decks/);
  // The fixed key lives in the description, with the caveat that the deck may itself be in the sample.
  assert.doesNotMatch(res.text, /\nKey: /);
  const desc = (await listTools(fake.upstream)).find((x) => x.name === "compare_deck").description;
  assert.match(desc, /core cards \(in 90%\+ of decks\).* flex cards \(50% or less\)/);
  assert.match(desc, / A tournament list from the window is itself one of the compared decks, which weighs most in a small sample\./);
  assertGolden("compare_deck.txt", res.text);
});

test("compare_deck counts missing core cards apart from short ones, and offers get_card only for a card the deck lacks", async (t) => {
  const fake = fakeUpstream(t, routes());
  // Bestial Bond left out; Obi-Wan and Pre Vizsla added, so every missing card is one the deck has elsewhere.
  const deck = [...DECK.deck.filter((e) => e.id !== "HMW_038"), { id: "LOF_096", count: 3 }, { id: "ASH_053", count: 3 }];
  const res = await call(fake.upstream, { ...DECK, deck, window: "previous" });
  assert.equal(res.isError, false, res.text);
  assert.match(res.text, /\nMain deck: plays 2 of 3 core cards \(1 missing, 1 below the usual count\) and 16 of 17 popular cards;/);
  assert.match(res.text, /\nMain deck, missing core and popular cards, and core cards below their usual count:\n {2}Bestial Bond/);
  assert.match(res.text, /\nNext: get_card \{"id": "HMW_038"\} for a missing card's text; get_archetype /);
  const all = await call(fake.upstream, { ...DECK, deck: [...deck, { id: "HMW_038", count: 3 }], window: "previous" });
  assert.match(all.text, /\nMain deck: plays 3 of 3 core cards \(1 below the usual count\) and 16 of 17 popular cards;/);
  // Hyperspace Disaster is missing from the main deck but in the sideboard: no card to look up.
  assert.match(all.text, /\nNext: get_archetype \{/);
  assert.doesNotMatch(all.text, /get_card/);
});

test("compare_deck top8 breakdown, and an archetype with no decks in the window", async (t) => {
  const fake = fakeUpstream(
    t,
    routes({
      [`${API}/cards/hmw/24`]: json(HMW_DECK.find((c) => c.Number === "024")),
      [`${META_API}/api/archetypes/${TARFFUL}/Command%2030%20HP?${PREV}`]: fixture("swumetastats/meta-detail-notfound.json"),
    }),
  );
  const top8 = await call(fake.upstream, { ...DECK, window: "previous", breakdown: "top8" });
  assert.match(top8.text, /\nCompared with the card choices of the 1 top-8 deck of this archetype \(breakdown "top8"; also "all" 18 decks, "winners" 0 decks\)\./);
  assert.match(top8.text, /\nNote: only 1 top-8 deck of this archetype, so each deck moves its percentages by 100 points/);
  assert.match(top8.text, /"breakdown":"top8"\} for the full card list/);
  const winners = await call(fake.upstream, { ...DECK, window: "previous", breakdown: "winners" });
  assert.match(winners.text, /\nNo tournament-winning decks of this archetype in the window \(breakdown "all" 18 decks, "top8" 1 deck\), so there is nothing to compare with; try breakdown "all"\.$/);

  const none = await call(fake.upstream, { ...DECK, base: "HMW_024", window: "previous" });
  assert.equal(none.isError, false, none.text);
  assert.equal(
    none.text,
    [
      'Deck "Kashyyyk Tarfful" against Tarfful | Fighting From the Shadowlands (HMW_010) / Command 30 HP',
      'Window: Premier meta window "HMW (Post Suspension)" (HMW), 2026-11-09 to 2026-11-26',
      'Base: Origin Tree (HMW_024), counted by SWU Meta Stats in the group "Command 30 HP"; the comparison covers the whole group.',
      'No Tarfful | Fighting From the Shadowlands (HMW_010) decks with base group "Command 30 HP" were recorded in this window, so there is nothing to compare with.',
      `This leader's bases in the window: Vigilance 30 HP 18 decks (1.5%); Vigilance 27 HP - Splash 1 deck (0.1%). compare_deck uses the deck's own base; get_archetype {"leader":"HMW_010","base":"Vigilance 30 HP","window":"previous"} shows what those decks play.`,
      "Another window may have decks of this archetype: try window, or start_date and end_date.",
    ].join("\n"),
  );
});

test("compare_deck needs a deck, and says which leader or base did not resolve", async (t) => {
  const fake = fakeUpstream(
    t,
    routes({
      [`${API}/cards/search?q=%28name*`]: fixture("swumetastats/swudb-names-meta.json"),
      [`${API}/catalog/card-names`]: fixture("swudb/catalog-card-names.json"),
    }),
  );
  const empty = await call(fake.upstream, { window: "previous" });
  assert.equal(empty.text, "Error: Provide deck_json, or leader, base and deck.");
  const bad = await call(fake.upstream, { ...DECK, leader: "Tarfful, Not A Subtitle", window: "previous" });
  assert.equal(bad.isError, true);
  assert.match(bad.text, /^Error: Leader: No card named "Tarfful, Not A Subtitle"\./);
  // A misspelt leader or base gets check_deck's "Did you mean", from swu-db's name list.
  const leader = await call(fake.upstream, { ...DECK, leader: "Tarful, Fighting From the Shadowlands", window: "previous" });
  assert.equal(
    leader.text,
    'Error: Leader: No card named "Tarful, Fighting From the Shadowlands". Did you mean: HMW_010 Tarfful, Fighting From the Shadowlands (Leader)? Check the spelling, or give the card\'s id.',
  );
  // Name and subtitle both off: the close name's cards, not nothing.
  const both = await call(fake.upstream, { ...DECK, leader: "Tarful, Here with Backup", window: "previous" });
  assert.match(both.text, /^Error: Leader: No card named "Tarful, Here with Backup"\. Did you mean: HMW_010 Tarfful, Fighting From the Shadowlands \(Leader\)\? Check the spelling/);
  const base = await call(fake.upstream, { ...DECK, base: "Kachiro, Kashyyyk", window: "previous" });
  assert.match(base.text, /^Error: Base: No card named "Kachiro, Kashyyyk"\. Did you mean: HMW_021 Kachirho, Kashyyyk \(Base\)\? Check the spelling/);
});
