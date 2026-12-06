// Client for SWU Stats (swustats.net): Premier game statistics from Karabast, the online simulator.
// Public, unauthenticated, documented at https://swustats.net/TCGEngine/Stats/APIs.php, which asks
// users to credit SWU Stats visibly (every Karabast tool's first line does). All network access
// goes through the Upstream passed in.
//
// What is recorded (checked in Karabast's server code and against the data, 2026-12): a Premier
// game that reached round 2 and was not a draw, when at least one player loaded their deck from
// an SWU Stats link; only that player's side is aggregated, so recorded decks win about 55% on
// average, not 50%. Single games, not best-of-three matches. Other formats come back empty.
import { ApiError, getJson, TIMEOUT_MS, TimeoutError, type Upstream } from "./upstream.ts";
import { memoise } from "./swumetastats.ts";

export const STATS_API = "https://swustats.net/TCGEngine";

/** Kept as long as the meta tools keep statistics: the data is live, upstream sends no cache headers. */
export const STATS_TTL = 3 * 60 * 60;

/** SWU Stats week 0 starts on Saturday 2025-09-20 (UTC); every week runs Saturday to Friday. */
const WEEK0 = Date.UTC(2025, 8, 20);
const DAY = 86_400_000;

/** Weeks the tools accept: a quarter at most, so responses stay small (an all-time range is 1.3 MB). */
export const MAX_WEEKS = 13;
export const DEFAULT_WEEKS = 4;

export interface WeekRange {
  first: number;
  last: number;
  /** First and last day covered, YYYY-MM-DD; `to` is today while the current week runs. */
  from: string;
  to: string;
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The `weeks` most recent SWU Stats weeks, the current (partial) week included. */
export function weekRange(weeks: number, now: Date): WeekRange {
  const last = Math.floor((now.getTime() - WEEK0) / (7 * DAY));
  const first = Math.max(0, last - weeks + 1);
  return { first, last, from: day(WEEK0 + first * 7 * DAY), to: day(Math.min(now.getTime(), WEEK0 + (last * 7 + 6) * DAY)) };
}

/**
 * GET an SWU Stats endpoint (path under /TCGEngine) with caching. Errors come back as ApiError or
 * TimeoutError with messages written for the model.
 */
export async function statsGet(path: string, params: Record<string, string | number>, up: Upstream): Promise<any> {
  const q = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  const url = `${STATS_API}${path}?${q}`;
  try {
    return await getJson(url, up, { name: "SWU Stats", host: "swustats.net", ttl: STATS_TTL });
  } catch (e) {
    throw statsError(e, up.timeoutMs);
  }
}

function statsError(e: unknown, timeoutMs: number | undefined): Error {
  if (e instanceof TimeoutError)
    return new TimeoutError(`SWU Stats did not respond within ${(timeoutMs ?? TIMEOUT_MS) / 1000} seconds. Try again shortly, or with fewer weeks.`);
  if (!(e instanceof ApiError)) return new Error(`Could not reach SWU Stats (${e instanceof Error ? e.message : String(e)}). Try again shortly.`);
  const s = e.status;
  let msg: string;
  if (s === 429) msg = `SWU Stats is rate limiting requests (HTTP 429). Wait ${e.retryAfter ? `${e.retryAfter} seconds` : "a minute"} before another Karabast request.`;
  else if (e.message.startsWith("SWU Stats returned non-JSON"))
    msg = "SWU Stats sent an unreadable (non-JSON) response; the site may be under maintenance. Try again in a few minutes.";
  else if (s >= 500) msg = `SWU Stats had a server error (HTTP ${s}). Try again in a few minutes.`;
  else msg = `SWU Stats answered HTTP ${s}: ${e.message.replace(/^SWU Stats \d+: /, "")}`;
  const out = new ApiError(s, msg);
  out.retryAfter = e.retryAfter;
  return out;
}

const params = (r: WeekRange) => ({ startWeek: r.first, endWeek: r.last, format: "premier" });

const n = (v: unknown) => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};

function rows(json: unknown, what: string): any[] {
  if (!Array.isArray(json)) throw new ApiError(502, `SWU Stats returned its ${what} in an unexpected shape. Try again later.`);
  return json;
}

/** One leader + base: common bases are folded into one representative base id per group. */
export interface DeckRow {
  leaderId: string;
  leader: string;
  baseId: string;
  games: number;
  wins: number;
}

/**
 * Every leader + base of the range (DeckMetaStatsAPI, consolidate=1). Memoised: both tools read
 * it for the game count and the baseline. Four weeks: about 280 rows, 123 KB, JSON.parse 0.2 ms
 * in Node (13 weeks about 200 KB, 0.3 ms).
 */
export function deckStats(r: WeekRange, up: Upstream): Promise<DeckRow[]> {
  return memoise(`swustats:decks:${r.first}-${r.last}`, STATS_TTL, async () =>
    rows(await statsGet("/Stats/DeckMetaStatsAPI.php", { ...params(r), consolidate: 1 }, up), "deck statistics").map((x) => {
      const games = n(x.numPlays);
      return {
        leaderId: String(x.leaderID ?? ""),
        leader: x.leaderSubtitle ? `${x.leaderTitle} | ${x.leaderSubtitle}` : String(x.leaderTitle ?? x.leaderID),
        baseId: String(x.baseID ?? ""),
        games,
        // Upstream gives the win rate as a rounded percentage string ("59.39").
        wins: Math.round((games * n(x.winRate)) / 100),
      };
    }),
  );
}

export interface MatchupRow {
  leaderId: string;
  baseId: string;
  games: number;
  wins: number;
  first: number;
  winsFirst: number;
}

/** One leader + base (SWU Stats ids, as deckStats gives them) against each opponent. About 270 rows, 67 KB, 0.1 ms. */
export async function deckMatchups(leaderId: string, baseId: string, r: WeekRange, up: Upstream): Promise<MatchupRow[]> {
  const json = await statsGet("/APIs/DeckMetaMatchupStatsAPI.php", { leaderID: leaderId, baseID: baseId, ...params(r), consolidate: 1 }, up);
  return rows(json, "matchups").map((x) => ({
    leaderId: String(x.opponentLeaderID ?? ""),
    baseId: String(x.opponentBaseID ?? ""),
    games: n(x.numPlays),
    wins: n(x.numWins),
    first: n(x.playsGoingFirst),
    winsFirst: n(x.winsGoingFirst),
  }));
}

export interface CardRow {
  /** FFG card id, as swu-db gives it in `cid`. */
  uid: string;
  /** "Name, Subtitle" (the comma is ambiguous: some names contain one). */
  name: string;
  /** Games whose recorded deck held the card (not copies), and how many of them it won. */
  games: number;
  wins: number;
  /** Play and resource events: a card played twice in a game counts twice. */
  plays: number;
  resourced: number;
}

/** Every card of the range, field-wide (CardMetaStatsAPI has no leader filter). About 1300 rows, 371 KB, JSON.parse 0.5-0.8 ms. */
export async function cardStats(r: WeekRange, up: Upstream): Promise<CardRow[]> {
  return rows(await statsGet("/Stats/CardMetaStatsAPI.php", params(r), up), "card statistics").map((x) => ({
    uid: String(x.cardUid ?? ""),
    name: String(x.cardName ?? x.cardUid ?? ""),
    games: n(x.timesIncluded),
    wins: n(x.timesIncludedInWins),
    plays: n(x.timesPlayed),
    resourced: n(x.timesResourced),
  }));
}
