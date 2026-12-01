import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDeck, aspectPenalty, formatCard, normId, parseDeckJson, parseId, type Card } from "../src/deck.ts";

const card = (set: string, num: string, name: string, type: string, aspects: string[], extra: Partial<Card> = {}): Card => ({
  Set: set, Number: num, Name: name, Type: type, Aspects: aspects, Cost: "2", ...extra,
});

test("id parsing", () => {
  assert.deepEqual(parseId("SOR_005"), { set: "SOR", num: 5 });
  assert.deepEqual(parseId("jtl-106"), { set: "JTL", num: 106 });
  assert.equal(normId("sor 5"), "SOR_005");
  assert.equal(parseId("nonsense"), null);
});

test("aspect penalty is a multiset match", () => {
  const provided = ["Aggression", "Villainy", "Aggression"];
  assert.equal(aspectPenalty(card("X", "1", "a", "Unit", ["Aggression", "Aggression"]), provided), 0);
  assert.equal(aspectPenalty(card("X", "1", "a", "Unit", ["Aggression", "Aggression"]), ["Aggression", "Villainy"]), 2);
  assert.equal(aspectPenalty(card("X", "1", "a", "Unit", ["Command", "Heroism"]), provided), 4);
  assert.equal(aspectPenalty(card("X", "1", "a", "Unit", []), provided), 0);
});

test("deck report flags size, copies and off-aspect", () => {
  const cards = new Map<string, Card>([
    ["SOR_010", card("SOR", "010", "Darth Vader", "Leader", ["Aggression", "Villainy"])],
    ["SOR_021", card("SOR", "021", "Some Base", "Base", ["Aggression"])],
    ["SOR_100", card("SOR", "100", "Red Guy", "Unit", ["Aggression"], { MarketPrice: "1.50" })],
    ["SOR_200", card("SOR", "200", "Green Guy", "Unit", ["Command"])],
  ]);
  const report = analyzeDeck(
    { leader: "SOR_010", base: "sor-21", deck: [{ id: "SOR_100", count: 4 }, { id: "SOR_200", count: 3 }, { id: "SOR_999", count: 1 }] },
    cards,
  );
  assert.match(report, /ILLEGAL/);
  assert.match(report, /Main deck has 8 cards/);
  assert.match(report, /4 copies of Red Guy/);
  assert.match(report, /Card SOR_999 not found/);
  assert.match(report, /3x Green Guy \(Command\) \+2/);
  assert.match(report, /\$6\.00/);
  assert.match(report, /"leader":\{"id":"SOR_010","count":1\}/);
});

test("legal 50-card deck passes; SWUDB json parses", () => {
  const cards = new Map<string, Card>([
    ["SOR_010", card("SOR", "010", "L", "Leader", ["Aggression", "Villainy"])],
    ["SOR_021", card("SOR", "021", "B", "Base", ["Aggression"])],
  ]);
  const deck = [];
  for (let i = 0; i < 17; i++) {
    const id = `SOR_${100 + i}`;
    cards.set(id, card("SOR", String(100 + i), `C${i}`, "Unit", ["Aggression"]));
    deck.push({ id, count: i === 16 ? 2 : 3 });
  }
  const input = parseDeckJson(JSON.stringify({ metadata: { name: "T" }, leader: { id: "SOR_010", count: 1 }, base: { id: "SOR_021", count: 1 }, deck }));
  const report = analyzeDeck(input, cards);
  assert.match(report, /LEGAL by the checks/);
  assert.match(report, /Main deck: 50 cards/);
});

// Shapes below are copied from live api.swu-db.com responses.
test("epic action text is not prefixed twice", () => {
  const vader: Card = {
    Set: "SOR", Number: "010", Name: "Darth Vader", Subtitle: "Dark Lord of the Sith", Type: "Leader",
    Aspects: ["Aggression", "Villainy"], Cost: "7", Power: "5", HP: "8", DoubleSided: true,
    FrontText: "Action [{C=1}, {Exhaust}]: If you played a Villainy card this phase, deal 1 damage to a unit and 1 damage to a base.",
    EpicAction: "Epic Action: If you control 7 or more resources, deploy this leader. (Flip him, ready him, and move him to the ground arena.)",
    BackText: "On Attack: You may deal 2 damage to a unit.",
  };
  const out = formatCard(vader);
  assert.match(out, /\n {4}Epic Action: If you control 7 or more resources/);
  assert.doesNotMatch(out, /Epic Action: Epic Action/);
});

test("deck_json rejects null and bad entries with readable errors", () => {
  assert.throws(() => parseDeckJson("null"), /must be a JSON object/);
  assert.throws(() => parseDeckJson("[]"), /must be a JSON object/);
  const deck = (entries: unknown[]) =>
    JSON.stringify({ leader: { id: "SOR_010", count: 1 }, base: { id: "SOR_026", count: 1 }, deck: entries });
  assert.throws(() => parseDeckJson(deck([{ count: 2 }])), /invalid card entry/);
  assert.throws(() => parseDeckJson(deck([{ id: "SOR_130", count: -5 }])), /invalid card entry/);
  assert.throws(() => parseDeckJson(deck([{ id: "SOR_130", count: 1.5 }])), /invalid card entry/);
  const ok = parseDeckJson(deck([{ id: "SOR_128", count: "3" }, { id: "SOR_129" }]));
  assert.deepEqual(ok.deck, [{ id: "SOR_128", count: 3 }, { id: "SOR_129", count: 1 }]);
});
