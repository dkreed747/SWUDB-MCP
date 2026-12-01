import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDeck, aspectPenalty, cardId, formatCard, groupPrintings, normId, parseDeckJson, parseId, printingLabel, type Card } from "../src/deck.ts";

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

test("an epic action with its own cost label keeps it, printed once", () => {
  // LAW_013 as swu-db returns it.
  const chewie: Card = {
    Set: "LAW", Number: "013", Name: "Chewbacca", Subtitle: "Hero of Kessel", Type: "Leader",
    Aspects: ["Aggression", "Heroism"], Cost: "4", Power: "5", HP: "6",
    FrontText: "Action [C=1, Exhaust, defeat a friendly resource]: Deal 2 damage to a unit and create a Credit token.",
    EpicAction: "Epic Action [C=4]: Deploy this leader.",
  };
  const out = formatCard(chewie);
  assert.match(out, /\n {4}Epic Action \[C=4\]: Deploy this leader\.$/);
  assert.doesNotMatch(out, /Epic Action: Epic Action/);
});

test("a deploy ability that is not an epic action is not labelled as one", () => {
  // JTL_014 Admiral Trench: swu-db puts his deploy action in EpicAction.
  const trench: Card = {
    Set: "JTL", Number: "014", Name: "Admiral Trench", Type: "Leader",
    EpicAction: "Action [C=3, Exhaust]: If you control 6 or more resources, deploy this leader.",
  };
  const out = formatCard(trench);
  assert.match(out, /\n {4}Action \[C=3, Exhaust\]: If you control 6 or more resources, deploy this leader\.$/);
  assert.doesNotMatch(out, /Epic Action/);
  // Unlabelled text still gets the label.
  assert.match(formatCard({ ...trench, EpicAction: "Deploy this leader." }), /\n {4}Epic Action: Deploy this leader\.$/);
});

test("a card with no rules text says so when text is requested", () => {
  // LOF_093 and LAW_143 as swu-db returns them: FrontText is "" and there are no keywords.
  const gungi: Card = {
    Set: "LOF", Number: "093", Name: "Gungi", Subtitle: "Finding Himself", Type: "Unit",
    Aspects: ["Command", "Heroism"], Traits: ["FORCE", "JEDI", "WOOKIEE"], Arenas: ["Ground"],
    Cost: "2", Power: "2", HP: "5", FrontText: "", Rarity: "Uncommon", Unique: true,
  };
  const wookiee: Card = {
    Set: "LAW", Number: "143", Name: "Liberated Wookiee", Type: "Unit", Cost: "3", Power: "4", HP: "3", FrontText: "",
  };
  for (const c of [gungi, wookiee]) {
    assert.match(formatCard(c, true), /\n {4}\(no rules text\)$/);
    assert.doesNotMatch(formatCard(c, false), /\n/);
  }
  const withText = formatCard({ ...wookiee, FrontText: "Ambush" });
  assert.doesNotMatch(withText, /no rules text/);
});

test("printings merge on name, subtitle, type and stats, not on rarity or wording", () => {
  // Shapes as in the swu-db set dumps.
  const militia = (set: string, num: string, rarity: string, text: string): Card => ({
    Set: set, Number: num, Name: "Homestead Militia", Type: "Unit", Aspects: ["Command"], Arenas: ["Ground"],
    Cost: "3", Power: "3", HP: "4", Rarity: rarity, FrontText: text, VariantType: "Normal",
  });
  const sor = militia("SOR", "113", "Common", "While you control 6 or more resources, this unit gains SENTINEL.");
  const jtl = militia("JTL", "113", "Common", "While you control 6 or more resources, this unit gains Sentinel.");
  const snapEvent: Card = { Set: "SOR", Number: "215", Name: "Snapshot Reflexes", Type: "Event", Aspects: ["Cunning"], Cost: "1" };
  const snapUpgrade: Card = { ...snapEvent, Set: "SHD", Number: "223", Type: "Upgrade", Power: "1", HP: "1" };
  // swu-db's data disagrees on this card's HP between printings; keep both visible.
  const tech = (set: string, num: string, hp: string): Card => ({
    Set: set, Number: num, Name: "Superlaser Technician", Type: "Unit", Aspects: ["Command", "Villainy"], Cost: "3", Power: "2", HP: hp,
  });
  const hyper: Card = { ...sor, Number: "366", VariantType: "Hyperspace" };
  const groups = groupPrintings([sor, snapEvent, jtl, tech("SOR", "083", "1"), snapUpgrade, tech("SHD", "085", "3"), hyper]);
  assert.deepEqual(
    groups.map((g) => [cardId(g.card), g.others.map(printingLabel)]),
    [
      ["SOR_113", ["JTL_113", "SOR_366 (Hyperspace)"]],
      ["SOR_215", []],
      ["SOR_083", []],
      ["SHD_223", []],
      ["SHD_085", []],
    ],
  );
  assert.match(formatCard(hyper, false), / \| Hyperspace printing$/);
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
