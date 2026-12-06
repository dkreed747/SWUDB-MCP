// get_karabast_stats and get_karabast_cards: Karabast game statistics from SWU Stats (see
// swustats.ts for what is recorded). Both fit the Workers free plan: the largest response is the
// card list (371 KB for four weeks, JSON.parse 0.5-0.8 ms in Node). A whole call on real
// four-week responses, nothing memoised, measured a median of 2 ms (field), 3 ms (a leader's
// matchups) and 4 ms (50 cards) in Node, network aside; at most about eight subrequests cold,
// most of them cached lookups shared with the meta tools.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { baseName, type Card, cardId, fullName, nameKey } from "./deck.ts";
import { getSwuBases, resolveBase, resolveLeader } from "./metacards.ts";
import { ARCHETYPE_BASE_SHORT, LEADER_SHORT, type MetaToolOptions, pct, plural, wilson } from "./metatools.ts";
import { toolInput } from "./schema.ts";
import {
  type CardRow,
  cardStats,
  DEFAULT_WEEKS,
  type DeckRow,
  deckMatchups,
  deckStats,
  MAX_WEEKS,
  type WeekRange,
  weekRange,
} from "./swustats.ts";
import { resolveDeckCards, searchNames } from "./swudb.ts";
import { baseGroupFor, MetaInputError, type Upstream } from "./swumetastats.ts";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const fail = (e: unknown) => ({
  content: [{ type: "text" as const, text: `Error: ${e instanceof Error ? e.message : String(e)}` }],
  isError: true,
});

const weeksField = z
  .number()
  .int()
  .min(1)
  .max(MAX_WEEKS)
  .optional()
  .describe(`Latest weeks to cover, the current one included; default ${DEFAULT_WEEKS}.`);

/** "56-63%": the 95% Wilson range of k wins in n games. */
function range(k: number, n: number): string {
  const [lo, hi] = wilson(k, n);
  return `${Math.round(lo * 100)}-${Math.round(hi * 100)}%`;
}

const wr = (k: number, n: number) => `WR ${pct(n ? k / n : 0)} (${range(k, n)})`;

/** Games and wins over all recorded decks of the range: the baseline every win rate is judged against. */
function field(decks: DeckRow[]): { games: number; wins: number } {
  let games = 0;
  let wins = 0;
  for (const d of decks) {
    games += d.games;
    wins += d.wins;
  }
  return { games, wins };
}

/** First line of every output: credit, dates, sample size and the baseline, measured on this call. */
function header(r: WeekRange, f: { games: number; wins: number }): string {
  return `SWU Stats (swustats.net), Karabast Premier games ${r.from} to ${r.to}: ${f.games.toLocaleString("en-US")} recorded; recorded decks win ${pct(f.games ? f.wins / f.games : 0)} on average: judge win rates against that, not 50%.`;
}

function empty(r: WeekRange): string {
  return `SWU Stats has no recorded Karabast games from ${r.from} to ${r.to}.${r.last - r.first + 1 < MAX_WEEKS ? " Try more weeks." : ""}`;
}

// ---- Bases -------------------------------------------------------------------------------------

interface BaseLabel {
  /** "Command 30 HP" for a common base (SWU Stats folds them as get_meta does), else "Data Vault (JTL_024)". */
  label: string;
  /** The group label or the base's name, to match a caller's base. */
  name: string;
}

/**
 * Labels for SWU Stats base ids. With consolidate=1 a representative common base id stands for its
 * aspect + HP group, and rare bases stay single, so a common base becomes its group label. From
 * swu-db's base list (one cached request, shared with the meta tools); bare ids if it fails.
 */
async function baseLabels(up: Upstream): Promise<(id: string) => BaseLabel> {
  let bases: Card[] = [];
  try {
    bases = await getSwuBases(up);
  } catch {
    /* ids only */
  }
  const byId = new Map(bases.map((c) => [cardId(c), c]));
  return (id) => {
    const c = byId.get(id);
    if (!c) return { label: id, name: id };
    const g = c.Rarity === "Common" ? baseGroupFor(c.Aspects, c.HP) : null;
    if (g) return { label: g.label, name: g.label };
    const name = c.Name.split(" // ")[0];
    return { label: `${name} (${id})`, name };
  };
}

interface Pair {
  leaderId: string;
  leader: string;
  base: BaseLabel;
  /** The SWU Stats base id with the most games under this label, for the matchup request. */
  baseId: string;
  games: number;
  wins: number;
}

/** Deck rows merged by leader and base label (a label could cover two representative ids). Most played first. */
function pairs(decks: DeckRow[], label: (id: string) => BaseLabel): Pair[] {
  const out = new Map<string, Pair & { top: number }>();
  for (const d of decks) {
    const base = label(d.baseId);
    const key = `${d.leaderId}::${base.label}`;
    const p = out.get(key);
    if (!p) out.set(key, { leaderId: d.leaderId, leader: d.leader, base, baseId: d.baseId, games: d.games, wins: d.wins, top: d.games });
    else {
      p.games += d.games;
      p.wins += d.wins;
      if (d.games > p.top) [p.baseId, p.top] = [d.baseId, d.games];
    }
  }
  return [...out.values()].sort((a, b) => b.games - a.games);
}

/** "Hidden as too small: 256 opponents with 704 games." or "". */
function hidden(rows: { games: number }[], what: string): string {
  if (!rows.length) return "";
  return ` Hidden as too small: ${rows.length} ${what} with ${rows.reduce((s, r) => s + r.games, 0)} games.`;
}

function page<T>(rows: T[], offset: number, limit: number): { shown: T[]; note: string } {
  const shown = rows.slice(offset, offset + limit);
  const note = shown.length < rows.length ? `, showing ${offset + 1}-${offset + shown.length}` : "";
  return { shown, note };
}

// ---- get_karabast_stats ----------------------------------------------------------------------

export interface StatsArgs {
  leader?: string;
  base?: string;
  weeks?: number;
  min_games?: number;
  limit?: number;
  offset?: number;
}

export async function karabastStats(args: StatsArgs, up: Upstream, opts: MetaToolOptions = {}): Promise<string> {
  if (args.base?.trim() && !args.leader?.trim()) throw new MetaInputError("base needs a leader: give both, or neither for the whole field.");
  const r = weekRange(args.weeks ?? DEFAULT_WEEKS, opts.now?.() ?? new Date());
  const [decks, label, leader] = await Promise.all([
    deckStats(r, up),
    baseLabels(up),
    args.leader?.trim() ? resolveLeader(args.leader, up) : Promise.resolve(null),
  ]);
  const f = field(decks);
  if (!f.games) return empty(r);
  const all = pairs(decks, label);
  const limit = args.limit ?? 20;
  const offset = args.offset ?? 0;
  const lines = [header(r, f)];

  if (!leader) {
    const min = args.min_games ?? 50;
    const kept = all.filter((p) => p.games >= min);
    const { shown, note } = page(kept, offset, limit);
    lines.push(
      `${all.length} leader + base pairs; ${kept.length} with at least ${min} games (min_games), most played first${note}.${hidden(all.filter((p) => p.games < min), "pairs")}`,
    );
    for (const p of shown)
      lines.push(`${p.leader} (${p.leaderId}) / ${p.base.label} | ${p.games} games (${pct(p.games / f.games)}) | ${wr(p.wins, p.games)}`);
    return lines.join("\n");
  }

  const key = nameKey(leader.name);
  const own = all.filter((p) => p.leaderId === leader.id || nameKey(p.leader) === key);
  const who = `${leader.name}${leader.id ? ` (${leader.id})` : ""}`;
  if (!own.length) return `${lines[0]}\nNo recorded games of ${who} in these weeks.${r.last - r.first + 1 < MAX_WEEKS ? " Try more weeks." : ""}`;
  const shownBases = own.slice(0, 8);
  const rest = own.slice(8);
  lines.push(
    `${own[0].leader} (${own[0].leaderId}) bases: ${shownBases.map((p) => `${p.base.label} ${plural(p.games, "game")}, ${wr(p.wins, p.games)}`).join("; ")}${rest.length ? `; ${rest.length} more with ${rest.reduce((s, p) => s + p.games, 0)} games` : ""}.`,
  );

  let pick = own[0];
  if (args.base?.trim()) {
    const b = await resolveBase(args.base, up);
    const names = new Set([b.group, b.name].map(nameKey));
    const hit = own.find((p) => p.baseId === b.id || names.has(nameKey(p.base.name)));
    if (!hit) return `${lines.join("\n")}\nNo recorded games of ${who} with ${b.description}.`;
    pick = hit;
  }

  const names = new Map(decks.map((d) => [d.leaderId, d.leader]));
  const rows = new Map<string, { leaderId: string; base: string; games: number; wins: number }>();
  let first = 0;
  let winsFirst = 0;
  for (const m of await deckMatchups(pick.leaderId, pick.baseId, r, up)) {
    first += m.first;
    winsFirst += m.winsFirst;
    const base = label(m.baseId).label;
    const k = `${m.leaderId}::${base}`;
    const row = rows.get(k) ?? { leaderId: m.leaderId, base, games: 0, wins: 0 };
    row.games += m.games;
    row.wins += m.wins;
    rows.set(k, row);
  }
  const opp = [...rows.values()].sort((a, b) => b.games - a.games);
  const total = opp.reduce((s, o) => s + o.games, 0);
  const wins = opp.reduce((s, o) => s + o.wins, 0);
  const why = args.base?.trim() ? "" : " (most played base; base picks another)";
  lines.push(
    `Matchups of ${pick.base.label}${why}: ${total} games, ${wr(wins, total)}; going first ${first} games ${pct(first ? winsFirst / first : 0)}, second ${total - first} games ${pct(total - first ? (wins - winsFirst) / (total - first) : 0)}.`,
  );
  const min = args.min_games ?? 15;
  const kept = opp.filter((o) => o.games >= min);
  const { shown, note } = page(kept, offset, limit);
  lines.push(
    `${opp.length} opponents; ${kept.length} with at least ${min} games (min_games), most played first${note}.${hidden(opp.filter((o) => o.games < min), "opponents")}`,
  );
  for (const o of shown)
    lines.push(`vs ${names.get(o.leaderId) ?? o.leaderId} (${o.leaderId}) / ${o.base} | ${o.games} games | ${o.wins}-${o.games - o.wins} | ${wr(o.wins, o.games)}`);
  return lines.join("\n");
}

// ---- get_karabast_cards ----------------------------------------------------------------------

export const CARD_SORTS = ["games", "win_rate"] as const;
const MAX_CARDS = 20;

type SwuCard = Card & { cid?: string };

export interface CardArgs {
  cards?: string[];
  weeks?: number;
  sort?: (typeof CARD_SORTS)[number];
  min_games?: number;
  limit?: number;
  offset?: number;
}

/** The swu-db card a row is: by FFG id, else by full name (a reprint has its own id). */
function matchRow(row: CardRow, pool: SwuCard[]): SwuCard | undefined {
  return pool.find((c) => c.cid === row.uid) ?? pool.find((c) => nameKey(fullName(c)) === nameKey(row.name));
}

function cardLine(row: CardRow, card: SwuCard | undefined, total: number): string {
  const name = card ? `${fullName(card)} (${cardId(card)})` : row.name;
  const per = (x: number) => (row.games ? x / row.games : 0).toFixed(2);
  return `${name} | in ${row.games} games (${pct(row.games / total)}) | ${wr(row.wins, row.games)} | played ${per(row.plays)}/game | resourced ${per(row.resourced)}/game`;
}

export async function karabastCards(args: CardArgs, up: Upstream, opts: MetaToolOptions = {}): Promise<string> {
  const r = weekRange(args.weeks ?? DEFAULT_WEEKS, opts.now?.() ?? new Date());
  const wanted = (args.cards ?? []).map((c) => c.trim()).filter(Boolean);
  const [decks, rows, asked] = await Promise.all([
    deckStats(r, up),
    cardStats(r, up),
    wanted.length ? (resolveDeckCards(wanted, up) as Promise<SwuCard[]>) : Promise.resolve(null),
  ]);
  const f = field(decks);
  if (!f.games || !rows.length) return empty(r);
  const lines = [header(r, f)];

  if (asked) {
    for (const card of asked) {
      const row = rows.find((x) => x.uid === card.cid) ?? rows.find((x) => nameKey(x.name) === nameKey(fullName(card)));
      lines.push(row ? cardLine(row, card, f.games) : `${fullName(card)} (${cardId(card)}) | no recorded games`);
    }
    return lines.join("\n");
  }

  const min = args.min_games ?? 100;
  // Leaders, bases and tokens are never played or resourced: left out (get_karabast_stats has leaders and bases).
  const kept = rows.filter((x) => x.games >= min && x.plays + x.resourced > 0);
  const sort = args.sort ?? "games";
  if (sort === "win_rate") kept.sort((a, b) => b.wins / b.games - a.wins / a.games || b.games - a.games);
  else kept.sort((a, b) => b.games - a.games);
  const { shown, note } = page(kept, args.offset ?? 0, args.limit ?? 20);
  let pool: SwuCard[] = [];
  let noIds = "";
  if (shown.length)
    try {
      pool = await searchNames(
        shown.map((x) => baseName(x.name)),
        up,
      );
    } catch {
      noIds = " Card ids unavailable: the swu-db lookup failed.";
    }
  lines.push(
    `${kept.length} cards in at least ${min} games (min_games; leaders, bases and tokens left out), ${sort === "win_rate" ? "best win rate" : "most games"} first${note}.${noIds}`,
  );
  for (const row of shown) lines.push(cardLine(row, matchRow(row, pool), f.games));
  return lines.join("\n");
}

// ---- Registration ----------------------------------------------------------------------------

const SOURCE = "SWU Stats (swustats.net), Premier only";
const SCOPE = "casual single games (not best-of-three matches) by self-selected players; for what wins at events use get_meta and get_matchups";
/** The output's "WR 59.4% (56-62%)" and its baseline line, explained once. */
const READING =
  "Only the side that loaded its deck from SWU Stats is recorded, so recorded decks win about 55%, not 50%: each output gives the average to judge against. WR x% (a-b%): a-b is the 95% range.";

export function registerKarabastTools(server: McpServer, up: Upstream, opts: MetaToolOptions = {}): void {
  server.registerTool(
    "get_karabast_stats",
    {
      description: `Win rates in Karabast (free online simulator) games recorded by ${SOURCE}: broader than tournaments, reaching leaders and bases that rarely get to events, but ${SCOPE}.
Without leader: every leader + base by games. With leader: its bases, then one base against each opponent leader + base, and its going-first split. Common bases are grouped by aspect and HP as in get_meta; rows under min_games are hidden and counted. ${READING}`,
      inputSchema: toolInput({
        leader: z.string().optional().describe(`${LEADER_SHORT}. Leave out for the whole field.`),
        base: z.string().optional().describe(`With leader: ${ARCHETYPE_BASE_SHORT}`),
        weeks: weeksField,
        min_games: z.number().int().min(1).optional().describe("Default 50 for the field, 15 for matchups."),
        limit: z.number().int().min(1).max(50).optional().describe("Default 20."),
        offset: z.number().int().min(0).optional(),
      }),
    },
    async (args) => {
      try {
        return text(await karabastStats(args, up, opts));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "get_karabast_cards",
    {
      description: `Per card, the Karabast games of get_karabast_stats (${SOURCE}; ${SCOPE}; tournament play rates: get_card_usage). Field-wide, not per leader: games whose recorded deck held the card, their win rate, and plays and resources per such game (a card played twice in a game counts twice). Give cards to look them up, or none for the top of the field (leaders, bases and tokens left out). A card's win rate is that of the decks holding it: it does not show the card causes the wins. Judge it against the average the output gives (about 55%, as only one side is recorded); (a-b%) is its 95% range.`,
      inputSchema: toolInput({
        cards: z
          .array(z.string())
          .min(1)
          .max(MAX_CARDS)
          .optional()
          .describe(`Card ids ("HMW_117") or names ("Chewbacca, Resourceful Wookiee"), up to ${MAX_CARDS}.`),
        weeks: weeksField,
        sort: z.enum(CARD_SORTS).optional().describe('Listing order, default "games".'),
        min_games: z.number().int().min(1).optional().describe("Listing: default 100."),
        limit: z.number().int().min(1).max(50).optional().describe("Listing: default 20."),
        offset: z.number().int().min(0).optional(),
      }),
    },
    async (args) => {
      try {
        return text(await karabastCards(args, up, opts));
      } catch (e) {
        return fail(e);
      }
    },
  );
}
