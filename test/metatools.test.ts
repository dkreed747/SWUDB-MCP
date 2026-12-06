// Meta tools (get_meta, get_archetype, search_decklists, get_matchups, get_card_usage, and
// get_matchup_table in paid mode) against trimmed real
// SWU Meta Stats responses. The tools are registered on their own server here, with a fixed
// "today", so the window descriptions in the golden files do not drift.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { registerMetaTools } from "../src/metatools.ts";
import { API } from "../src/swudb.ts";
import { clearMetaMemo, META_API } from "../src/swumetastats.ts";
import type { Upstream } from "../src/upstream.ts";
import { assertGolden, callTool, fakeUpstream, fixture, hang, json, listTools, type Reply, serverInstructions, type ToolResult } from "./helpers.ts";

const NOW = new Date("2026-12-01T12:00:00Z");
const BOUNDS = `${META_API}/api/meta-boundaries?format=Premier`;
const NAMES = `${API}/cards/search?q=name*`;
const CUR = "format=Premier&startDate=2026-11-27";
// The previous window is 2026-11-09 to 2026-11-26; upstream's endDate is exclusive, so it is sent as the 27th.
const PREV = "format=Premier&startDate=2026-11-09&endDate=2026-11-27";
const ARCH_CUR = `${META_API}/api/archetypes?${CUR}`;
const TIER_CUR = `${META_API}/api/tierlist?mode=kyberscore&${CUR}`;

beforeEach(() => clearMetaMemo());

/** Call a meta tool through a real in-memory MCP round trip. */
async function call(
  up: Upstream,
  name: string,
  args: Record<string, unknown> = {},
  plan: "free" | "paid" = "free",
): Promise<ToolResult> {
  const server = new McpServer({ name: "test", version: "0" });
  registerMetaTools(server, up, { now: () => NOW, plan });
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
    const res = await request(2, "tools/call", { name, arguments: args });
    if (res.error) throw new Error(JSON.stringify(res.error));
    return { text: res.result.content.map((c: any) => c.text).join("\n"), isError: res.result.isError === true };
  } finally {
    await client.close();
  }
}

function routes(extra: Record<string, Reply> = {}): Record<string, Reply> {
  return {
    [BOUNDS]: fixture("swumetastats/boundaries-premier.json"),
    [NAMES]: fixture("swumetastats/swudb-names-meta.json"),
    ...extra,
  };
}

const metaRoutes = (extra: Record<string, Reply> = {}) =>
  routes({
    [ARCH_CUR]: fixture("swumetastats/meta-archetypes-current.json"),
    [TIER_CUR]: fixture("swumetastats/meta-tierlist-current.json"),
    ...extra,
  });

const lines = (s: string, re: RegExp) => s.split("\n").filter((l) => re.test(l));

// ---- get_meta --------------------------------------------------------------------------------

test("get_meta default: current window, explicit dates, share ranking, ids and units", async (t) => {
  const fake = fakeUpstream(t, metaRoutes());
  const res = await call(fake.upstream, "get_meta");
  assert.equal(res.isError, false, res.text);
  assert.deepEqual(fake.calls.slice(0, 3), [BOUNDS, ARCH_CUR, TIER_CUR]);
  assert.equal(fake.calls.length, 4); // plus one batched swu-db name search for the ids
  assert.match(fake.calls[3], /^https:\/\/api\.swu-db\.com\/cards\/search\?q=name%3A/);
  // Upstream metaShare is a percentage here and a fraction in the tier list; conversion is a
  // fraction; win rate a fraction. All come out as percentages computed from counts.
  assert.match(
    res.text,
    /\n2\. Lando Calrissian \| Full Sabacc \(LAW_\d+\) \/ Vigilance 30 HP \| 41 decks \(7\.3%\) \| WR 49\.4% over 231 matches \(114-98-19\) \| top 8: 8 \(19\.5%\), 1 win \| tier 2 stable\n/,
  );
  assert.match(res.text, /\/ Data Vault \(JTL_024\) \|/);
  assert.match(res.text, /^Meta: Premier meta window "Icons 2027" \(IC27\), 2026-11-27 to now \(5 days so far\), the current window\n558 decks in the window\./);
  assert.match(res.text, /Note: only 558 decks in this window .* call again with window "previous"/);
  assertGolden("get_meta.txt", res.text);
});

test("get_meta passes filters upstream with normalised format, aspects and window", async (t) => {
  const url = `${META_API}/api/archetypes?${PREV}&placement=top8&leaderAspect=command%2Cheroism&baseAspect=vigilance&search=Tarfful`;
  const fake = fakeUpstream(
    t,
    routes({
      [url]: json({ archetypes: [] }),
      [`${META_API}/api/tierlist?mode=kyberscore&${PREV}`]: json({ tierlist: [] }),
    }),
  );
  const res = await call(fake.upstream, "get_meta", {
    format: "PREMIER",
    window: "previous",
    placement: "top8",
    leader_aspect: "heroism/Command",
    base_aspect: "vigilance",
    search: " Tarfful ",
  });
  assert.equal(res.isError, false, res.text);
  assert.deepEqual(fake.calls, [BOUNDS, url, `${META_API}/api/tierlist?mode=kyberscore&${PREV}`]);
  assert.match(res.text, /Filters: placement top8 \(deck counts and shares cover only those decks; WR and matches are SWU Meta Stats' figures for all of the archetype's decks\); leaders with Command \+ Heroism; Vigilance bases; name contains "Tarfful"\./);
  assert.match(res.text, /\nNo archetypes match\.$/);
});

test("get_meta Eternal and custom dates reach upstream as given", async (t) => {
  const eb = `${META_API}/api/meta-boundaries?format=Eternal`;
  const q = "format=Eternal&startDate=2026-08-01&endDate=2026-09-01";
  const fake = fakeUpstream(
    t,
    routes({
      [eb]: fixture("swumetastats/boundaries-eternal.json"),
      [`${META_API}/api/archetypes?${q}`]: fixture("swumetastats/meta-archetypes-current.json"),
      [`${META_API}/api/tierlist?mode=kyberscore&${q}`]: json({ tierlist: [] }),
    }),
  );
  const res = await call(fake.upstream, "get_meta", { format: "eternal", start_date: "2026-08-01", end_date: "2026-08-31", limit: 1 });
  assert.equal(res.isError, false, res.text);
  assert.equal(fake.calls[0], eb);
  assert.match(res.text, /^Meta: Eternal, custom dates 2026-08-01 to 2026-08-31/);
  assert.match(res.text, /Note: only 558 decks in this date range, so these numbers are noisy\. Widen the date range/);
});

test("a single day (start_date == end_date) reaches upstream as that day to the next, so it is not empty", async (t) => {
  // Upstream's endDate is exclusive: 2026-11-22..2026-11-22 returned no decks live, 2026-11-22..2026-11-23 the 22nd's.
  const q = "format=Premier&startDate=2026-11-22&endDate=2026-11-23";
  const fake = fakeUpstream(
    t,
    routes({
      [`${META_API}/api/archetypes?${q}`]: fixture("swumetastats/meta-archetypes-current.json"),
      [`${META_API}/api/tierlist?mode=kyberscore&${q}`]: json({ tierlist: [] }),
    }),
  );
  const res = await call(fake.upstream, "get_meta", { start_date: "2026-11-22", end_date: "2026-11-22", limit: 1 });
  assert.equal(res.isError, false, res.text);
  assert.deepEqual(fake.calls.slice(0, 3), [BOUNDS, `${META_API}/api/archetypes?${q}`, `${META_API}/api/tierlist?mode=kyberscore&${q}`]);
  assert.match(res.text, /^Meta: Premier, custom dates 2026-11-22 to 2026-11-22 \(inside meta window "HMW \(Post Suspension\)", 2026-11-09 to 2026-11-26\)\n558 decks in the date range\./);
  // The fixed key (what each column means) is in get_meta's description, not repeated per call.
  assert.doesNotMatch(res.text, /\nKey: /);
});

test("get_meta by win rate hides small samples and says how many", async (t) => {
  const fake = fakeUpstream(t, metaRoutes());
  const res = await call(fake.upstream, "get_meta", { sort: "win_rate", limit: 3 });
  assert.match(res.text, /Ranked by match win rate\.\nShowing 1-3 of 9 archetypes \(leader \/ base\); 3 archetypes with fewer than 5 decks hidden \(min_decks\):\n1\. Mother Talzin /);
  assert.doesNotMatch(res.text, /\| 1 deck \(/);
  // With min_decks 1 the one-deck archetypes top the list, which is why it is not the default.
  const all = await call(fake.upstream, "get_meta", { sort: "win_rate", min_decks: 1, limit: 2 });
  assert.match(all.text, /\n1\. Darth Vader \| Might of the Empire .*\| 1 deck \(0\.2%\) \| WR 77\.8% over 9 matches/);
});

test("get_meta by kyberscore follows the tier list", async (t) => {
  const fake = fakeUpstream(t, metaRoutes());
  const res = await call(fake.upstream, "get_meta", { sort: "kyberscore", limit: 1 });
  assert.match(res.text, /\n1\. Lando Calrissian \| Full Sabacc .*\| tier 2 stable\n/);
});

test("get_meta still answers without the tier list, and says so", async (t) => {
  const fake = fakeUpstream(t, metaRoutes({ [TIER_CUR]: { status: 503, body: "down" } }));
  const res = await call(fake.upstream, "get_meta", { limit: 1 });
  assert.equal(res.isError, false);
  assert.match(res.text, /\n1\. Mace Windu \| Here with Backup .*\| top 8: \d+ \(\d+\.\d%\), \d+ wins?\n/);
  assert.match(res.text, /\nTiers are missing: SWU Meta Stats had a server error \(HTTP 503\) for \/api\/tierlist\./);
  const k = await call(fake.upstream, "get_meta", { sort: "kyberscore" });
  assert.equal(k.isError, true);
  assert.match(k.text, /^Error: Cannot rank by kyberscore: SWU Meta Stats had a server error/);
});

test("get_meta: 429, timeout and bad input are model-readable errors", async (t) => {
  const limited = fakeUpstream(t, routes({ [`${META_API}/api/*`]: { status: 429, body: "Too Many Requests" } }));
  // Boundaries are routed first, so the 429 hits the archetypes request.
  const r429 = await call(limited.upstream, "get_meta");
  assert.equal(r429.isError, true);
  assert.equal(
    r429.text,
    "Error: SWU Meta Stats is rate limiting requests (HTTP 429). Wait at least a minute before making another meta request; do not retry immediately, as an immediate retry will be refused again.",
  );
  clearMetaMemo();
  const slow = fakeUpstream(t, routes({ [`${META_API}/api/archetypes*`]: hang(), [`${META_API}/api/tierlist*`]: hang() }), { timeoutMs: 20 });
  const rt = await call(slow.upstream, "get_meta");
  assert.match(rt.text, /^Error: SWU Meta Stats did not respond within 0\.02 seconds \(\/api\/archetypes\)/);
  const bad = await call(fakeUpstream(t, {}).upstream, "get_meta", { leader_aspect: "Force" });
  assert.equal(bad.text, 'Error: leader_aspect: "Force" is not an aspect. Use Vigilance, Command, Aggression, Cunning, Heroism, Villainy.');
  const fmt = await call(fakeUpstream(t, {}).upstream, "get_meta", { format: "twin suns" });
  assert.match(fmt.text, /^Error: Unknown format "twin suns"/);
  const win = await call(fakeUpstream(t, routes()).upstream, "get_meta", { window: "Nowhere" });
  assert.match(win.text, /^Error: Unknown meta window "Nowhere"\./);
  // Messages name the tool's parameters, not upstream's startDate/endDate.
  const both = await call(fakeUpstream(t, {}).upstream, "get_meta", { window: "previous", start_date: "2026-11-01" });
  assert.equal(both.text, "Error: Give either window or start_date/end_date, not both.");
  const endOnly = await call(fakeUpstream(t, routes()).upstream, "get_meta", { end_date: "2026-11-01" });
  assert.equal(endOnly.text, "Error: end_date needs a start_date too (YYYY-MM-DD); or pick a window instead.");
  const order = await call(fakeUpstream(t, routes()).upstream, "get_meta", { start_date: "2026-11-15", end_date: "2026-11-01" });
  assert.equal(order.text, "Error: start_date 2026-11-15 is after end_date 2026-11-01.");
  const day = await call(fakeUpstream(t, routes()).upstream, "get_meta", { start_date: "2026-02-30" });
  assert.match(day.text, /^Error: start_date "2026-02-30" is not a valid date;/);
});

test("get_meta pages with offset", async (t) => {
  const fake = fakeUpstream(t, metaRoutes());
  const res = await call(fake.upstream, "get_meta", { offset: 10, limit: 5 });
  assert.match(res.text, /\nShowing 11-12 of 12 archetypes/);
  const past = await call(fake.upstream, "get_meta", { offset: 50 });
  assert.match(past.text, /\n12 archetypes; offset 50 is past the end\./);
  assert.ok(lines(past.text, /^\d+\. /).length === 0);
});

// ---- get_archetype ---------------------------------------------------------------------------

const LEADERS = `${META_API}/api/cards?type=leaders`;
const BASES = `${META_API}/api/cards?type=bases`;
const SWU_BASES = `${API}/cards/search?q=type%3Abase`;
const TARFFUL = "Tarfful%20%7C%20Fighting%20From%20the%20Shadowlands";
const DETAIL_PREV = `${META_API}/api/archetypes/${TARFFUL}/Vigilance%2030%20HP?${PREV}`;
const BASES_PREV = `${META_API}/api/archetypes?${PREV}&leaderAspect=command%2Cheroism`;

const archRoutes = (extra: Record<string, Reply> = {}) =>
  routes({
    [LEADERS]: fixture("swumetastats/leaders.json"),
    [BASES]: fixture("swumetastats/bases.json"),
    [SWU_BASES]: fixture("swumetastats/swudb-bases.json"),
    [`${API}/cards/hmw/10`]: fixture("swumetastats/swudb-card-hmw-010.json"),
    [`${API}/cards/hmw/21`]: fixture("swumetastats/swudb-card-hmw-021.json"),
    [`${API}/cards/hmw/3`]: fixture("swumetastats/swudb-card-hmw-003.json"),
    [BASES_PREV]: fixture("swumetastats/meta-archetypes-command-heroism-prev.json"),
    [DETAIL_PREV]: fixture("swumetastats/meta-detail-tarfful-prev.json"),
    ...extra,
  });

test("get_archetype with only a leader id picks its most played base and lists the others", async (t) => {
  const fake = fakeUpstream(t, archRoutes());
  const res = await call(fake.upstream, "get_archetype", { leader: "HMW_010", window: "previous" });
  assert.equal(res.isError, false, res.text);
  assert.deepEqual(fake.calls.slice(0, 5), [BOUNDS, LEADERS, `${API}/cards/hmw/10`, BASES_PREV, DETAIL_PREV]);
  assert.equal(fake.calls.length, 6); // plus one batched name search for every card id
  assert.match(
    res.text,
    /\nNo base given, so this is the leader's most played base\. Its bases in this window: Vigilance 30 HP 18 decks \(1\.5%\); Vigilance 27 HP - Splash 1 deck \(0\.1%\)\. Pass base to see another\.\n/,
  );
  assert.match(res.text, /\nRecord: 18 decks \(1\.5% of 1210 in the window\) \| top 8: 1 \(5\.6%\), 0 tournament wins \| WR 31\.5% over 89 matches \(28-54-7, mirrors not included\)\n/);
  // Copies: raw counts over the breakdown's deck count, so the three buckets add up to the play rate.
  assert.match(res.text, /\n {2}Latts Razzi \| Deadly Whipmaster \(LAW_039\) \| 94% of decks \| 3x 72%, 2x 22%\n/);
  assert.match(res.text, /\nBase cards played: Kachirho \(HMW_021\) 6\n/);
  // A tournament can hold several lists of one leader: the hint goes through the standing, not "full".
  assert.match(res.text, /\nNext: search_decklists \{"leader": "HMW_010", "tournament_id": 50579\} lists this leader's lists from that tournament \(often several; the best finish above placed #7\); add "player" from that list's line and "full": true/);
  assert.doesNotMatch(res.text, /Note: only/); // 1210 decks is not thin
  // SWU Meta Stats groups a card in exactly 50% of decks as flex (9 of 18 here); the headings say so.
  assert.match(res.text, /\nMain deck popular \(over 50%, under 90%\):\n/);
  assert.match(res.text, /\nMain deck flex \(50% or less\), [^\n]*\n {2}Rey \| Skywalker \(LAW_149\) \| 50% of decks/);
  assertGolden("get_archetype.txt", res.text);
});

test("get_archetype takes a leader name and a plain base by name or id, showing its group", async (t) => {
  const fake = fakeUpstream(t, archRoutes());
  const byName = await call(fake.upstream, "get_archetype", { leader: "tarfful", base: "Kachirho", window: "previous" });
  assert.equal(byName.isError, false, byName.text);
  assert.ok(fake.calls.includes(DETAIL_PREV));
  assert.ok(!fake.calls.includes(BASES_PREV)); // a base was given: no need to list the leader's bases
  assert.match(byName.text, /^Tarfful \| Fighting From the Shadowlands \(HMW_010\) \/ Vigilance 30 HP\n/);
  assert.match(byName.text, /\nBase: Kachirho \(HMW_021\), counted by SWU Meta Stats in the group "Vigilance 30 HP"; these numbers cover the whole group\.\n/);
  const byId = await call(fake.upstream, "get_archetype", { leader: "HMW_010", base: "HMW_021", window: "previous", max_flex: 0, max_matchups: 0, max_lists: 0 });
  assert.match(byId.text, /\nBase: Kachirho \(HMW_021\), counted/);
  assert.doesNotMatch(byId.text, /flex|Most played matchups|Best finishes/);
  const byGroup = await call(fake.upstream, "get_archetype", { leader: "HMW_010", base: "vigilance 30 hp", window: "previous" });
  assert.doesNotMatch(byGroup.text, /\nBase: /);
});

test("get_archetype top8 and winners breakdowns", async (t) => {
  const fake = fakeUpstream(t, archRoutes());
  const top8 = await call(fake.upstream, "get_archetype", { leader: "HMW_010", base: "Vigilance 30 HP", window: "previous", breakdown: "top8" });
  assert.match(top8.text, /\nCard choices of the 1 top-8 deck \(breakdown "top8"; also "all" 18 decks, "winners" 0 decks\)\./);
  assert.match(top8.text, /\| 100% of decks \| 3x 100%\n/);
  const win = await call(fake.upstream, "get_archetype", { leader: "HMW_010", base: "Vigilance 30 HP", window: "previous", breakdown: "winners" });
  assert.match(win.text, /\nCard choices: no tournament-winning decks for this archetype in the window \(breakdown "all" 18 decks, "top8" 1 deck\)\.\n/);
});

test("get_archetype for an archetype with no decks lists the leader's bases", async (t) => {
  const none = `${META_API}/api/archetypes/${TARFFUL}/Command%2030%20HP?${PREV}`;
  const fake = fakeUpstream(t, archRoutes({ [none]: fixture("swumetastats/meta-detail-notfound.json") }));
  const res = await call(fake.upstream, "get_archetype", { leader: "HMW_010", base: "Command 30 HP", window: "previous" });
  assert.equal(res.isError, false);
  assert.equal(
    res.text,
    [
      'Window: Premier meta window "HMW (Post Suspension)" (HMW), 2026-11-09 to 2026-11-26',
      'No Tarfful | Fighting From the Shadowlands (HMW_010) decks with base group "Command 30 HP" were recorded in this window.',
      "This leader's bases in the window: Vigilance 30 HP 18 decks (1.5%); Vigilance 27 HP - Splash 1 deck (0.1%). Pass one of them as base.",
    ].join("\n"),
  );
});

test("get_archetype in a thin current window says so", async (t) => {
  const detail = JSON.parse(fixture("swumetastats/meta-detail-tarfful-prev.json").body as string);
  detail.totalMetaDecks = 558;
  const fake = fakeUpstream(t, archRoutes({ [`${META_API}/api/archetypes/${TARFFUL}/Vigilance%2030%20HP?${CUR}`]: json(detail) }));
  const res = await call(fake.upstream, "get_archetype", { leader: "HMW_010", base: "Vigilance 30 HP" });
  assert.match(res.text, /\nNote: only 558 decks in this window \(it started 2026-11-27, 5 days ago\), so these numbers are noisy\. For a larger sample, call again with window "previous"/);
  // The note comes before the numbers, right after the record.
  assert.match(res.text, /\nRecord: [^\n]+\nNote: only 558 decks/);
  clearMetaMemo();
  detail.totalDecks = 5;
  const few = fakeUpstream(t, archRoutes({ [`${META_API}/api/archetypes/${TARFFUL}/Vigilance%2030%20HP?${CUR}`]: json(detail) }));
  const r5 = await call(few.upstream, "get_archetype", { leader: "HMW_010", base: "Vigilance 30 HP" });
  assert.match(r5.text, /\nNote: only 5 decks of this archetype, so each deck moves its percentages by 20 points; treat them as anecdotes\.\n/);
});

test("a misspelt leader, base or opponent gets the close names, not a silent pick", async (t) => {
  const leaders = JSON.parse(fixture("swumetastats/leaders.json").body as string);
  leaders.push({ name: "Darth Maul | Sith Revealed", aspect: "Aggression, Villainy", set: "lof" });
  const fake = fakeUpstream(t, archRoutes({ [LEADERS]: json(leaders) }));
  const leader = await call(fake.upstream, "get_archetype", { leader: "Tarful", window: "previous" });
  assert.equal(leader.isError, true);
  // Only the close one: names far behind the best (Darth Maul scores 0.31 against "Tarful") are left out.
  // Offered as cards with ids, as check_deck offers a misspelt card.
  const TARFFUL_CARD = "HMW_010 Tarfful, Fighting From the Shadowlands \\(Leader\\)";
  assert.match(leader.text, new RegExp(`^Error: No leader matches "Tarful" on SWU Meta Stats\\. Closest: ${TARFFUL_CARD}\\. Pass a full`));
  const full = await call(fake.upstream, "get_matchups", { leader: "Tarful | Fighting From the Shadowlands", window: "previous" });
  assert.match(full.text, new RegExp(`^Error: No leader matches "Tarful \\| Fighting From the Shadowlands" on SWU Meta Stats\\. Closest: ${TARFFUL_CARD}[;.]`));
  const opp = await call(fake.upstream, "get_matchups", { leader: "HMW_010", opponent: "Tarful", window: "previous" });
  assert.match(opp.text, new RegExp(`^Error: No leader matches "Tarful" on SWU Meta Stats\\. Closest: ${TARFFUL_CARD}[;.]`));
  const decks = await call(fake.upstream, "search_decklists", { leader: "Tarful", window: "previous" });
  assert.match(decks.text, new RegExp(`Closest: ${TARFFUL_CARD}\\.`));
  const base = await call(fake.upstream, "get_archetype", { leader: "HMW_010", base: "Kachiro", window: "previous" });
  assert.match(base.text, /^Error: No base matches "Kachiro"\. Closest: HMW_021 Kachirho, Kashyyyk \(Base\)[;.]/);
});

test("a misspelt leader's suggestions fall back to bare names when swu-db cannot be searched", async (t) => {
  const fake = fakeUpstream(t, archRoutes({ [NAMES]: { status: 500, body: "down" } }));
  const leader = await call(fake.upstream, "get_archetype", { leader: "Tarful", window: "previous" });
  assert.match(leader.text, /^Error: No leader matches "Tarful" on SWU Meta Stats\. Closest: Tarfful \| Fighting From the Shadowlands\. Pass a full/);
});

test("get_archetype errors: unknown leader, 429 and timeout", async (t) => {
  const fake = fakeUpstream(t, archRoutes());
  const unknown = await call(fake.upstream, "get_archetype", { leader: "Grand Mof Tarkn" });
  assert.equal(unknown.isError, true);
  assert.match(unknown.text, /^Error: No leader matches "Grand Mof Tarkn" on SWU Meta Stats\. Closest: Grand Moff Tarkin/);
  const limited = fakeUpstream(t, archRoutes({ [DETAIL_PREV]: { status: 429, body: "Too Many Requests" } }));
  const r429 = await call(limited.upstream, "get_archetype", { leader: "HMW_010", base: "Vigilance 30 HP", window: "previous" });
  assert.equal(r429.isError, true);
  assert.match(r429.text, /^Error: SWU Meta Stats is rate limiting requests \(HTTP 429\)\. Wait at least a minute/);
  clearMetaMemo();
  const slow = fakeUpstream(t, archRoutes({ [DETAIL_PREV]: hang() }), { timeoutMs: 20 });
  const rt = await call(slow.upstream, "get_archetype", { leader: "HMW_010", base: "Vigilance 30 HP", window: "previous" });
  assert.match(rt.text, /^Error: SWU Meta Stats did not respond within 0\.02 seconds \(\/api\/archetypes\/Tarfful%20%7C%20Fighting%20From%20the%20Shadowlands\/Vigilance%2030%20HP\)/);
});

// ---- search_decklists ------------------------------------------------------------------------

const DL = `${META_API}/api/decklists?${PREV}`;
const TARF_Q = "leaderName=Tarfful+%7C+Fighting+From+the+Shadowlands";

test("search_decklists default: summaries for a leader id, newest first, with ids", async (t) => {
  const url = `${DL}&${TARF_Q}&take=10`;
  const fake = fakeUpstream(t, archRoutes({ [url]: fixture("swumetastats/meta-decklists-tarfful-prev.json") }));
  const res = await call(fake.upstream, "search_decklists", { leader: "HMW_010", window: "previous" });
  assert.equal(res.isError, false, res.text);
  assert.deepEqual(fake.calls.slice(0, 4), [BOUNDS, LEADERS, `${API}/cards/hmw/10`, url]);
  assert.equal(fake.calls.length, 5); // one name search for the leader and base ids
  assert.match(res.text, /\n19 lists match; showing 1-2, newest tournaments first; next page: offset 2\.\n/);
  assert.match(
    res.text,
    /\n1\. 2026-11-22 #14 \| 0-4-0 matches \(games 1-8-0\) \| [^|]+ \| Tarfful \| Fighting From the Shadowlands \(HMW_010\) \/ Kachirho \(HMW_021\) \[Vigilance 30 HP\] \| 50 main \+ 10 sideboard \| Beskar Forge Gaming Homeworlds Planetary Qualifier \(tournament_id 50710\)\n/,
  );
  assert.doesNotMatch(res.text, /check_deck:/);
  assertGolden("search_decklists.txt", res.text);
});

test("search_decklists full: one check_deck argument object per list, ids where they resolve", async (t) => {
  const url = `${DL}&${TARF_Q}&baseName=Kachirho&take=3`;
  const fake = fakeUpstream(t, archRoutes({ [url]: fixture("swumetastats/meta-decklists-tarfful-prev.json") }));
  const res = await call(fake.upstream, "search_decklists", { leader: "tarfful", base: "kachirho", window: "previous", full: true });
  assert.equal(res.isError, false, res.text);
  assert.ok(fake.calls.includes(url));
  const objs = lines(res.text, /^check_deck: /).map((l) => JSON.parse(l.slice("check_deck: ".length)));
  assert.equal(objs.length, 2);
  const [first] = objs;
  assert.deepEqual(Object.keys(first), ["leader", "base", "deck", "sideboard"]);
  assert.equal(first.leader, "HMW_010");
  assert.equal(first.base, "HMW_021");
  assert.equal(first.deck.reduce((n: number, e: any) => n + e.count, 0), 50);
  assert.equal(first.sideboard.reduce((n: number, e: any) => n + e.count, 0), 10);
  for (const e of [...first.deck, ...first.sideboard]) {
    assert.deepEqual(Object.keys(e), ["id", "count"]);
    assert.match(e.id, /^[A-Z0-9]+_\d{3}$/);
  }
  assert.match(res.text, /\nPass a check_deck object as check_deck's arguments unchanged\.$/);
  // The object's keys are check_deck's parameters, with entries it accepts.
  const check = (await listTools(fakeUpstream(t, {}).upstream)).find((x) => x.name === "check_deck");
  for (const k of ["leader", "base", "deck", "sideboard", "format"]) assert.ok(k in check.inputSchema.properties, k);
  assert.deepEqual(Object.keys(check.inputSchema.properties.deck.items.properties).sort(), ["count", "id", "name"]);
});

test("search_decklists full uses names where ids cannot be found, and says so", async (t) => {
  const url = `${DL}&${TARF_Q}&take=1`;
  const fake = fakeUpstream(
    t,
    archRoutes({
      [NAMES]: json({ total_cards: 0, data: [] }),
      [`${META_API}/api/cards?type=all*`]: json({ cards: [] }),
      [url]: fixture("swumetastats/meta-decklists-tarfful-prev.json"),
    }),
  );
  const res = await call(fake.upstream, "search_decklists", { leader: "HMW_010", window: "previous", full: true, limit: 1 });
  const obj = JSON.parse(lines(res.text, /^check_deck: /)[0].slice("check_deck: ".length));
  assert.equal(obj.leader, "Tarfful | Fighting From the Shadowlands");
  assert.equal(obj.base, "Kachirho");
  assert.deepEqual(obj.deck[0], { name: "Alliance Shield Generator", count: 1 });
  assert.match(res.text, /\nPass a check_deck object as check_deck's arguments unchanged\. Entries with name instead of id are cards whose id could not be looked up; check_deck accepts names\.$/);
});

test("checkDeckArgs falls back to names and marks Eternal", async () => {
  const { checkDeckArgs } = await import("../src/metatools.ts");
  const list = JSON.parse(fixture("swumetastats/meta-decklists-tarfful-prev.json").body as string).decklists[0];
  const args = checkDeckArgs(list, new Map([["Bestial Bond", { id: "HMW_038" }]]), "Eternal");
  assert.equal(args.leader, "Tarfful | Fighting From the Shadowlands");
  assert.equal(args.base, "Kachirho");
  assert.deepEqual(args.deck.find((e) => "id" in e), { id: "HMW_038", count: 3 });
  assert.ok(args.deck.some((e) => "name" in e && e.name === "Latts Razzi | Deadly Whipmaster"));
  assert.equal(args.format, "eternal");
});

test("search_decklists narrows a base group from its aspect, keeping upstream positions", async (t) => {
  const url = `${DL}&leaderAspects=Command&baseAspects=Vigilance&take=10`;
  const fake = fakeUpstream(t, archRoutes({ [url]: fixture("swumetastats/meta-decklists-command-vigilance-prev.json") }));
  const res = await call(fake.upstream, "search_decklists", { leader_aspect: "command", base: "Vigilance 30 HP", window: "previous" });
  assert.equal(res.isError, false, res.text);
  assert.ok(fake.calls.includes(url));
  assert.match(res.text, /\nFilters: base group "Vigilance 30 HP"; leaders with Command\.\n/);
  assert.match(res.text, /\nSWU Meta Stats cannot filter by base group, so lists 1-3 of the 3 with Vigilance bases were fetched and 1 of them is in "Vigilance 30 HP"\. Newest tournaments first\.\n1\. /);
  assert.equal(lines(res.text, /^\d+\. /).length, 1);
  assert.match(res.text, /Great Grass Plains \([A-Z0-9]+_\d+\) \[Vigilance 30 HP\]/);
});

test("search_decklists passes placement, tournament, player and paging upstream", async (t) => {
  const url = `${DL}&baseAspects=Vigilance&placement=top8&tournamentId=50710&search=Havers&skip=5&take=2`;
  const fake = fakeUpstream(t, routes({ [url]: json({ decklists: [], totalCount: 0 }) }));
  const res = await call(fake.upstream, "search_decklists", {
    window: "previous",
    base_aspect: "Vigilance",
    placement: "top8",
    tournament_id: 50710,
    player: "Havers",
    offset: 5,
    limit: 2,
  });
  assert.equal(res.isError, false, res.text);
  assert.deepEqual(fake.calls, [BOUNDS, url]);
  assert.match(res.text, /\nNo lists match\.$/);
});

test("search_decklists with nothing in a young current window suggests the previous one", async (t) => {
  const fake = fakeUpstream(t, routes({ [`${META_API}/api/decklists?${CUR}&placement=winners&take=10`]: json({ decklists: [], totalCount: 0 }) }));
  const res = await call(fake.upstream, "search_decklists", { placement: "winners" });
  assert.match(res.text, /\nNo lists match\.\nThe current window started 2026-11-27 \(5 days ago\); try window "previous" \("HMW \(Post Suspension\)"\)\.$/);
});

// The newest 8 of the 19 Tarfful lists of the previous window, live, card texts trimmed; its
// totalCount is set to 8 to match, so the scan below covers every list.
const TARF_CARDS = fixture("swumetastats/meta-decklists-tarfful-cards-prev.json");
const cardRoutes = (take: number, extra: Record<string, Reply> = {}) =>
  archRoutes({
    [`${DL}&${TARF_Q}&take=${take}`]: TARF_CARDS,
    [`${API}/cards/hmw/117`]: fixture("swumetastats/swudb-card-hmw-117.json"),
    ...extra,
  });

test("search_decklists cards: lists that play every card asked for, with their copies, and what was scanned", async (t) => {
  const fake = fakeUpstream(t, cardRoutes(50));
  const res = await call(fake.upstream, "search_decklists", { leader: "HMW_010", window: "previous", cards: ["Trask Walker"] });
  assert.equal(res.isError, false, res.text);
  // Free mode: one page of 50, the scan's whole budget.
  assert.ok(fake.calls.includes(`${DL}&${TARF_Q}&take=50`));
  assert.match(res.text, /\nFilters: leader Tarfful \| Fighting From the Shadowlands \(HMW_010\); playing Trask Walker \(ASH_133\)\.\n/);
  assert.match(
    res.text,
    /\nSWU Meta Stats cannot search by card, so lists 1-8 of the 8 matching the other filters \(newest first\) were scanned: 5 play it\. That is every list matching the other filters\.\n/,
  );
  // Matches numbered 1, 2, 3...; each names its list's scan position, which offset counts.
  assert.deepEqual(
    lines(res.text, /^\d+\. /).map((l) => l.split(",")[0]),
    ["1. list 1", "2. list 3", "3. list 5", "4. list 6", "5. list 7"],
  );
  assert.deepEqual(lines(res.text, /^ {3}runs: /), [
    "   runs: Trask Walker 1 main",
    "   runs: Trask Walker 3 main",
    "   runs: Trask Walker 2 main",
    "   runs: Trask Walker 2 sideboard",
    "   runs: Trask Walker 2 main + 1 sideboard",
  ]);
  assertGolden("search_decklists_cards.txt", res.text);

  // Several cards (an id and a name): all of them; cards_in narrows where.
  const both = await call(fake.upstream, "search_decklists", { leader: "HMW_010", window: "previous", cards: ["Trask Walker", "HMW_117"] });
  assert.match(both.text, /playing all of Trask Walker \(ASH_133\), Chewbacca \| Resourceful Wookiee \(HMW_117\)\.\n.*were scanned: 1 plays them\./);
  assert.deepEqual(lines(both.text, /^ {3}runs: /), ["   runs: Trask Walker 1 main; Chewbacca | Resourceful Wookiee 1 sideboard"]);
  const side = await call(fake.upstream, "search_decklists", { leader: "HMW_010", window: "previous", cards: ["Trask Walker"], cards_in: "sideboard", limit: 1 });
  assert.match(side.text, /playing Trask Walker \(ASH_133\) in the sideboard\./);
  assert.match(side.text, /were scanned: 2 play it\. That is every list matching the other filters\. Showing matches 1-1; offset 6 shows the next matches \(scanning from list 7\)\.\n1\. list 6, /);
});

test("search_decklists cards: paid mode scans up to five pages and says when it stopped short", async (t) => {
  // Hand-made from the live lists: 1200 lists upstream, so the scan stops after 500. Each page
  // repeats the 8 lists from its start, so 13 per page play Chewbacca (the first of the 8).
  const lists = JSON.parse((TARF_CARDS as { body: string }).body).decklists;
  const page = (n: number) => json({ decklists: Array.from({ length: n }, (_, i) => lists[i % lists.length]), totalCount: 1200 });
  const extra: Record<string, Reply> = { [`${DL}&${TARF_Q}&take=100`]: page(100) };
  for (const skip of [100, 200, 300, 400]) extra[`${DL}&${TARF_Q}&skip=${skip}&take=100`] = page(100);
  const fake = fakeUpstream(t, cardRoutes(100, extra));
  const res = await call(fake.upstream, "search_decklists", { leader: "HMW_010", window: "previous", cards: ["HMW_117"] }, "paid");
  assert.equal(res.isError, false, res.text);
  assert.equal(fake.calls.filter((u) => u.includes("/api/decklists")).length, 5);
  assert.match(
    res.text,
    /\nSWU Meta Stats cannot search by card, so lists 1-500 of the 1200 matching the other filters \(newest first\) were scanned: 65 play it\. The scan stopped short at list 500 of 1200 \(500 lists per call\): lists 501-1200 were not scanned and may play it too; offset 500 scans on from list 501\. Showing matches 1-10; offset 73 shows the next matches \(scanning from list 74\)\.\n1\. list 1, [^\n]*\n {3}runs: [^\n]*\n2\. list 9, /,
  );
  const last = await call(fake.upstream, "search_decklists", { leader: "HMW_010", window: "previous", cards: ["HMW_117"], cards_in: "main" }, "paid");
  assert.match(
    last.text,
    /lists 1-500 of the 1200 matching the other filters \(newest first\) were scanned: none plays it\. The scan stopped short at list 500 of 1200 \(500 lists per call\): lists 501-1200 were not scanned and may play it too; offset 500 scans on from list 501\.$/,
  );
});

test("search_decklists cards: unknown cards and cards_in without cards are errors", async (t) => {
  const fake = fakeUpstream(t, cardRoutes(50, { [`${API}/catalog/card-names`]: fixture("swudb/catalog-card-names.json") }));
  const bad = await call(fake.upstream, "search_decklists", { leader: "HMW_010", window: "previous", cards: ["Chewbaca"] });
  assert.equal(bad.isError, true);
  assert.match(bad.text, /^Error: No card named "Chewbaca"\. Did you mean: IC27_162 Chewbacca, Cool Backpack \(Unit\); [^?]+; and 2 more\? Check the spelling/);
  const lone = await call(fake.upstream, "search_decklists", { cards_in: "main" });
  assert.equal(lone.text, "Error: cards_in needs cards: the cards whose placement it sets.");
});

test("listCopies and scanSummary: card identity across names cut short, and honest coverage", async () => {
  const { listCopies, scanSummary } = await import("../src/metatools.ts");
  const w = { name: "Jar Jar Binks | Mesa Propose Big Gift", key: "jarjarbinksmesaproposebiggift", id: "X_001" };
  const list = {
    cards: [
      { section: "MainDeck", cardName: "Jar Jar Binks | Mesa Propose…", count: 2 },
      { section: "Sideboard", cardName: "Jar Jar Binks | Mesa Propose…", count: 1 },
      { section: "MainDeck", cardName: "Jar Jar Binks | Something Else", count: 3 },
    ],
  };
  assert.deepEqual(listCopies(list, [w]), [{ main: 2, side: 1 }]);
  assert.equal(
    scanSummary({ offset: 100, end: 150, total: 150, positions: [], shown: 0, cap: 50, cards: 2, group: "Vigilance 30 HP" }),
    'SWU Meta Stats cannot search by card, so lists 101-150 of the 150 matching the other filters (newest first) were scanned: none in "Vigilance 30 HP" plays them. That is every list from 101 on matching the other filters.',
  );
});

test("search_decklists errors: aspects, base twice, unknown leader, 429, timeout", async (t) => {
  const none = fakeUpstream(t, {});
  const two = await call(none.upstream, "search_decklists", { leader_aspect: "Command,Heroism" });
  assert.equal(two.text, "Error: leader_aspect takes at most one aspect; got Command, Heroism.");
  const both = await call(none.upstream, "search_decklists", { base: "Kachirho", base_aspect: "Vigilance" });
  assert.equal(both.text, "Error: Give base or base_aspect, not both.");
  const unknown = await call(fakeUpstream(t, archRoutes()).upstream, "search_decklists", { leader: "Nobody At All" });
  assert.match(unknown.text, /^Error: No leader matches "Nobody At All"/);
  clearMetaMemo();
  const limited = fakeUpstream(t, routes({ [`${META_API}/api/decklists*`]: { status: 429, body: "slow down" } }));
  assert.match((await call(limited.upstream, "search_decklists", {})).text, /^Error: SWU Meta Stats is rate limiting requests \(HTTP 429\)/);
  const slow = fakeUpstream(t, routes({ [`${META_API}/api/decklists*`]: hang() }), { timeoutMs: 20 });
  assert.match((await call(slow.upstream, "search_decklists", {})).text, /^Error: SWU Meta Stats did not respond within 0\.02 seconds \(\/api\/decklists\)/);
});

// ---- get_matchups ----------------------------------------------------------------------------

test("get_matchups default: most played base, threshold with a hidden count, 95% ranges", async (t) => {
  const fake = fakeUpstream(t, archRoutes());
  const res = await call(fake.upstream, "get_matchups", { leader: "HMW_010", window: "previous" });
  assert.equal(res.isError, false, res.text);
  // The per-archetype matchups inside archetype detail: no /api/matchups request.
  assert.deepEqual(fake.calls.slice(0, 5), [BOUNDS, LEADERS, `${API}/cards/hmw/10`, BASES_PREV, DETAIL_PREV]);
  assert.equal(fake.calls.length, 6);
  assert.ok(!fake.calls.some((u) => u.includes("/api/matchups")));
  assert.match(
    res.text,
    /\n14 opponent archetypes; 2 with at least 5 matches \(min_matches\), most played first\. Hidden as too small to judge: 12 opponents with 29 matches between them\.\n/,
  );
  assert.match(res.text, /\nvs Wicket \| Few Greater Battles to Fight \(HMW_014\) \/ Command 30 HP \| 5 matches \| 3-2-0 \| WR 60\.0% \(95% range 23-88%\)\n/);
  assertGolden("get_matchups.txt", res.text);
});

test("get_matchups min_matches, sort and opponent", async (t) => {
  const fake = fakeUpstream(t, archRoutes());
  const base = { leader: "HMW_010", base: "Vigilance 30 HP", window: "previous" };
  const all = await call(fake.upstream, "get_matchups", { ...base, min_matches: 1, limit: 3 });
  assert.match(all.text, /\n14 opponent archetypes; 14 with at least 1 match \(min_matches\), most played first, showing 3\.\n/);
  assert.doesNotMatch(all.text, /Hidden as too small/);
  const worst = await call(fake.upstream, "get_matchups", { ...base, min_matches: 4, sort: "worst" });
  const rows = lines(worst.text, /^vs /);
  assert.match(rows[0], /^vs Lando Calrissian \| Full Sabacc .*\| 5 matches \| 0-5-0 \| WR 0\.0%/); // ties: larger sample first
  assert.match(rows[1], /^vs Luke Skywalker \| I Can Save Him .*\| 4 matches \| 0-4-0 \| WR 0\.0%/);
  assert.match(rows[rows.length - 1], /^vs Wicket /);
  const best = await call(fake.upstream, "get_matchups", { ...base, min_matches: 4, sort: "best", limit: 1 });
  assert.match(lines(best.text, /^vs /)[0], /^vs Wicket /);
  const opp = await call(fake.upstream, "get_matchups", { ...base, opponent: "doctor hemlock" });
  assert.match(opp.text, /\n1 opponent archetype against Doctor Hemlock \| Emotion Has No Place Here \(HMW_003\); 0 with at least 5 matches \(min_matches\), most played first\. Hidden as too small to judge: 1 opponent with 2 matches between them\.$/);
  const opp1 = await call(fake.upstream, "get_matchups", { ...base, opponent: "HMW_003", min_matches: 1 });
  assert.match(opp1.text, /\nvs Doctor Hemlock \| Emotion Has No Place Here \(HMW_003\) \/ Cunning 30 HP \| 2 matches \| 1-0-1 \| WR 50\.0%/);
});

test("matchupRows sums an opponent's rows into its base group; wilson ranges", async () => {
  const { matchupRows, wilson } = await import("../src/metatools.ts");
  const rows = matchupRows({
    archetypeStats: {
      matchups: [
        { oppLeader: "Wicket | Few Greater Battles to Fight", oppBase: "Command 30 HP", oppBaseRaw: "Bright Tree Village", games: 5, wins: 3, losses: 2, draws: 0 },
        { oppLeader: "Wicket | Few Greater Battles to Fight", oppBase: "Command 30 HP", oppBaseRaw: "Echo Base", games: 3, wins: 1, losses: 1, draws: 1 },
        { oppLeader: "Wicket | Few Greater Battles to Fight", oppBase: "Data Vault", oppBaseRaw: "Data Vault", games: 2, wins: 0, losses: 2, draws: 0 },
      ],
    },
  });
  assert.deepEqual(rows, [
    { oppLeader: "Wicket | Few Greater Battles to Fight", oppBase: "Command 30 HP", matches: 8, wins: 4, losses: 3, draws: 1 },
    { oppLeader: "Wicket | Few Greater Battles to Fight", oppBase: "Data Vault", matches: 2, wins: 0, losses: 2, draws: 0 },
  ]);
  assert.deepEqual(wilson(0, 0), [0, 1]);
  const [lo, hi] = wilson(18, 41);
  assert.equal(Math.round(lo * 100), 30); // 0.2989 by hand
  assert.equal(Math.round(hi * 100), 59);
});

test("a mirror shows its match count and upstream's one-sided record, never a win rate, in get_matchups and get_archetype", async (t) => {
  // Archetype detail lists each mirror match once, from one player's side: 14-15-9 live for Mace Windu.
  const detail = JSON.parse(fixture("swumetastats/meta-detail-tarfful-prev.json").body as string);
  const tarfful = "Tarfful | Fighting From the Shadowlands";
  detail.archetypeStats.matchups.push({ oppLeader: tarfful, oppBase: "Vigilance 30 HP", oppBaseRaw: "Kachirho", games: 38, wins: 14, losses: 15, draws: 9 });
  const fake = fakeUpstream(t, archRoutes({ [DETAIL_PREV]: json(detail) }));
  const args = { leader: "HMW_010", base: "Vigilance 30 HP", window: "previous" };
  const mirror =
    "| 38 matches | no win rate: both players are this archetype (SWU Meta Stats' 14-15-9 counts each match from one player's side, so it is not a result)";
  const mu = await call(fake.upstream, "get_matchups", args);
  assert.equal(mu.isError, false, mu.text);
  const row = lines(mu.text, /\(mirror\)/);
  assert.deepEqual(row, [`vs ${tarfful} (HMW_010) / Vigilance 30 HP (mirror) ${mirror}`]);
  assert.match(mu.text, /\nOverall: 18 decks, 89 matches 28-54-7, WR 31\.5% \(mirror matches not included\)\.\n/);
  // Sorting by win rate puts the mirror last: it has none.
  for (const sort of ["best", "worst"]) {
    const sorted = lines((await call(fake.upstream, "get_matchups", { ...args, sort })).text, /^vs /);
    assert.match(sorted[sorted.length - 1], /\(mirror\)/, sort);
  }
  const arch = await call(fake.upstream, "get_archetype", args);
  assert.deepEqual(lines(arch.text, /\(mirror\)/), [`  vs ${tarfful} (HMW_010) / Vigilance 30 HP (mirror) ${mirror}`]);
  assert.doesNotMatch(arch.text, /mirror\).*WR/);
});

test("card usage is cached as long as the archetype statistics, other card lists for a day", async () => {
  const { metaTtl, META_TTL } = await import("../src/swumetastats.ts");
  assert.equal(metaTtl("/api/cards", { type: "all", includeUsage: true }), META_TTL.stats);
  assert.equal(metaTtl("/api/cards", { type: "leaders" }), META_TTL.cards);
  assert.equal(metaTtl("/api/archetypes"), META_TTL.stats);
});

test("get_matchups in a thin window, with no decks, and on errors", async (t) => {
  const detail = JSON.parse(fixture("swumetastats/meta-detail-tarfful-prev.json").body as string);
  detail.totalMetaDecks = 558;
  const cur = `${META_API}/api/archetypes/${TARFFUL}/Vigilance%2030%20HP?${CUR}`;
  const fake = fakeUpstream(t, archRoutes({ [cur]: json(detail) }));
  const thin = await call(fake.upstream, "get_matchups", { leader: "HMW_010", base: "Vigilance 30 HP" });
  assert.match(thin.text, /\nNote: only 558 decks in this window/);
  const none = `${META_API}/api/archetypes/${TARFFUL}/Command%2030%20HP?${PREV}`;
  const empty = fakeUpstream(t, archRoutes({ [none]: fixture("swumetastats/meta-detail-notfound.json") }));
  const r0 = await call(empty.upstream, "get_matchups", { leader: "HMW_010", base: "Command 30 HP", window: "previous" });
  assert.equal(r0.isError, false);
  assert.match(r0.text, /\nThis leader's bases in the window: Vigilance 30 HP 18 decks/);
  const unknown = await call(fake.upstream, "get_matchups", { leader: "Grand Mof Tarkn" });
  assert.match(unknown.text, /^Error: No leader matches "Grand Mof Tarkn"/);
  clearMetaMemo();
  const limited = fakeUpstream(t, archRoutes({ [DETAIL_PREV]: { status: 429, body: "Too Many Requests" } }));
  assert.match(
    (await call(limited.upstream, "get_matchups", { leader: "HMW_010", base: "Vigilance 30 HP", window: "previous" })).text,
    /^Error: SWU Meta Stats is rate limiting requests \(HTTP 429\)/,
  );
  clearMetaMemo();
  const slow = fakeUpstream(t, archRoutes({ [DETAIL_PREV]: hang() }), { timeoutMs: 20 });
  assert.match(
    (await call(slow.upstream, "get_matchups", { leader: "HMW_010", base: "Vigilance 30 HP", window: "previous" })).text,
    /^Error: SWU Meta Stats did not respond within 0\.02 seconds/,
  );
});

// ---- Registration in createServer ------------------------------------------------------------

test("the meta tools are registered by createServer", async (t) => {
  const names = (await listTools(fakeUpstream(t, {}).upstream)).map((x) => x.name);
  for (const n of ["get_meta", "get_archetype", "search_decklists", "get_matchups", "get_card_usage"]) assert.ok(names.includes(n), n);
  // The data's source is named once, in the server instructions, not in every meta tool.
  assert.match(
    (await serverInstructions(fakeUpstream(t, {}).upstream)) ?? "",
    /\(data from SWU Meta Stats, swumetastats\.com, sourced from Melee\.gg results\)/,
  );
  const tools = await listTools(fakeUpstream(t, {}).upstream);
  for (const x of tools) assert.doesNotMatch(x.description, /swumetastats\.com/, x.name);
  // Every trend value get_meta prints is explained.
  assert.match(tools.find((x) => x.name === "get_meta").description, /trend \(rising or falling when .*, else stable\)/);
  const res = await callTool(fakeUpstream(t, {}).upstream, "get_meta", { format: "standard" });
  assert.match(res.text, /^Error: Unknown format "standard"/);
});

// ---- get_card_usage --------------------------------------------------------------------------

const CARDS = `${META_API}/api/cards?type=all&includeUsage=true`;
const DEFAULT_TYPES_Q = "types=Unit%2CEvent%2CUpgrade&sortBy=usage&sortDir=desc";
const TOP_CUR = `${CARDS}&${CUR}&${DEFAULT_TYPES_Q}&page=0&pageSize=50`;
const TOP_PREV = `${CARDS}&${PREV}&${DEFAULT_TYPES_Q}&page=0&pageSize=50`;
const search = (q: string) => `${CARDS}&${PREV}&search=${q}&sortBy=usage&sortDir=desc&pageSize=10`;
const SEARCH_CHEWIE = search("Resourceful+Wookiee");
const SEARCH_HD = search("Hyperspace+Disaster");
const SEARCH_HAN = search("Han+Solo");
const CATALOG = `${API}/catalog/card-names`;
const NO_CARDS = json({ cards: [], page: 0, pageSize: 20, total: 0, hasMore: false });

const usageRoutes = (extra: Record<string, Reply> = {}) =>
  routes({
    [`${API}/cards/hmw/117`]: fixture("swumetastats/swudb-card-hmw-117.json"),
    [SEARCH_CHEWIE]: fixture("swumetastats/cards-usage-chewbacca-prev.json"),
    [SEARCH_HD]: fixture("swumetastats/cards-usage-hyperspace-disaster-prev.json"),
    [search("hyperspace+disaster")]: fixture("swumetastats/cards-usage-hyperspace-disaster-prev.json"),
    [SEARCH_HAN]: fixture("swumetastats/cards-usage-han-solo-prev.json"),
    [TOP_CUR]: fixture("swumetastats/cards-usage-top-current.json"),
    ...extra,
  });

test("get_card_usage default: the most played cards of the current window, explicit dates, thin note first", async (t) => {
  const fake = fakeUpstream(t, usageRoutes());
  const res = await call(fake.upstream, "get_card_usage", { format: "premier" });
  assert.equal(res.isError, false, res.text);
  // One request beyond the window list: ids come from Meta Stats' own set and number.
  assert.deepEqual(fake.calls, [BOUNDS, TOP_CUR]);
  assert.match(res.text, /^Most played cards: Premier meta window "Icons 2027" \(IC27\), 2026-11-27 to now \(5 days so far\), the current window\n560 decks in the window by SWU Meta Stats' card-usage count, which the % below are of \(its archetype figures, as in get_meta, can count a few decks fewer\)\.\nNote: only 560 decks in this window \(it started 2026-11-27, 5 days ago\)/);
  assert.match(res.text, /\nFilters: units, events and upgrades \(leaders and bases: card_type, or get_meta for archetypes\)\. Ranked by decks playing them\.\nRanks 1-6; next page: offset 6:\n/);
  // totalUsage and pct1-3 are percentages upstream; shown as % of the window's decks.
  assert.match(res.text, /\n1\. Hyperspace Disaster \(SEC_078\) \| Event, Vigilance, cost 7 \| 223 decks \(39\.8%\) \| 3x 5\.2%, 2x 25\.9%, 1x 20\.4%\n/);
  // The fixed key is in the description, not repeated per call.
  assert.doesNotMatch(res.text, /\nKey: /);
  const desc = (await listTools(fake.upstream)).find((x) => x.name === "get_card_usage").description;
  assert.match(desc, /a deck running different counts in the two is in both copy columns, so they can add up to more than the total/);
  assertGolden("get_card_usage.txt", res.text);
});

test("get_card_usage cards: an id, a name in any case and a name without subtitle", async (t) => {
  const fake = fakeUpstream(t, usageRoutes());
  const res = await call(fake.upstream, "get_card_usage", { cards: ["HMW_117", "hyperspace disaster", "Han Solo"], window: "previous" });
  assert.equal(res.isError, false, res.text);
  assert.deepEqual(fake.calls.slice(0, 1), [BOUNDS]);
  assert.deepEqual(new Set(fake.calls.slice(1)), new Set([`${API}/cards/hmw/117`, SEARCH_CHEWIE, search("hyperspace+disaster"), SEARCH_HAN]));
  assert.equal(fake.calls.length, 5);
  assert.match(res.text, /^Card usage: Premier meta window "HMW \(Post Suspension\)" \(HMW\), 2026-11-09 to 2026-11-26\n1213 decks in the window by SWU Meta Stats' card-usage count, /);
  assert.doesNotMatch(res.text, /Note: only/);
  // Given by id: searched by subtitle, shown with the caller's id; rows keep the input order.
  const body = res.text.split("\n").slice(2, 5);
  assert.match(body[0], /^Chewbacca \| Resourceful Wookiee \(HMW_117\) \| Unit, Command\/Heroism, cost 3 \| 10 decks \(0\.8%\) \| /);
  assert.match(body[1], /^Hyperspace Disaster \(SEC_078\) \| Event, Vigilance, cost 7 \| 357 decks \(29\.4%\) \| /);
  assert.equal(body[2], '"Han Solo" matches at least 10 cards; the 6 most played:');
  assert.match(res.text, /\n {2}Han Solo \| Never Tell Me the Odds \(JTL_017\) \| Leader, Cunning\/Heroism \| leader of 40 decks \(3\.3%\)\n/);
  assert.match(res.text, /\n {2}Han Solo \| Gamblin' Man \(IC27_155\) \| Unit, Cunning\/Heroism, cost \d+ \| in no decks$/);
  assertGolden("get_card_usage_cards.txt", res.text);
});

test("get_card_usage: an unknown card says so; with nothing found the window size is still known", async (t) => {
  const fake = fakeUpstream(
    t,
    usageRoutes({
      [search("Nobody+Atall")]: NO_CARDS,
      [search("Nobody")]: NO_CARDS,
      [search("Tarful")]: NO_CARDS,
      [TOP_PREV]: fixture("swumetastats/cards-usage-top-current.json"),
      [CATALOG]: fixture("swudb/catalog-card-names.json"),
    }),
  );
  const res = await call(fake.upstream, "get_card_usage", { cards: ["Nobody Atall", "Hyperspace Disaster", "Tarful"], window: "previous" });
  assert.equal(res.isError, false, res.text);
  assert.match(res.text, /\n"Nobody Atall": no card of this name on SWU Meta Stats\. Use a full name \("Name \| Subtitle"\) or a card id; search_cards finds cards by text\.\n/);
  // A misspelling gets close names from swu-db's name list, fetched once for every miss; offered, not looked up.
  assert.match(res.text, /\n"Tarful": no card of this name on SWU Meta Stats\. Did you mean: Tarfful\? Use a full name/);
  assert.equal(fake.calls.filter((u) => u === CATALOG).length, 1);
  assert.ok(fake.calls.includes(search("Nobody"))); // one retry with the longest word
  assert.ok(!fake.calls.includes(TOP_PREV)); // the other card gave the window's size
  clearMetaMemo();
  const alone = await call(fake.upstream, "get_card_usage", { cards: ["Nobody Atall"], window: "previous" });
  assert.ok(fake.calls.includes(TOP_PREV));
  assert.match(alone.text, /\n560 decks in the window by SWU Meta Stats' card-usage count/);
  // A swu-db id with no card falls back to the name search.
  const none = fakeUpstream(t, usageRoutes({ [`${API}/cards/hmw/999`]: { status: 404, body: "{}" }, [search("HMW_999")]: NO_CARDS, [TOP_PREV]: fixture("swumetastats/cards-usage-top-current.json"), [CATALOG]: fixture("swudb/catalog-card-names.json") }));
  const r404 = await call(none.upstream, "get_card_usage", { cards: ["HMW_999"], window: "previous" });
  assert.match(r404.text, /\n"HMW_999": no card of this name on SWU Meta Stats\./);
});

test("get_card_usage listing filters reach upstream; a dropped filter is an error, not a mislabelled list", async (t) => {
  const url = `${CARDS}&${PREV}&aspects=Vigilance&types=Event&sortBy=usage&sortDir=desc&page=0&pageSize=50`;
  const events = JSON.parse(fixture("swumetastats/cards-usage-top-current.json").body as string);
  events.cards = events.cards.filter((c: any) => c.type === "Event" && /Vigilance/.test(c.aspect));
  events.total = events.cards.length;
  const fake = fakeUpstream(t, usageRoutes({ [url]: json(events) }));
  const res = await call(fake.upstream, "get_card_usage", { window: "previous", aspect: "vigilance", card_type: "event", limit: 5 });
  assert.equal(res.isError, false, res.text);
  assert.deepEqual(fake.calls, [BOUNDS, url]);
  assert.match(res.text, /\nFilters: events only; cards with Vigilance\. Ranked by decks playing them\.\nRanks 1-2:\n1\. Hyperspace Disaster \(SEC_078\) [^\n]+\n2\. Lost and Forgotten \(LAW_133\) /);
  // Two aspects: upstream takes them comma-separated and keeps cards with both.
  const two = `${CARDS}&${PREV}&aspects=Vigilance%2CVillainy&types=Event&sortBy=usage&sortDir=desc&page=0&pageSize=50`;
  const ignored = fakeUpstream(t, usageRoutes({ [two]: fixture("swumetastats/cards-usage-top-current.json") }));
  const bad = await call(ignored.upstream, "get_card_usage", { window: "previous", aspect: "Villainy,Vigilance", card_type: "event" });
  assert.equal(bad.isError, true);
  assert.equal(bad.text, "Error: SWU Meta Stats ignored the card type or aspect filter (it sent Hyperspace Disaster, a Event). Try again without aspect/card_type.");
});

test("get_card_usage listing pages across upstream pages and stops at unplayed cards", async (t) => {
  const top = JSON.parse(fixture("swumetastats/cards-usage-top-current.json").body as string);
  const filler = (n: number, used: boolean) => ({ ...top.cards[1], name: `Card ${n}`, number: String(n), usage: used ? top.cards[5].usage : { appearances: 0, totalUsage: 0, pct1: 0, pct2: 0, pct3: 0 } });
  const page0 = { ...top, cards: Array.from({ length: 50 }, (_, i) => filler(i, true)) };
  const page1 = { ...top, cards: Array.from({ length: 50 }, (_, i) => filler(50 + i, i < 3)) };
  const fake = fakeUpstream(t, usageRoutes({ [TOP_CUR]: json(page0), [TOP_CUR.replace("page=0", "page=1")]: json(page1) }));
  const res = await call(fake.upstream, "get_card_usage", { offset: 45, limit: 10 });
  assert.equal(res.isError, false, res.text);
  assert.deepEqual(fake.calls, [BOUNDS, TOP_CUR, TOP_CUR.replace("page=0", "page=1")]);
  assert.match(res.text, /\nRanks 46-53; no card after rank 53 was played in this window:\n46\. Card 45 /);
  assert.equal(lines(res.text, /^\d+\. /).length, 8);
  const past = await call(fake.upstream, "get_card_usage", { offset: 60, limit: 5 });
  assert.match(past.text, /\nNo card from rank 61 on was played in this window\.$/);
});

test("get_card_usage: 429, timeout and bad input are model-readable errors", async (t) => {
  const limited = fakeUpstream(t, routes({ [`${CARDS}*`]: { status: 429, body: "Too Many Requests" } }));
  const r429 = await call(limited.upstream, "get_card_usage", { cards: ["Hyperspace Disaster"], window: "previous" });
  assert.equal(r429.isError, true);
  assert.match(r429.text, /^Error: SWU Meta Stats is rate limiting requests \(HTTP 429\)\. Wait at least a minute/);
  clearMetaMemo();
  const slow = fakeUpstream(t, routes({ [`${CARDS}*`]: hang() }), { timeoutMs: 20 });
  assert.match((await call(slow.upstream, "get_card_usage")).text, /^Error: SWU Meta Stats did not respond within 0\.02 seconds \(\/api\/cards\)/);
  const none = fakeUpstream(t, {});
  const mixed = await call(none.upstream, "get_card_usage", { cards: ["HMW_117"], limit: 5, card_type: "unit" });
  assert.equal(mixed.text, "Error: card_type, limit apply only to the most-played listing (no cards); leave them out when giving cards.");
  const asp = await call(none.upstream, "get_card_usage", { aspect: "Force" });
  assert.match(asp.text, /^Error: aspect: "Force" is not an aspect\./);
  const many = await call(none.upstream, "get_card_usage", { cards: Array.from({ length: 11 }, (_, i) => `SOR_${i + 1}`) });
  assert.equal(many.isError, true);
});

test("usage units: upstream percentages become shares of the window; ids from set and number", async () => {
  const { usageRow, usageWindowDecks, formatUsageRow, metaCardId } = await import("../src/metatools.ts");
  assert.equal(metaCardId("sec", "78"), "SEC_078");
  assert.equal(metaCardId("SEC", "015"), "SEC_015"); // upstream case and padding vary
  assert.equal(metaCardId("ts26", 15), "TS26_015");
  assert.equal(metaCardId(null, "5"), null);
  // 34 of 67 decks; a deck with different counts in main deck and sideboard is in two buckets.
  const r = usageRow({ name: "Arvel Skeen | Win and Walk Away", set: "law", number: "191", type: "Unit", aspect: "Aggression", cost: 3, usage: { appearances: 34, totalUsage: 50.74626865671642, pct1: 10.44776119402985, pct2: 29.850746268656714, pct3: 17.91044776119403 } });
  assert.equal(usageWindowDecks([r]), 67);
  assert.equal(formatUsageRow(r), "Arvel Skeen | Win and Walk Away (LAW_191) | Unit, Aggression, cost 3 | 34 decks (50.7%) | 3x 17.9%, 2x 29.9%, 1x 10.4%");
  assert.equal(usageWindowDecks([usageRow({ usage: { appearances: 0, totalUsage: 0 } })]), 0);
  const base = usageRow({ name: "Data Vault", set: "jtl", number: "24", type: "Base", aspect: "", cost: null, usage: { appearances: 4, totalUsage: 5.970149253731343, pct1: 5.970149253731343 } });
  assert.equal(formatUsageRow(base), "Data Vault (JTL_024) | Base | base of 4 decks (6.0%)");
  const one = usageRow({ name: "X", set: "sor", number: "1", type: "Event", aspect: "", cost: 0, usage: { appearances: 1, totalUsage: 0.0824, pct1: 0.0824 } });
  assert.equal(formatUsageRow(one), "X (SOR_001) | Event, cost 0 | 1 deck (0.1%) | 1x 0.1%");
});

// ---- get_matchup_table (paid mode) -----------------------------------------------------------

const MU_CUR = `${META_API}/api/matchups?${CUR}`;
const MU_PREV = `${META_API}/api/matchups?${PREV}`;
const tableRoutes = (extra: Record<string, Reply> = {}) =>
  routes({
    [ARCH_CUR]: fixture("swumetastats/meta-archetypes-current.json"),
    [MU_CUR]: fixture("swumetastats/matchups-current.json"),
    ...extra,
  });
const paid = (up: Upstream, args: Record<string, unknown> = {}) => call(up, "get_matchup_table", args, "paid");

test("get_matchup_table default: top 8 of the current window, grouped bases, both sides of each pairing", async (t) => {
  const fake = fakeUpstream(t, tableRoutes());
  const res = await paid(fake.upstream);
  assert.equal(res.isError, false, res.text);
  assert.deepEqual(fake.calls.slice(0, 3), [BOUNDS, ARCH_CUR, MU_CUR]);
  assert.equal(fake.calls.length, 4); // plus one batched swu-db name search for the ids
  assert.match(fake.calls[3], /^https:\/\/api\.swu-db\.com\/cards\/search\?q=name%3A/);
  // Window line first, then the thin-window note.
  assert.match(res.text, /^Matchup table: Premier meta window "Icons 2027" \(IC27\), 2026-11-27 to now \(5 days so far\), the current window\nNote: only 558 decks in this window .* call again with window "previous"/);
  assert.match(res.text, /\n558 decks in the window\. The 8 most played archetypes \(leader \/ base\), each against the other 7\.\n/);
  assert.equal(lines(res.text, /^#\d+ .* \| \d+ decks? \(/).length, 8);
  assert.match(res.text, /\n#1 Mace Windu \| Here with Backup \([A-Z0-9]+_\d+\) \/ Vigilance 30 HP \| \d+ decks \(\d+\.\d%\) \| overall WR /);
  assert.match(res.text, /\n#6 Luke Skywalker \| Hero of Yavin \([A-Z0-9]+_\d+\) \/ Data Vault \(JTL_024\) \|/);
  assert.doesNotMatch(res.text, /Tarfful/); // #9, outside the default top 8
  // Every pairing appears from both sides with the record mirrored.
  const blocks = new Map<string, string[]>();
  let cur = "";
  for (const l of res.text.split("\n")) {
    const head = /^#(\d+) [^|]*:$/.exec(l);
    if (head) cur = head[1];
    else if (cur && l.startsWith("  vs #")) blocks.set(cur, [...(blocks.get(cur) ?? []), l]);
  }
  assert.equal(blocks.size, 8);
  for (const [a, rows] of blocks) {
    assert.equal(rows.length, 7);
    for (const r of rows) {
      const b = /^ {2}vs #(\d+) /.exec(r)?.[1] as string;
      const back = blocks.get(b)?.find((x) => x.startsWith(`  vs #${a} `)) as string;
      const rec = (x: string) => /\| (\d+) matches? \| (\d+)-(\d+)-(\d+) \|/.exec(x)?.slice(1).map(Number);
      const m1 = rec(r);
      const m2 = rec(back);
      if (m1 && m2) assert.deepEqual([m1[0], m1[1], m1[2], m1[3]], [m2[0], m2[2], m2[1], m2[3]], `${r} / ${back}`);
      else assert.equal(/\| (\d+) match/.exec(r)?.[1] ?? "0", /\| (\d+) match/.exec(back)?.[1] ?? "0");
    }
  }
  assert.match(res.text, /\nAgainst the other 7, best first: #\d+ /);
  // The caveats a reader needs at the numbers stay in the output.
  assert.match(res.text, /\n95% range: where the true win rate plausibly lies \(Wilson interval\); a wide range means too few matches to call the matchup\. A mirror has no win rate for its archetype .* left out of the overall WR\.$/);
  assertGolden("get_matchup_table.txt", res.text);
});

test("tableCells sums actual bases into groups and halves mirrors", async () => {
  const { tableCells } = await import("../src/metatools.ts");
  const row = (leader: string, base: string, bg: string, asp: string, ol: string, ob: string, obg: string, oasp: string, w: number, l: number, d: number) => ({
    leader, base, baseGroup: bg, aspect: asp, opponentLeader: ol, opponentBase: ob, opponentBaseGroup: obg, opponentAspect: oasp,
    wins: w, losses: l, draws: d, games: w + l + d, winRate: 0,
  });
  const V = "Darth Vader | Victor Squadron Leader";
  const L = "Luke Skywalker | Hero of Yavin";
  const rows = [
    row(V, "Mos Eisley", "Generic30HP", "Cunning", L, "Data Vault", "Data Vault", "Vigilance", 2, 1, 0),
    row(L, "Data Vault", "Data Vault", "Vigilance", V, "Mos Eisley", "Generic30HP", "Cunning", 1, 2, 0),
    row(V, "Freetown", "Generic30HP", "Cunning", L, "Data Vault", "Data Vault", "Vigilance", 0, 1, 1),
    row(L, "Data Vault", "Data Vault", "Vigilance", V, "Freetown", "Generic30HP", "Cunning", 1, 0, 1),
    // An exact mirror comes as two rows of one key, one from each side; a mirror within a group as a pair.
    row(V, "Mos Eisley", "Generic30HP", "Cunning", V, "Mos Eisley", "Generic30HP", "Cunning", 2, 0, 0),
    row(V, "Mos Eisley", "Generic30HP", "Cunning", V, "Mos Eisley", "Generic30HP", "Cunning", 0, 2, 0),
    row(V, "Mos Eisley", "Generic30HP", "Cunning", V, "Freetown", "Generic30HP", "Cunning", 1, 0, 0),
    row(V, "Freetown", "Generic30HP", "Cunning", V, "Mos Eisley", "Generic30HP", "Cunning", 0, 1, 0),
    // Outside the table: ignored.
    row(V, "Mos Eisley", "Splash27HP", "Cunning", L, "Data Vault", "Data Vault", "Vigilance", 5, 0, 0),
  ];
  const v = `${V}::Cunning 30 HP`;
  const l = `${L}::Data Vault`;
  const cells = tableCells(rows, new Set([v, l]));
  assert.deepEqual(cells.get(`${v}=>${l}`), { matches: 5, wins: 2, losses: 2, draws: 1 });
  assert.deepEqual(cells.get(`${l}=>${v}`), { matches: 5, wins: 2, losses: 2, draws: 1 });
  assert.deepEqual(cells.get(`${v}=>${v}`), { matches: 3, wins: 1.5, losses: 1.5, draws: 0 });
  assert.equal(cells.size, 3);
});

test("get_matchup_table min_matches hides small pairings and counts them; top", async (t) => {
  const fake = fakeUpstream(t, tableRoutes());
  const res = await paid(fake.upstream, { min_matches: 10, top: 4 });
  assert.equal(res.isError, false, res.text);
  assert.match(res.text, /The 4 most played archetypes \(leader \/ base\), each against the other 3\./);
  assert.equal(lines(res.text, /^ {2}vs #/).length, 12);
  const small = lines(res.text, /^ {2}vs #.*(too few to judge|no matches)$/);
  assert.ok(small.length > 0, res.text);
  for (const l of small) assert.doesNotMatch(l, /WR/);
  assert.match(res.text, new RegExp(`\\nToo few to judge: ${small.length / 2} of 6 pairings ha(s|ve) fewer than 10 matches \\(\\d+ match(es)? between them\\); min_matches sets the threshold\\.\\n`));
  for (const l of lines(res.text, /^ {2}vs #.* \| WR /)) assert.ok(Number(/\| (\d+) matches/.exec(l)?.[1]) >= 10, l);
  const one = await paid(fake.upstream, { min_matches: 1, top: 2 });
  assert.match(one.text, /\nThe pairing has at least 1 match\.\n/);
});

test("get_matchup_table with named archetypes: most played base by default, a given base, and one with no decks", async (t) => {
  const leaders = JSON.parse(fixture("swumetastats/leaders.json").body as string);
  leaders.push({ name: "Mace Windu | Here with Backup", aspect: "Vigilance, Heroism", set: "law" });
  const fake = fakeUpstream(
    t,
    tableRoutes({
      [LEADERS]: json(leaders),
      [BASES]: fixture("swumetastats/bases.json"),
      [SWU_BASES]: fixture("swumetastats/swudb-bases.json"),
      [`${API}/cards/hmw/10`]: fixture("swumetastats/swudb-card-hmw-010.json"),
      [`${API}/cards/hmw/21`]: fixture("swumetastats/swudb-card-hmw-021.json"),
    }),
  );
  const res = await paid(fake.upstream, {
    archetypes: [{ leader: "HMW_010" }, { leader: "han solo | never tell me the odds" }, { leader: "Mace Windu", base: "HMW_021" }],
  });
  assert.equal(res.isError, false, res.text);
  assert.match(res.text, /\n558 decks in the window\. The 2 archetypes asked for \(leader \/ base\), each against the other 1\.\n/);
  assert.match(res.text, /\nLeft out "han solo \| never tell me the odds": no Han Solo \| Never Tell Me the Odds \(\w+_\d+\) decks in this window\.\n/);
  // Most played first, whatever the order asked for.
  assert.match(res.text, /\n#1 Mace Windu \| Here with Backup .*\/ Vigilance 30 HP \|.*\n#2 Tarfful \| Fighting From the Shadowlands \(HMW_010\) \/ Vigilance 30 HP \|/);
  assert.ok(fake.calls.includes(MU_CUR));
  const lone = await paid(fake.upstream, { archetypes: [{ leader: "HMW_010" }, { leader: "Tarfful", base: "Vigilance 30 HP" }] });
  assert.match(lone.text, /\n"Tarfful \/ Vigilance 30 HP" is Tarfful \| Fighting From the Shadowlands \/ Vigilance 30 HP, already in the table\.\nA table needs at least two archetypes/);
  const both = await paid(fake.upstream, { top: 3, archetypes: [{ leader: "HMW_010" }, { leader: "Tarfful" }] });
  assert.equal(both.text, "Error: Give top or archetypes, not both.");
});

test("get_matchup_table for a closed window sends its dates; an empty window says so", async (t) => {
  const fake = fakeUpstream(
    t,
    routes({ [`${META_API}/api/archetypes?${PREV}`]: json({ archetypes: [] }), [MU_PREV]: json({ matchups: [], leaderSets: {} }) }),
  );
  const res = await paid(fake.upstream, { window: "previous" });
  assert.deepEqual(fake.calls, [BOUNDS, `${META_API}/api/archetypes?${PREV}`, MU_PREV]);
  assert.match(res.text, /^Matchup table: Premier meta window "HMW \(Post Suspension\)" \(HMW\), 2026-11-09 to 2026-11-26\nNo decks were recorded in this window\.$/);
});

test("get_matchup_table: 429, timeout and an unexpected shape are model-readable errors", async (t) => {
  const limited = fakeUpstream(t, tableRoutes({ [MU_CUR]: { status: 429, body: "Too Many Requests" } }));
  const r429 = await paid(limited.upstream);
  assert.equal(r429.isError, true);
  assert.equal(
    r429.text,
    "Error: SWU Meta Stats is rate limiting requests (HTTP 429). Wait at least a minute before making another meta request; do not retry immediately, as an immediate retry will be refused again.",
  );
  clearMetaMemo();
  const slow = fakeUpstream(t, tableRoutes({ [MU_CUR]: hang() }), { timeoutMs: 20 });
  const rt = await paid(slow.upstream);
  assert.equal(rt.isError, true);
  assert.match(rt.text, /^Error: SWU Meta Stats did not respond within 0\.02 seconds \(\/api\/matchups\)\. It may be busy; try again shortly/);
  clearMetaMemo();
  const odd = fakeUpstream(t, tableRoutes({ [MU_CUR]: json({ rows: [] }) }));
  assert.equal((await paid(odd.upstream)).text, "Error: SWU Meta Stats returned its matchups in an unexpected shape. Try again later.");
});

test("free mode registers no get_matchup_table, and its tools never request /api/matchups", async (t) => {
  const fake = fakeUpstream(t, {
    ...archRoutes(),
    ...usageRoutes(),
    [ARCH_CUR]: fixture("swumetastats/meta-archetypes-current.json"),
    [TIER_CUR]: fixture("swumetastats/meta-tierlist-current.json"),
    [`${DL}&${TARF_Q}&take=10`]: fixture("swumetastats/meta-decklists-tarfful-prev.json"),
  });
  const runs: [string, Record<string, unknown>][] = [
    ["get_meta", {}],
    ["get_archetype", { leader: "HMW_010", window: "previous" }],
    ["get_matchups", { leader: "HMW_010", window: "previous" }],
    ["search_decklists", { leader: "HMW_010", window: "previous" }],
    ["get_card_usage", {}],
  ];
  for (const [name, args] of runs) {
    const res = await call(fake.upstream, name, args);
    assert.equal(res.isError, false, `${name}: ${res.text}`);
    assert.doesNotMatch(res.text, /matchup_table/, name);
  }
  assert.ok(fake.calls.length > 10);
  assert.deepEqual(fake.calls.filter((u) => u.includes("/api/matchups")), []);
  await assert.rejects(call(fake.upstream, "get_matchup_table", {}), /Tool get_matchup_table not found/);
});

test("get_meta's output is the same in paid and free mode: no generic Next hint", async (t) => {
  const fake = fakeUpstream(t, metaRoutes());
  const free = await call(fake.upstream, "get_meta", { limit: 1 });
  const p = await call(fake.upstream, "get_meta", { limit: 1 }, "paid");
  assert.doesNotMatch(free.text, /\nNext: /);
  assert.equal(p.text, free.text);
});
