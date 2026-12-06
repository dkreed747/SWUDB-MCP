import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { metaName, nameKey, resolveBase, resolveCardIds, resolveLeader, splitDisplayName, withId } from "../src/metacards.ts";
import { API } from "../src/swudb.ts";
import { clearMetaMemo, META_API, MetaInputError } from "../src/swumetastats.ts";
import { fakeUpstream, fixture, json } from "./helpers.ts";

const NAMES = `${API}/cards/search?q=name*`;
const BOUNDS = `${META_API}/api/meta-boundaries?format=Premier`;
const LEADERS = `${META_API}/api/cards?type=leaders`;
const BASES = `${META_API}/api/cards?type=bases`;
const SWU_BASES = `${API}/cards/search?q=type%3Abase`;

/** The usual routes: swu-db name searches, Meta Stats lists and boundaries. */
function routes(extra = {}) {
  return {
    [NAMES]: fixture("swumetastats/swudb-names.json"),
    [BOUNDS]: fixture("swumetastats/boundaries-premier.json"),
    [LEADERS]: fixture("swumetastats/leaders.json"),
    [BASES]: fixture("swumetastats/bases.json"),
    [SWU_BASES]: fixture("swumetastats/swudb-bases.json"),
    ...extra,
  };
}

const decklist = JSON.parse(readFileSync(new URL("./fixtures/swumetastats/decklist.json", import.meta.url), "utf8"))
  .decklists[0];

beforeEach(() => clearMetaMemo());

test("name helpers", () => {
  assert.deepEqual(splitDisplayName("Han Solo | Reluctant Hero"), {
    name: "Han Solo",
    subtitle: "Reluctant Hero",
    truncated: false,
  });
  assert.deepEqual(splitDisplayName("Jar Jar Binks | Mesa Propose…"), {
    name: "Jar Jar Binks",
    subtitle: "Mesa Propose",
    truncated: true,
  });
  assert.equal(nameKey("Padmé Amidala | Follow My Lead"), "padmeamidalafollowmylead");
  assert.equal(
    metaName({ Set: "HMW", Number: "004", Name: "Grand Moff Tarkin // The Death Star", Subtitle: "Tyrant of the Outer Rim // Icon of Tyranny", Type: "Leader" }),
    "Grand Moff Tarkin | Tyrant of the Outer Rim",
  );
  assert.equal(metaName({ Set: "TWI", Number: "020", Name: "Sundari", Subtitle: "Mandalore", Type: "Base" }), "Sundari");
});

test("every card in a real decklist resolves with one swu-db search, cold", async (t) => {
  const fake = fakeUpstream(t, routes());
  const names = decklist.cards.map((c: any) => ({ name: c.cardName, type: c.card.type }));
  names.push({ name: decklist.leaderName, set: decklist.leaderCard.set, type: "Leader" });
  const ids = await resolveCardIds(names, fake.upstream);
  const distinct = new Set(names.map((n: any) => n.name));
  assert.equal(ids.size, distinct.size);
  assert.deepEqual(
    [...ids].filter(([, r]) => !r.id),
    [],
  );
  assert.equal(ids.get("Bioweapons Lab")?.id, "HMW_027"); // base: swu-db subtitle "Naboo", none on Meta Stats
  assert.equal(ids.get("Doctor Hemlock | Emotion Has No Place Here")?.id, "HMW_003");
  assert.equal(ids.get("Moisture Farmer")?.id, "IC27_047"); // reprint: newest tournament set wins
  assert.ok(ids.get("Boba Fett's Rancor | Emotionally Complex Creature")?.id); // apostrophe in the name
  assert.equal(withId("Bioweapons Lab", ids), "Bioweapons Lab (HMW_027)");
  // Cold cost: one batched swu-db search, plus the meta windows to order reprints.
  assert.equal(fake.calls.length, 2);
  assert.match(fake.calls[0], /^https:\/\/api\.swu-db\.com\/cards\/search\?q=name%3A%22/);
  assert.equal(fake.calls[1], BOUNDS);
  // Warm: memoised, no requests.
  await resolveCardIds(names, fake.upstream);
  assert.equal(fake.calls.length, 2);
});

test("swu-db spelling differences: typos fuzzily, renames via a Meta Stats search, unknowns as null", async (t) => {
  const rex = `${META_API}/api/cards?type=all&search=Captain+Rex&pageSize=50`;
  const fake = fakeUpstream(
    t,
    routes({
      [rex]: fixture("swumetastats/cards-search-captain-rex.json"),
      [`${META_API}/api/cards?type=all&search=Nobody+Special&pageSize=50`]: json({ cards: [], total: 0 }),
    }),
  );
  const ids = await resolveCardIds(
    [
      "Iden Versio | Inferno Squad Commander", // swu-db: "Infero"
      "Jabba the Hutt | His High Exaltedness", // swu-db: "Exaltdeness"
      "Grand Moff Tarkin | Tyrant of the Outer Rim", // swu-db: double-sided name
      "Captain Rex | Staunch Advocate", // swu-db calls IC27_041 "Unwavering Belief"
      "Sundari", // base: "Sundari, Mandalore" on swu-db
      "Vigilance 30 HP",
      "Nobody Special | Not a Card",
    ],
    fake.upstream,
  );
  assert.deepEqual(Object.fromEntries(ids), {
    "Iden Versio | Inferno Squad Commander": { id: "SOR_002" },
    "Jabba the Hutt | His High Exaltedness": { id: "SHD_006" },
    "Grand Moff Tarkin | Tyrant of the Outer Rim": { id: "HMW_004" },
    "Captain Rex | Staunch Advocate": { id: "IC27_041" },
    Sundari: { id: "TWI_020" },
    "Vigilance 30 HP": { id: null, reason: "a base group, not a single card" },
    "Nobody Special | Not a Card": { id: null, reason: "no card with this name on swu-db or SWU Meta Stats" },
  });
  assert.equal(withId("Nobody Special | Not a Card", ids), "Nobody Special | Not a Card");
});

test("upstream failures leave names unresolved instead of throwing", async (t) => {
  const fake = fakeUpstream(t, {
    [NAMES]: { status: 500, body: "Internal server error" },
    [`${META_API}/api/cards?type=all*`]: { status: 429, body: "Too Many Requests" },
  });
  const ids = await resolveCardIds(["Han Solo | Reluctant Hero"], fake.upstream);
  const r = ids.get("Han Solo | Reluctant Hero");
  assert.equal(r?.id, null);
  assert.match(r?.reason ?? "", /^lookup failed: SWU Meta Stats is rate limiting requests \(HTTP 429\)/);
});

test("fallbacks are capped so a call stays within a few requests", async (t) => {
  const fake = fakeUpstream(t, {
    [NAMES]: json({ total_cards: 0, data: [] }),
    [`${META_API}/api/cards?type=all*`]: json({ cards: [] }),
  });
  const names = Array.from({ length: 10 }, (_, i) => `Unknown Card ${i} | Sub`);
  const ids = await resolveCardIds(names, fake.upstream, { maxFallbacks: 2 });
  assert.equal(fake.calls.length, 3);
  assert.equal(ids.get("Unknown Card 9 | Sub")?.reason, "not looked up: too many unusual names in one call");
});

test("resolveLeader takes an id, any-case names, and reports ambiguity with ids", async (t) => {
  const fake = fakeUpstream(
    t,
    routes({
      [`${API}/cards/hmw/10`]: fixture("swumetastats/swudb-card-hmw-010.json"),
      [`${API}/cards/hmw/255`]: fixture("swumetastats/swudb-card-hmw-255.json"),
      // swu-db spells this leader "C-3P0", so its id comes from a Meta Stats card search.
      [`${META_API}/api/cards?type=all&search=C-3PO&pageSize=50`]: json({
        cards: [{ name: "C-3PO | Human-Cyborg Relations", set: "sec", number: "15", type: "Leader" }],
      }),
    }),
  );
  const up = fake.upstream;
  assert.deepEqual(await resolveLeader("HMW_010", up), {
    name: "Tarfful | Fighting From the Shadowlands",
    id: "HMW_010",
    aspects: "Command, Heroism",
  });
  assert.deepEqual(fake.calls, [LEADERS, `${API}/cards/hmw/10`]);
  assert.equal((await resolveLeader("hmw-10", up)).name, "Tarfful | Fighting From the Shadowlands");

  const c3po = await resolveLeader("c-3po, human-cyborg relations", up);
  assert.equal(c3po.name, "C-3PO | Human-Cyborg Relations");
  assert.equal(c3po.id, "SEC_015");
  assert.deepEqual(await resolveLeader("tarfful", up), {
    name: "Tarfful | Fighting From the Shadowlands",
    id: "HMW_010",
    aspects: "Command, Heroism",
  });

  await assert.rejects(resolveLeader("Jabba the Hutt", up), (e) => {
    assert.ok(e instanceof MetaInputError);
    assert.equal(
      e.message,
      'Leader "Jabba the Hutt" is ambiguous; SWU Meta Stats has 3 matching leaders: Jabba the Hutt | Crime Boss (LAW_015); Jabba the Hutt | His High Exaltedness (SHD_006); Jabba the Hutt | Wonderful Human Being (SEC_002). Pass the full name or the card id.',
    );
    return true;
  });
  await assert.rejects(resolveLeader("Grand Mof Tarkn", up), {
    message:
      'No leader matches "Grand Mof Tarkn" on SWU Meta Stats. Closest: SOR_007 Grand Moff Tarkin, Oversector Governor (Leader); Grand Moff Tarkin | Tyrant of the Outer Rim. Pass a full leader name ("Name | Subtitle") or a card id such as SOR_010.',
  });
  await assert.rejects(resolveLeader("HMW_255", up), {
    message: "HMW_255 is C-3P0, Captivating Storyteller, a Unit, not a leader.",
  });
});

test("resolveBase handles group labels, named bases, plain bases by name or id, and unknowns", async (t) => {
  const fake = fakeUpstream(
    t,
    routes({
      [`${API}/cards/hmw/27`]: fixture("swumetastats/swudb-card-hmw-027.json"),
      [`${API}/cards/hmw/10`]: fixture("swumetastats/swudb-card-hmw-010.json"),
    }),
  );
  const up = fake.upstream;
  assert.deepEqual(await resolveBase("vigilance 27 hp", up), {
    kind: "group",
    name: "Vigilance 27 HP - Splash",
    group: "Vigilance 27 HP - Splash",
    id: null,
    aspect: "Vigilance",
    description: 'base group "Vigilance 27 HP - Splash"',
  });
  assert.deepEqual(fake.calls, []); // labels need no lookup

  assert.deepEqual(await resolveBase("data vault", up), {
    kind: "base",
    name: "Data Vault",
    group: "Data Vault",
    id: "JTL_024",
    aspect: "Command",
    description: "Data Vault (JTL_024)",
  });
  assert.deepEqual(await resolveBase("Sundari, Mandalore", up), {
    kind: "base",
    name: "Sundari",
    group: "Vigilance 30 HP",
    id: "TWI_020",
    aspect: "Vigilance",
    description: 'Sundari (TWI_020), counted by SWU Meta Stats in the group "Vigilance 30 HP"',
  });
  assert.equal((await resolveBase("sundari", up)).id, "TWI_020");
  assert.equal((await resolveBase("Sundari Palace", up)).group, "Sundari Palace"); // a named base on Meta Stats
  assert.equal((await resolveBase("HMW_027", up)).description, 'Bioweapons Lab (HMW_027), counted by SWU Meta Stats in the group "Aggression 30 HP"');
  assert.equal((await resolveBase("Mos Eisley", up)).id, "IC27_012");
  assert.equal((await resolveBase("aldhani garrison", up)).group, "Command 27 HP - Splash");

  await assert.rejects(resolveBase("Echo", up), {
    message: 'Base "Echo" is ambiguous: Echo Base, Hoth (SOR_024); Echo Caverns, Hoth (IBH_002). Pass the full name or the card id.',
  });
  await assert.rejects(resolveBase("Kachirro", up), (e) => {
    assert.ok(e instanceof MetaInputError);
    assert.match(e.message, /^No base matches "Kachirro"\. Closest: Kachirho/);
    return true;
  });
  await assert.rejects(resolveBase("HMW_010", up), {
    message: "HMW_010 is Tarfful, Fighting From the Shadowlands, a Leader, not a base.",
  });
});

test("names match against an indexed pool: front and full names, each printing once", async (t) => {
  const card = (set: string, number: string, Name: string, Subtitle: string, Type = "Unit") => ({ Set: set, Number: number, Name, Subtitle, Type });
  const pool = [
    // Filler that shares no name key, as in a batched search for many names.
    ...Array.from({ length: 300 }, (_, i) => card("SOR", String(100 + i), `Filler ${i}`, "Nobody")),
    card("HMW", "004", "Grand Moff Tarkin // The Death Star", "Tyrant of the Outer Rim // Icon of Tyranny", "Leader"),
    card("SOR", "010", "Grand Moff Tarkin", "Oversector Governor", "Leader"),
    card("SOR", "095", "Battlefield Marine", ""),
    card("IC27", "095", "Battlefield Marine", ""),
  ];
  const fake = fakeUpstream(t, {
    [NAMES]: json({ total_cards: pool.length, data: pool }),
    [BOUNDS]: fixture("swumetastats/boundaries-premier.json"),
  });
  const ids = await resolveCardIds(
    ["Grand Moff Tarkin | Tyrant of the Outer Rim", "Grand Moff Tarkin | Oversector Governor", "Battlefield Marine", "Filler 7 | Nobody"],
    fake.upstream,
  );
  assert.deepEqual(Object.fromEntries([...ids].map(([k, v]) => [k, v.id])), {
    "Grand Moff Tarkin | Tyrant of the Outer Rim": "HMW_004",
    "Grand Moff Tarkin | Oversector Governor": "SOR_010",
    "Battlefield Marine": "IC27_095", // reprint: the newest tournament set
    "Filler 7 | Nobody": "SOR_107",
  });
});
