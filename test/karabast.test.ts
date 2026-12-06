// get_karabast_stats and get_karabast_cards against trimmed real SWU Stats responses (weeks 59-62,
// 2026-11-07 to 2026-12-04), with a fixed "today" so the week range does not drift.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { karabastCards, karabastStats } from "../src/karabast.ts";
import { API } from "../src/swudb.ts";
import { clearMetaMemo, META_API } from "../src/swumetastats.ts";
import { STATS_API, weekRange } from "../src/swustats.ts";
import { assertGolden, callTool, fakeUpstream, fixture, json, listTools, type Reply } from "./helpers.ts";

const NOW = new Date("2026-12-04T12:00:00Z");
const opts = { now: () => NOW };
const W = "startWeek=59&endWeek=62&format=premier";
const DECKS = `${STATS_API}/Stats/DeckMetaStatsAPI.php?${W}&consolidate=1`;
const MATCHUPS = `${STATS_API}/APIs/DeckMetaMatchupStatsAPI.php?leaderID=ASH_005&baseID=SEC_021&${W}&consolidate=1`;
const CARDS = `${STATS_API}/Stats/CardMetaStatsAPI.php?${W}`;
const SWU_BASES = `${API}/cards/search?q=type%3Abase`;
const LEADERS = `${META_API}/api/cards?type=leaders`;

beforeEach(() => clearMetaMemo());

const routes = (extra: Record<string, Reply> = {}): Record<string, Reply> => ({
  [DECKS]: fixture("swustats/deck-stats-w59-62.json"),
  [SWU_BASES]: fixture("swustats/swudb-bases.json"),
  ...extra,
});

const leaderRoutes = (extra: Record<string, Reply> = {}) =>
  routes({
    [LEADERS]: json([{ name: "Luke Skywalker | I Can Save Him", aspect: "Command, Heroism", set: "ash" }]),
    [`${API}/cards/ash/5`]: fixture("swustats/swudb-card-ash-005.json"),
    [MATCHUPS]: fixture("swustats/matchups-ash005-sec021-w59-62.json"),
    ...extra,
  });

test("weekRange: SWU Stats weeks run Saturday to Friday from 2025-09-20; the current week ends today", () => {
  assert.deepEqual(weekRange(4, NOW), { first: 59, last: 62, from: "2026-11-07", to: "2026-12-04" });
  assert.deepEqual(weekRange(1, new Date("2026-12-05T01:00:00Z")), { first: 63, last: 63, from: "2026-12-05", to: "2026-12-05" });
  assert.deepEqual(weekRange(13, new Date("2025-10-01T00:00:00Z")), { first: 0, last: 1, from: "2025-09-20", to: "2025-10-01" });
});

test("get_karabast_stats field: credit, dates, the measured baseline, pairs by games with ranges, small ones counted", async (t) => {
  const fake = fakeUpstream(t, routes());
  const out = await karabastStats({ limit: 5 }, fake.upstream, opts);
  assert.deepEqual(fake.calls, [DECKS, SWU_BASES]);
  assert.match(out, /^SWU Stats \(swustats\.net\), Karabast Premier games 2026-11-07 to 2026-12-04: /);
  assert.match(out, /recorded decks win \d+\.\d% on average: judge win rates against that, not 50%\./);
  // Common bases fold into get_meta's groups; rare bases keep their name and id.
  assert.match(out, /\nLuke Skywalker \| I Can Save Him \(ASH_005\) \/ Command 30 HP \| 953 games \(\d+\.\d%\) \| WR 59\.4% \(56-62%\)\n/);
  assertGolden("get_karabast_stats_field.txt", out);
  const rare = await karabastStats({ min_games: 300, limit: 50 }, fake.upstream, opts);
  assert.match(rare, /\/ Colossus \(JTL_021\) \|/);
  assert.match(rare, /Hidden as too small: \d+ pairs with \d+ games\./);
});

test("get_karabast_stats leader: its bases, the most played base's matchups with the going-first split", async (t) => {
  const fake = fakeUpstream(t, leaderRoutes());
  const out = await karabastStats({ leader: "ASH_005" }, fake.upstream, opts);
  assert.ok(fake.calls.includes(MATCHUPS));
  assert.match(out, /\nLuke Skywalker \| I Can Save Him \(ASH_005\) bases: Command 30 HP 953 games, WR 59\.4% \(56-62%\); Data Vault \(JTL_024\) 117 games/);
  assert.match(out, /\nMatchups of Command 30 HP \(most played base; base picks another\): \d+ games, WR [\d.]+% \(\d+-\d+%\); going first \d+ games [\d.]+%, second \d+ games [\d.]+%\.\n/);
  assert.match(out, /\nvs Mace Windu \| Here With Backup \(IC27_004\) \/ Vigilance 30 HP \| 45 games \| 23-22 \| WR 51\.1% \(37-65%\)/);
  assertGolden("get_karabast_stats_leader.txt", out);
});

test("get_karabast_stats: a base the leader has no games with, and base without leader", async (t) => {
  const fake = fakeUpstream(t, leaderRoutes());
  const out = await karabastStats({ leader: "ASH_005", base: "Cunning 30 HP" }, fake.upstream, opts);
  assert.match(out, /\nNo recorded games of Luke Skywalker \| I Can Save Him \(ASH_005\) with base group "Cunning 30 HP"\.$/);
  assert.ok(!fake.calls.includes(MATCHUPS));
  await assert.rejects(karabastStats({ base: "Cunning 30 HP" }, fake.upstream, opts), /base needs a leader/);
});

test("get_karabast_cards listing: rates per game held, ids matched by FFG id, leaders and tokens left out", async (t) => {
  const fake = fakeUpstream(t, routes({ [CARDS]: fixture("swustats/card-stats-w59-62.json"), [`${API}/cards/search?q=%28name*`]: fixture("swustats/swudb-search-top5.json") }));
  const out = await karabastCards({ limit: 5 }, fake.upstream, opts);
  assert.doesNotMatch(out, /The Force|Shield|Experience/);
  // swu-db finds five Bo-Katan Kryze cards for the name; the FFG id picks SEC_051.
  assert.match(out, /\nBo-Katan Kryze, Alone \(SEC_051\) \| in \d+ games/);
  assert.match(out, /\nNo Glory, Only Results \(JTL_043\) \| in \d+ games \(\d+\.\d%\) \| WR [\d.]+% \(\d+-\d+%\) \| played \d\.\d\d\/game \| resourced \d\.\d\d\/game/);
  assertGolden("get_karabast_cards.txt", out);
});

test("get_karabast_cards lookup: by id, matched by FFG id; a card without recorded games says so", async (t) => {
  const fake = fakeUpstream(
    t,
    routes({
      [CARDS]: fixture("swustats/card-stats-w59-62.json"),
      [`${API}/cards/hmw/117`]: fixture("swumetastats/swudb-card-hmw-117.json"),
      [`${API}/cards/ash/5`]: fixture("swustats/swudb-card-ash-005.json"),
    }),
  );
  const out = await karabastCards({ cards: ["HMW_117", "ASH_005"] }, fake.upstream, opts);
  assert.match(out, /\nChewbacca, Resourceful Wookiee \(HMW_117\) \| in \d+ games/);
  assert.match(out, /\nChewbacca, Resourceful Wookiee \(HMW_117\) \| in 168 games \(1\.1%\) \| WR 42\.3% \(35-50%\) \| played 0\.29\/game \| resourced 0\.45\/game\n/);
  assert.match(out, /\nLuke Skywalker, I Can Save Him \(ASH_005\) \| no recorded games$/);
});

test("SWU Stats errors and an empty range read as such", async (t) => {
  const down = fakeUpstream(t, routes({ [DECKS]: { status: 503, body: "busy" } }));
  await assert.rejects(karabastStats({}, down.upstream, opts), /SWU Stats had a server error \(HTTP 503\)/);
  clearMetaMemo();
  const challenge = fakeUpstream(t, routes({ [DECKS]: { body: "<html>Just a moment...</html>" } }));
  await assert.rejects(karabastStats({}, challenge.upstream, opts), /SWU Stats sent an unreadable \(non-JSON\) response/);
  clearMetaMemo();
  const none = fakeUpstream(t, routes({ [DECKS]: json([]) }));
  assert.equal(await karabastStats({}, none.upstream, opts), "SWU Stats has no recorded Karabast games from 2026-11-07 to 2026-12-04. Try more weeks.");
});

test("both tools are registered in both plans, credit SWU Stats and send people to the tournament tools", async (t) => {
  for (const plan of ["free", "paid"] as const) {
    const tools = await listTools(fakeUpstream(t, {}).upstream, { plan });
    for (const name of ["get_karabast_stats", "get_karabast_cards"]) {
      const d = tools.find((x) => x.name === name)?.description ?? "";
      assert.match(d, /SWU Stats \(swustats\.net\)/, name);
      assert.match(d, /Premier only/, name);
      assert.match(d, /for what wins at events use get_meta and get_matchups/, name);
    }
  }
  const res = await callTool(fakeUpstream(t, {}).upstream, "get_karabast_stats", { weeks: 14 });
  assert.equal(res.isError, true);
});
