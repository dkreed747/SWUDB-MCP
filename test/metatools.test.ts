// Meta tools (get_meta, get_archetype, search_decklists, get_matchups) against trimmed real
// SWU Meta Stats responses. The tools are registered on their own server here, with a fixed
// "today", so the window descriptions in the golden files do not drift.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { registerMetaTools } from "../src/metatools.ts";
import { API } from "../src/swudb.ts";
import { clearMetaMemo, META_API } from "../src/swumetastats.ts";
import type { Upstream } from "../src/upstream.ts";
import { assertGolden, callTool, fakeUpstream, fixture, hang, json, listTools, type Reply, type ToolResult } from "./helpers.ts";

const NOW = new Date("2026-12-01T12:00:00Z");
const BOUNDS = `${META_API}/api/meta-boundaries?format=Premier`;
const NAMES = `${API}/cards/search?q=name*`;
const CUR = "format=Premier&startDate=2026-11-27";
const PREV = "format=Premier&startDate=2026-11-09&endDate=2026-11-26";
const ARCH_CUR = `${META_API}/api/archetypes?${CUR}`;
const TIER_CUR = `${META_API}/api/tierlist?mode=kyberscore&${CUR}`;

beforeEach(() => clearMetaMemo());

/** Call a meta tool through a real in-memory MCP round trip. */
async function call(up: Upstream, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  const server = new McpServer({ name: "test", version: "0" });
  registerMetaTools(server, up, { now: () => NOW });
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
  assert.match(res.text, /Filters: placement top8 \(deck counts and records cover only those decks\); leaders with Command \+ Heroism; Vigilance bases; name contains "Tarfful"\./);
  assert.match(res.text, /\nNo archetypes match\.\n/);
});

test("get_meta Eternal and custom dates reach upstream as given", async (t) => {
  const eb = `${META_API}/api/meta-boundaries?format=Eternal`;
  const q = "format=Eternal&startDate=2026-08-01&endDate=2026-08-31";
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
  assert.match(res.text, /\nRecord: 18 decks \(1\.5% of 1210 in the window\) \| top 8: 1 \(5\.6%\), 0 tournament wins \| WR 31\.5% over 89 matches \(28-54-7\)\n/);
  // Copies: raw counts over the breakdown's deck count, so the three buckets add up to the play rate.
  assert.match(res.text, /\n {2}Latts Razzi \| Deadly Whipmaster \(LAW_039\) \| 94% of decks \| 3x 72%, 2x 22%\n/);
  assert.match(res.text, /\nBase cards played: Kachirho \(HMW_021\) 6\n/);
  assert.match(res.text, /\nNext: search_decklists \{"leader": "HMW_010", "tournament_id": 50579, "full": true\}/);
  assert.doesNotMatch(res.text, /Note: only/); // 1210 decks is not thin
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

// ---- Registration in createServer ------------------------------------------------------------

test("the meta tools are registered by createServer", async (t) => {
  const names = (await listTools(fakeUpstream(t, {}).upstream)).map((x) => x.name);
  for (const n of ["get_meta", "get_archetype"]) assert.ok(names.includes(n), n);
  for (const x of await listTools(fakeUpstream(t, {}).upstream))
    if (x.name.startsWith("get_meta") || x.name === "get_archetype")
      assert.match(x.description, /\nData from SWU Meta Stats \(swumetastats\.com\), sourced from Melee\.gg tournament results\.$/);
  const res = await callTool(fakeUpstream(t, {}).upstream, "get_meta", { format: "standard" });
  assert.match(res.text, /^Error: Unknown format "standard"/);
});
