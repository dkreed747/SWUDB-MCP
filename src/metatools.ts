// MCP tools for the competitive meta, backed by SWU Meta Stats (swumetastats.com).
// Network access goes through the Upstream; formatting is in pure, exported functions.
//
// Workers free plan budget (10 ms CPU, 50 subrequests per request): every tool registered in free
// mode uses only endpoints whose responses parse in about a millisecond or two (/api/archetypes,
// /api/tierlist, /api/archetypes/{leader}/{base}, /api/decklists, /api/cards). /api/matchups
// returns every pairing of actual bases (2 MB for an 18-day window, 6 MB for a four-month one) and
// parsing it alone takes 4-16 ms, so get_matchup_table, its only user, is registered only in paid
// mode (opts.plan "paid"); in free mode nothing mentions it.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { toolInput } from "./schema.ts";
import { type Card, cardId, fullName, parseId } from "./deck.ts";
import {
  type CardIdResult,
  metaName,
  type NameRef,
  nameKey,
  type ResolvedBase,
  type ResolvedLeader,
  resolveBase,
  resolveCardIds,
  resolveLeader,
  splitDisplayName,
  withId,
} from "./metacards.ts";
import { catalogNames, getCard, nearNames, resolveDeckCards } from "./swudb.ts";
import {
  ApiError,
  archetypePath,
  baseGroupLabel,
  isBaseGroupLabel,
  MetaInputError,
  type MetaWindow,
  metaGet,
  parseBaseGroup,
  parseFormat,
  resolveWindow,
  thinWindowNote,
  type Upstream,
} from "./swumetastats.ts";

export const META_SOURCE = "Data from SWU Meta Stats (swumetastats.com), sourced from Melee.gg tournament results.";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const fail = (e: unknown) => ({
  content: [{ type: "text" as const, text: `Error: ${e instanceof Error ? e.message : String(e)}` }],
  isError: true,
});

// ---- Shared parameters -----------------------------------------------------------------------

/** format, window, start_date, end_date: the same names and descriptions on every meta tool. */
export const windowFields = {
  format: z
    .string()
    .optional()
    .describe('"Premier" (default) or "Eternal", the only formats SWU Meta Stats covers.'),
  window: z
    .string()
    .optional()
    .describe(
      'Meta window (the period between set releases and balance updates): "current" (default), "previous", "previous 2" (two back), a set code ("HMW": its latest window), a window label or part of one ("Homeworlds"), or a date inside it (YYYY-MM-DD). Not with start_date/end_date.',
    ),
  start_date: z.string().optional().describe("Custom range instead of a window: first day, YYYY-MM-DD."),
  end_date: z.string().optional().describe("Custom range: last day, included, YYYY-MM-DD (optional; default today)."),
};

/** leader and base as every meta tool that looks up one archetype takes them. */
export const LEADER_DESC = 'Leader card id ("HMW_010") or name ("Tarfful | Fighting From the Shadowlands", or a unique start such as "Tarfful")';
const ARCHETYPE_BASE_DESC =
  'Base card id, base name, or group label ("Vigilance 30 HP"); a plain base counts as its whole group. Default: the leader\'s most played base.';

export interface WindowArgs {
  format?: string;
  window?: string;
  start_date?: string;
  end_date?: string;
}

export interface MetaToolOptions {
  /** Today, for tests. */
  now?: () => Date;
  /** Deployment mode (see Plan in server.ts). Default "free". */
  plan?: "free" | "paid";
}

export function metaWindow(args: WindowArgs, up: Upstream, opts: MetaToolOptions): Promise<MetaWindow> {
  const format = parseFormat(args.format);
  return resolveWindow(
    format,
    { window: args.window, startDate: args.start_date, endDate: args.end_date },
    up,
    opts.now?.() ?? new Date(),
  );
}

// ---- Shared formatting -----------------------------------------------------------------------

/** A 0-1 fraction as a percentage with one decimal: 0.4935 -> "49.4%". */
export function pct(fraction: number): string {
  return `${(Number.isFinite(fraction) ? fraction * 100 : 0).toFixed(1)}%`;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Upstream sends some counts as strings ("18"). */
export const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export const ASPECTS = ["Vigilance", "Command", "Aggression", "Cunning", "Heroism", "Villainy"] as const;

/** "command, Heroism" / "Command/Heroism" -> ["Command", "Heroism"]. Throws MetaInputError for anything else. */
export function parseAspects(input: string | undefined, field: string, max: number): string[] {
  if (!input?.trim()) return [];
  const out: string[] = [];
  for (const part of input.split(/[\s,/+&|]+/).filter(Boolean)) {
    const a = ASPECTS.find((x) => x.toLowerCase() === part.toLowerCase());
    if (!a) throw new MetaInputError(`${field}: "${part}" is not an aspect. Use ${ASPECTS.join(", ")}.`);
    if (!out.includes(a)) out.push(a);
  }
  if (out.length > max)
    throw new MetaInputError(`${field} takes at most ${max === 1 ? "one aspect" : `${max} aspects`}; got ${out.join(", ")}.`);
  return out.sort((a, b) => ASPECTS.indexOf(a as any) - ASPECTS.indexOf(b as any));
}

/** Ids for names, never throwing (resolveCardIds already swallows upstream trouble). */
export async function ids(refs: NameRef[], up: Upstream): Promise<Map<string, CardIdResult>> {
  if (!refs.length) return new Map();
  try {
    return await resolveCardIds(refs, up);
  } catch {
    return new Map();
  }
}

// ---- get_meta --------------------------------------------------------------------------------

/** One archetype from /api/archetypes, joined with its KyberScore tier-list row when there is one. */
export interface MetaRow {
  leaderName: string;
  leaderSet: string;
  /** Base group label ("Vigilance 30 HP") or a special base's own name. */
  baseName: string;
  baseSet: string;
  decks: number;
  top8: number;
  /** Tournament wins (first place). */
  firsts: number;
  wins: number;
  losses: number;
  draws: number;
  /** Matches. */
  matches: number;
  /** 0-1 over matches; draws count as not won. */
  winRate: number;
  tier?: string;
  score?: number;
  trend?: string;
}

export const META_SORTS = ["share", "win_rate", "top8_rate", "kyberscore"] as const;
export type MetaSort = (typeof META_SORTS)[number];

/** Join /api/archetypes rows with /api/tierlist?mode=kyberscore rows on leader + base. */
export function metaRows(archetypes: any[], tierlist: any[] | null): MetaRow[] {
  const tiers = new Map<string, any>();
  for (const t of tierlist ?? []) tiers.set(`${t.leaderName}::${t.baseName}`, t);
  return archetypes.map((a) => {
    const t = tiers.get(`${a.leaderName}::${a.baseName}`);
    const row: MetaRow = {
      leaderName: String(a.leaderName),
      leaderSet: String(a.leaderSet ?? ""),
      baseName: String(a.baseName),
      baseSet: String(a.baseSet ?? ""),
      decks: num(a.total),
      top8: num(a.top8),
      firsts: num(a.tournamentWins),
      wins: num(a.wins),
      losses: num(a.losses),
      draws: num(a.draws),
      matches: num(a.games),
      winRate: num(a.winRate),
    };
    if (t) {
      row.tier = String(t.tier);
      row.score = num(t.score);
      row.trend = t.trend ? String(t.trend) : undefined;
    }
    return row;
  });
}

const top8Rate = (r: MetaRow) => (r.decks ? r.top8 / r.decks : 0);

/** Sort rows for a ranking; ties go to the larger sample. */
export function rankRows(rows: MetaRow[], sort: MetaSort): MetaRow[] {
  const key: Record<MetaSort, (r: MetaRow) => number> = {
    share: (r) => r.decks,
    win_rate: (r) => r.winRate,
    top8_rate: top8Rate,
    kyberscore: (r) => r.score ?? Number.NEGATIVE_INFINITY,
  };
  const k = key[sort];
  return [...rows].sort((a, b) => k(b) - k(a) || b.decks - a.decks || b.matches - a.matches);
}

/** Default minimum deck count: rankings by a rate need a sample, ranking by share does not. */
export function defaultMinDecks(sort: MetaSort): number {
  return sort === "share" ? 1 : 5;
}

export function formatMetaRow(
  r: MetaRow,
  i: number,
  windowDecks: number,
  idMap: Map<string, CardIdResult>,
  placement = false,
): string {
  const base = isBaseGroupLabel(r.baseName) ? r.baseName : withId(r.baseName, idMap);
  const parts = [
    `${i}. ${withId(r.leaderName, idMap)} / ${base}`,
    `${plural(r.decks, "deck")} (${windowDecks ? pct(r.decks / windowDecks) : "?"})`,
    `WR ${pct(r.winRate)} over ${plural(r.matches, "match", "matches")} (${r.wins}-${r.losses}-${r.draws})`,
    // With a placement filter every counted deck placed, so a top-8 rate would read 100%.
    placement ? `top 8: ${r.top8}, ${plural(r.firsts, "win")}` : `top 8: ${r.top8} (${pct(top8Rate(r))}), ${plural(r.firsts, "win")}`,
  ];
  if (r.tier) parts.push(`tier ${r.tier}${r.trend ? ` ${r.trend}` : ""}`);
  return parts.join(" | ");
}

export interface MetaView {
  window: MetaWindow;
  rows: MetaRow[];
  /** Decks in the whole window (all placements), for shares; 0 if unknown. */
  windowDecks: number;
  sort: MetaSort;
  minDecks: number;
  offset: number;
  limit: number;
  filters: string[];
  /** A placement filter is on: deck counts cover only placing decks. */
  placement?: boolean;
  /** Why tiers are missing, if they are. */
  tierNote?: string;
  idMap: Map<string, CardIdResult>;
  /** get_matchup_table is registered (paid mode): point to it. */
  table?: boolean;
}

/** The ranked, filtered page (pure; also tells the caller which names need ids). */
export function metaPage(rows: MetaRow[], sort: MetaSort, minDecks: number, offset: number, limit: number) {
  const ranked = rankRows(rows, sort);
  const kept = ranked.filter((r) => r.decks >= minDecks);
  return { kept, hidden: ranked.length - kept.length, page: kept.slice(offset, offset + limit) };
}

export function formatMeta(v: MetaView): string {
  const { kept, hidden, page } = metaPage(v.rows, v.sort, v.minDecks, v.offset, v.limit);
  const sortText: Record<MetaSort, string> = {
    share: "decks played (meta share)",
    win_rate: "match win rate",
    top8_rate: "top-8 rate",
    kyberscore: "KyberScore (SWU Meta Stats' tier list score)",
  };
  // A custom range is not a meta window; the tier list is computed for whatever was asked.
  const span = v.window.label === "custom dates" ? "date range" : "window";
  const out = [`Meta: ${v.window.description}`];
  out.push(
    `${v.windowDecks ? `${plural(v.windowDecks, "deck")} in the ${span}. ` : ""}${v.filters.length ? `Filters: ${v.filters.join("; ")}. ` : ""}Ranked by ${sortText[v.sort]}.`,
  );
  if (!kept.length) {
    out.push(
      v.rows.length
        ? `No archetype has ${v.minDecks} or more decks (${plural(v.rows.length, "archetype")} below that); lower min_decks.`
        : "No archetypes match.",
    );
  } else if (!page.length) {
    out.push(`${plural(kept.length, "archetype")}; offset ${v.offset} is past the end.`);
  } else {
    const hid = hidden ? `; ${plural(hidden, "archetype")} with fewer than ${v.minDecks} decks hidden (min_decks)` : "";
    out.push(`Showing ${v.offset + 1}-${v.offset + page.length} of ${kept.length} archetypes (leader / base)${hid}:`);
    page.forEach((r, i) => {
      out.push(formatMetaRow(r, v.offset + i + 1, v.windowDecks, v.idMap, v.placement));
    });
  }
  const note = v.windowDecks ? thinWindowNote(v.window, v.windowDecks) : null;
  if (note) out.push(note);
  out.push(
    `Key: deck % = share of all decks in the ${span}; WR = matches won / matches played (W-L-D, draws count as not won, mirror matches left out); top 8 = decks that made a top 8 (% of the archetype's decks), wins = tournaments won; tier = SWU Meta Stats' KyberScore tier computed over the same ${span === "window" ? "window" : "dates"}, before any filter here (lower is better), and its trend. Plain bases are grouped by aspect and HP ("Vigilance 30 HP"); special bases are named.`,
  );
  if (v.tierNote) out.push(v.tierNote);
  if (page.length)
    out.push(
      'Next: get_archetype with the leader id and the base exactly as shown (e.g. leader "' +
        (v.idMap.get(page[0].leaderName)?.id ?? page[0].leaderName) +
        `", base "${page[0].baseName}") for its card choices, matchups and best finishes; ${v.table ? "get_matchup_table for how the top archetypes do against each other; " : ""}search_decklists for complete lists.`,
    );
  return out.join("\n");
}

// ---- One archetype (shared by get_archetype and get_matchups) --------------------------------

/** Decks in the window from any /api/archetypes row (its metaShare is a share of the whole window). */
function decksInWindow(archetypes: any[]): number {
  const a = archetypes.find((x) => num(x.metaShare) > 0 && num(x.total) > 0);
  return a ? Math.round((num(a.total) * 100) / num(a.metaShare)) : 0;
}

/** A leader's archetypes in the window, most played first. One small request (filtered by the leader's aspects). */
async function leaderBases(leader: ResolvedLeader, w: MetaWindow, up: Upstream): Promise<{ rows: MetaRow[]; windowDecks: number }> {
  // leaderAspect matches leaders with all the given aspects (checked live), which keeps this to ~20 KB.
  const aspects = leader.aspects
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .join(",");
  const json = await metaGet("/api/archetypes", { format: w.format, ...w.params, leaderAspect: aspects }, up);
  const all: any[] = Array.isArray(json?.archetypes) ? json.archetypes : [];
  const rows = rankRows(
    metaRows(
      all.filter((a) => a.leaderName === leader.name),
      null,
    ),
    "share",
  );
  return { rows, windowDecks: decksInWindow(all) };
}

/** "Vigilance 30 HP 18 decks (1.5%); Colossus (JTL_021) 1 deck (0.1%)". */
export function formatBases(rows: MetaRow[], windowDecks: number, idMap: Map<string, CardIdResult>): string {
  return rows
    .map(
      (r) =>
        `${isBaseGroupLabel(r.baseName) ? r.baseName : withId(r.baseName, idMap)} ${plural(r.decks, "deck")}${windowDecks ? ` (${pct(r.decks / windowDecks)})` : ""}`,
    )
    .join("; ");
}

export interface ArchetypeArgs extends WindowArgs {
  leader: string;
  base?: string;
}

export interface LoadedArchetype {
  w: MetaWindow;
  leader: ResolvedLeader;
  /** The base as the caller gave it, resolved; null when none was given. */
  base: ResolvedBase | null;
  /** Group label or special base name: how Meta Stats files the archetype. */
  baseName: string;
  /** The leader's bases, when they were fetched (no base given, or nothing found). */
  bases: MetaRow[] | null;
  windowDecks: number;
  /** Archetype detail; null when the archetype has no decks in the window. */
  detail: any | null;
}

/** Wall-clock limit for archetype detail and decklists: popular archetypes over long windows took 15 s live. */
const SLOW_MS = 30_000;

export async function loadArchetype(args: ArchetypeArgs, up: Upstream, opts: MetaToolOptions): Promise<LoadedArchetype> {
  const [w, leader, base] = await Promise.all([
    metaWindow(args, up, opts),
    resolveLeader(args.leader, up),
    args.base?.trim() ? resolveBase(args.base, up) : Promise.resolve(null),
  ]);
  let bases: MetaRow[] | null = null;
  let windowDecks = 0;
  let baseName: string;
  if (base) baseName = base.group;
  else {
    ({ rows: bases, windowDecks } = await leaderBases(leader, w, up));
    if (!bases.length) return { w, leader, base, baseName: "", bases, windowDecks, detail: null };
    baseName = bases[0].baseName;
  }
  const detail = await metaGet(archetypePath(leader.name, baseName), { format: w.format, ...w.params }, up, {
    timeoutMs: SLOW_MS,
  });
  if (detail?.notFound || !num(detail?.totalDecks)) {
    if (!bases) ({ rows: bases, windowDecks } = await leaderBases(leader, w, up));
    return { w, leader, base, baseName, bases, windowDecks, detail: null };
  }
  return { w, leader, base, baseName, bases, windowDecks: num(detail.totalMetaDecks) || windowDecks, detail };
}

/** Text for an archetype with no decks, listing the leader's bases that do have some. */
function noDecks(a: LoadedArchetype, idMap: Map<string, CardIdResult>): string {
  const who = `${a.leader.name}${a.leader.id ? ` (${a.leader.id})` : ""}`;
  const out = [`Window: ${a.w.description}`];
  if (a.base) out.push(`No ${who} decks with ${a.base.description} were recorded in this window.`);
  else out.push(`No ${who} decks were recorded in this window.`);
  if (a.bases?.length)
    out.push(`This leader's bases in the window: ${formatBases(a.bases, a.windowDecks, idMap)}. Pass one of them as base.`);
  else if (a.w.previous && a.w.current)
    out.push(`The current window started ${a.w.startDate}; try window "previous" ("${a.w.previous.label}").`);
  else out.push("Try another window, or get_meta to see which leaders are played.");
  return out.join("\n");
}

/** Card names a detail section will show, with set and type hints from the detail's maps. */
export function cardRefs(names: string[], detail: any): NameRef[] {
  return names.map((name) => ({
    name,
    set: detail?.setMap?.[name] ?? null,
    type: detail?.typeMap?.[name] ?? null,
  }));
}

/**
 * Thin-window note, and a warning when the archetype itself has few decks. Placed before the numbers.
 * `what` names the decks counted ("top-8 deck" when only those are compared).
 */
export function sampleNotes(a: LoadedArchetype, decks: number, what = "deck"): string[] {
  const out: string[] = [];
  const thin = a.windowDecks ? thinWindowNote(a.w, a.windowDecks) : null;
  if (thin) out.push(thin);
  if (decks > 0 && decks < 10)
    out.push(
      `Note: only ${plural(decks, what)} of this archetype, so each deck moves its percentages by ${Math.round(100 / decks)} points; treat them as anecdotes.`,
    );
  return out;
}

// ---- get_archetype ---------------------------------------------------------------------------

export const BREAKDOWNS = ["all", "top8", "winners"] as const;
export type Breakdown = (typeof BREAKDOWNS)[number];

/** One card of a Core/Popular/Flex group, with counts of decks running 3, 2 and 1 copies. */
export interface CardUse {
  cardName: string;
  raw3: number;
  raw2: number;
  raw1: number;
}

/** "95% of decks | 3x 90%, 2x 5%": decks playing the card, then by copies. Percentages are of `decks`. */
export function cardUseText(c: CardUse, decks: number): string {
  const copies = [
    [3, num(c.raw3)],
    [2, num(c.raw2)],
    [1, num(c.raw1)],
  ]
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${k}x ${Math.round((n / decks) * 100)}%`)
    .join(", ");
  return `${Math.round((playedBy(c) / decks) * 100)}% of decks | ${copies}`;
}

/** "Name (ID) | 95% of decks | 3x 90%, 2x 5%". Percentages are of `decks`. */
export function formatCardUse(c: CardUse, decks: number, idMap: Map<string, CardIdResult>): string {
  return `  ${withId(c.cardName, idMap)} | ${cardUseText(c, decks)}`;
}

export const playedBy = (c: CardUse) => num(c.raw3) + num(c.raw2) + num(c.raw1);
export const byUse = (a: CardUse, b: CardUse) =>
  playedBy(b) - playedBy(a) || 3 * num(b.raw3) + 2 * num(b.raw2) - (3 * num(a.raw3) + 2 * num(a.raw2));

/** Groups of one section (main deck or sideboard) to show: all Core and Popular cards, the top `maxFlex` Flex cards. */
export function sectionCards(groups: any, maxFlex: number) {
  const list = (k: string): CardUse[] => (Array.isArray(groups?.[k]) ? [...groups[k]].sort(byUse) : []);
  const flex = list("Flex");
  return { core: list("Core"), popular: list("Popular"), flex: flex.slice(0, maxFlex), flexHidden: flex.length - Math.min(flex.length, maxFlex) };
}

function sectionLines(
  title: string,
  s: ReturnType<typeof sectionCards>,
  decks: number,
  idMap: Map<string, CardIdResult>,
): string[] {
  const out: string[] = [];
  const add = (label: string, cards: CardUse[]) => {
    if (!cards.length) return;
    out.push(`${title} ${label}:`);
    for (const c of cards) out.push(formatCardUse(c, decks, idMap));
  };
  add("core (in 90%+ of decks)", s.core);
  add("popular (over 50%, under 90%)", s.popular);
  add(`flex (50% or less)${s.flexHidden ? `, the ${s.flex.length} most played; ${s.flexHidden} rarer not shown (max_flex)` : ""}`, s.flex);
  if (!out.length) out.push(`${title}: none recorded.`);
  return out;
}

export const SECTION_KEYS: Record<Breakdown, { main: string; side: string; count: string; label: string }> = {
  all: { main: "mainboardGroups", side: "sideboardGroups", count: "all", label: "all" },
  top8: { main: "mainboardGroupsTop8", side: "sideboardGroupsTop8", count: "top8", label: "top-8" },
  winners: { main: "mainboardGroupsWinners", side: "sideboardGroupsWinners", count: "winners", label: "tournament-winning" },
};

export interface ArchetypeView {
  a: LoadedArchetype;
  breakdown: Breakdown;
  maxFlex: number;
  maxMatchups: number;
  maxLists: number;
  idMap: Map<string, CardIdResult>;
}

/** Matchup rows of a detail response, aggregated by opponent leader + base group, most played first. */
export interface MatchupRow {
  oppLeader: string;
  oppBase: string;
  matches: number;
  wins: number;
  losses: number;
  draws: number;
}

export function matchupRows(detail: any): MatchupRow[] {
  const m = new Map<string, MatchupRow>();
  for (const r of Array.isArray(detail?.archetypeStats?.matchups) ? detail.archetypeStats.matchups : []) {
    // Upstream already files opponents under base groups (oppBase "Vigilance 30 HP", with one
    // example base in oppBaseRaw); summing by key keeps that true even if it ever splits them.
    const key = `${r.oppLeader}::${r.oppBase}`;
    const row = m.get(key) ?? { oppLeader: String(r.oppLeader), oppBase: String(r.oppBase), matches: 0, wins: 0, losses: 0, draws: 0 };
    row.matches += num(r.games);
    row.wins += num(r.wins);
    row.losses += num(r.losses);
    row.draws += num(r.draws);
    m.set(key, row);
  }
  return [...m.values()].sort((a, b) => b.matches - a.matches || b.wins - a.wins);
}

const opponent = (r: MatchupRow, idMap: Map<string, CardIdResult>) =>
  `${withId(r.oppLeader, idMap)} / ${isBaseGroupLabel(r.oppBase) ? r.oppBase : withId(r.oppBase, idMap)}`;

/** Best finishes first; ties keep upstream order. */
function bestLists(detail: any): any[] {
  const lists: any[] = Array.isArray(detail?.decklistsForCombo) ? detail.decklistsForCombo : [];
  return [...lists].sort((a, b) => (num(a.standing) || 9999) - (num(b.standing) || 9999));
}

/** Names get_archetype will print, so their ids can be looked up in one batch. */
export function archetypeRefs(v: Omit<ArchetypeView, "idMap">): NameRef[] {
  const d = v.a.detail;
  const k = SECTION_KEYS[v.breakdown];
  const main = sectionCards(d?.[k.main], v.maxFlex);
  const side = sectionCards(d?.[k.side], v.maxFlex);
  const cards = [main, side].flatMap((s) => [...s.core, ...s.popular, ...s.flex].map((c) => c.cardName));
  const refs = cardRefs([...new Set(cards)], d);
  for (const r of matchupRows(d).slice(0, v.maxMatchups)) {
    refs.push({ name: r.oppLeader, type: "Leader" });
    if (!isBaseGroupLabel(r.oppBase)) refs.push({ name: r.oppBase, type: "Base" });
  }
  for (const l of bestLists(d)) if (l?.baseCard?.name) refs.push({ name: String(l.baseCard.name), type: "Base" });
  for (const b of v.a.bases ?? []) if (!isBaseGroupLabel(b.baseName)) refs.push({ name: b.baseName, set: b.baseSet || null, type: "Base" });
  return refs;
}

export function formatArchetype(v: ArchetypeView): string {
  const { a, idMap } = v;
  const d = a.detail;
  const leaderText = `${a.leader.name}${a.leader.id ? ` (${a.leader.id})` : ""}`;
  const baseText = isBaseGroupLabel(a.baseName) ? a.baseName : withId(a.baseName, idMap);
  const out = [`${leaderText} / ${baseText}`, `Window: ${a.w.description}`];
  if (a.base && a.base.kind === "base" && a.base.group !== a.base.name)
    out.push(`Base: ${a.base.description}; these numbers cover the whole group.`);
  if (!a.base && a.bases)
    out.push(
      `No base given, so this is the leader's most played base. Its bases in this window: ${formatBases(a.bases, a.windowDecks, idMap)}. Pass base to see another.`,
    );
  const st = d.archetypeStats ?? {};
  const decks = num(d.totalDecks);
  const counts = d.deckCounts ?? {};
  out.push(
    `Record: ${plural(decks, "deck")}${a.windowDecks ? ` (${pct(decks / a.windowDecks)} of ${a.windowDecks} in the window)` : ""} | top 8: ${num(counts.top8)} (${pct(decks ? num(counts.top8) / decks : 0)}), ${plural(num(counts.winners), "tournament win")} | WR ${pct(num(st.overallWinRate))} over ${plural(num(st.totalGames), "match", "matches")} (${num(st.totalWins)}-${num(st.totalLosses)}-${num(st.totalDraws)}, mirrors not included)`,
  );

  out.push(...sampleNotes(a, decks));

  // Bases actually played, for a grouped archetype: check_deck needs a real base card.
  const lists = bestLists(d);
  if (isBaseGroupLabel(a.baseName) && lists.length) {
    const used = new Map<string, number>();
    for (const l of lists) if (l?.baseCard?.name) used.set(l.baseCard.name, (used.get(l.baseCard.name) ?? 0) + 1);
    out.push(
      `Base cards played: ${[...used]
        .sort((x, y) => y[1] - x[1])
        .map(([n, c]) => `${withId(n, idMap)} ${c}`)
        .join(", ")}`,
    );
  }

  const k = SECTION_KEYS[v.breakdown];
  const bdDecks = num(counts[k.count]);
  const others = BREAKDOWNS.filter((b) => b !== v.breakdown)
    .map((b) => `"${b}" ${plural(num(counts[SECTION_KEYS[b].count]), "deck")}`)
    .join(", ");
  out.push("");
  if (!bdDecks) {
    out.push(`Card choices: no ${k.label} decks for this archetype in the window (breakdown ${others}).`);
  } else {
    out.push(
      `Card choices of ${v.breakdown === "all" ? `all ${plural(bdDecks, "deck")}` : `the ${plural(bdDecks, `${k.label} deck`)}`} (breakdown "${v.breakdown}"; also ${others}). Each card: % of decks playing it, then % of decks running 3, 2 or 1 copies.`,
    );
    out.push(...sectionLines("Main deck", sectionCards(d[k.main], v.maxFlex), bdDecks, idMap));
    out.push(...sectionLines("Sideboard", sectionCards(d[k.side], v.maxFlex), bdDecks, idMap));
  }

  const rows = matchupRows(d);
  if (rows.length && v.maxMatchups > 0) {
    out.push("");
    out.push(
      `Most played matchups (${Math.min(rows.length, v.maxMatchups)} of ${plural(rows.length, "opponent")}; get_matchups lists them all with sample-size filtering):`,
    );
    const self = `${a.leader.name}::${a.baseName}`;
    for (const r of rows.slice(0, v.maxMatchups))
      out.push(
        isMirror(r, self)
          ? `  vs ${opponent(r, idMap)} (mirror) | ${plural(r.matches, "match", "matches")} | ${mirrorNote(r)}`
          : `  vs ${opponent(r, idMap)} | ${plural(r.matches, "match", "matches")} ${r.wins}-${r.losses}-${r.draws} | WR ${pct(r.matches ? r.wins / r.matches : 0)}`,
      );
  }

  if (lists.length && v.maxLists > 0) {
    out.push("");
    out.push(`Best finishes (${Math.min(lists.length, v.maxLists)} of ${plural(lists.length, "list")}):`);
    for (const l of lists.slice(0, v.maxLists)) {
      const base = l?.baseCard?.name ? ` | base ${withId(String(l.baseCard.name), idMap)}` : "";
      out.push(`  #${l.standing ?? "?"} ${String(l?.tournament?.name ?? "unknown tournament").trim()}${base} | tournament_id ${l.tournamentId}`);
    }
    const lid = a.leader.id ?? a.leader.name;
    const top = lists[0];
    // The finishes carry tournament and standing but no player, and a tournament can hold several
    // lists of one leader (9 in one live check), so the hint goes through the standing.
    out.push(
      `Next: search_decklists {"leader": "${lid}", "tournament_id": ${top.tournamentId}} lists this leader's lists from that tournament (often several), each with its standing and player; the best finish above placed #${top.standing ?? "?"}. Then add "player" (from that line) and "full": true for that list ready for check_deck. search_decklists {"leader": "${lid}", "base": "${a.baseName}", "placement": "top8"} lists the top-8 lists with dates and players.`,
    );
  }
  return out.join("\n");
}

// ---- get_matchups ----------------------------------------------------------------------------

/** 95% Wilson score interval for k successes in n trials, as 0-1 fractions. */
export function wilson(k: number, n: number): [number, number] {
  if (n <= 0) return [0, 1];
  const z = 1.96;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}

export const MATCHUP_SORTS = ["matches", "best", "worst"] as const;
export type MatchupSort = (typeof MATCHUP_SORTS)[number];

/**
 * The mirror's line after its match count. Archetype detail lists each mirror match once, from
 * one player's side (checked live: Mace Windu / Vigilance 30 HP, Icons 2027, 38 distinct match
 * ids recorded 14-15-9), so its W-L-D depends on who was which player and its win rate means
 * nothing: from the archetype's side every decided mirror is one win and one loss. Upstream's
 * overall record leaves mirrors out (that archetype's other rows add up to 166-158-33 of its
 * 168-158-33; Lando Calrissian / Vigilance 30 HP in HMW (Post Suspension) the same way).
 */
export function mirrorNote(r: MatchupRow): string {
  return `no win rate: both players are this archetype (SWU Meta Stats' ${r.wins}-${r.losses}-${r.draws} counts each match from one player's side, so it is not a result)`;
}

export function formatMatchupRow(r: MatchupRow, idMap: Map<string, CardIdResult>, self: string): string {
  const head = `vs ${opponent(r, idMap)}`;
  if (isMirror(r, self)) return `${head} (mirror) | ${plural(r.matches, "match", "matches")} | ${mirrorNote(r)}`;
  const [lo, hi] = wilson(r.wins, r.matches);
  return `${head} | ${plural(r.matches, "match", "matches")} | ${r.wins}-${r.losses}-${r.draws} | WR ${pct(r.matches ? r.wins / r.matches : 0)} (95% range ${Math.round(lo * 100)}-${Math.round(hi * 100)}%)`;
}

/** True for the row of the archetype against itself; `self` is "leader::base" as the rows key it. */
const isMirror = (r: MatchupRow, self: string | undefined) => `${r.oppLeader}::${r.oppBase}` === self;

/**
 * Rows to show after the threshold, opponent filter and sort; plus what was hidden. Pure.
 * `self` marks the mirror row, which has no win rate: sorts by win rate put it last.
 */
export function matchupPage(
  rows: MatchupRow[],
  minMatches: number,
  sort: MatchupSort,
  limit: number,
  opponentLeader?: string,
  self?: string,
) {
  const scoped = opponentLeader ? rows.filter((r) => r.oppLeader === opponentLeader) : rows;
  const kept = scoped.filter((r) => r.matches >= minMatches);
  const hidden = scoped.filter((r) => r.matches < minMatches);
  const wr = (r: MatchupRow) => (r.matches ? r.wins / r.matches : 0);
  const sorted = [...kept].sort((a, b) => {
    if (sort !== "matches" && isMirror(a, self) !== isMirror(b, self)) return isMirror(a, self) ? 1 : -1;
    if (sort === "best") return wr(b) - wr(a) || b.matches - a.matches;
    if (sort === "worst") return wr(a) - wr(b) || b.matches - a.matches;
    return b.matches - a.matches || wr(b) - wr(a);
  });
  return {
    scoped,
    page: sorted.slice(0, limit),
    kept: kept.length,
    hiddenRows: hidden.length,
    hiddenMatches: hidden.reduce((s, r) => s + r.matches, 0),
  };
}

export interface MatchupsView {
  a: LoadedArchetype;
  minMatches: number;
  sort: MatchupSort;
  limit: number;
  opponent: ResolvedLeader | null;
  idMap: Map<string, CardIdResult>;
}

export function formatMatchups(v: MatchupsView): string {
  const { a, idMap } = v;
  const d = a.detail;
  const st = d.archetypeStats ?? {};
  const leaderText = `${a.leader.name}${a.leader.id ? ` (${a.leader.id})` : ""}`;
  const baseText = isBaseGroupLabel(a.baseName) ? a.baseName : withId(a.baseName, idMap);
  const out = [`Matchups of ${leaderText} / ${baseText}`, `Window: ${a.w.description}`];
  if (a.base && a.base.kind === "base" && a.base.group !== a.base.name)
    out.push(`Base: ${a.base.description}; these numbers cover the whole group.`);
  if (!a.base && a.bases)
    out.push(
      `No base given, so this is the leader's most played base. Its bases in this window: ${formatBases(a.bases, a.windowDecks, idMap)}. Pass base to see another.`,
    );
  out.push(
    `Overall: ${plural(num(d.totalDecks), "deck")}, ${plural(num(st.totalGames), "match", "matches")} ${num(st.totalWins)}-${num(st.totalLosses)}-${num(st.totalDraws)}, WR ${pct(num(st.overallWinRate))} (mirror matches not included).`,
  );
  out.push(...sampleNotes(a, num(d.totalDecks)));
  const rows = matchupRows(d);
  const self = `${a.leader.name}::${a.baseName}`;
  const p = matchupPage(rows, v.minMatches, v.sort, v.limit, v.opponent?.name, self);
  const sortText: Record<MatchupSort, string> = {
    matches: "most played first",
    best: "best win rate first",
    worst: "worst win rate first",
  };
  const scope = v.opponent ? ` against ${v.opponent.name}${v.opponent.id ? ` (${v.opponent.id})` : ""}` : "";
  if (!p.scoped.length) out.push(`No recorded matches${scope} in this window.`);
  else {
    out.push(
      `${plural(p.scoped.length, "opponent archetype")}${scope}; ${p.kept} with at least ${plural(v.minMatches, "match", "matches")} (min_matches), ${sortText[v.sort]}${p.page.length < p.kept ? `, showing ${p.page.length}` : ""}.${p.hiddenRows ? ` Hidden as too small to judge: ${plural(p.hiddenRows, "opponent")} with ${plural(p.hiddenMatches, "match", "matches")} between them.` : ""}`,
    );
    for (const r of p.page) out.push(formatMatchupRow(r, idMap, self));
  }
  out.push(
    "Key: one row per opponent leader + base, with plain bases grouped by aspect and HP as in get_meta (SWU Meta Stats records the actual base; these are its group totals). Matches are best-of-three rounds, W-L-D from this archetype's side; WR = matches won / matches played. 95% range: where the true win rate plausibly lies given the sample (Wilson interval); a wide range means too few matches to call the matchup. A mirror shows only its match count.",
  );
  return out.join("\n");
}

/** Names get_matchups will print. */
function matchupRefs(v: Omit<MatchupsView, "idMap">): NameRef[] {
  const refs: NameRef[] = [];
  for (const r of matchupPage(matchupRows(v.a.detail), v.minMatches, v.sort, v.limit, v.opponent?.name).page) {
    refs.push({ name: r.oppLeader, type: "Leader" });
    if (!isBaseGroupLabel(r.oppBase)) refs.push({ name: r.oppBase, type: "Base" });
  }
  for (const b of v.a.bases ?? []) if (!isBaseGroupLabel(b.baseName)) refs.push({ name: b.baseName, set: b.baseSet || null, type: "Base" });
  if (!isBaseGroupLabel(v.a.baseName)) refs.push({ name: v.a.baseName, type: "Base" });
  return refs;
}

// ---- get_matchup_table (paid plan only) ------------------------------------------------------
//
// /api/matchups, checked against saved responses: { matchups: [...], leaderSets: {...} }, one row
// per ordered pairing of actual leader + base, from `leader`'s side: leader, base, baseGroup (a code
// such as "Generic30HP", or the base's own name for a special base), aspect (the base's), the same
// for opponent*, and wins, losses, draws, games (matches; games = W + L + D). winRate is W / (W + L)
// and is not used: win rates here are wins / matches as everywhere else. Every pairing appears
// from both sides with mirrored records; an exact mirror appears twice under the same key, once
// from each side (2-0 and 0-2), so it counts each match twice. minPlayers is ignored and most rows
// hold one match. 2 MB for an 18-day window, 6.4 MB for a four-month one: too big for the free
// plan's 10 ms of CPU, which is why the tool is registered only on the paid plan.

/** Default and maximum archetypes in the table: 8 is 56 head-to-head lines (~7 KB of text), 12 is 132. */
const TABLE_TOP = 8;
const TABLE_MAX = 12;

/** One cell: matches between two archetypes, from the first one's side. */
export interface TableCell {
  matches: number;
  wins: number;
  losses: number;
  draws: number;
}

const archKey = (leader: string, base: string) => `${leader}::${base}`;

/** Archetype of one side of a matchups row: leader + base group label, or the special base's own name. */
function rowArchetype(leader: unknown, baseGroup: unknown, aspect: unknown, base: unknown): string {
  const code = String(baseGroup ?? "");
  return archKey(String(leader), baseGroupLabel(code, aspect == null ? null : String(aspect)) ?? (code || String(base)));
}

/**
 * Cells between the archetypes in `keys` (archKey of leader and base group), keyed "a=>b".
 * Actual bases are summed into their groups. On the diagonal (a mirror, including two bases of
 * one group) both sides of every match are in the rows, so the sums are halved: the match count
 * is right, and the record is 50% by construction, so formatTable shows only the count.
 */
export function tableCells(rows: any[], keys: Set<string>): Map<string, TableCell> {
  const cells = new Map<string, TableCell>();
  for (const r of rows) {
    const a = rowArchetype(r?.leader, r?.baseGroup, r?.aspect, r?.base);
    if (!keys.has(a)) continue;
    const b = rowArchetype(r?.opponentLeader, r?.opponentBaseGroup, r?.opponentAspect, r?.opponentBase);
    if (!keys.has(b)) continue;
    const k = `${a}=>${b}`;
    const c = cells.get(k) ?? { matches: 0, wins: 0, losses: 0, draws: 0 };
    c.matches += num(r.games);
    c.wins += num(r.wins);
    c.losses += num(r.losses);
    c.draws += num(r.draws);
    cells.set(k, c);
  }
  for (const [k, c] of cells) {
    const [a, b] = k.split("=>");
    if (a !== b) continue;
    cells.set(k, { matches: c.matches / 2, wins: c.wins / 2, losses: c.losses / 2, draws: c.draws / 2 });
  }
  return cells;
}

const NO_CELL: TableCell = { matches: 0, wins: 0, losses: 0, draws: 0 };

export interface TableView {
  w: MetaWindow;
  windowDecks: number;
  /** The archetypes, in table order (#1 first). */
  arch: MetaRow[];
  cells: Map<string, TableCell>;
  minMatches: number;
  /** True when the caller named the archetypes. */
  named: boolean;
  /** Lines about named archetypes that were left out. */
  notes: string[];
  idMap: Map<string, CardIdResult>;
}

const rate = (c: TableCell) => (c.matches ? c.wins / c.matches : 0);

/** "WR 53.3% (95% range 35-71%)". */
function wrRange(c: TableCell): string {
  const [lo, hi] = wilson(c.wins, c.matches);
  return `WR ${pct(rate(c))} (95% range ${Math.round(lo * 100)}-${Math.round(hi * 100)}%)`;
}

/** Short names for head-to-head lines: the leader without subtitle, unless two archetypes need it. */
function shortNames(arch: MetaRow[]): string[] {
  const front = (n: string) => n.split(" | ")[0];
  return arch.map((r) => {
    const clash = arch.some((o) => o.leaderName !== r.leaderName && front(o.leaderName) === front(r.leaderName));
    return `${clash ? r.leaderName : front(r.leaderName)} / ${r.baseName}`;
  });
}

/** Each archetype's combined record against the others in the table (mirrors left out). */
export function tableTotals(arch: MetaRow[], cells: Map<string, TableCell>): TableCell[] {
  return arch.map((a) => {
    const t = { matches: 0, wins: 0, losses: 0, draws: 0 };
    for (const b of arch) {
      if (b === a) continue;
      const c = cells.get(`${archKey(a.leaderName, a.baseName)}=>${archKey(b.leaderName, b.baseName)}`) ?? NO_CELL;
      t.matches += c.matches;
      t.wins += c.wins;
      t.losses += c.losses;
      t.draws += c.draws;
    }
    return t;
  });
}

export function formatTable(v: TableView): string {
  const { arch, idMap } = v;
  const n = arch.length;
  const out = [`Matchup table: ${v.w.description}`];
  const thin = v.windowDecks ? thinWindowNote(v.w, v.windowDecks) : null;
  if (thin) out.push(thin);
  out.push(
    `${v.windowDecks ? `${plural(v.windowDecks, "deck")} in the window. ` : ""}${v.named ? `The ${plural(n, "archetype")} asked for` : `The ${n} most played archetypes`} (leader / base), each against the other ${n - 1}.`,
  );
  out.push(...v.notes);
  const short = shortNames(arch);
  const totals = tableTotals(arch, v.cells);
  out.push(`Archetypes (#1 = most played), each with its record against every opponent and against the other ${n - 1} here:`);
  arch.forEach((r, i) => {
    const base = isBaseGroupLabel(r.baseName) ? r.baseName : withId(r.baseName, idMap);
    const t = totals[i];
    out.push(
      [
        `#${i + 1} ${withId(r.leaderName, idMap)} / ${base}`,
        `${plural(r.decks, "deck")}${v.windowDecks ? ` (${pct(r.decks / v.windowDecks)})` : ""}`,
        `overall WR ${pct(r.winRate)} over ${plural(r.matches, "match", "matches")}`,
        t.matches
          ? `vs the other ${n - 1}: ${plural(t.matches, "match", "matches")} ${t.wins}-${t.losses}-${t.draws}, ${wrRange(t)}`
          : `vs the other ${n - 1}: no matches`,
      ].join(" | "),
    );
  });
  const ranked = arch
    .map((_, i) => i)
    .filter((i) => totals[i].matches > 0)
    .sort((x, y) => rate(totals[y]) - rate(totals[x]) || totals[y].matches - totals[x].matches);
  if (ranked.length)
    out.push(
      `Against the other ${n - 1}, best first: ${ranked.map((i) => `#${i + 1} ${short[i]} ${pct(rate(totals[i]))} (${totals[i].matches})`).join("; ")}.`,
    );

  out.push("");
  out.push(
    `Head to head, each block from its archetype's side (matches, W-L-D, win rate); pairs with fewer than ${plural(v.minMatches, "match", "matches")} (min_matches) show only their count:`,
  );
  let small = 0;
  let smallMatches = 0;
  arch.forEach((a, i) => {
    out.push(`#${i + 1} ${short[i]}:`);
    const ka = archKey(a.leaderName, a.baseName);
    arch.forEach((b, j) => {
      if (j === i) return;
      const c = v.cells.get(`${ka}=>${archKey(b.leaderName, b.baseName)}`) ?? NO_CELL;
      const who = `  vs #${j + 1} ${short[j]}`;
      if (!c.matches) out.push(`${who} | no matches`);
      else if (c.matches < v.minMatches) out.push(`${who} | ${plural(c.matches, "match", "matches")}, too few to judge`);
      else out.push(`${who} | ${plural(c.matches, "match", "matches")} | ${c.wins}-${c.losses}-${c.draws} | ${wrRange(c)}`);
      if (j > i && c.matches < v.minMatches) {
        small++;
        smallMatches += c.matches;
      }
    });
    const m = v.cells.get(`${ka}=>${ka}`)?.matches ?? 0;
    out.push(`  mirror | ${m ? plural(m, "match", "matches") : "no matches"}`);
  });
  const pairs = (n * (n - 1)) / 2;
  out.push(
    small
      ? `Too few to judge: ${small} of ${plural(pairs, "pairing")} ${small === 1 ? "has" : "have"} fewer than ${plural(v.minMatches, "match", "matches")} (${plural(smallMatches, "match", "matches")} between them); min_matches sets the threshold.`
      : `${pairs === 1 ? "The pairing has" : `Every one of the ${pairs} pairings has`} at least ${plural(v.minMatches, "match", "matches")}.`,
  );
  out.push(
    "Key: matches are best-of-three rounds; W-L-D and WR (matches won / matches played, draws count as not won) are from the side of the archetype the line or block is about. 95% range: where the true win rate plausibly lies given the sample (Wilson interval). \"vs the other N\" adds up all of an archetype's matches against the others here, small pairings included. A mirror shows only its match count: it has no win rate for the archetype (each decided match is a win and a loss for it), and SWU Meta Stats leaves mirrors out of the overall WR. SWU Meta Stats records the actual base; plain bases are summed into their aspect and HP group as in get_meta.",
  );
  const lead = arch[0];
  out.push(
    `Next: get_matchups {"leader": "${idMap.get(lead.leaderName)?.id ?? lead.leaderName}", "base": "${lead.baseName}"} for one archetype against every opponent, not only these; get_archetype for an archetype's card choices; get_meta for the whole field.`,
  );
  return out.join("\n");
}

interface TableArgs extends WindowArgs {
  top?: number;
  archetypes?: { leader: string; base?: string }[];
  min_matches?: number;
}

/** A leader (and optional base) the caller named, resolved; `base` null means its most played base. */
interface NamedArchetype {
  input: string;
  leader: ResolvedLeader;
  base: ResolvedBase | null;
}

async function matchupTable(args: TableArgs, up: Upstream, opts: MetaToolOptions): Promise<string> {
  const wanted = args.archetypes ?? [];
  const [w, named] = await Promise.all([
    metaWindow(args, up, opts),
    Promise.all(
      wanted.map(async (x): Promise<NamedArchetype> => {
        const [leader, base] = await Promise.all([
          resolveLeader(x.leader, up),
          x.base?.trim() ? resolveBase(x.base, up) : Promise.resolve(null),
        ]);
        return { input: x.base?.trim() ? `${x.leader} / ${x.base}` : x.leader, leader, base };
      }),
    ),
  ]);
  const [archJson, muJson] = await Promise.all([
    metaGet("/api/archetypes", { format: w.format, ...w.params }, up),
    metaGet("/api/matchups", { format: w.format, ...w.params }, up, { timeoutMs: SLOW_MS }),
  ]);
  if (!Array.isArray(archJson?.archetypes))
    throw new Error("SWU Meta Stats returned its archetype list in an unexpected shape. Try again later.");
  if (!Array.isArray(muJson?.matchups))
    throw new Error("SWU Meta Stats returned its matchups in an unexpected shape. Try again later.");
  const all = rankRows(metaRows(archJson.archetypes, null), "share");
  if (!all.length) return emptyWindow(w, "Matchup table");
  const windowDecks = decksInWindow(archJson.archetypes);

  let arch: MetaRow[];
  const notes: string[] = [];
  if (named.length) {
    arch = [];
    for (const x of named) {
      const row = all.find((r) => r.leaderName === x.leader.name && (!x.base || r.baseName === x.base.group));
      const who = `${x.leader.name}${x.leader.id ? ` (${x.leader.id})` : ""}${x.base ? ` / ${x.base.group}` : ""}`;
      if (!row) notes.push(`Left out "${x.input}": no ${who} decks in this window.`);
      else if (arch.includes(row)) notes.push(`"${x.input}" is ${row.leaderName} / ${row.baseName}, already in the table.`);
      else arch.push(row);
    }
    // Most played first, like the default table.
    arch = rankRows(arch, "share");
    if (arch.length < 2) {
      return [
        `Matchup table: ${w.description}`,
        ...notes,
        "A table needs at least two archetypes with decks in this window. get_meta lists what is played.",
      ].join("\n");
    }
  } else arch = all.slice(0, args.top ?? TABLE_TOP);
  if (arch.length < 2)
    return [`Matchup table: ${w.description}`, "Only one archetype has decks in this window; there is nothing to compare."].join("\n");

  const keys = new Set(arch.map((r) => archKey(r.leaderName, r.baseName)));
  const cells = tableCells(muJson.matchups, keys);
  const refs: NameRef[] = arch.flatMap((r) => [
    { name: r.leaderName, set: r.leaderSet || null, type: "Leader" },
    ...(isBaseGroupLabel(r.baseName) ? [] : [{ name: r.baseName, set: r.baseSet || null, type: "Base" }]),
  ]);
  return formatTable({
    w,
    windowDecks,
    arch,
    cells,
    minMatches: args.min_matches ?? 5,
    named: named.length > 0,
    notes,
    idMap: await ids(refs, up),
  });
}

// ---- search_decklists ------------------------------------------------------------------------

/** One deck entry in check_deck's argument shape: an id when it resolved, else the Meta Stats name. */
export type DeckEntry = { id: string; count: number } | { name: string; count: number };

/** check_deck's direct arguments for one list. */
export interface CheckDeckArgs {
  leader: string;
  base: string;
  deck: DeckEntry[];
  sideboard?: DeckEntry[];
  format?: "eternal";
}

/** A tournament list as check_deck arguments, using ids wherever they resolved. Pure. */
export function checkDeckArgs(list: any, idMap: Map<string, CardIdResult>, format: string): CheckDeckArgs {
  const cards: any[] = Array.isArray(list?.cards) ? list.cards : [];
  const ref = (name: string) => idMap.get(name)?.id ?? name;
  const section = (s: string): DeckEntry[] => {
    const counts = new Map<string, number>();
    for (const c of cards) if (c?.section === s && c.cardName) counts.set(c.cardName, (counts.get(c.cardName) ?? 0) + num(c.count));
    return [...counts].map(([name, count]) => {
      const id = idMap.get(name)?.id;
      return id ? { id, count } : { name, count };
    });
  };
  const leader = cards.find((c) => c?.section === "Leader")?.cardName ?? list?.leaderCard?.name ?? list?.leaderName;
  const base = cards.find((c) => c?.section === "Base")?.cardName ?? list?.baseCard?.name ?? list?.baseName;
  const out: CheckDeckArgs = { leader: ref(String(leader)), base: ref(String(base)), deck: section("MainDeck") };
  const side = section("Sideboard");
  if (side.length) out.sideboard = side;
  if (format === "Eternal") out.format = "eternal";
  return out;
}

const cardCount = (list: any, s: string) =>
  (Array.isArray(list?.cards) ? list.cards : []).filter((c: any) => c?.section === s).reduce((n: number, c: any) => n + num(c.count), 0);

/** Names a page of lists needs ids for: leader and base always, every card when full. */
export function decklistRefs(lists: any[], full: boolean): NameRef[] {
  const refs: NameRef[] = [];
  for (const l of lists) {
    if (l?.leaderCard?.name) refs.push({ name: String(l.leaderCard.name), set: l.leaderCard.set ?? null, type: "Leader" });
    if (l?.baseCard?.name) refs.push({ name: String(l.baseCard.name), set: l.baseCard.set ?? null, type: "Base" });
    if (full)
      for (const c of Array.isArray(l?.cards) ? l.cards : [])
        if (c?.cardName && c.section !== "Leader" && c.section !== "Base")
          refs.push({ name: String(c.cardName), type: c.card?.type ?? null });
  }
  return refs;
}

/** One summary line for a list. */
export function formatListLine(l: any, i: number, idMap: Map<string, CardIdResult>, listPos?: number): string {
  const date = String(l?.tournament?.startDate ?? "").slice(0, 10) || "date unknown";
  const group = l?.baseCard?.baseGroup ? baseGroupLabel(String(l.baseCard.baseGroup), l.baseCard.aspect) : null;
  const base = `${withId(String(l?.baseCard?.name ?? l?.baseName), idMap)}${group ? ` [${group}]` : ""}`;
  const side = cardCount(l, "Sideboard");
  return [
    `${i}. ${listPos ? `list ${listPos}, ` : ""}${date} #${l?.standing ?? "?"}`,
    `${l?.matchRecord ?? "?"} matches (games ${l?.gameRecord ?? "?"})`,
    String(l?.player?.name ?? "unknown player").trim(),
    `${withId(String(l?.leaderCard?.name ?? l?.leaderName), idMap)} / ${base}`,
    `${cardCount(l, "MainDeck")} main${side ? ` + ${side} sideboard` : ""}`,
    `${String(l?.tournament?.name ?? "unknown tournament").trim()} (tournament_id ${l?.tournamentId})`,
  ].join(" | ");
}

export const SEARCH_PLACEMENTS = ["all", "top8", "winners"] as const;

/** What /api/decklists filters by, resolved. A base group is fetched as its aspect and narrowed by inGroup. */
export interface DecklistFilters {
  leader?: ResolvedLeader | null;
  base?: ResolvedBase | null;
  leaderAspect?: string;
  baseAspect?: string;
  placement?: string;
  tournamentId?: number;
  player?: string;
}

/** The base group a base filter stands for, if any, and whether a list is in it. */
export function baseGroupFilter(base: ResolvedBase | null | undefined) {
  const group = base?.kind === "group" ? parseBaseGroup(base.group) : null;
  const inGroup = (l: any) => !group || (l?.baseCard?.baseGroup === group.code && l?.baseCard?.aspect === group.aspect);
  return { group, inGroup };
}

/** One page of /api/decklists, newest first: the lists and how many match in all. */
export async function decklistPage(w: MetaWindow, f: DecklistFilters, skip: number, take: number, up: Upstream) {
  const { group } = baseGroupFilter(f.base);
  const json = await metaGet(
    "/api/decklists",
    {
      format: w.format,
      ...w.params,
      leaderName: f.leader?.name,
      baseName: f.base && !group ? f.base.name : undefined,
      leaderAspects: f.leaderAspect,
      baseAspects: group ? group.aspect : f.baseAspect,
      placement: f.placement && f.placement !== "all" ? f.placement : undefined,
      tournamentId: f.tournamentId,
      search: f.player,
      skip: skip || undefined,
      take,
    },
    up,
    { timeoutMs: SLOW_MS },
  );
  if (!Array.isArray(json?.decklists)) throw new Error("SWU Meta Stats returned decklists in an unexpected shape. Try again later.");
  return { lists: json.decklists as any[], total: num(json.totalCount) };
}

// ---- search_decklists' card filter ---------------------------------------------------------
//
// /api/decklists has no card parameter, but each row holds the list's cards, so lists fetched
// with the other filters are scanned here. Rows are large (about 12 KB each with card texts;
// `take` stops at 100, 1.2 MB). Measured in Node: parsing a page of 100 takes 3 ms warm, 5.6 ms
// cold; 50 rows 1.6 ms warm; matching cards adds under 1.5 ms per 100 lists. So one call scans
// one page of 50 in free mode (10 ms CPU) and up to five pages of 100 in paid mode (500 lists,
// about 6 MB and 15-30 ms of parsing against the 2000 ms cap, five subrequests).

/** Where a requested card must be played. */
export const CARDS_IN = ["either", "main", "sideboard"] as const;
export type CardsIn = (typeof CARDS_IN)[number];

/** Lists scanned per call: page size and pages, by deployment mode. */
export const CARD_SCAN = { free: { page: 50, pages: 1 }, paid: { page: 100, pages: 5 } } as const;

/** A card the filter asks for: its Meta Stats name, identity key (as compare_deck's deckCards) and id. */
export interface WantedCard {
  name: string;
  key: string;
  id: string;
}

export const wantedCard = (c: Card): WantedCard => ({ name: metaName(c), key: nameKey(metaName(c)), id: cardId(c) });

/** A list's card name is the wanted card: same name and subtitle, or a name cut short ("…") that the card's starts with. */
function isWanted(cardName: string, w: WantedCard): boolean {
  const { name, subtitle, truncated } = splitDisplayName(cardName);
  const k = nameKey(subtitle ? `${name} | ${subtitle}` : name);
  return k === w.key || (truncated && k.length > 0 && w.key.startsWith(k));
}

export interface Copies {
  main: number;
  side: number;
}

/** Copies of each wanted card in a list, main deck and sideboard apart. Meta Stats names cards, not printings, so reprints and variants are one card. Pure. */
export function listCopies(list: any, wanted: WantedCard[]): Copies[] {
  const cards: any[] = Array.isArray(list?.cards) ? list.cards : [];
  return wanted.map((w) => {
    const out = { main: 0, side: 0 };
    for (const c of cards) {
      if (!c?.cardName || !isWanted(String(c.cardName), w)) continue;
      if (c.section === "MainDeck") out.main += num(c.count);
      else if (c.section === "Sideboard") out.side += num(c.count);
    }
    return out;
  });
}

/** Whether every wanted card is played where asked. */
export function playsAll(copies: Copies[], where: CardsIn): boolean {
  return copies.every((c) => (where === "main" ? c.main : where === "sideboard" ? c.side : c.main + c.side) > 0);
}

/** "   runs: Trask Walker 2 main + 1 sideboard; Chewbacca | Resourceful Wookiee 1 sideboard". */
export function copiesLine(copies: Copies[], wanted: WantedCard[]): string {
  const one = (c: Copies, w: WantedCard) => {
    const parts = [c.main ? `${c.main} main` : "", c.side ? `${c.side} sideboard` : ""].filter(Boolean);
    return `${w.name} ${parts.join(" + ") || "none"}`;
  };
  return `   runs: ${copies.map((c, i) => one(c, wanted[i])).join("; ")}`;
}

/**
 * What a card scan covered, honestly: the range scanned, how many play the cards, and whether the
 * scan stopped before the end (so more lists may play them). `positions` are the matches' 1-based
 * upstream positions; `end` is offset + lists scanned.
 */
export function scanSummary(s: {
  offset: number;
  end: number;
  total: number;
  positions: number[];
  shown: number;
  cap: number;
  /** Cards asked for, for "it" or "them". */
  cards: number;
  group?: string;
}): string {
  const n = s.positions.length;
  const it = s.cards === 1 ? "it" : "them";
  const where = s.group ? ` in "${s.group}"` : "";
  const out = [
    `SWU Meta Stats cannot search by card, so lists ${s.offset + 1}-${s.end} of the ${s.total} matching the other filters (newest first) were scanned: ${n || "none"}${where} ${n > 1 ? "play" : "plays"} ${it}.`,
  ];
  if (s.end < s.total)
    out.push(
      `The scan stopped short at list ${s.end} of ${s.total} (${s.cap} lists per call): lists ${s.end + 1}-${s.total} were not scanned and may play ${it} too; offset ${s.end} scans on from list ${s.end + 1}.`,
    );
  else out.push(`That is every list ${s.offset ? `from ${s.offset + 1} on ` : ""}matching the other filters.`);
  // Offset is always a scan position: the next matches start after the last list shown.
  if (n > s.shown)
    out.push(`Showing matches 1-${s.shown}; offset ${s.positions[s.shown - 1]} shows the next matches (scanning from list ${s.positions[s.shown - 1] + 1}).`);
  return out.join(" ");
}

/** What one scan found: the matching lists with their upstream positions (1-based). Pure. */
export function scanLists(
  lists: any[],
  offset: number,
  wanted: WantedCard[],
  where: CardsIn,
  keep: (l: any) => boolean = () => true,
): { list: any; pos: number; copies: Copies[] }[] {
  return lists
    .map((list, i) => ({ list, pos: offset + i + 1, copies: listCopies(list, wanted) }))
    .filter((m) => keep(m.list) && playsAll(m.copies, where));
}

// ---- get_card_usage --------------------------------------------------------------------------
//
// /api/cards?type=all&includeUsage=true, checked live against all 67 decklists of 2026-11-22..23
// (every one of the 200 rows matched exactly):
//   usage.appearances = decks in the window running the card anywhere: main deck, sideboard, or
//     as the deck's leader or base. Every placement counts.
//   usage.totalUsage  = appearances / decks in the window * 100 (a percentage, not a fraction).
//   usage.pct1/2/3    = % of all decks in the window with exactly 1, 2 or 3+ copies in at least
//     one section; main deck and sideboard are counted apart, so a deck with 2 in the main deck
//     and 1 in the sideboard is in both pct2 and pct1, and the three can add up to more than totalUsage.
// The decks these percentages are of are not quite the decks /api/archetypes, /api/tierlist and
// /api/decklists count: checked live on 2026-12-01, Icons 2027 had 558 decks there and in the sum
// of every leader's usage appearances, but appearances / totalUsage gave 560 for every row (1210
// against 1213 for HMW (Post Suspension)), fetched within seconds of each other. So upstream's
// usage apparently divides by a few decks whose leader it does not count anywhere; which ones is
// not visible in its data. get_card_usage says whose count it prints.
// One row per card name (usage covers every printing; set/number is the earliest printing, and
// its case and padding vary: "sec"/"78", "SEC"/"015"). winRate is never sent; sortBy=winrate
// falls back to name order. Undocumented but working: aspects=A,B (cards with all of them) and
// types=Unit,Event (any of them); aspect= and cardType= are ignored. pageSize below 10 is
// served as 10, above 200 as 200. 50 rows are about 78 KB.

/** Cards per upstream page for the most-played listing: fixed, so every caller shares cached pages. */
const USAGE_PAGE = 50;
/** Cards per name search: upstream's minimum page, sorted by usage, so a common name shows its most played versions. */
const SEARCH_PAGE = 10;
/** Cards a lookup takes, and matches shown for one name. */
const MAX_LOOKUP = 10;
const MAX_MATCHES = 6;
/** Meta Stats searches in flight at once for a lookup (it answers bursts with 429). */
const SEARCH_CONCURRENCY = 4;

export const USAGE_TYPES = ["unit", "event", "upgrade", "leader", "base"] as const;
type UsageType = (typeof USAGE_TYPES)[number];
const DEFAULT_TYPES: UsageType[] = ["unit", "event", "upgrade"];
const typeName = (t: UsageType) => t[0].toUpperCase() + t.slice(1);

/** One card of /api/cards with usage, in plain units. */
export interface UsageRow {
  /** "Name | Subtitle" as SWU Meta Stats spells it. */
  name: string;
  /** Connector id built from Meta Stats' set and number, or the id the caller gave; null if neither. */
  id: string | null;
  type: string;
  /** "Vigilance/Villainy", or "" for none. */
  aspects: string;
  cost: number | null;
  /** Decks running the card (main deck, sideboard, leader or base). */
  decks: number;
  /** 0-1 share of all decks in the window. */
  share: number;
  /** 0-1 shares of all decks with 1, 2 and 3+ copies in the main deck or in the sideboard. */
  copies: [number, number, number];
}

/** "sec" + "78" -> "SEC_078"; null when either is missing. */
export function metaCardId(set: unknown, number: unknown): string | null {
  const n = Number.parseInt(String(number ?? ""), 10);
  const s = String(set ?? "").trim();
  if (!s || !Number.isFinite(n)) return null;
  return `${s.toUpperCase()}_${String(n).padStart(3, "0")}`;
}

/** A row of /api/cards in plain units (percentages -> 0-1 fractions). */
export function usageRow(c: any): UsageRow {
  const u = c?.usage ?? {};
  const cost = c?.cost === null || c?.cost === undefined || c?.cost === "" ? null : num(c.cost);
  return {
    name: String(c?.name ?? "?"),
    id: metaCardId(c?.set, c?.number),
    type: String(c?.type ?? ""),
    aspects: String(c?.aspect ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .join("/"),
    cost,
    decks: num(u.appearances),
    share: num(u.totalUsage) / 100,
    copies: [num(u.pct1) / 100, num(u.pct2) / 100, num(u.pct3) / 100],
  };
}

/** Decks in the window, from any row with usage (appearances / share); 0 if no row has any. */
export function usageWindowDecks(rows: UsageRow[]): number {
  const r = rows.find((x) => x.decks > 0 && x.share > 0);
  return r ? Math.round(r.decks / r.share) : 0;
}

/** "Name (SEC_078) | Event, Vigilance, cost 7 | 357 decks (29.4%) | 3x 1.2%, 2x 18.0%, 1x 15.1%". */
export function formatUsageRow(r: UsageRow): string {
  const what = [r.type || "card", r.aspects, r.cost === null || r.type === "Leader" || r.type === "Base" ? "" : `cost ${r.cost}`]
    .filter(Boolean)
    .join(", ");
  const head = `${r.name}${r.id ? ` (${r.id})` : ""} | ${what}`;
  if (!r.decks) return `${head} | in no decks`;
  const share = `${plural(r.decks, "deck")} (${pct(r.share)})`;
  if (r.type === "Leader") return `${head} | leader of ${share}`;
  if (r.type === "Base") return `${head} | base of ${share}`;
  const copies = [3, 2, 1]
    .filter((k) => r.copies[k - 1] > 0)
    .map((k) => `${k}x ${pct(r.copies[k - 1])}`)
    .join(", ");
  return `${head} | ${share} | ${copies}`;
}

const USAGE_KEY =
  "Key: deck counts and % are of all decks in the window (every placement). A deck counts if it runs the card in its main deck, its sideboard or both: SWU Meta Stats does not tell them apart (get_archetype does, for one leader + base). 3x/2x/1x = % of all decks with that many copies in the main deck or in the sideboard; a deck running different counts in the two is in both, so these can add up to more than the total. Usage is per card name, so all printings count together. SWU Meta Stats has no per-card win rates.";

function usageParams(w: MetaWindow, extra: Record<string, string | number | undefined>) {
  return { type: "all", includeUsage: true, format: w.format, ...w.params, ...extra };
}

function usageCards(json: any): any[] {
  if (!Array.isArray(json?.cards)) throw new Error("SWU Meta Stats returned its card list in an unexpected shape. Try again later.");
  return json.cards;
}

/** A most-played page: upstream pages of USAGE_PAGE covering offset..offset+limit (one or two requests). */
async function usagePage(w: MetaWindow, types: UsageType[], aspects: string[], offset: number, limit: number, up: Upstream) {
  const first = Math.floor(offset / USAGE_PAGE);
  const last = Math.floor((offset + limit - 1) / USAGE_PAGE);
  const wanted = types.map(typeName);
  const pages = await Promise.all(
    Array.from({ length: last - first + 1 }, (_, i) =>
      metaGet(
        "/api/cards",
        usageParams(w, {
          aspects: aspects.join(",") || undefined,
          types: wanted.join(","),
          sortBy: "usage",
          sortDir: "desc",
          page: first + i,
          pageSize: USAGE_PAGE,
        }),
        up,
      ),
    ),
  );
  const cards = pages.flatMap(usageCards);
  // aspects and types are not in the API docs: if upstream ever drops them, say so rather than
  // label an unfiltered list as filtered.
  const off = cards.find(
    (c) => !wanted.includes(String(c?.type)) || aspects.some((a) => !String(c?.aspect ?? "").includes(a)),
  );
  if (off)
    throw new Error(
      `SWU Meta Stats ignored the card type or aspect filter (it sent ${String(off?.name)}, a ${String(off?.type)}). Try again without aspect/card_type.`,
    );
  return {
    rows: cards.slice(offset - first * USAGE_PAGE, offset - first * USAGE_PAGE + limit).map(usageRow),
    total: num(pages[0]?.total),
    windowDecks: usageWindowDecks(cards.map(usageRow)),
  };
}

/** Decks in the window from the top of the default listing (shares its cached first page). */
async function probeWindowDecks(w: MetaWindow, up: Upstream): Promise<number> {
  return (await usagePage(w, DEFAULT_TYPES, [], 0, 1, up)).windowDecks;
}

/** The longest stretch without a quote: "Boba Fett's Rancor" -> "Boba Fett". */
function searchText(s: string): string {
  return s
    .split(/['"‘’“”]/)
    .map((x) => x.trim())
    .reduce((a, b) => (b.length > a.length ? b : a), "");
}

/** What one entry of `cards` came to. */
export interface Lookup {
  input: string;
  /** The rows to show: one for an exact match, several for a name with versions or a partial name. */
  rows: UsageRow[];
  /** Matches found in all (rows may be fewer); at least this many when `more`. */
  matches: number;
  more: boolean;
  /** Why nothing matched, or other text for the model. */
  note?: string;
}

async function searchUsage(w: MetaWindow, text: string, up: Upstream): Promise<{ rows: UsageRow[]; more: boolean }> {
  const json = await metaGet("/api/cards", usageParams(w, { search: text, sortBy: "usage", sortDir: "desc", pageSize: SEARCH_PAGE }), up);
  const rows = usageCards(json).map(usageRow);
  return { rows, more: num(json?.total) > rows.length };
}

const namePart = (s: string) => nameKey(splitDisplayName(s).name);

/** A card given by connector id: its swu-db name, found on Meta Stats. Null when swu-db has no such card. */
async function lookupId(input: string, w: MetaWindow, up: Upstream): Promise<Lookup | null> {
  const p = parseId(input);
  if (!p) return null;
  let card: Card | undefined;
  try {
    [card] = await getCard(p, up);
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 400)) return null;
    throw e;
  }
  if (!card) return null;
  const id = cardId(card);
  if (/token/i.test(card.Type))
    return { input, rows: [], matches: 0, more: false, note: `${id} is ${fullName(card)}, a token: tokens are not deck cards.` };
  const want = metaName(card);
  const sub = card.Type !== "Base" && card.Subtitle ? card.Subtitle.split(" // ")[0] : "";
  // Search by subtitle where there is one: swu-db and Meta Stats spell a few names differently (C-3P0 / C-3PO).
  const { rows } = await searchUsage(w, searchText(sub || want), up);
  const typed = (r: UsageRow) => sameType(card.Type, r.type);
  const exact = rows.filter((r) => nameKey(r.name) === nameKey(want));
  let hit = exact.find(typed) ?? exact[0];
  if (!hit && sub) {
    const bySub = rows.filter((r) => typed(r) && nameKey(splitDisplayName(r.name).subtitle ?? "") === nameKey(sub));
    if (bySub.length === 1) hit = bySub[0];
  }
  if (!hit)
    return {
      input,
      rows: [],
      matches: 0,
      more: false,
      note: `${id} is ${want}, which SWU Meta Stats does not list, so it has no usage data.`,
    };
  return { input, rows: [{ ...hit, id }], matches: 1, more: false };
}

const sameType = (swu: string, meta: string) => !!meta && swu.toLowerCase().includes(meta.toLowerCase());

/**
 * A card given by name: exact name, every version of a name without subtitle, or partial matches.
 * `names` gives swu-db's list of card names (catalogNames), for close names when nothing matched.
 */
async function lookupName(input: string, w: MetaWindow, up: Upstream, names: () => Promise<string[]>): Promise<Lookup> {
  const text = input.trim();
  // "Han Solo | Reluctant Hero", "Han Solo, Reluctant Hero": search the name part, match on everything.
  const head = text.split(/\s*[|,]\s*/)[0];
  let found = await searchUsage(w, searchText(head) || text, up);
  if (!found.rows.length) {
    const word = searchText(head)
      .split(/\s+/)
      .reduce((a, b) => (b.length > a.length ? b : a), "");
    if (word.length >= 3 && word !== searchText(head)) found = await searchUsage(w, word, up);
  }
  const k = nameKey(text);
  const pick = (rows: UsageRow[]): Lookup => ({
    input,
    rows: rows.slice(0, MAX_MATCHES),
    matches: rows.length,
    more: found.more && rows.length === found.rows.length,
  });
  const exact = found.rows.filter((r) => nameKey(r.name) === k);
  if (exact.length) return pick(exact);
  const versions = found.rows.filter((r) => namePart(r.name) === k);
  if (versions.length) return pick(versions);
  const partial = k ? found.rows.filter((r) => nameKey(r.name).includes(k)) : [];
  if (partial.length) return pick(partial);
  const near = found.rows.slice(0, 3).map((r) => r.name);
  // Nothing like it on Meta Stats: offer close names from swu-db's list (offered, not looked up).
  const guess = near.length ? [] : nearNames(input, await names());
  return {
    input,
    rows: [],
    matches: 0,
    more: false,
    note: `no card of this name on SWU Meta Stats.${near.length ? ` Similar names: ${near.join("; ")}.` : ""}${guess.length ? ` Did you mean: ${guess.join("; ")}?` : ""} Use a full name ("Name | Subtitle") or a card id; search_cards finds cards by text.`,
  };
}

async function lookupCard(input: string, w: MetaWindow, up: Upstream, names: () => Promise<string[]>): Promise<Lookup> {
  return (await lookupId(input, w, up)) ?? lookupName(input, w, up, names);
}

/** Run `fn` over `items` with at most `n` in flight, keeping order. */
async function mapLimit<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}

/** Lines for one lookup. */
export function formatLookup(l: Lookup): string[] {
  if (!l.rows.length) return [`"${l.input}": ${l.note ?? "not found."}`];
  // One card: its row names it, whatever the input was.
  if (l.matches === 1 && !l.more) return [formatUsageRow(l.rows[0])];
  const count = `${l.more ? "at least " : ""}${plural(l.matches, "card")}`;
  const shown = l.rows.length < l.matches || l.more ? `; the ${l.rows.length} most played` : ", most played first";
  return [`"${l.input}" matches ${count}${shown}:`, ...l.rows.map((r) => `  ${formatUsageRow(r)}`)];
}

/**
 * The window's size as get_card_usage reports it. Upstream's usage percentages are of more decks
 * than its archetype figures count (checked live: 560 against 558 in Icons 2027, 1213 against
 * 1210 in HMW (Post Suspension), where the leaders' appearances add up to the smaller number),
 * so the line says whose count it is rather than contradict get_meta under the same label.
 */
function windowLines(w: MetaWindow, windowDecks: number): string[] {
  const out = [
    `${plural(windowDecks, "deck")} in the window by SWU Meta Stats' card-usage count, which the % below are of (its archetype figures, as in get_meta, can count a few decks fewer).`,
  ];
  const thin = thinWindowNote(w, windowDecks);
  if (thin) out.push(thin);
  return out;
}

function emptyWindow(w: MetaWindow, title: string): string {
  const out = [`${title}: ${w.description}`, "No decks were recorded in this window."];
  if (w.current && w.previous) out.push(`The current window started ${w.startDate}; try window "previous" ("${w.previous.label}").`);
  return out.join("\n");
}

interface UsageArgs extends WindowArgs {
  cards?: string[];
  aspect?: string;
  card_type?: UsageType;
  limit?: number;
  offset?: number;
}

async function cardUsage(args: UsageArgs, up: Upstream, opts: MetaToolOptions): Promise<string> {
  const cards = [...new Set((args.cards ?? []).map((c) => c.trim()).filter(Boolean))];
  if (cards.length) {
    const extra = (["aspect", "card_type", "limit", "offset"] as const).filter((k) => args[k] !== undefined);
    if (extra.length)
      throw new MetaInputError(
        `${extra.join(", ")} ${extra.length === 1 ? "applies" : "apply"} only to the most-played listing (no cards); leave ${extra.length === 1 ? "it" : "them"} out when giving cards.`,
      );
    const w = await metaWindow(args, up, opts);
    // swu-db's name list, fetched at most once, only if a name matches nothing.
    let names: Promise<string[]> | undefined;
    const lazyNames = () => {
      names ??= catalogNames(up);
      return names;
    };
    const found = await mapLimit(cards, SEARCH_CONCURRENCY, (c) => lookupCard(c, w, up, lazyNames));
    const windowDecks = usageWindowDecks(found.flatMap((l) => l.rows)) || (await probeWindowDecks(w, up));
    if (!windowDecks) return emptyWindow(w, "Card usage");
    return [
      `Card usage: ${w.description}`,
      ...windowLines(w, windowDecks),
      ...found.flatMap(formatLookup),
      USAGE_KEY,
      "Next: get_archetype shows how one leader + base plays its cards (main deck and sideboard apart); get_card gives a card's text.",
    ].join("\n");
  }

  const aspects = parseAspects(args.aspect, "aspect", 2);
  const types = args.card_type ? [args.card_type] : DEFAULT_TYPES;
  const offset = args.offset ?? 0;
  const limit = args.limit ?? 20;
  const w = await metaWindow(args, up, opts);
  const page = await usagePage(w, types, aspects, offset, limit, up);
  const windowDecks = page.windowDecks || (offset ? await probeWindowDecks(w, up) : 0);
  if (!windowDecks) return emptyWindow(w, "Most played cards");
  const what = args.card_type
    ? `${args.card_type}s only`
    : "units, events and upgrades (leaders and bases: card_type, or get_meta for archetypes)";
  const out = [
    `Most played cards: ${w.description}`,
    ...windowLines(w, windowDecks),
    `Filters: ${what}${aspects.length ? `; cards with ${aspects.join(" + ")}` : ""}. Ranked by decks playing them.`,
  ];
  const played = page.rows.filter((r) => r.decks > 0);
  if (!page.rows.length) out.push(`${plural(page.total, "card")} match; offset ${offset} is past the end.`);
  else if (!played.length) out.push(`No card from rank ${offset + 1} on was played in this window.`);
  else {
    const end = offset + played.length;
    const unplayed = played.length < page.rows.length;
    out.push(
      `Ranks ${offset + 1}-${end}${unplayed ? `; no card after rank ${end} was played in this window` : end < page.total ? `; next page: offset ${end}` : ""}:`,
    );
    played.forEach((r, i) => {
      out.push(`${offset + i + 1}. ${formatUsageRow(r)}`);
    });
  }
  out.push(USAGE_KEY);
  out.push("Next: cards [ids or names] to check a shortlist; get_archetype for one leader + base's card choices; get_card for a card's text.");
  return out.join("\n");
}

// ---- Registration ----------------------------------------------------------------------------

export const PLACEMENT_DESC =
  'Count only decks that finished: "all" (default), "top8", "top16", "top32" or "winners" (tournament winners). Win rates stay those of all the archetype\'s decks.';

export function registerMetaTools(server: McpServer, up: Upstream, opts: MetaToolOptions = {}): void {
  // Paid mode only: in free mode no description or output may mention get_matchup_table.
  const paid = opts.plan === "paid";
  const scan = CARD_SCAN[paid ? "paid" : "free"];
  server.registerTool(
    "get_meta",
    {
      description: `What is played and winning in competitive Star Wars: Unlimited: the top archetypes (leader + base) of a meta window, each with decks and meta share, match win rate and W-L-D, top-8 count and rate, tournament wins, and SWU Meta Stats' KyberScore tier and trend; leaders and named bases come with card ids. Start here for tournament play, to see the field or how a leader does. Next: get_archetype (one archetype's card choices and best finishes), get_matchups (one archetype against the field)${paid ? ", get_matchup_table (the most played archetypes against each other)" : ""}, search_decklists (complete lists, ready for check_deck).
Bases: plain bases are grouped by aspect and HP ("Vigilance 30 HP", "Command 27 HP - Splash", "Cunning 28 HP - Force"), and the meta tools take these labels as base; bases with their own text are named ("Data Vault").
sort: "share" (default, most played first), "win_rate", "top8_rate" or "kyberscore"; rankings by a rate hide archetypes under min_decks decks, so one lucky deck does not top the list, and say how many they hid. The current window can be days old: the output says when the sample is thin and which window to ask for instead.
${META_SOURCE}`,
      inputSchema: toolInput({
        ...windowFields,
        sort: z.enum(META_SORTS).optional().describe('Ranking, default "share"'),
        placement: z.enum(["all", "top8", "top16", "top32", "winners"]).optional().describe(PLACEMENT_DESC),
        leader_aspect: z
          .string()
          .optional()
          .describe('Only leaders that have all these aspects, e.g. "Command,Heroism" or "Villainy".'),
        base_aspect: z.string().optional().describe('Only bases of this aspect, e.g. "Vigilance".'),
        search: z.string().optional().describe('Part of a leader or base name, e.g. "Tarfful" or "Data Vault".'),
        min_decks: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Hide archetypes with fewer decks. Default 5 when sorting by a rate or kyberscore, 1 for share."),
        limit: z.number().int().min(1).max(50).optional().describe("Rows to show, default 20, max 50."),
        offset: z.number().int().min(0).optional().describe("Rows to skip, for the next page."),
      }, {
        leader: "get_meta has no leader filter: search takes part of a leader's name; get_archetype or get_matchups take one leader",
        base: "get_meta has no base filter: search takes part of a base's name, base_aspect an aspect",
      }),
    },
    async (args) => {
      try {
        const sort = args.sort ?? "share";
        const leaderAspects = parseAspects(args.leader_aspect, "leader_aspect", 2);
        const baseAspects = parseAspects(args.base_aspect, "base_aspect", 1);
        const w = await metaWindow(args, up, opts);
        const placement = args.placement && args.placement !== "all" ? args.placement : undefined;
        const search = args.search?.trim() || undefined;
        const [arch, tier] = await Promise.all([
          metaGet(
            "/api/archetypes",
            {
              format: w.format,
              ...w.params,
              placement,
              leaderAspect: leaderAspects.join(",").toLowerCase(),
              baseAspect: baseAspects.join(",").toLowerCase(),
              search,
            },
            up,
          ),
          metaGet("/api/tierlist", { mode: "kyberscore", format: w.format, ...w.params }, up).then(
            (j) => ({ rows: Array.isArray(j?.tierlist) ? (j.tierlist as any[]) : null, error: null as string | null }),
            (e) => ({ rows: null, error: e instanceof Error ? e.message : String(e) }),
          ),
        ]);
        if (!Array.isArray(arch?.archetypes))
          throw new Error("SWU Meta Stats returned its archetype list in an unexpected shape. Try again later.");
        if (sort === "kyberscore" && !tier.rows) throw new Error(`Cannot rank by kyberscore: ${tier.error}`);
        const rows = metaRows(arch.archetypes, tier.rows);
        // Every row's metaShare is its share of all decks in the window, even when filtered, so
        // the window's size follows from any row; the tier list (unfiltered) gives it too.
        const sample = arch.archetypes.find((a: any) => num(a.metaShare) > 0 && num(a.total) > 0);
        const fromTier = (tier.rows ?? []).reduce((s, t) => s + num(t.deckCount), 0);
        const windowDecks = sample ? Math.round((num(sample.total) * 100) / num(sample.metaShare)) : fromTier;
        const minDecks = args.min_decks ?? defaultMinDecks(sort);
        const offset = args.offset ?? 0;
        const limit = args.limit ?? 20;
        const { page } = metaPage(rows, sort, minDecks, offset, limit);
        const refs: NameRef[] = page.flatMap((r) => [
          { name: r.leaderName, set: r.leaderSet || null, type: "Leader" },
          ...(isBaseGroupLabel(r.baseName) ? [] : [{ name: r.baseName, set: r.baseSet || null, type: "Base" }]),
        ]);
        const filters = [
          placement
            ? `placement ${placement} (deck counts and shares cover only those decks; WR and matches are SWU Meta Stats' figures for all of the archetype's decks)`
            : "",
          leaderAspects.length ? `leaders with ${leaderAspects.join(" + ")}` : "",
          baseAspects.length ? `${baseAspects[0]} bases` : "",
          search ? `name contains "${search}"` : "",
        ].filter(Boolean);
        return text(
          formatMeta({
            window: w,
            rows,
            windowDecks,
            sort,
            minDecks,
            offset,
            limit,
            filters,
            placement: !!placement,
            tierNote: tier.rows ? undefined : `Tiers are missing: ${tier.error}`,
            idMap: await ids(refs, up),
            table: paid,
          }),
        );
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "get_archetype",
    {
      description: `What tournament decks of one archetype (leader + base) actually play, and how they do: record, win rate, top-8s and tournament wins; the bases played; the card choices (core: in 90%+ of decks, popular: over 50% and under 90%, flex: 50% or less), each with the share of decks running 3, 2 or 1 copies, main deck and sideboard apart; the most played matchups; and the best finishes with their tournament_id. Cards come with ids for get_card and check_deck. Use it before writing a list for a leader, after get_meta or on its own. Next: search_decklists for complete lists (leader + tournament_id lists a best finish's tournament), get_matchups for every matchup with sample sizes. Without base, the output also lists the leader's other bases.
${META_SOURCE}`,
      inputSchema: toolInput({
        leader: z.string().describe(LEADER_DESC),
        base: z.string().optional().describe(ARCHETYPE_BASE_DESC),
        ...windowFields,
        breakdown: z.enum(BREAKDOWNS).optional().describe('Whose card choices: "all" decks (default), "top8" or "winners".'),
        max_flex: z
          .number()
          .int()
          .min(0)
          .max(60)
          .optional()
          .describe("Flex cards (in 50% of decks or less) to show per section, most played first. Default 10."),
        max_matchups: z.number().int().min(0).max(30).optional().describe("Most played matchups to show, default 6."),
        max_lists: z.number().int().min(0).max(20).optional().describe("Best finishes to show, default 5."),
      }),
    },
    async (args) => {
      try {
        const a = await loadArchetype(args, up, opts);
        const view = {
          a,
          breakdown: args.breakdown ?? "all",
          maxFlex: args.max_flex ?? 10,
          maxMatchups: args.max_matchups ?? 6,
          maxLists: args.max_lists ?? 5,
        };
        if (!a.detail) {
          const refs = (a.bases ?? []).filter((b) => !isBaseGroupLabel(b.baseName)).map((b) => ({ name: b.baseName, type: "Base" }));
          return text(noDecks(a, await ids(refs, up)));
        }
        return text(formatArchetype({ ...view, idMap: await ids(archetypeRefs(view), up) }));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "search_decklists",
    {
      description: `Complete tournament decklists from Melee.gg events, newest first, by leader, base, aspect, placement, tournament, player and window. One line per list: date, standing, match and game record, player, leader and base with card ids, card counts, tournament and tournament_id. With full: true each list is followed by "check_deck: {...}", exactly check_deck's arguments (cards as {id, count}, or {name, count} where no id was found): pass it to check_deck unchanged to validate and analyse that list, or edit it into your own deck.
Use it for real lists once get_meta or get_archetype show what is played; get_archetype's best finishes give a tournament_id and standing: leader + tournament_id lists that tournament's lists for the leader (often several), and player narrows to one. Scan summaries first (10 per page), then ask for the lists you want with full: true (3 per page; narrow with tournament_id, player or offset). A base card filters that exact base; a group label is filtered from the lists of its aspect, so pages can be short.
cards finds lists that run a card (or several), e.g. to see how a pet card is really used: each list then shows its copies of them, main deck and sideboard apart. It scans the newest ${scan.page * scan.pages} lists of the other filters per call, so add a leader, aspect, placement or tournament_id, and continue with offset. To compare two lists use diff_decks.
${META_SOURCE}`,
      inputSchema: toolInput({
        leader: z.string().optional().describe(LEADER_DESC),
        base: z.string().optional().describe('Base card id, base name, or group label ("Vigilance 30 HP")'),
        leader_aspect: z
          .string()
          .optional()
          .describe('Only leaders with this aspect, e.g. "Command". One aspect: for a pairing, give a leader.'),
        base_aspect: z.string().optional().describe('Only bases of this aspect, e.g. "Vigilance". Not together with base.'),
        placement: z
          .enum(SEARCH_PLACEMENTS)
          .optional()
          .describe('"all" (default), "top8" (made a top 8) or "winners" (won the tournament).'),
        tournament_id: z.number().int().optional().describe("Only this tournament (ids appear in results and in get_archetype)."),
        player: z.string().optional().describe("Part of a player's name."),
        cards: z
          .array(z.string())
          .min(1)
          .max(4)
          .optional()
          .describe(
            `Only lists that play all of these cards (1 to 4; ids such as "LOF_093" or names such as "Overgrowth" or "Trask Walker"); reprints and variants count as one card. Scans the newest ${scan.page * scan.pages} lists matching the other filters per call and says how many it scanned: narrow with leader, base, aspect, placement or tournament_id.`,
          ),
        cards_in: z
          .enum(CARDS_IN)
          .optional()
          .describe('With cards: where they must be played, "either" (default; main deck or sideboard), "main" or "sideboard".'),
        ...windowFields,
        full: z
          .boolean()
          .optional()
          .describe("Add each list's cards as check_deck arguments. Default false (one summary line per list)."),
        limit: z.number().int().min(1).max(20).optional().describe("Lists per page: default 10, or 3 with full; max 20."),
        offset: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe(
            "Lists (matching the filters other than cards) to skip, for the next page. With cards it is where the scan starts: the output gives the offset for the next matches and, when the scan stopped short, the offset that scans on.",
          ),
      }),
    },
    async (args) => {
      try {
        const leaderAspect = parseAspects(args.leader_aspect, "leader_aspect", 1);
        const baseAspect = parseAspects(args.base_aspect, "base_aspect", 1);
        if (args.base?.trim() && baseAspect.length) throw new MetaInputError("Give base or base_aspect, not both.");
        const cards = (args.cards ?? []).map((c) => c.trim()).filter(Boolean);
        if (args.cards_in && !cards.length) throw new MetaInputError("cards_in needs cards: the cards whose placement it sets.");
        const [w, leader, base, found] = await Promise.all([
          metaWindow(args, up, opts),
          args.leader?.trim() ? resolveLeader(args.leader, up) : Promise.resolve(null),
          args.base?.trim() ? resolveBase(args.base, up) : Promise.resolve(null),
          cards.length ? resolveDeckCards(cards, up) : Promise.resolve([]),
        ]);
        const wanted = found.map(wantedCard);
        const where: CardsIn = args.cards_in ?? "either";
        const full = args.full ?? false;
        const limit = args.limit ?? (full ? 3 : 10);
        const offset = args.offset ?? 0;
        // Upstream filters exact base cards by name but not base groups: a group is fetched as
        // its aspect and narrowed here by the lists' own base group.
        const { group, inGroup } = baseGroupFilter(base);
        const player = args.player?.trim() || undefined;
        const filter: DecklistFilters = {
          leader,
          base,
          leaderAspect: leaderAspect[0],
          baseAspect: baseAspect[0],
          placement: args.placement,
          tournamentId: args.tournament_id,
          player,
        };
        const page = (skip: number, take: number) => decklistPage(w, filter, skip, take, up);
        // With cards: the first page gives the total, then the rest of the scan in parallel.
        const first = await page(offset, wanted.length ? scan.page : limit);
        const total = first.total;
        const rest: Promise<{ lists: any[] }>[] = [];
        if (wanted.length && first.lists.length === scan.page)
          for (let k = 1; k < scan.pages && offset + k * scan.page < total; k++) rest.push(page(offset + k * scan.page, scan.page));
        const fetched = [...first.lists, ...(await Promise.all(rest)).flatMap((p) => p.lists)];
        const matches = wanted.length
          ? scanLists(fetched, offset, wanted, where, inGroup)
          : fetched.map((list, i) => ({ list, pos: offset + i + 1, copies: [] as Copies[] })).filter((m) => inGroup(m.list));
        const shown = wanted.length ? matches.slice(0, limit) : matches;
        const lists = shown.map((m) => m.list);
        const idMap = await ids(decklistRefs(lists, full), up);

        const filters = [
          leader ? `leader ${leader.name}${leader.id ? ` (${leader.id})` : ""}` : "",
          base ? (group ? `base group "${group.label}"` : `base ${base.name}${base.id ? ` (${base.id})` : ""}`) : "",
          leaderAspect.length ? `leaders with ${leaderAspect[0]}` : "",
          baseAspect.length ? `${baseAspect[0]} bases` : "",
          args.placement && args.placement !== "all" ? `placement ${args.placement}` : "",
          args.tournament_id !== undefined ? `tournament_id ${args.tournament_id}` : "",
          player ? `player name contains "${player}"` : "",
          wanted.length
            ? `${wanted.length > 1 ? "playing all of" : "playing"} ${wanted.map((x) => `${x.name} (${x.id})`).join(", ")}${where === "either" ? "" : ` in the ${where === "main" ? "main deck" : "sideboard"}`}`
            : "",
        ].filter(Boolean);
        const out = [`Decklists: ${w.description}`];
        if (filters.length) out.push(`Filters: ${filters.join("; ")}.`);
        const end = offset + fetched.length;
        if (!fetched.length) {
          out.push(total && offset >= total ? `${plural(total, "list")} match; offset ${offset} is past the end.` : "No lists match.");
          if (!total && w.current && w.previous)
            out.push(`The current window started ${w.startDate} (${plural(w.days, "day")} ago); try window "previous" ("${w.previous.label}").`);
        } else if (wanted.length) {
          out.push(scanSummary({ offset, end, total, positions: matches.map((m) => m.pos), shown: shown.length, cap: scan.page * scan.pages, cards: wanted.length, group: group?.label }));
        } else if (group) {
          out.push(
            `SWU Meta Stats cannot filter by base group, so lists ${offset + 1}-${end} of the ${total} with ${group.aspect} bases were fetched and ${lists.length} of them ${lists.length === 1 ? "is" : "are"} in "${group.label}"${end < total ? `; next page: offset ${end}` : ""}. Newest tournaments first.`,
          );
        } else {
          out.push(
            `${plural(total, "list")} match; showing ${offset + 1}-${end}, newest tournaments first${end < total ? `; next page: offset ${end}` : ""}.`,
          );
        }
        let named = false;
        for (const [i, m] of shown.entries()) {
          // With cards, matches are numbered 1, 2, 3... and each names its list's scan position.
          out.push(wanted.length ? formatListLine(m.list, i + 1, idMap, m.pos) : formatListLine(m.list, m.pos, idMap));
          if (wanted.length) out.push(copiesLine(m.copies, wanted));
          if (!full) continue;
          const a = checkDeckArgs(m.list, idMap, w.format);
          named ||= [...a.deck, ...(a.sideboard ?? [])].some((e) => "name" in e) || !parseIdLike(a.leader) || !parseIdLike(a.base);
          out.push(`check_deck: ${JSON.stringify(a)}`);
        }
        if (lists.length) {
          if (full) {
            out.push(
              `Pass a check_deck object as check_deck's arguments unchanged.${named ? " Entries with name instead of id are cards whose id could not be looked up; check_deck accepts names." : ""}`,
            );
          } else out.push("full: true (with tournament_id, player or offset/limit to pick lists) adds each list's cards as check_deck arguments.");
        }
        return text(out.join("\n"));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "get_matchups",
    {
      description: `How one archetype (leader + base) does against each opponent archetype in tournament play: matches, W-L-D and win rate per opponent, with a 95% range that shows how far the sample can be trusted; opponents under min_matches are hidden and counted, so small samples do not read like facts. Opponent bases are grouped as in get_meta. Use it to judge a deck's position in the field, find its bad matchups, or check one pairing (opponent). ${paid ? "It covers one archetype at a time; get_matchup_table shows the most played archetypes against each other in one call." : "It covers one archetype at a time; the full every-archetype-against-every-archetype table is not offered."} For the field use get_meta; for card choices get_archetype.
${META_SOURCE}`,
      inputSchema: toolInput({
        leader: z.string().describe(LEADER_DESC),
        base: z.string().optional().describe(ARCHETYPE_BASE_DESC),
        opponent: z.string().optional().describe("Only matchups against this leader (card id or name), on any base."),
        ...windowFields,
        min_matches: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Hide opponents with fewer matches than this (default 5). The output counts what it hid."),
        sort: z.enum(MATCHUP_SORTS).optional().describe('"matches" (most played first, default), "best" or "worst" win rate first.'),
        limit: z.number().int().min(1).max(100).optional().describe("Rows to show, default 25, max 100."),
      }),
    },
    async (args) => {
      try {
        const [a, opp] = await Promise.all([
          loadArchetype(args, up, opts),
          args.opponent?.trim() ? resolveLeader(args.opponent, up) : Promise.resolve(null),
        ]);
        if (!a.detail) {
          const refs = (a.bases ?? []).filter((b) => !isBaseGroupLabel(b.baseName)).map((b) => ({ name: b.baseName, type: "Base" }));
          return text(noDecks(a, await ids(refs, up)));
        }
        const view = { a, minMatches: args.min_matches ?? 5, sort: args.sort ?? "matches", limit: args.limit ?? 25, opponent: opp };
        return text(formatMatchups({ ...view, idMap: await ids(matchupRefs(view), up) }));
      } catch (e) {
        return fail(e);
      }
    },
  );

  if (paid)
    server.registerTool(
      "get_matchup_table",
      {
        description: `How the most played archetypes (leader + base) of a meta window do against each other, in one call: the top ${TABLE_TOP} by decks played (top: 2 to ${TABLE_MAX}) or the archetypes you name, each with decks, overall win rate and combined record against the others in the table, a ranking by that combined win rate, then every pairing from each side: matches, W-L-D and win rate with a 95% range. Pairings under min_matches, and mirrors, show only their match count. Bases are grouped as in get_meta. Use it to answer "what beats the top decks" or to choose a deck for the expected field; then get_matchups for one archetype against every opponent (not only these), get_archetype for card choices. Reads one large SWU Meta Stats response (several MB for a long window), so it can take several seconds.
${META_SOURCE}`,
        inputSchema: toolInput({
          ...windowFields,
          top: z
            .number()
            .int()
            .min(2)
            .max(TABLE_MAX)
            .optional()
            .describe(`How many of the most played archetypes to compare, default ${TABLE_TOP}, max ${TABLE_MAX}. Not together with archetypes.`),
          archetypes: z
            .array(
              toolInput({
                leader: z.string().describe(LEADER_DESC),
                base: z.string().optional().describe(ARCHETYPE_BASE_DESC),
              }),
            )
            .min(2)
            .max(TABLE_MAX)
            .optional()
            .describe(`Compare these archetypes instead of the most played ones (2 to ${TABLE_MAX}).`),
          min_matches: z
            .number()
            .int()
            .min(1)
            .optional()
            .describe("Pairings with fewer matches show only their count (default 5). The output counts them."),
        }),
      },
      async (args) => {
        try {
          if (args.top !== undefined && args.archetypes?.length)
            throw new MetaInputError("Give top or archetypes, not both.");
          return text(await matchupTable(args, up, opts));
        } catch (e) {
          return fail(e);
        }
      },
    );

  server.registerTool(
    "get_card_usage",
    {
      description: `Is a card actually played in tournaments, how widely, and in how many copies: for each card, the number and share of all decks in a meta window that run it, and the share running 3, 2 or 1 copies, with its card id, type, aspects and cost. Give cards (up to ${MAX_LOOKUP}) to check one or compare a shortlist; leave them out for the window's most played cards, optionally by aspect and card_type.
It counts every deck of the window, whatever its leader, and main deck and sideboard together; for what one leader + base plays use get_archetype. For card text, or finding cards by what they do, use get_card or search_cards. SWU Meta Stats has no per-card win rates.
${META_SOURCE}`,
      inputSchema: toolInput({
        cards: z
          .array(z.string())
          .min(1)
          .max(MAX_LOOKUP)
          .optional()
          .describe(
            `Cards to look up, each a card id ("HMW_117") or a name ("Chewbacca | Resourceful Wookiee", or "Han Solo" for every Han Solo). Up to ${MAX_LOOKUP}. Leave out for the most played cards.`,
          ),
        ...windowFields,
        aspect: z
          .string()
          .optional()
          .describe('Most-played listing only: cards with all these aspects, e.g. "Vigilance" or "Vigilance,Villainy" (at most 2).'),
        card_type: z
          .enum(USAGE_TYPES)
          .optional()
          .describe(
            'Most-played listing only: one card type. Default: units, events and upgrades together (every deck has one leader and one base, so they would crowd the list; get_meta ranks them as archetypes).',
          ),
        limit: z.number().int().min(1).max(50).optional().describe("Most-played listing: rows to show, default 20, max 50."),
        offset: z.number().int().min(0).optional().describe("Most-played listing: rows to skip, for the next page."),
      }),
    },
    async (args) => {
      try {
        return text(await cardUsage(args, up, opts));
      } catch (e) {
        return fail(e);
      }
    },
  );
}

/** True for something shaped like a card id ("HMW_010"). */
const parseIdLike = (s: string) => /^[A-Z][A-Z0-9]*_T?\d+$/.test(s);
