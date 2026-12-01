// check_deck end to end: card pool legality (rotation, suspensions) on top of the deck checks.
// Fixtures are live swu-db responses for these decks, trimmed to the fields the report uses.
import assert from "node:assert/strict";
import { test } from "node:test";
import { API } from "../src/swudb.ts";
import { callTool, fakeUpstream, fixture, hang, json, type Reply } from "./helpers.ts";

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
  assert.match(res.text, /^# Tarfful \(Premier check\)\nLEGAL by the checks below\n\nLeader: HMW_010 /);
  assert.doesNotMatch(res.text, /ERROR|WARN|SUSPENDED|NOT IN/);
  assert.match(res.text, /\nCard pool checked against swu-db's Premier legality \(rotation and suspensions\)\. /);
  // One set dump, then one search each for the deck's names that are out of the pool / suspended.
  assert.equal(fake.calls.length, 3);
  assert.equal(fake.calls[0], `${API}/cards/hmw`);
  const searches = fake.calls.slice(1).map((u) => new URL(u).searchParams.get("q") ?? "");
  assert.deepEqual(searches.map((q) => q.split(" (")[0]).sort(), ["-format:premier", "suspended:premier"]);
  // Names with an apostrophe are searched by the part without it (Ben Kenobi's subtitle is not searched).
  assert.match(searches[0], /^\S+ \(name:"Arena Reek" or .*name:"Ben Kenobi" or .* or name:"Tarfful"\)$/);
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
  assert.match(res.text, /\n3x SOR_113 \| Homestead Militia \| .* \| \$0\.04\n/);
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
    assert.match(res.text, /\nNot checked: Premier rotation\/suspensions \(lookup failed\), /);
    assert.match(res.text, /\n## SWUDB import JSON\n\{"metadata"/);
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
  assert.match(res.text, /^# Tarfful \(Eternal check\)\nLEGAL by the checks below\n/);
  assert.match(res.text, /\nCard pool checked against swu-db's Eternal legality/);
});
