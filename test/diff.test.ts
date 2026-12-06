// diff_decks: the pure diff (reprints, moved cards, identical decks, different leaders) and the
// tool end to end on the Tarfful deck of check_deck's tests (live swu-db HMW cards, trimmed).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { DeckCard } from "../src/compare.ts";
import type { Card } from "../src/deck.ts";
import { type DiffSide, diffDecks, formatDiff, priceDiffLine } from "../src/diff.ts";
import { API } from "../src/swudb.ts";
import { assertGolden, callTool, fakeUpstream, fixture, json } from "./helpers.ts";

const card = (key: string, main: number, side = 0, ids = [key.toUpperCase()]): DeckCard => ({ key, name: key, ids, main, side });

test("priceDiffLine: what B costs against A; nothing when the totals match, a side is unpriced or a leader or base is missing", () => {
  const p = (total: number, extra = {}) => ({ total, main: total, side: 0, leaderBase: 0, copies: 52, unpriced: 0, leaderBaseFound: 2, costly: [], ...extra });
  assert.equal(
    priceDiffLine(p(30), p(42.5, { unpriced: 3 })),
    "Price (estimate, swu-db market, USD; whole deck with leader and base): A $30.00, B $42.50 (B +$12.50); cards with no price: B 3.",
  );
  assert.match(priceDiffLine(p(42.5), p(30)), /\(B -\$12\.50\)\.$/);
  assert.equal(priceDiffLine(p(30), p(30)), "");
  assert.equal(priceDiffLine(p(30), p(0, { unpriced: 52 })), "");
  assert.equal(priceDiffLine(p(30), p(20, { leaderBaseFound: 1 })), "");
  assert.equal(priceDiffLine(p(30), undefined), "");
});

test("diffDecks: identical decks have no differences and share every card", () => {
  const a = [card("x", 3), card("y", 2, 1)];
  const d = diffDecks(a, a);
  assert.deepEqual([d.main, d.side, d.moved], [{ onlyA: [], onlyB: [], counts: [] }, { onlyA: [], onlyB: [], counts: [] }, []]);
  assert.deepEqual(d.shared, { main: 5, side: 1 });
});

test("diffDecks: a reprint in B is the same card (deckCards merges printings by name and subtitle)", () => {
  const d = diffDecks([card("overgrowth", 3, 0, ["HMW_151"])], [card("overgrowth", 3, 0, ["HMW_351"])]);
  assert.equal(d.main.counts.length + d.main.onlyA.length + d.main.onlyB.length, 0);
  assert.deepEqual(d.shared.main, 3);
});

test("diffDecks: only in A, only in B, counts, and a card moved between sections listed once", () => {
  const a = [card("frigate", 3), card("reek", 3), card("trap", 0, 2), card("caravan", 1, 2)];
  const b = [card("reek", 2), card("chewie", 3), card("trap", 2), card("caravan", 3)];
  const d = diffDecks(a, b);
  const names = (cs: { name: string }[]) => cs.map((c) => c.name);
  assert.deepEqual(names(d.main.onlyA), ["frigate"]);
  assert.deepEqual(names(d.main.onlyB), ["chewie"]);
  // Caravan: total 3 in both, 1+2 -> 3+0: moved, not a removal plus an addition.
  assert.deepEqual(names(d.moved), ["trap", "caravan"]);
  assert.deepEqual(names(d.main.counts), ["reek"]);
  assert.deepEqual([d.side.onlyA, d.side.onlyB, d.side.counts], [[], [], []]);
  assert.deepEqual(d.shared, { main: 3, side: 0 });
  assert.deepEqual(d.totals, { a: { main: 7, side: 4 }, b: { main: 10, side: 0 } });
});

test("formatDiff: different leaders and bases first; a partial move shows in both sections", () => {
  const leader = (Name: string, Subtitle: string, n: string) => ({ raw: n, card: { Set: "HMW", Number: n, Name, Subtitle, Type: "Leader" } as Card });
  const base = (Name: string, n: string) => ({ raw: n, card: { Set: "HMW", Number: n, Name, Type: "Base" } as Card });
  const a: DiffSide = { name: "One", leader: leader("Tarfful", "Fighting From the Shadowlands", "010"), base: base("Origin Tree", "024"), unknown: [] };
  const b: DiffSide = { leader: leader("Chewbacca", "Relentless Rebel", "009"), base: base("Origin Tree", "024"), unknown: ["Nobody"] };
  const text = formatDiff(a, b, diffDecks([card("x", 3)], [card("x", 0, 1)]));
  assert.equal(
    text.split("\n").slice(0, 10).join("\n"),
    [
      'Deck diff: A "One" (3 main + 0 sideboard) / B untitled (0 main + 1 sideboard)',
      "Leader: A Tarfful, Fighting From the Shadowlands (HMW_010); B Chewbacca, Relentless Rebel (HMW_009).",
      "Base: both Origin Tree (HMW_024).",
      "A and B share 0 of A's 3 and B's 0 main-deck cards and 0 of A's 0 and B's 1 sideboard cards.",
      "",
      "Main deck, only in A:",
      "  3x x (X) (sideboard: A 0, B 1)",
      "Sideboard, only in B:",
      "  1x x (X) (main deck: A 3, B 0)",
      "Not compared (no such card on swu-db; check_deck says why): B: Nobody.",
    ].join("\n"),
  );
});

// ---- The tool --------------------------------------------------------------------------------

const MAIN = ["135", "140", "120", "122", "147", "261", "117", "255", "254", "129", "138", "130", "257", "116", "139", "121"];
const A = {
  name: "Tarfful",
  leader: "HMW_010",
  base: "HMW_024",
  deck: [...MAIN.filter((n) => n !== "117").map((n) => ({ id: `HMW_${n}`, count: 3 })), { id: "HMW_115", count: 2 }, { id: "HMW_117", count: 3 }],
  sideboard: ["149", "150", "151", "136", "148"].map((n) => ({ id: `HMW_${n}`, count: 2 })),
};
// B: one fewer Arena Reek, no Assault Frigate, Log Trap moved to the main deck, two Lifetree
// Caravans added to the main deck and one fewer in the sideboard, Overgrowth as a Hyperspace variant.
const B = {
  leader: "HMW_010",
  base: "HMW_024",
  deck: [
    { id: "HMW_135", count: 2 },
    ...MAIN.filter((n) => !["135", "140"].includes(n)).map((n) => ({ id: `HMW_${n}`, count: 3 })),
    { id: "HMW_115", count: 2 },
    { id: "HMW_149", count: 2 },
    { id: "HMW_136", count: 2 },
  ],
  sideboard: [
    { id: "HMW_150", count: 2 },
    { id: "HMW_351", count: 2 },
    { id: "HMW_136", count: 1 },
    { id: "HMW_148", count: 2 },
  ],
};

test("diff_decks: two decks given as check_deck takes them, the second reusing the first's cards", async (t) => {
  const hmw = JSON.parse((fixture("swudb/cards-hmw-deck.json") as { body: string }).body);
  const cards: Card[] = hmw.data ?? hmw;
  // Hand-made: a Hyperspace variant of Overgrowth (HMW_151), to show printings merge.
  const variant = { ...(cards.find((c) => c.Number === "151") as Card), Number: "351", VariantType: "Hyperspace" };
  const fake = fakeUpstream(t, { [`${API}/cards/hmw`]: json([...cards, variant]) });
  const res = await callTool(fake.upstream, "diff_decks", { a: A, b: B });
  assert.equal(res.isError, false, res.text);
  // One whole-set fetch: B's cards all come from A's.
  assert.deepEqual(fake.calls, [`${API}/cards/hmw`]);
  assert.match(res.text, /\nA and B share 46 of 50 main-deck cards and 7 of A's 10 and B's 7 sideboard cards\.\n/);
  assert.match(res.text, /\nMoved between main deck and sideboard \(same total\):\n {2}Log Trap \(HMW_149\): A 2 sideboard; B 2 main$/);
  assert.doesNotMatch(res.text, /Overgrowth/);
  assertGolden("diff_decks.txt", res.text);
});

test("diff_decks: a missing side or an unknown argument inside a deck names which", async (t) => {
  const up = fakeUpstream(t, {}).upstream;
  const none = await callTool(up, "diff_decks", { a: A, b: {} });
  assert.equal(none.text, "Error: b: Provide deck_json, or leader, base and deck.");
  const extra = await callTool(up, "diff_decks", { a: A, b: { ...B, window: "current" } });
  assert.match(extra.text, /Unknown argument "window"; nothing was run\. Valid arguments: deck_json, name, leader, base, deck, sideboard, format\./);
  // A search_decklists check_deck object for an Eternal list carries format; it is accepted.
  const eternal = fakeUpstream(t, { [`${API}/cards/hmw`]: fixture("swudb/cards-hmw-deck.json") });
  const same = await callTool(eternal.upstream, "diff_decks", { a: { ...A, format: "eternal" }, b: A });
  assert.match(same.text, /\nA and B share 50 of 50 main-deck cards and 10 of 10 sideboard cards\.\nTheir cards are the same, copy for copy\.$/);
});
