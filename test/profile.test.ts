// get_deck_profile: the distribution of check_deck's shape numbers over real tournament lists.
// Pure parts (dist, distText, deckShape, fitNames, sampleShapes) and the tool against the 8 newest
// Tarfful lists of the previous window, with the swu-db cards their names resolve to (both live,
// trimmed). Registered on its own server with a fixed "today", as the meta tools' tests do.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { analyzeDeck, type Card, deckShape, type DeckInput } from "../src/deck.ts";
import { dist, distText, fitNames, PROFILE_CAP, profileLines, registerProfileTool, sampleShapes } from "../src/profile.ts";
import { API } from "../src/swudb.ts";
import { clearMetaMemo, META_API } from "../src/swumetastats.ts";
import type { Upstream } from "../src/upstream.ts";
import { assertGolden, fakeUpstream, fixture, json, listTools, type Reply, type ToolResult } from "./helpers.ts";

const NOW = new Date("2026-12-01T12:00:00Z");
const BOUNDS = `${META_API}/api/meta-boundaries?format=Premier`;
const LEADERS = `${META_API}/api/cards?type=leaders`;
const PREV = "format=Premier&startDate=2026-11-09&endDate=2026-11-27";
const DL = `${META_API}/api/decklists?${PREV}&leaderName=Tarfful+%7C+Fighting+From+the+Shadowlands`;
const SEARCH = `${API}/cards/search?q=*`;
const LISTS = fixture("swumetastats/meta-decklists-tarfful-cards-prev.json") as { body: string };

beforeEach(() => clearMetaMemo());

async function call(up: Upstream, args: Record<string, unknown>): Promise<ToolResult> {
  const server = new McpServer({ name: "test", version: "0" });
  registerProfileTool(server, up, { now: () => NOW, plan: "paid" });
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
    const res = await request(2, "tools/call", { name: "get_deck_profile", arguments: args });
    if (res.error) throw new Error(JSON.stringify(res.error));
    return { text: res.result.content.map((c: any) => c.text).join("\n"), isError: res.result.isError === true };
  } finally {
    await client.close();
  }
}

const routes = (extra: Record<string, Reply> = {}): Record<string, Reply> => ({
  [BOUNDS]: fixture("swumetastats/boundaries-premier.json"),
  [LEADERS]: fixture("swumetastats/leaders.json"),
  [`${API}/cards/hmw/10`]: fixture("swumetastats/swudb-card-hmw-010.json"),
  // Every batched name search gets the whole pool; names are matched locally.
  [SEARCH]: fixture("swumetastats/swudb-cards-tarfful-lists.json"),
  [`${DL}&take=50`]: LISTS,
  ...extra,
});

// ---- Pure parts ------------------------------------------------------------------------------

test("dist and distText: median, middle half from 8 lists, range, one list, no spread, yours", () => {
  assert.deepEqual(dist([3, 1, 2]), { n: 3, min: 1, q1: 1, median: 2, q3: 3, max: 3 });
  assert.deepEqual(dist([1, 2, 3, 4, 5, 6, 7, 8]), { n: 8, min: 1, q1: 2.5, median: 4.5, q3: 6.5, max: 8 });
  assert.equal(distText([12, 9, 15]), "median 12, range 9 to 15");
  assert.equal(distText([1, 2, 3, 4, 5, 6, 7, 8]), "median 4.5, middle half 2.5 to 6.5, range 1 to 8");
  assert.equal(distText([7]), "7 (one list)");
  assert.equal(distText([10, 10, 10]), "10 in every list");
  assert.equal(distText([12, 9, 15], undefined, 8), "yours 8; median 12, range 9 to 15");
  assert.equal(distText([-1.24, 0.3], (x) => (x > 0 ? `+${x}` : `${x}`)), "median -0.47, range -1.24 to +0.3");
});

const card = (id: string, over: Partial<Card>): Card => {
  const [set, number] = id.split("_");
  return { Set: set, Number: number, Name: id, Type: "Unit", ...over } as Card;
};
// Leader Command/Heroism, a splash base (Vigilance), and cards that touch every line: an
// off-aspect unit pushed into the top end, a space unit, an event and an upgrade.
const CARDS = new Map<string, Card>(
  [
    card("TST_001", { Type: "Leader", Aspects: ["Command", "Heroism"], Cost: "6" }),
    card("TST_002", {
      Type: "Base",
      Aspects: ["Vigilance"],
      EpicAction: "Epic Action: Play a card from your hand, ignoring 1 of its Vigilance, Command, Aggression, or Cunning aspect penalties.",
    }),
    card("TST_003", { Aspects: ["Command"], Cost: "2", Power: "3", HP: "3", Arenas: ["Ground"] }),
    card("TST_004", { Aspects: ["Heroism"], Cost: "1", Power: "1", HP: "2", Arenas: ["Space"] }),
    card("TST_005", { Aspects: ["Aggression"], Cost: "5", Power: "5", HP: "6", Arenas: ["Ground"] }),
    card("TST_006", { Type: "Event", Aspects: ["Cunning"], Cost: "3" }),
    card("TST_007", { Type: "Upgrade", Aspects: ["Vigilance"], Cost: "2" }),
  ].map((c) => [`${c.Set}_${c.Number}`, c]),
);
const DECK: DeckInput = {
  leader: "TST_001",
  base: "TST_002",
  deck: [
    { id: "TST_003", count: 20 },
    { id: "TST_004", count: 12 },
    { id: "TST_005", count: 3 },
    { id: "TST_006", count: 7 },
    { id: "TST_007", count: 8 },
  ],
  sideboard: [{ id: "TST_003", count: 2 }],
};

test("deckShape gives the numbers analyzeDeck prints for the same deck", () => {
  const s = deckShape(DECK, CARDS);
  const report = analyzeDeck(DECK, CARDS);
  const line = (re: RegExp) => report.split("\n").find((l) => re.test(l)) ?? "";
  assert.equal(s.main, 50);
  assert.equal(s.side, 2);
  assert.deepEqual([s.units, s.ground, s.space, s.events, s.upgrades], [35, 23, 12, 7, 8]);
  assert.match(line(/^Types: /), /Unit: 35, Upgrade: 8, Event: 7/);
  assert.match(line(/^Turn-1 units/), new RegExp(`: ${s.early} of 50 cards; at least one in the opening 6: ${(s.earlyOdds * 100).toFixed(1)}%`));
  assert.equal(s.early, 32);
  assert.match(line(/^Top end/), new RegExp(`: ${s.top} cards: 3x TST_005 \\(cost 5 \\+2\\)`));
  assert.match(line(/^Unit stats/), new RegExp(`average ${s.stats} over 35 unit copies`));
  assert.equal(s.stats, -0.4);
  assert.equal(s.big, 3);
  assert.deepEqual([s.offCopies, s.offCards], [10, 2]);
  assert.match(line(/^Splash targets/), /: 2 different cards, 10 copies: /);
  assert.deepEqual([s.splashBase, s.forceBase], [true, false]);
  assert.deepEqual([s.distinct, s.at3, s.at2, s.at1], [5, 5, 0, 0]);
  assert.match(line(/^Copies: /), /^Copies: 5 different cards: 1 at 20x \(20 cards\), 1 at 12x \(12\), 1 at 8x \(8\), 1 at 7x \(7\), 1 at 3x \(3\)\./);
  const short = deckShape({ ...DECK, deck: [{ id: "TST_003", count: 2 }, { id: "TST_004", count: 1 }, { id: "TST_005", count: 3 }] }, CARDS);
  assert.deepEqual([short.distinct, short.at3, short.at2, short.at1], [3, 1, 1, 1]);
  // The curve by play cost, as check_deck's table rows.
  for (const [pc, r] of s.curve)
    assert.ok(report.includes(`\n  ${[pc, r.ground, r.space, r.events, r.upgrades, r.total].map((x, i) => String(x).padStart(i ? [6, 5, 6, 8, 5][i - 1] : 4)).join("  ")}\n`), `cost ${pc}`);
});

test("profileLines: one line per metric with yours beside it; the curve as a table with a yours column", () => {
  const s = deckShape(DECK, CARDS);
  const other = deckShape({ ...DECK, deck: [{ id: "TST_003", count: 30 }, { id: "TST_004", count: 20 }] }, CARDS);
  const lines = profileLines([s, other], s);
  assert.equal(lines[0], "Main deck: yours 50; 50 in every list");
  assert.ok(lines.includes("Turn-1 units (play cost 2 or less): yours 32; median 41, range 32 to 50"));
  assert.ok(lines.includes("Splash base (epic action ignores one aspect penalty): yours yes; 2 of 2 lists; Force base: yours no; 0 of 2 lists"));
  assert.ok(lines.includes("  cost      ground       space     events  upgrades       total  yours"), lines.join("\n"));
  assert.ok(lines.includes("    7+   1.5 (0-3)           0          0         0   1.5 (0-3)      3"), lines.join("\n"));
  // No card has a price here: no price line.
  assert.ok(!lines.some((l) => l.startsWith("Price")));
});

test("profileLines: deck price over the fully priced lists, yours beside it, as deckPrice counts it", () => {
  const priced = new Map([...CARDS].map(([id, c]) => [id, { ...c, MarketPrice: "0.50" }]));
  const s = deckShape(DECK, priced); // 54 cards with sideboard, leader and base, at $0.50
  assert.equal(s.price, 27);
  const dear = deckShape(DECK, new Map([...priced, ["TST_005", { ...(priced.get("TST_005") as Card), MarketPrice: "20" }]]));
  // A list with a card that has no price is left out of the line, and the line says so.
  const unpriced = deckShape(DECK, new Map([...priced, ["TST_007", CARDS.get("TST_007") as Card]]));
  assert.equal(unpriced.price, undefined);
  const lines = profileLines([s, dear, unpriced], s);
  assert.equal(lines.at(-1), "Price (estimate, swu-db market, USD; whole deck with leader and base): yours $27; median $56, range $27 to $86 (2 of 3 lists fully priced)");
});

test("fitNames keeps the newest lists whose different cards fit, and always one", () => {
  const list = (...names: string[]) => ({ cards: names.map((cardName) => ({ section: "MainDeck", cardName, count: 1 })) });
  const lists = [list("A", "B"), list("B", "C"), list("D", "E", "F")];
  assert.equal(fitNames(lists, 3).length, 2);
  assert.equal(fitNames(lists, 6).length, 3);
  assert.equal(fitNames(lists, 1).length, 1);
});

test("sampleShapes leaves out a list with a card that did not resolve, naming it", () => {
  const lists = JSON.parse(LISTS.body).decklists.slice(0, 2);
  lists[1].cards.push({ section: "MainDeck", cardName: "Unknown Card", count: 1 });
  const names = new Set<string>(lists.flatMap((l: any) => l.cards.map((c: any) => c.cardName)));
  // Every name resolves to the first deck's own synthetic card, except the unknown one.
  const cards = new Map<string, Card>();
  const ids = new Map();
  let i = 1;
  for (const n of names) {
    if (n === "Unknown Card") {
      ids.set(n, { id: null, reason: "no card" });
      continue;
    }
    const c = card(`TST_${String(100 + i++)}`, { Type: n === "Kachirho" ? "Base" : n.startsWith("Tarfful") ? "Leader" : "Unit", Cost: "2" });
    cards.set(n, c);
    ids.set(n, { id: `${c.Set}_${c.Number}` });
  }
  const out = sampleShapes(lists, ids, cards, "Premier");
  assert.ok("shape" in out[0]);
  assert.deepEqual(out[1], { missing: ["Unknown Card"] });
});

// ---- The tool --------------------------------------------------------------------------------

test("get_deck_profile: the 8 Tarfful lists, every card looked up with two name searches, thin-sample note", async (t) => {
  const fake = fakeUpstream(t, routes());
  const res = await call(fake.upstream, { leader: "HMW_010", window: "previous", placement: "all" });
  assert.equal(res.isError, false, res.text);
  assert.deepEqual(fake.calls.slice(0, 4), [BOUNDS, LEADERS, `${API}/cards/hmw/10`, `${DL}&take=50`]);
  // 76 different names: two batched swu-db searches, no whole sets, no single cards.
  assert.equal(fake.calls.filter((u) => u.startsWith(`${API}/cards/search`)).length, 2);
  assert.equal(fake.calls.length, 6);
  assert.match(res.text, /\nSample: all 8 matching lists; the profile rests on 8 lists\.\nNote: only 8 lists, so a single list moves the median and range; treat them as anecdotes\.\n\n/);
  assert.match(res.text, /\nThese numbers describe the lists' shape, not their card choices, and are not targets\.$/);
  assertGolden("get_deck_profile.txt", res.text);

  // A warm isolate has every card memoised: no name search again, only the leader id and the lists.
  const before = fake.calls.length;
  await call(fake.upstream, { leader: "HMW_010", window: "previous", placement: "all" });
  assert.deepEqual(fake.calls.slice(before), [`${API}/cards/hmw/10`, `${DL}&take=50`]);
});

test("get_deck_profile with your deck: yours beside each line, from the same numbers", async (t) => {
  const fake = fakeUpstream(t, routes());
  const first = JSON.parse(LISTS.body).decklists[0];
  const entries = (s: string) => first.cards.filter((c: any) => c.section === s).map((c: any) => ({ name: c.cardName, count: c.count }));
  const res = await call(fake.upstream, {
    leader: "HMW_010",
    window: "previous",
    placement: "all",
    your_leader: "HMW_010",
    your_base: "Kachirho",
    deck: entries("MainDeck"),
    sideboard: entries("Sideboard"),
  });
  assert.equal(res.isError, false, res.text);
  assert.match(res.text, /\nMain deck: yours 50; /);
  assert.match(res.text, /\nSideboard: yours 10; /);
  assert.match(res.text, /\n {2}cost .* {2}yours\n/);
  // The leader by id was already looked up, the base and cards by name in one more search.
  assert.equal(fake.calls.filter((u) => u.startsWith(`${API}/cards/search`)).length, 3);
});

test("get_deck_profile: a list with a card swu-db does not know is left out and counted", async (t) => {
  const body = JSON.parse(LISTS.body);
  body.decklists[2].cards.push({ section: "MainDeck", cardName: "Made Up Card | Nowhere", count: 1, card: { type: "Unit" } });
  const fake = fakeUpstream(
    t,
    routes({
      [`${DL}&take=50`]: json(body),
      [`${META_API}/api/cards?type=all&search=Made+Up+Card&pageSize=50`]: json({ cards: [] }),
    }),
  );
  const res = await call(fake.upstream, { leader: "HMW_010", window: "previous", placement: "all" });
  assert.equal(res.isError, false, res.text);
  assert.match(
    res.text,
    /\nSample: all 8 matching lists; the profile rests on 7 lists; 1 list left out because a card could not be looked up on swu-db \(Made Up Card \| Nowhere\)\.\n/,
  );
});

test("get_deck_profile: a misspelt leader is offered as cards with ids, as check_deck does", async (t) => {
  const fake = fakeUpstream(t, routes());
  const res = await call(fake.upstream, { leader: "Tarful", window: "previous" });
  assert.equal(res.isError, true);
  assert.match(res.text, /^Error: No leader matches "Tarful" on SWU Meta Stats\. Closest: HMW_010 Tarfful, Fighting From the Shadowlands \(Leader, cost 6\)\. /);
});

test("get_deck_profile: the sample cap, top8 by default, no lists, and bad input", async (t) => {
  const many = JSON.parse(LISTS.body);
  many.totalCount = 120;
  const fake = fakeUpstream(
    t,
    routes({
      [`${DL}&placement=top8&take=${PROFILE_CAP.lists}`]: json(many),
      [`${DL}&placement=winners&take=5`]: json({ decklists: [], totalCount: 0 }),
    }),
  );
  const capped = await call(fake.upstream, { leader: "HMW_010", window: "previous" });
  assert.match(capped.text, /\nFilters: leader Tarfful \| Fighting From the Shadowlands \(HMW_010\); placement top8\.\n/);
  assert.match(capped.text, /\nSample: the newest 8 of the 120 matching lists \(at most 50 lists per call\); the profile rests on 8 lists\.\nNote: only 8 lists, so a single list moves the median and range; treat them as anecdotes\.\n/);
  const none = await call(fake.upstream, { leader: "HMW_010", window: "previous", placement: "winners", lists: 5 });
  assert.match(none.text, /\nNo lists match\.\nWiden the filters/);
  const bad = await call(fake.upstream, { base: "Kachirho", base_aspect: "Vigilance" });
  assert.equal(bad.text, "Error: Give base or base_aspect, not both.");
  const half = await call(fake.upstream, { leader: "HMW_010", deck: [{ id: "HMW_117", count: 3 }] });
  assert.equal(half.text, "Error: Your deck needs your_leader, your_base and deck (or deck_json alone).");
});

test("get_deck_profile is registered in paid mode only", async (t) => {
  const free = await listTools(fakeUpstream(t, {}).upstream);
  assert.ok(!free.some((x) => x.name === "get_deck_profile"));
  assert.doesNotMatch(JSON.stringify(free), /get_deck_profile/);
  const paid = await listTools(fakeUpstream(t, {}).upstream, { plan: "paid" });
  const names = paid.map((x) => x.name);
  assert.equal(names.indexOf("get_deck_profile"), names.indexOf("compare_deck") + 1);
});
