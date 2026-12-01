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
import { assertGolden, fakeUpstream, fixture, hang, json, type Reply, type ToolResult } from "./helpers.ts";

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
