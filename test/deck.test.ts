import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  analyzeDeck, aspectPenalty, baseName, cardId, abilityTags, chanceOfAny, splitKeywords, flagNotLegal, playCost, statDiff, withMulligan, formatCard, normName, pickByName, pickBySubtitle, useLegalReprints, groupPrintings, namesToken, normId, parseDeckJson, parseId, printingLabel,
  tokenNames, type Card, splashAspects, splashPenalty, missingAspects, isForceBase, splashTargetsLine, cardsDrawnBy, copiesLines, deckPrice, priceLine,
} from "../src/deck.ts";

const card = (set: string, num: string, name: string, type: string, aspects: string[], extra: Partial<Card> = {}): Card => ({
  Set: set, Number: num, Name: name, Type: type, Aspects: aspects, Cost: "2", ...extra,
});

test("id parsing", () => {
  assert.deepEqual(parseId("SOR_005"), { set: "SOR", num: 5 });
  assert.deepEqual(parseId("jtl-106"), { set: "JTL", num: 106 });
  assert.equal(normId("sor 5"), "SOR_005");
  assert.equal(parseId("nonsense"), null);
});

test("token ids parse, and the ids we print are the ids we accept", () => {
  assert.deepEqual(parseId("HMW_T03"), { set: "HMW", num: 3, token: true });
  assert.deepEqual(parseId("hmw-t3"), { set: "HMW", num: 3, token: true });
  assert.deepEqual(parseId("IC27 T01"), { set: "IC27", num: 1, token: true });
  assert.equal(normId("hmw t3"), "HMW_T03");
  // A set code ending in T is not a token number.
  assert.deepEqual(parseId("CST_001"), { set: "CST", num: 1 });
  assert.equal(normId("SOR_005"), "SOR_005");
  const beast: Card = { Set: "HMW", Number: "T03", Name: "Beast", Type: "Token Unit" };
  assert.equal(normId(cardId(beast)), cardId(beast));
  assert.equal(cardId(beast), "HMW_T03");
});

test("tokens print their stats without swu-db's placeholder cost, rarity and price", () => {
  // HMW_T03 and LOF_T03 as swu-db returns them.
  const beast: Card = {
    Set: "HMW", Number: "T03", Name: "Beast", Type: "Token Unit", Aspects: [], Traits: ["CREATURE"],
    Cost: "0", Power: "3", HP: "3", Rarity: "Common", Unique: false, VariantType: "Normal", MarketPrice: "0.00",
  };
  assert.equal(formatCard(beast), "HMW_T03 | Beast | Token Unit | 3/3 | CREATURE\n    (no rules text)");
  const force: Card = {
    Set: "LOF", Number: "T03", Name: "The Force", Type: "Force Token", Aspects: [], Traits: [""], Cost: "0",
    FrontText: "(The Force is with you. When you use the Force, remove this token from play.)", Rarity: "Common", MarketPrice: "0.00",
  };
  assert.equal(formatCard(force, false), "LOF_T03 | The Force | Force Token");
});

test("token names come from the capitalised words before 'token'", () => {
  const c = (FrontText: string): Card => ({ Set: "X", Number: "1", Name: "x", Type: "Unit", FrontText });
  assert.deepEqual(tokenNames(c("On Attack: Create a Beast token and ready it.")), ["Beast"]);
  assert.deepEqual(tokenNames(c("When Played: Create a TIE Fighter token. Give a Shield token to it.")), ["TIE Fighter", "Shield"]);
  assert.deepEqual(tokenNames(c("Create 2 Battle Droid tokens.")), ["Battle Droid"]);
  assert.deepEqual(tokenNames(c("Deal 2 damage to a unit.")), []);
  assert.ok(namesToken("Force", "The Force"));
  assert.ok(namesToken("Enemy Credit", "Credit"));
  assert.ok(!namesToken("Beast", "Beast Lair"));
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
    undefined,
    undefined,
    { export: true },
  );
  assert.match(report, /ILLEGAL/);
  assert.match(report, /Main deck has 8 cards/);
  assert.match(report, /4 copies of Red Guy/);
  assert.match(report, /Card SOR_999 not found/);
  assert.match(report, /\nSplash targets \(off-aspect main-deck cards\): 1 different card, 3 copies: 3x Green Guy \+2\. /);
  assert.match(report, /\n3x SOR_200 \| Green Guy \| .* \| OFF-ASPECT \+2\n/);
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
  const checked = { format: "premier" as const, notLegal: new Map(), viaReprint: new Map() };
  const report = analyzeDeck(input, cards, checked);
  assert.match(report, /\nLEGAL \(/);
  assert.match(report, /Main deck: 50 cards/);
  // Without a card pool lookup the verdict does not claim the deck is legal.
  const unchecked = analyzeDeck(input, cards);
  assert.match(unchecked, /\nNOT FULLY CHECKED: no problems found, but Premier rotation and suspensions were not checked\n/);
  assert.doesNotMatch(unchecked, /\nLEGAL/);
});

test("pool flags: normal printings by id, variant printings by the card they print", () => {
  // Shapes as in swu-db's set dumps and -format:premier / suspended:premier results.
  const droid = card("SOR", "059", "2-1B Surgical Droid", "Unit", ["Vigilance"], { VariantType: "Normal" });
  const chimaera = card("ASH", "052", "Chimaera", "Unit", ["Vigilance", "Villainy"], { Subtitle: "A Frightening Reality", VariantType: "Normal" });
  const militia = card("SOR", "113", "Homestead Militia", "Unit", ["Command"], { VariantType: "Normal" });
  const deck = [
    droid,
    { ...droid, Number: "312", VariantType: "Hyperspace" },
    { ...chimaera, Number: "320", VariantType: "Hyperspace" },
    militia,
    { ...militia, Number: "366", VariantType: "Hyperspace" },
    { ...chimaera, Set: "XXX", Number: "001", Subtitle: "Another Card" },
  ];
  const flags = flagNotLegal(deck, [droid, chimaera], [chimaera]);
  assert.deepEqual([...flags], [
    ["SOR_059", "not in pool"],
    ["SOR_312", "not in pool"],
    ["ASH_320", "suspended"],
  ]);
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

test("brief rows (search_cards) leave out keyword reminder text, rarity and a leader's usual epic action", () => {
  // Texts as swu-db returns them (JTL_058, TWI_061, LOF_003, SEC_059, LAW_112).
  const graduate: Card = {
    Set: "JTL", Number: "058", Name: "Academy Graduate", Type: "Unit", Cost: "2", Rarity: "Common", MarketPrice: "0.10",
    FrontText: "Sentinel (Units in this arena can't attack your non-Sentinel units or your base.)\nPiloting [C=2 Vigilance] (You may play this as an upgrade on a friendly Vehicle without a Pilot.)\nAttached unit gains Sentinel.",
  };
  assert.equal(formatCard(graduate, true, true, true), "JTL_058 | Academy Graduate | Unit | cost 2\n    Sentinel / Piloting [C=2 Vigilance] / Attached unit gains Sentinel.");
  // Only the brief row changes: get_card's keeps rarity, price and reminder text.
  assert.match(formatCard(graduate), /\| Common \| \$0\.10\n {4}Sentinel \(Units in this arena/);
  const brief = (FrontText: string) => formatCard({ Set: "X", Number: "1", Name: "C", Type: "Unit", FrontText }, true, true, true).split("\n    ")[1];
  // Coordinate's reminder goes whole.
  assert.equal(brief("Coordinate - Sentinel (Gain this keyword while you control 3 or more units. Units in this arena can't attack your non-Sentinel units or your base.)"), "Coordinate - Sentinel");
  // Rules text in parentheses stays: Force costs, disclose, "including ...".
  const ahsoka = "Action [Exhaust, use the Force (lose your Force token)]: Give a friendly unit Sentinel for this phase. (Enemy units in its arena must attack a sentinel when they attack you.)";
  assert.equal(brief(ahsoka), "Action [Exhaust, use the Force (lose your Force token)]: Give a friendly unit Sentinel for this phase.");
  for (const kept of [
    "When Defeated: You may disclose Vigilance (reveal a card from your hand with this aspect icon). If you do, give an Experience token to a unit.",
    "When a friendly unit attacks: If no other units have attacked this phase (including enemy units), heal 2 damage from your base.",
    "On Attack: Deal 1 indirect damage to a player. (That player assigns 1 unpreventable damage among their bases and units.)",
  ])
    assert.equal(brief(kept), kept);
  // The usual epic action (with or without its flip reminder) goes when it deploys at the leader's cost; others stay.
  const leader: Card = {
    Set: "IC27", Number: "001", Name: "Darth Vader", Subtitle: "No One to Stop Us", Type: "Leader", Cost: "7",
    FrontText: "Action [C=1, Exhaust, defeat a friendly unit]: Draw a card and heal 2 damage from your base.",
    EpicAction: "Epic Action: If you control 7 or more resources, deploy this leader. (Flip him, ready him, and move him to the ground arena.)",
    BackText: "On Attack: You may defeat another friendly unit. If you do, draw a card and heal 2 damage from your base.",
  };
  assert.doesNotMatch(formatCard(leader, true, true, true), /Epic Action/);
  assert.match(formatCard(leader, true, true, true), /\n {4}Back: On Attack:/);
  assert.match(formatCard({ ...leader, Cost: "6" }, true, true, true), /\n {4}Epic Action: If you control 7 or more/);
  assert.match(formatCard({ ...leader, EpicAction: "Epic Action [C=4]: Deploy this leader." }, true, true, true), /Epic Action \[C=4\]/);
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

test("names match in any case and form; reprints are one card; different cards are ambiguous", () => {
  const leia = (set: string, num: string, extra: Partial<Card> = {}): Card =>
    card(set, num, "Leia Organa", "Unit", ["Command", "Heroism"], { Subtitle: "These are My Friends", ...extra });
  const found = [
    leia("HMW", "115"),
    leia("XYZ", "009"), // a reprint: same card
    card("SOR", "009", "Leia Organa", "Leader", ["Command", "Heroism"], { Subtitle: "Alliance General" }),
    card("SOR", "001", "Leia Organa", "Unit", ["Heroism"], { Subtitle: "Defiant Princess" }),
  ];
  const id = (r: ReturnType<typeof pickByName>) => ("card" in r ? cardId(r.card) : r.problem);
  for (const raw of ["Leia Organa, These are My Friends", "leia organa | these are my friends", "LEIA ORGANA |These are  My Friends"])
    assert.equal(id(pickByName(raw, "deck", found)), "HMW_115");
  assert.equal(id(pickByName("Leia Organa", "leader", found)), "SOR_009");
  assert.match(id(pickByName("Leia Organa", "deck", found)), /^"Leia Organa" matches 2 different cards; give one of these ids instead: HMW_115 Leia Organa, These are My Friends \(Unit, cost 2\); SOR_001 Leia Organa, Defiant Princess \(Unit, cost 2\)\.$/);
  // A leader named in the main deck still resolves, so the report can say it cannot go there.
  assert.equal(id(pickByName("Leia Organa, Alliance General", "deck", found)), "SOR_009");
  assert.equal(normName("Don’t  Be | Afraid"), "don't be, afraid");
  assert.equal(baseName("Sundari | Mandalore"), "Sundari");
});

test("names match whatever the spacing around their comma or pipe, a comma inside the name included", () => {
  for (const raw of ["Han Solo,Worth the Risk", "Han Solo ,Worth the Risk", "Han Solo , Worth the Risk", "Han Solo,  Worth the Risk", "Han Solo|Worth the Risk", "Han Solo |Worth the Risk", " Han  Solo\t|\tWorth the Risk "])
    assert.equal(normName(raw), "han solo, worth the risk", raw);
  assert.equal(normName("Every Day,More Lies"), "every day, more lies");
  assert.equal(normName("Nevarro City,Restored|Nevarro"), "nevarro city, restored, nevarro");
  // The search term is the same as for the well-spaced spelling.
  for (const raw of ["Han Solo,Worth the Risk", "Han Solo ,Worth the Risk", "Han Solo |Worth the Risk", " Han  Solo\t, Worth the Risk"]) assert.equal(baseName(raw), "Han Solo");
  assert.equal(baseName("Every Day,More Lies"), "Every Day");

  const han = card("SHD", "013", "Han Solo", "Leader", ["Aggression", "Heroism"], { Subtitle: "Worth the Risk" });
  const found = [
    card("JTL", "017", "Han Solo", "Leader", ["Aggression", "Heroism"], { Subtitle: "Never Tell Me the Odds" }),
    han,
    card("LAW", "204", "Every Day, More Lies", "Event", ["Cunning"]),
    card("ASH", "020", "Nevarro City, Restored", "Base", ["Command"], { Subtitle: "Nevarro" }),
    card("SHD", "022", "Nevarro City", "Base", ["Command"], { Subtitle: "Nevarro" }),
  ];
  const id = (r: ReturnType<typeof pickByName>) => ("card" in r ? cardId(r.card) : r.problem);
  for (const raw of ["Han Solo,Worth the Risk", "han solo ,worth the risk", "Han Solo , Worth the Risk", "Han Solo |Worth the Risk"])
    assert.equal(id(pickByName(raw, "leader", found)), "SHD_013", raw);
  for (const raw of ["Every Day,More Lies", "every day , more lies", "Every Day, More Lies"]) assert.equal(id(pickByName(raw, "deck", found)), "LAW_204", raw);
  for (const raw of ["Nevarro City,Restored", "Nevarro City ,Restored,Nevarro", "Nevarro City,Restored|Nevarro"]) assert.equal(id(pickByName(raw, "base", found)), "ASH_020", raw);
  assert.equal(id(pickByName("Nevarro City,Nevarro", "base", found)), "SHD_022");
  const sub = (raw: string) => {
    const r = pickBySubtitle(raw, found);
    return "cards" in r ? r.cards.map(cardId) : r.problem;
  };
  assert.deepEqual(sub("Han Solo,Worth the Risk"), ["SHD_013"]);
  assert.deepEqual(sub("Every Day,More Lies"), ["LAW_204"]);
  assert.deepEqual(sub("Nevarro City,Restored"), ["ASH_020"]);
  assert.equal(sub("Han Solo,No Such Subtitle").split(".")[0], 'No Han Solo has the subtitle "No Such Subtitle"');
});

test("a card given by name switches to its legal reprint; one given by id keeps its printing", () => {
  const old = card("SOR", "237", "Alliance X-Wing", "Unit", ["Heroism"]);
  const reprint = card("LAW", "253", "Alliance X-Wing", "Unit", ["Heroism"]);
  const byName = { id: "SOR_237", count: 3 };
  const input = { leader: "SOR_010", base: "SOR_026", deck: [byName, { id: "SOR_100", count: 1 }] };
  const cards = new Map([["SOR_237", old]]);
  const legality = { format: "premier" as const, notLegal: new Map(), viaReprint: new Map([["SOR_237", reprint]]) };
  useLegalReprints(input, new Set([byName]), cards, legality);
  assert.deepEqual(input.deck.map((e) => e.id), ["LAW_253", "SOR_100"]);
  assert.equal(cards.get("LAW_253"), reprint);
  assert.equal(legality.viaReprint.size, 0);
});

test("price: the whole deck with leader and base, its parts, unpriced cards and the priciest cards", () => {
  const cards = new Map<string, Card>([
    ["SOR_010", card("SOR", "010", "L", "Leader", ["Aggression"], { MarketPrice: "9.00" })],
    ["SOR_021", card("SOR", "021", "B", "Base", ["Aggression"])],
    ["SOR_100", card("SOR", "100", "A", "Unit", ["Aggression"], { MarketPrice: "1.50" })],
    ["SOR_101", card("SOR", "101", "B", "Unit", ["Aggression"])],
    ["SOR_102", card("SOR", "102", "C", "Unit", ["Aggression"], { MarketPrice: "0.25" })],
    ["SOR_103", card("SOR", "103", "D", "Unit", ["Aggression"], { MarketPrice: "0.10" })],
  ]);
  const input = (sideboard: { id: string; count: number }[]) => ({
    leader: "SOR_010",
    base: "SOR_021",
    deck: [{ id: "SOR_100", count: 2 }, { id: "SOR_101", count: 1 }, { id: "SOR_103", count: 3 }],
    sideboard,
  });
  // 9 + 3 + 0.30 + 1 = 13.30; the base and B have no price. D's $0.30 is under a tenth of it, so not named.
  assert.match(
    analyzeDeck(input([{ id: "SOR_102", count: 4 }]), cards),
    /\nPrice \(estimate, swu-db market, USD\): \$13\.30 for the whole deck with leader and base \(main \$3\.30, sideboard \$1\.00, leader \+ base \$9\.00\); 2 of 12 cards have no price\. Priciest: 1x L \$9\.00 \(68%\); 2x A \$3\.00 \(23%\)\.\n/,
  );
  // No sideboard: no sideboard part.
  assert.match(analyzeDeck(input([]), cards), /\nPrice \(.*\): \$12\.30 for the whole deck with leader and base \(main \$3\.30, leader \+ base \$9\.00\); /);
  const p = deckPrice(input([{ id: "SOR_102", count: 4 }, { id: "SOR_100", count: 1 }]), cards);
  // Main deck and sideboard copies of one card count together.
  assert.deepEqual(p.costly[1], { name: "A", copies: 3, cost: 4.5 });
  // Nothing priced: no line.
  assert.equal(priceLine(deckPrice({ leader: "SOR_021", base: "SOR_021", deck: [{ id: "SOR_101", count: 3 }] }, cards)), "");
  // prices: each row carries its market price, before its stats; without it, none does.
  assert.match(analyzeDeck(input([]), cards, undefined, undefined, { prices: true }), /\n2x SOR_100 \| A \| Unit \| Aggression \| cost 2 \| \$1\.50\n/);
  assert.doesNotMatch(analyzeDeck(input([]), cards), /\n2x SOR_100 .*\$/);
});

// ---- Deck maths ------------------------------------------------------------------------------

/** C(n, k) as a float, for checking chanceOfAny against the textbook formula. */
const choose = (n: number, k: number): number => (k < 0 || k > n ? 0 : k === 0 ? 1 : (choose(n - 1, k - 1) * n) / k);

test("chanceOfAny is the hypergeometric chance of at least one hit in the opening hand", () => {
  const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-12, `${a} != ${b}`);
  close(chanceOfAny(50, 17), 1 - choose(33, 6) / choose(50, 6)); // 93.0%
  close(chanceOfAny(50, 1), 6 / 50);
  close(chanceOfAny(51, 9, 7), 1 - choose(42, 7) / choose(51, 7));
  assert.equal(chanceOfAny(50, 0), 0);
  // Fewer than 6 non-hits: every hand holds one.
  assert.equal(chanceOfAny(50, 45), 1);
  // A deck smaller than the hand is drawn whole.
  assert.equal(chanceOfAny(4, 1), 1);
  assert.equal(chanceOfAny(4, 0), 0);
  assert.equal(chanceOfAny(0, 0), 0);
  close(withMulligan(chanceOfAny(50, 17)), 1 - (choose(33, 6) / choose(50, 6)) ** 2);
  assert.equal(withMulligan(0), 0);
  assert.equal(withMulligan(1), 1);
});

test("statDiff compares a unit's power + HP with printed cost x 2 + 2", () => {
  const unit = (cost: string, power: string | undefined, hp: string | undefined) =>
    card("X", "1", "u", "Unit", ["Command"], { Cost: cost, Power: power, HP: hp });
  assert.equal(statDiff(unit("3", "4", "4")), 0);
  assert.equal(statDiff(unit("5", "7", "7")), 2);
  assert.equal(statDiff(unit("3", "0", "5")), -3);
  assert.equal(statDiff(unit("0", "1", "1")), 0); // cost 0: the line is 2
  assert.equal(statDiff(unit("0", "0", "1")), -1);
  // Not plain numbers, missing stats, and non-units have no difference.
  assert.equal(statDiff(unit("3", "X", "4")), undefined);
  assert.equal(statDiff(unit("3", "4", "")), undefined);
  assert.equal(statDiff(unit("3", "4", undefined)), undefined);
  assert.equal(statDiff(unit("", "4", "4")), undefined);
  assert.equal(statDiff(card("X", "1", "upg", "Upgrade", [], { Cost: "2", Power: "1", HP: "3" })), undefined);
  assert.equal(statDiff(card("X", "T1", "Beast", "Token Unit", [], { Cost: "0", Power: "3", HP: "3" })), undefined);
});

test("abilityTags names the kinds of ability a card's text shows, combined triggers split", () => {
  const unit = (FrontText: string, Keywords?: string[]) => card("X", "1", "u", "Unit", [], { Cost: "5", FrontText, Keywords });
  // Shapes from swu-db's card text (HMW_261, HMW_122, HMW_121, HMW_138, SOR_090, SOR_129, JTL_142).
  assert.deepEqual(abilityTags(unit("When Played: You may exhaust a unit with 3 or less power.\nOn Attack: You may heal 3 damage.")), ["When Played", "On Attack"]);
  assert.deepEqual(abilityTags(unit("When Played/When Defeated: Choose a non-Vehicle unit in your discard pile.")), ["When Played", "When Defeated"]);
  assert.deepEqual(abilityTags(unit("When Defeated/On Attack: Draw a card.")), ["When Defeated", "On Attack"]);
  assert.deepEqual(abilityTags(unit("When Deployed: Deal 2 damage to a unit.")), ["When Deployed"]);
  assert.deepEqual(abilityTags(unit("Action [{exhaust}]: Play an IMPERIAL unit from your hand.")), ["Action"]);
  assert.deepEqual(abilityTags(unit("Action [C=2, Exhaust]: Deal 1 damage.")), ["Action"]);
  // Keywords as swu-db lists them, any case, reminder text or not.
  assert.deepEqual(
    abilityTags(unit("SENTINEL\nOVERWHELM\nWhen Played: You may deal damage to a unit.", ["Overwhelm", "Sentinel"])),
    ["When Played", "Overwhelm", "Sentinel"],
  );
  assert.deepEqual(abilityTags(unit("Raid 4 (This unit gets +4/+0 while attacking.)", ["Raid"])), ["Raid"]);
  // A keyword swu-db lists that the text only gains on a condition is marked so; the condition line is a constant ability.
  assert.deepEqual(
    abilityTags(unit("While there are 3 or more Command aspect icons among friendly units, this unit gains Raid 4.", ["Raid"])),
    ["Raid (granted or conditional)", "constant ability"],
  );
  // Mon Mothma, Truth is an Abyss: she gives Overwhelm to another unit, she does not have it.
  assert.deepEqual(
    abilityTags(unit("When Played: You may attack with another unit. For this attack, it gains Overwhelm.", ["Overwhelm"])),
    ["When Played", "Overwhelm (granted or conditional)"],
  );
  // Obi-Wan Kenobi, Protective Padawan style: Sentinel only for the phase after a trigger.
  assert.deepEqual(
    abilityTags(unit("When you play a Force unit: This unit gains Sentinel for this phase.", ["Sentinel"])),
    ["When you play a Force unit", "Sentinel (granted or conditional)"],
  );
  // Other triggers are shown by their label as written, parentheses included (Luminara Unduli, Captain Typho).
  assert.deepEqual(
    abilityTags(unit("When you play a unit (including this one): You may attack with a unit. It gets +2/+0 for this attack.")),
    ["When you play a unit (including this one)"],
  );
  assert.deepEqual(abilityTags(unit("When this unit is attacked: You may heal 1 damage from your base.")), ["When this unit is attacked"]);
  assert.deepEqual(abilityTags(unit("When you play another unit that costs 3 or less: Heal 1 damage from your base.")), [
    "When you play another unit that costs 3 or less",
  ]);
  assert.deepEqual(abilityTags(unit("When Played/On Defense: Deal 1 damage.\nOn Defense: Heal 1.")), ["When Played", "On Defense"]);
  assert.deepEqual(abilityTags(unit(`When ${"a very long condition ".repeat(4)}happens: Draw.`)), [
    "When a very long condition a very long...",
  ]);
  // Unlabelled lines, and labels that grant ("... gains:"), are constant abilities.
  assert.deepEqual(abilityTags(unit("While this unit is attacking, the defending unit gets -3/-0.")), ["constant ability"]);
  assert.deepEqual(
    abilityTags(unit('While this unit is in the space arena, she can\'t ready and gains: "Action [use the Force]: Move this unit."')),
    ["constant ability"],
  );
  // A pilot's upgrade-mode text counts under Piloting, not as the unit's own trigger.
  assert.deepEqual(
    abilityTags(unit('Piloting [C=3 Aggression Villainy]\nAttached unit gains: "On Attack: You may deal 1 damage to a unit."', ["Piloting"])),
    ["Piloting"],
  );
  assert.deepEqual(abilityTags(unit("Piloting [C=2]\nWhen played as an upgrade: Deal 1 damage to a unit.", ["Piloting"])), ["Piloting"]);
  // Vanilla units.
  assert.deepEqual(abilityTags(unit("")), ["no abilities"]);
  assert.deepEqual(abilityTags(card("X", "1", "u", "Unit", [])), ["no abilities"]);
});

test("playCost adds the aspect penalty to a numeric printed cost", () => {
  const provided = ["Aggression", "Villainy", "Aggression"];
  assert.equal(playCost(card("X", "1", "a", "Unit", ["Aggression"], { Cost: "3" }), provided), 3);
  assert.equal(playCost(card("X", "1", "a", "Unit", ["Command", "Heroism"], { Cost: "2" }), provided), 6);
  assert.equal(playCost(card("X", "1", "a", "Unit", ["Command"], { Cost: "0" }), provided), 2);
  assert.equal(playCost(card("X", "1", "a", "Unit", ["Command"], { Cost: "X" }), provided), undefined);
});

test("deck analysis: play-cost curve by role, turn-1 units, top end, stats and what 4+ units bring", () => {
  const u = (num: string, name: string, aspects: string[], cost: string, stats: string, extra: Partial<Card> = {}) => {
    const [Power, HP] = stats.split("/");
    return card("SOR", num, name, "Unit", aspects, { Cost: cost, Power, HP, Arenas: ["Ground"], ...extra });
  };
  const cards = new Map<string, Card>([
    ["SOR_010", card("SOR", "010", "L", "Leader", ["Aggression", "Villainy"])],
    ["SOR_021", card("SOR", "021", "B", "Base", ["Aggression"])],
    ["SOR_100", u("100", "Zero", ["Aggression"], "0", "1/1")],
    ["SOR_101", u("101", "Off Two", ["Command"], "2", "4/4")], // play cost 4
    ["SOR_102", u("102", "Ship", ["Aggression"], "4", "6/4", { Arenas: ["Space"], FrontText: "When Played: Draw a card." })],
    ["SOR_103", u("103", "Big", ["Villainy"], "5", "6/7")],
    ["SOR_104", u("104", "Odd", ["Aggression"], "5", "X/5", { Keywords: ["Ambush"], FrontText: "Ambush" })],
    ["SOR_105", card("SOR", "105", "Boom", "Event", ["Command", "Heroism"], { Cost: "3", FrontText: "Deal 3 damage." })], // play cost 7
    ["SOR_106", card("SOR", "106", "Hat", "Upgrade", ["Aggression"], { Cost: "1", Power: "1", HP: "1" })],
  ]);
  const deck = ["100", "101", "102", "103", "104", "105", "106"].map((n) => ({ id: `SOR_${n}`, count: 1 }));
  deck[0].count = 2;
  const input = () => ({ leader: "SOR_010", base: "SOR_021", deck, sideboard: [{ id: "SOR_103", count: 1 }] });
  const report = analyzeDeck(input(), cards);
  const lines = report.split("\n");
  const has = (l: string) => assert.ok(lines.includes(l), `missing line: ${l}\n---\n${report}`);
  // The printed curve is left out once the play-cost curve can be given: penalties show on each card.
  assert.doesNotMatch(report, /Cost curve \(printed cost\)/);
  has("Play-cost curve (printed cost + aspect penalty), copies by role:");
  has("  cost  ground  space  events  upgrades  total");
  has("     0       2      0       0         0      2");
  has("     1       0      0       0         1      1");
  has("     4       1      1       0         0      2");
  has("     7       0      0       1         0      1");
  // 2 of 8 cards: 1 - C(6,6)/C(8,6) = 1 - 1/28.
  has("Turn-1 units (play cost 2 or less): 2 of 8 cards; at least one in the opening 6: 96.4%, with one mulligan: 99.9%");
  has("Top end (play cost 7 or more): 1 card: 1x Boom (cost 3 +4)");
  // Zero 0, Off Two +2 (printed cost, not play cost), Ship 0, Big +1; Odd has no plain power.
  has("Unit stats (power + HP against printed cost x 2 + 2; ignores abilities): average +0.6 over 5 unit copies");
  // Units of printed cost 4+, by cost then name: a plain listing, no grouping.
  const i = lines.findIndex((l) => l.startsWith("Units costing 4+ (printed): stats and the kinds of ability"));
  assert.ok(i > 0, report);
  assert.deepEqual(lines.slice(i + 1, i + 4), [
    "  1x Ship | cost 4 | stats 0 | When Played",
    "  1x Big | cost 5 | stats +1 | no abilities",
    "  1x Odd | cost 5 | Ambush",
  ]);
  assert.equal(lines[i + 4], "");
  has("2x SOR_100 | Zero | Unit | Aggression | cost 0 | 1/1 | Ground | stats 0");
  has("1x SOR_101 | Off Two | Unit | Command | cost 2 | 4/4 | Ground | stats +2 | OFF-ASPECT +2");
  has("1x SOR_104 | Odd | Unit | Aggression | cost 5 | X/5 | Ground");
  has("1x SOR_106 | Hat | Upgrade | Aggression | cost 1 | 1/1");
  // Sideboard rows carry the stat difference too.
  assert.match(report, /\n## Sideboard\n1x SOR_103 \| Big \| .* \| stats \+1\n/);
  // Rules text only on request; marks stay on the first line.
  assert.doesNotMatch(report, /Draw a card/);
  const withText = analyzeDeck(input(), cards, undefined, undefined, { includeText: true });
  assert.match(withText, /\n1x SOR_101 \| Off Two \| .* \| stats \+2 \| OFF-ASPECT \+2\n {4}\(no rules text\)\n/);
  assert.match(withText, /\n1x SOR_102 \| Ship \| .* \| stats 0\n {4}When Played: Draw a card\.\n/);
  assert.match(withText, /\n## Sideboard\n1x SOR_103 \| Big \| .* \| stats \+1\n {4}\(no rules text\)\n/);
});

test("sideboard cards that would pay an aspect penalty get their own line and row marker, outside the main-deck warning and curve", () => {
  const cards = new Map<string, Card>([
    ["SOR_010", card("SOR", "010", "L", "Leader", ["Command", "Heroism"])],
    ["SOR_021", card("SOR", "021", "B", "Base", ["Aggression"])],
    ["SOR_100", card("SOR", "100", "E", "Event", ["Command"], { Cost: "1" })],
    ["SOR_101", card("SOR", "101", "Direct Hit", "Event", ["Vigilance"], { Cost: "1" })],
  ]);
  const deck = [{ id: "SOR_100", count: 3 }];
  const report = analyzeDeck({ leader: "SOR_010", base: "SOR_021", deck, sideboard: [{ id: "SOR_101", count: 2 }] }, cards);
  assert.match(report, /\nSplash targets \(off-aspect main-deck cards\): none\.\nSideboard off-aspect: 2x Direct Hit \(Vigilance\) \+2\n/);
  assert.match(report, /\n## Sideboard\n2x SOR_101 \| Direct Hit \| Event \| Vigilance \| cost 1 \| OFF-ASPECT \+2\n/);
  assert.doesNotMatch(report, /aspect penalty\./); // no main-deck warning
  assert.match(report, /\nPlay-cost curve \(printed cost \+ aspect penalty; no penalties here\), copies by role:\n/);
  // Without a sideboard there is no sideboard line; a sideboard without penalties says none.
  assert.doesNotMatch(analyzeDeck({ leader: "SOR_010", base: "SOR_021", deck }, cards), /Sideboard off-aspect/);
  assert.match(analyzeDeck({ leader: "SOR_010", base: "SOR_021", deck, sideboard: [{ id: "SOR_100", count: 1 }] }, cards), /\nSideboard off-aspect: none\n/);
});

test("deck analysis with no early units and no units at 4+ says so", () => {
  const cards = new Map<string, Card>([
    ["SOR_010", card("SOR", "010", "L", "Leader", ["Aggression"])],
    ["SOR_021", card("SOR", "021", "B", "Base", ["Aggression"])],
    ["SOR_100", card("SOR", "100", "E", "Event", ["Aggression"], { Cost: "1" })],
  ]);
  const report = analyzeDeck({ leader: "SOR_010", base: "SOR_021", deck: [{ id: "SOR_100", count: 3 }] }, cards);
  assert.match(report, /\nPlay-cost curve \(printed cost \+ aspect penalty; no penalties here\), copies by role:\n/);
  // A 3-card deck: the opening hand is the whole deck.
  assert.match(report, /\nTurn-1 units \(play cost 2 or less\): 0 of 3 cards; at least one in the opening 3: 0\.0%, with one mulligan: 0\.0%\n/);
  assert.match(report, /\nTop end \(play cost 7 or more\): none\n/);
  assert.match(report, /\nUnit stats against printed cost x 2 \+ 2: no units with plain-number stats\n/);
  assert.match(report, /\nSplash targets \(off-aspect main-deck cards\): none\.\n/);
  assert.doesNotMatch(report, /Units costing 4\+/);
});

test("deck analysis lists an off-aspect 4+ unit with its penalty, and one without plain stats", () => {
  const cards = new Map<string, Card>([
    ["SOR_010", card("SOR", "010", "L", "Leader", ["Aggression"])],
    ["SOR_021", card("SOR", "021", "B", "Base", ["Aggression"])],
    ["SOR_100", card("SOR", "100", "Far", "Unit", ["Command"], { Cost: "4", Power: "5", HP: "5", Keywords: ["Grit"], FrontText: "Grit" })],
    ["SOR_101", card("SOR", "101", "Odd", "Unit", ["Aggression"], { Cost: "6", Power: "X", HP: "6", FrontText: "This unit gets +1/+0 for each card in your hand." })],
  ]);
  const deck = [{ id: "SOR_101", count: 1 }, { id: "SOR_100", count: 2 }];
  const report = analyzeDeck({ leader: "SOR_010", base: "SOR_021", deck }, cards);
  assert.match(report, /\n {2}2x Far \| cost 4 \+2 \| stats 0 \| Grit\n {2}1x Odd \| cost 6 \| constant ability\n/);
});

test("splitKeywords: a keyword is the card's own only when a text line starts with it", () => {
  const c = (Type: string, FrontText: string, Keywords: string[]) => card("X", "1", "c", Type, [], { FrontText, Keywords });
  assert.deepEqual(splitKeywords(c("Unit", "Raid 2 (This unit gets +2/+0 while attacking.)\nSENTINEL", ["Raid", "Sentinel"])), {
    own: ["Raid", "Sentinel"],
    inText: [],
  });
  assert.deepEqual(
    splitKeywords(c("Unit", "When Played: You may attack with another unit. For this attack, it gains Overwhelm.", ["Overwhelm"])),
    { own: [], inText: ["Overwhelm"] },
  );
  // Upgrades and events follow the same rule: a grant is in text, a keyword line is their own.
  assert.deepEqual(splitKeywords(c("Upgrade", "Attached unit gains Sentinel.", ["Sentinel"])), { own: [], inText: ["Sentinel"] });
  assert.deepEqual(splitKeywords(c("Upgrade", "Fortify (Attach this to your base, not a unit.)", ["Fortify"])), { own: ["Fortify"], inText: [] });
  assert.deepEqual(splitKeywords(card("X", "1", "c", "Unit", [])), { own: [], inText: [] });
});

test("deck analysis: own keywords apart from granted or conditional ones; top end by play cost, with copies", () => {
  const u = (num: string, name: string, cost: string, FrontText: string, Keywords: string[]) =>
    card("SOR", num, name, "Unit", ["Aggression"], { Cost: cost, Power: "1", HP: "1", FrontText, Keywords });
  const cards = new Map<string, Card>([
    ["SOR_010", card("SOR", "010", "L", "Leader", ["Aggression"])],
    ["SOR_021", card("SOR", "021", "B", "Base", ["Aggression"])],
    ["SOR_100", u("100", "Mothma", "8", "When Played: You may attack with another unit. For this attack, it gains Overwhelm.", ["Overwhelm"])],
    ["SOR_101", u("101", "Padawan", "7", "When you play a Force unit: This unit gains Sentinel for this phase.", ["Sentinel"])],
    ["SOR_102", u("102", "Wall", "9", "Sentinel", ["Sentinel"])],
    ["SOR_103", u("103", "Ace", "7", "Sentinel", ["Sentinel"])],
  ]);
  const deck = ["100", "101", "102", "103"].map((n, i) => ({ id: `SOR_${n}`, count: i + 1 }));
  const report = analyzeDeck({ leader: "SOR_010", base: "SOR_021", deck }, cards);
  assert.match(report, /\nKeywords: Sentinel: 7 \| granted or conditional \(in text only\): Sentinel: 2, Overwhelm: 1\n/);
  assert.match(report, /\nTop end \(play cost 7 or more\): 10 cards: 4x Ace \(cost 7\); 2x Padawan \(cost 7\); 1x Mothma \(cost 8\); 3x Wall \(cost 9\)\n/);
});

// ---- Splash and Force bases ----------------------------------------------------------------------

// Every 27 and 28 HP base on swu-db (normal printings), with its text as swu-db prints it.
const specialBases: Card[] = JSON.parse(readFileSync(new URL("./fixtures/swudb/bases-27-28-hp.json", import.meta.url), "utf8")).data;
const FOUR = ["Vigilance", "Command", "Aggression", "Cunning"];

test("splashAspects finds the splash bases' epic action in their real text, and nothing else", () => {
  const splash = specialBases.filter((b) => splashAspects(b)).map(cardId);
  assert.deepEqual(splash, ["LAW_020", "LAW_021", "LAW_022", "LAW_024", "LAW_025", "LAW_027", "LAW_028", "LAW_030"]);
  for (const b of specialBases) if (splashAspects(b)) assert.deepEqual(splashAspects(b), FOUR);
  // Other epic actions (Great Pit of Carkoon, Dooku's Palace) are not a splash.
  assert.equal(splashAspects(specialBases.find((b) => cardId(b) === "LAW_023")), undefined);
  assert.equal(splashAspects(specialBases.find((b) => b.Name === "Dooku's Palace")), undefined);
  assert.equal(splashAspects(undefined), undefined);
  assert.deepEqual(specialBases.filter(isForceBase).map((b) => b.HP), Array(8).fill("28"));
});

test("splashPenalty ignores one covered icon only", () => {
  const provided = ["Cunning", "Heroism", "Vigilance"];
  const ploy = card("IC27", "168", "Cunning Ploy", "Event", ["Cunning", "Cunning"], { Cost: "4" });
  assert.equal(aspectPenalty(ploy, provided), 2);
  assert.equal(splashPenalty(ploy, provided, FOUR), 0);
  assert.equal(splashPenalty(ploy, ["Heroism"], FOUR), 2); // two missing icons, one ignored
  // A Villainy icon is not one the epic action covers.
  assert.equal(splashPenalty(card("X", "1", "v", "Unit", ["Cunning", "Villainy"]), provided, FOUR), 2);
  assert.deepEqual(missingAspects(card("X", "1", "v", "Unit", ["Command", "Command", "Villainy"]), ["Command"]), ["Command", "Villainy"]);
});

test("splashTargetsLine: counts, the chance by rounds 3 and 5, and what the base covers", () => {
  assert.equal(cardsDrawnBy(1), 6);
  assert.equal(cardsDrawnBy(3), 10);
  assert.equal(cardsDrawnBy(5), 14);
  const targets = [
    { name: "Cunning Ploy", copies: 3, penalty: 2, viaBase: 0 },
    { name: "Dark Thing", copies: 3, penalty: 2, viaBase: 2 },
  ];
  const pc = (p: number) => `${(p * 100).toFixed(1)}%`;
  const oddsOf = (k: number) => `At least one drawn by round 3 (10 cards): ${pc(chanceOfAny(50, k, 10))}; by round 5 (14): ${pc(chanceOfAny(50, k, 14))}.`;
  const odds = oddsOf(6);
  // With a splash base, the count and the chances are of what the epic action can cover; Dark Thing (Villainy) is apart.
  assert.equal(
    splashTargetsLine(targets, 50, FOUR),
    `Splash targets (off-aspect main-deck cards the base's epic action can cover): 1 different card, 3 copies: 3x Cunning Ploy +2 (+0 through the epic action). ${oddsOf(3)} The epic action covers one play per game; other copies pay in full. Off-aspect, not helped by the epic action (no icon it covers): 1 different card, 3 copies: 3x Dark Thing +2.`,
  );
  assert.equal(
    splashTargetsLine([targets[1]], 50, FOUR),
    "Splash targets (off-aspect main-deck cards the base's epic action can cover): none. Off-aspect, not helped by the epic action (no icon it covers): 1 different card, 3 copies: 3x Dark Thing +2.",
  );
  const plain = targets.map(({ viaBase: _, ...t }) => t);
  assert.equal(
    splashTargetsLine(plain, 50),
    `Splash targets (off-aspect main-deck cards): 2 different cards, 6 copies: 3x Cunning Ploy +2; 3x Dark Thing +2. ${odds} No splash base: each copy pays its penalty.`,
  );
  assert.equal(splashTargetsLine([], 50), "Splash targets (off-aspect main-deck cards): none.");
  assert.equal(splashTargetsLine([], 50, FOUR), "Splash targets (off-aspect main-deck cards the base's epic action can cover): none; the base's epic action has nothing to cover");
});

test("deck analysis with a splash base, a Force base, and neither", () => {
  const base = (id: string) => specialBases.find((b) => cardId(b) === id) as Card;
  const cards = new Map<string, Card>([
    ["SOR_010", card("SOR", "010", "L", "Leader", ["Cunning", "Heroism"])],
    ["LAW_021", base("LAW_021")], // Coaxium Mine, Vigilance splash
    ["LOF_029", base("LOF_029")], // Crystal Caves, Cunning Force
    ["SOR_021", card("SOR", "021", "B", "Base", ["Vigilance"])],
    ["SOR_100", card("SOR", "100", "U", "Unit", ["Cunning"], { Cost: "2", Power: "2", HP: "3", Traits: ["FORCE"] })],
    ["IC27_168", card("IC27", "168", "Cunning Ploy", "Event", ["Cunning", "Cunning"], { Cost: "4" })],
    ["SOR_101", card("SOR", "101", "Dark Thing", "Unit", ["Cunning", "Villainy"], { Cost: "3", Power: "3", HP: "3" })],
  ]);
  const deck = (...extra: { id: string; count: number }[]) => [{ id: "SOR_100", count: 3 }, ...extra];
  const splash = analyzeDeck({ leader: "SOR_010", base: "LAW_021", deck: deck({ id: "IC27_168", count: 3 }) }, cards);
  assert.match(splash, /\nSplash base: its epic action plays a card from your hand ignoring 1 of its Vigilance, Command, Aggression or Cunning aspect penalties, once per game\.\n/);
  assert.match(splash, /\nPlay-cost curve \(printed cost \+ aspect penalty; without the base's epic action\), copies by role:\n/);
  assert.match(splash, /\nSplash targets \(off-aspect main-deck cards the base's epic action can cover\): 1 different card, 3 copies: 3x Cunning Ploy \+2 \(\+0 through the epic action\)\. At least one drawn by round 3 \(6 cards\): 100\.0%; .* The epic action covers one play per game/);
  assert.doesNotMatch(splash, /\nOff-aspect:/);
  // Both kinds: the chances are of the covered card alone (3 of 50), the Villainy card is listed apart.
  const both = analyzeDeck({ leader: "SOR_010", base: "LAW_021", deck: [{ id: "SOR_100", count: 44 }, { id: "IC27_168", count: 3 }, { id: "SOR_101", count: 3 }] }, cards);
  assert.match(
    both,
    new RegExp(`\\nSplash targets \\(off-aspect main-deck cards the base's epic action can cover\\): 1 different card, 3 copies: 3x Cunning Ploy \\+2 \\(\\+0 through the epic action\\)\\. At least one drawn by round 3 \\(10 cards\\): ${(chanceOfAny(50, 3, 10) * 100).toFixed(1)}%; .*other copies pay in full\\. Off-aspect, not helped by the epic action \\(no icon it covers\\): 1 different card, 3 copies: 3x Dark Thing \\+2\\.\\n`),
  );
  assert.doesNotMatch(splash, /Force base/);
  // A splash base with nothing off-aspect says so; the curve label is the plain one.
  const none = analyzeDeck({ leader: "SOR_010", base: "LAW_021", deck: deck() }, cards);
  assert.match(none, /\nSplash targets \(off-aspect main-deck cards the base's epic action can cover\): none; the base's epic action has nothing to cover\n/);
  assert.match(none, /\nPlay-cost curve \(printed cost \+ aspect penalty; no penalties here\)/);
  // A plain base: each target pays its penalty; with nothing off-aspect, the targets line says none.
  const plain = analyzeDeck({ leader: "SOR_010", base: "SOR_021", deck: deck({ id: "IC27_168", count: 3 }) }, cards);
  assert.match(plain, /\nSplash targets .*: 3x Cunning Ploy \+2\. .* No splash base: each copy pays its penalty\.\n/);
  assert.match(plain, /\nPlay-cost curve \(printed cost \+ aspect penalty\), copies by role:\n/);
  assert.doesNotMatch(plain, /Splash base|Force base/);
  assert.match(analyzeDeck({ leader: "SOR_010", base: "SOR_021", deck: deck() }, cards), /\nSplash targets \(off-aspect main-deck cards\): none\.\n/);
  const force = analyzeDeck({ leader: "SOR_010", base: "LOF_029", deck: deck() }, cards);
  assert.match(force, /\nForce base: when a friendly Force unit attacks, the Force is with you \(you create your Force token\)\. Main-deck units with the FORCE trait: 3 copies of 1 card \(the leader not counted\)\.\n/);
});

test("copiesLines: cards at each copy count, the draw odds of a 3-, 2- and 1-of, and the short-run cards cheapest first", () => {
  const pc = (k: number, n: number) => `${(chanceOfAny(50, k, n) * 100).toFixed(1)}%`;
  const entries = [
    { name: "Big", copies: 1, cost: 7 },
    { name: "A", copies: 3, cost: 2 },
    { name: "B", copies: 3, cost: 3 },
    { name: "Cheap", copies: 2, cost: 1 },
    { name: "Odd", copies: 2 },
  ];
  assert.deepEqual(copiesLines(entries, 50), [
    `Copies: 5 different cards: 2 at 3x (6 cards), 2 at 2x (4), 1 at 1x (1). A given 3x / 2x / 1x card drawn by round 3 (10 cards): ${pc(3, 10)} / ${pc(2, 10)} / ${pc(1, 10)}; by round 5 (14): ${pc(3, 14)} / ${pc(2, 14)} / ${pc(1, 14)}`,
    "Run at 1x or 2x, by play cost, cheapest first: 2x Cheap (1); 1x Big (7); 2x Odd (?)",
  ]);
  assert.equal(pc(1, 10), "20.0%");
  // All at 3x: no short-run line. Many short-run cards: the list is cut with a count.
  assert.equal(copiesLines([{ name: "A", copies: 3, cost: 2 }], 50).length, 1);
  const many = Array.from({ length: 15 }, (_, i) => ({ name: `C${String(i).padStart(2, "0")}`, copies: 1, cost: i }));
  assert.match(copiesLines(many, 50)[1], /: 1x C00 \(0\); .*; 1x C11 \(11\); and 3 more$/);
  assert.deepEqual(copiesLines([], 0), ["Copies: no main-deck cards"]);
});
