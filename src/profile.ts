// get_deck_profile: the shape of real tournament lists (curve, turn-1 units, top end, stats,
// splash), measured with check_deck's own helpers (deckShape), so a brew's check_deck numbers can
// be held against what successful lists look like without looking at their card choices.
//
// Cost, measured live on 2026-12-06 against the previous window's top-8 lists, then replayed in
// Node from the recorded responses. A page of /api/decklists is about 12 KB per list (600 KB for
// 50, 2.4 s to arrive). Every card needs swu-db data (cost, type, arena, stats, aspects; Meta
// Stats' own card data has no arena and drops repeated aspect icons), so the lists' different
// names, leaders and bases included, go to resolveCardIds' batched name searches (about 45 names,
// 50-100 KB and 0.3-0.7 s each, run in parallel; whole sets are never fetched): 10 field lists hold
// 183 names, 20 hold 269, 50 hold 373 (8 searches, 500 KB); 20 lists of one leader 2 searches.
// CPU per call with a cold memo (median of 40 runs, an empty tool call's ~1.5 ms included):
// 50 field lists 22-25 ms (12 requests), 12 field lists 12-14 ms, 12 lists of one leader about
// 8 ms (p75 14 ms); with every card memoised 15, 5.5 and 5 ms. The free plan's 10 ms is not
// reliably met even for one archetype, so like get_matchup_table the tool is paid mode only.
// One call profiles at most 50 lists and 540 different names (12 searches, about 20 subrequests
// with the fallbacks and an own deck's single-card lookups); 50 lists measured well inside both.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  type Card,
  cardId,
  type DeckInput,
  type DeckShape,
  deckShape,
  EARLY_COST,
  IMPACT_COST,
  normId,
  OPENING_HAND,
  parseId,
  ROLES,
  type RoleCounts,
  TOP_COST,
} from "./deck.ts";
import { type CardIdResult, nameKey, resolveBase, resolveCardIds, resolveLeader } from "./metacards.ts";
import {
  baseGroupFilter,
  checkDeckArgs,
  type DecklistFilters,
  decklistPage,
  decklistRefs,
  LEADER_DESC,
  META_SOURCE,
  type MetaToolOptions,
  metaWindow,
  parseAspects,
  plural,
  SEARCH_PLACEMENTS,
  windowFields,
} from "./metatools.ts";
import { deckFields, deckInput, toolInput } from "./schema.ts";
import { META_TTL, MetaInputError, memoPut, type Upstream } from "./swumetastats.ts";
import { getCard, resolveDeck } from "./swudb.ts";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const fail = (e: unknown) => ({
  content: [{ type: "text" as const, text: `Error: ${e instanceof Error ? e.message : String(e)}` }],
  isError: true,
});

/**
 * Per call: lists fetched, different card names looked up (the newest lists that fit), and the
 * swu-db name searches (about 45 names each) and Meta Stats fallbacks allowed.
 */
export const PROFILE_CAP = { lists: 50, names: 540, searches: 12, fallbacks: 8 } as const;
/** Fewer lists than this and the profile says the sample is thin. */
const THIN = 10;
/** Quartiles are shown from this many lists; below it, median and range only. */
const QUARTILES_FROM = 8;

// ---- Distributions (pure) --------------------------------------------------------------------

export interface Dist {
  n: number;
  min: number;
  q1: number;
  median: number;
  q3: number;
  max: number;
}

/** The median of sorted values: the middle one, or the mean of the two middle ones. */
const mid = (v: number[]) => (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2);

/** Median, quartiles (medians of the lower and upper halves) and range of the values. Pure. */
export function dist(values: number[]): Dist {
  const v = [...values].sort((a, b) => a - b);
  const half = Math.floor(v.length / 2);
  return {
    n: v.length,
    min: v[0],
    q1: v.length > 1 ? mid(v.slice(0, half)) : v[0],
    median: mid(v),
    q3: v.length > 1 ? mid(v.slice(v.length - half)) : v[0],
    max: v[v.length - 1],
  };
}

type Fmt = (x: number) => string;
const plain: Fmt = (x) => String(Number(x.toFixed(1)));
const signedFmt: Fmt = (x) => (x > 0 ? `+${plain(x)}` : plain(x));
const pctFmt: Fmt = (x) => `${(x * 100).toFixed(1)}%`;
const span = (a: number, b: number, f: Fmt) => (a === b ? f(a) : `${f(a)} to ${f(b)}`);

/** "yours 8; median 12, middle half 10 to 14, range 8 to 17". No verdict. */
export function distText(values: number[], f: Fmt = plain, yours?: number): string {
  const d = dist(values);
  const own = yours === undefined ? "" : `yours ${f(yours)}; `;
  if (d.n === 1) return `${own}${f(d.median)} (one list)`;
  if (d.min === d.max) return `${own}${f(d.min)} in every list`;
  const quart = d.n >= QUARTILES_FROM ? `, middle half ${span(d.q1, d.q3, f)}` : "";
  return `${own}median ${f(d.median)}${quart}, range ${span(d.min, d.max, f)}`;
}

/** Play-cost rows of the profile's curve: each cost alone, the top end together. */
const COSTS = [0, 1, 2, 3, 4, 5, 6];
const curveRow = (s: DeckShape, cost: number | "top"): RoleCounts => {
  const out: RoleCounts = { ground: 0, space: 0, events: 0, upgrades: 0, total: 0 };
  for (const [pc, r] of s.curve) if (cost === "top" ? pc >= TOP_COST : pc === cost) for (const k of ROLES) out[k] += r[k];
  return out;
};

/** "4 (2-6)": a table cell, median and range. */
function cell(values: number[]): string {
  const d = dist(values);
  return d.min === d.max ? plain(d.median) : `${plain(d.median)} (${plain(d.min)}-${plain(d.max)})`;
}

/** The curve table: copies per play cost, by role, as median (range) over the lists; `yours` adds a column. */
export function curveTable(shapes: DeckShape[], yours?: DeckShape): string[] {
  const rows: string[][] = [["cost", ...ROLES, ...(yours ? ["yours"] : [])]];
  for (const cost of [...COSTS, "top" as const]) {
    const per = shapes.map((s) => curveRow(s, cost));
    if (per.every((r) => !r.total) && !(yours && curveRow(yours, cost).total)) continue;
    rows.push([
      cost === "top" ? `${TOP_COST}+` : String(cost),
      ...ROLES.map((k) => cell(per.map((r) => r[k]))),
      ...(yours ? [String(curveRow(yours, cost).total)] : []),
    ]);
  }
  const width = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => `  ${r.map((x, i) => x.padStart(width[i])).join("  ")}`);
}

/** The profile's metric lines over the sample's shapes, with `yours` beside each when given. Pure. */
export function profileLines(shapes: DeckShape[], yours?: DeckShape): string[] {
  const line = (label: string, pick: (s: DeckShape) => number, f: Fmt = plain) =>
    `${label}: ${distText(shapes.map(pick), f, yours && pick(yours))}`;
  const statShapes = shapes.filter((s) => s.stats !== undefined);
  const count = (pick: (s: DeckShape) => boolean) => {
    const own = yours ? `yours ${pick(yours) ? "yes" : "no"}; ` : "";
    return `${own}${shapes.filter(pick).length} of ${shapes.length} lists`;
  };
  return [
    line("Main deck", (s) => s.main),
    line("Sideboard", (s) => s.side),
    line("Units", (s) => s.units),
    line("  ground units", (s) => s.ground),
    line("  space units", (s) => s.space),
    line("Events", (s) => s.events),
    line("Upgrades", (s) => s.upgrades),
    line(`Turn-1 units (play cost ${EARLY_COST} or less)`, (s) => s.early),
    line(`  chance of one in the opening ${OPENING_HAND}`, (s) => s.earlyOdds, pctFmt),
    "Play-cost curve (printed cost + aspect penalty), copies per list by role, median (range):",
    ...curveTable(shapes, yours),
    line(`Top end (play cost ${TOP_COST} or more)`, (s) => s.top),
    line(`Units costing ${IMPACT_COST}+ (printed)`, (s) => s.big),
    statShapes.length
      ? `Unit stats against printed cost x 2 + 2 (average per list): ${distText(
          statShapes.map((s) => s.stats as number),
          signedFmt,
          yours?.stats,
        )}`
      : "Unit stats against printed cost x 2 + 2: no list has units with plain-number stats",
    line("Different main-deck cards", (s) => s.distinct),
    line("  run at 3 or more copies", (s) => s.at3),
    line("  run at 2 copies", (s) => s.at2),
    line("  run at 1 copy", (s) => s.at1),
    line("Splash targets (off-aspect main-deck cards), copies", (s) => s.offCopies),
    line("  different cards", (s) => s.offCards),
    `Lists with no off-aspect main-deck card: ${count((s) => s.offCopies === 0)}`,
    `Splash base (epic action ignores one aspect penalty): ${count((s) => s.splashBase)}; Force base: ${count((s) => s.forceBase)}`,
  ];
}

// ---- Loading ---------------------------------------------------------------------------------

/** The newest lists whose different card names (leader and base included) stay within `max`; at least one. Pure. */
export function fitNames(lists: any[], max: number): any[] {
  const names = new Set<string>();
  const out: any[] = [];
  for (const l of lists) {
    const own = new Set<string>(decklistRefs([l], true).map((r) => r.name));
    const added = [...own].filter((n) => !names.has(n));
    if (out.length && names.size + added.length > max) break;
    for (const n of added) names.add(n);
    out.push(l);
  }
  return out;
}

/** A sampled list as check_deck input, or why it was left out. */
export type SampledList = { input: DeckInput; shape: DeckShape } | { missing: string[] };

/**
 * Each list's shape, from its cards' swu-db data (`cards`: Meta Stats name -> card). A list with
 * any card that did not resolve is left out whole, naming the cards, so it cannot skew the
 * numbers. Pure.
 */
export function sampleShapes(lists: any[], idMap: Map<string, CardIdResult>, cards: Map<string, Card>, format: string): SampledList[] {
  const byId = new Map<string, Card>();
  for (const c of cards.values()) byId.set(cardId(c), c);
  return lists.map((list) => {
    const a = checkDeckArgs(list, idMap, format);
    const entries = [...a.deck, ...(a.sideboard ?? [])];
    const missing = [
      ...[a.leader, a.base].filter((x) => !parseId(x) || !byId.has(normId(x))),
      ...entries.filter((e) => !("id" in e) || !byId.has(normId(e.id))).map((e) => ("id" in e ? e.id : e.name)),
    ];
    if (missing.length) return { missing };
    const ids = (es: typeof entries) => es.map((e) => ({ id: "id" in e ? e.id : e.name, count: e.count }));
    const input: DeckInput = { leader: a.leader, base: a.base, deck: ids(a.deck), sideboard: ids(a.sideboard ?? []) };
    return { input, shape: deckShape(input, byId) };
  });
}

interface ProfileArgs {
  leader?: string;
  base?: string;
  leader_aspect?: string;
  base_aspect?: string;
  placement?: (typeof SEARCH_PLACEMENTS)[number];
  lists?: number;
  format?: string;
  window?: string;
  start_date?: string;
  end_date?: string;
  deck_json?: string;
  deck?: { id?: string; name?: string; count: number }[];
  sideboard?: { id?: string; name?: string; count: number }[];
  your_leader?: string;
  your_base?: string;
}

/** The cards of every name, and the ids of those found only by the Meta Stats fallback, fetched one by one. */
async function sampleCards(lists: any[], up: Upstream, cap: typeof PROFILE_CAP) {
  const cards = new Map<string, Card>();
  const idMap = await resolveCardIds(decklistRefs(lists, true), up, { maxSearches: cap.searches, maxFallbacks: cap.fallbacks, cards });
  const late = [...idMap].filter(([name, r]) => r.id && !cards.has(name)).slice(0, cap.fallbacks);
  await Promise.all(
    late.map(async ([name, r]) => {
      const p = parseId(r.id as string);
      const c = p && (await getCard(p, up).catch(() => []))[0];
      if (!c) return;
      cards.set(name, c);
      memoPut(`card:${nameKey(name)}`, META_TTL.cards, c);
    }),
  );
  return { idMap, cards };
}

async function deckProfile(args: ProfileArgs, up: Upstream, opts: MetaToolOptions): Promise<string> {
  const cap = PROFILE_CAP;
  const leaderAspect = parseAspects(args.leader_aspect, "leader_aspect", 1);
  const baseAspect = parseAspects(args.base_aspect, "base_aspect", 1);
  if (args.base?.trim() && baseAspect.length) throw new MetaInputError("Give base or base_aspect, not both.");
  if (!args.deck_json && (args.deck?.length || args.your_leader || args.your_base) && !(args.deck?.length && args.your_leader && args.your_base))
    throw new MetaInputError("Your deck needs your_leader, your_base and deck (or deck_json alone).");
  const own = args.deck_json || args.deck?.length ? deckInput({ ...args, leader: args.your_leader, base: args.your_base }) : null;
  const placement = args.placement ?? "top8";
  const want = Math.min(args.lists ?? cap.lists, cap.lists);
  const [w, leader, base] = await Promise.all([
    metaWindow(args, up, opts),
    args.leader?.trim() ? resolveLeader(args.leader, up) : Promise.resolve(null),
    args.base?.trim() ? resolveBase(args.base, up) : Promise.resolve(null),
  ]);
  const f: DecklistFilters = { leader, base, leaderAspect: leaderAspect[0], baseAspect: baseAspect[0], placement };
  const { group, inGroup } = baseGroupFilter(base);
  const page = await decklistPage(w, f, 0, want, up);
  const inBase = page.lists.filter(inGroup);
  const lists = fitNames(inBase, cap.names);
  const { idMap, cards } = await sampleCards(lists, up, cap);
  const sampled = sampleShapes(lists, idMap, cards, w.format);
  const shapes = sampled.flatMap((s) => ("shape" in s ? [s.shape] : []));
  const left = sampled.flatMap((s) => ("missing" in s ? [s.missing] : []));

  let yours: DeckShape | undefined;
  const ownNotes: string[] = [];
  if (own) {
    const known = new Map<string, Card>();
    for (const c of cards.values()) known.set(cardId(c), c);
    const d = await resolveDeck(own, up, known, true);
    const all = [d.input.leader, d.input.base, ...d.input.deck.map((e) => e.id), ...(d.input.sideboard ?? []).map((e) => e.id)];
    const bad = all.filter((x) => !d.cards.has(normId(x)));
    if (bad.length)
      ownNotes.push(
        `Your deck is not shown beside the sample: ${[...new Set(bad.map((x) => d.problems.get(normId(x)) ?? `${normId(x)} not found.`))].join(" ")} check_deck says more.`,
      );
    else yours = deckShape(d.input, d.cards);
  }

  const filters = [
    leader ? `leader ${leader.name}${leader.id ? ` (${leader.id})` : ""}` : "",
    base ? (group ? `base group "${group.label}"` : `base ${base.name}${base.id ? ` (${base.id})` : ""}`) : "",
    leaderAspect.length ? `leaders with ${leaderAspect[0]}` : "",
    baseAspect.length ? `${baseAspect[0]} bases` : "",
    placement === "all" ? "every placement" : `placement ${placement}`,
  ].filter(Boolean);
  const out = [`Deck-shape profile of tournament lists: ${w.description}`, `Filters: ${filters.join("; ")}.`];
  const fetched = page.lists.length;
  const taken = group
    ? `the newest ${plural(fetched, "list")} with ${group.aspect} bases, ${inBase.length} of them in "${group.label}"`
    : `${page.total > fetched ? `the newest ${fetched} of the ${page.total}` : `all ${page.total}`} matching list${page.total === 1 ? "" : "s"}`;
  const limits = [
    page.total > fetched ? (want < cap.lists ? `${want} as asked` : `at most ${want} lists per call`) : "",
    lists.length < inBase.length
      ? `only the newest ${lists.length} fit the ${cap.names} different cards a call looks up; a leader or aspect filter fits more lists of one kind`
      : "",
  ].filter(Boolean);
  const why = limits.length ? ` (${limits.join("; ")})` : "";
  const resolved = left.length
    ? `; ${plural(left.length, "list")} left out because ${left.length === 1 ? "a card" : "cards"} could not be looked up on swu-db (${[...new Set(left.flat())].slice(0, 5).join(", ")})`
    : "";
  if (!lists.length) {
    out.push(`No lists match${group ? ` in "${group.label}"` : ""}.`);
    if (w.current && w.previous)
      out.push(`The current window started ${w.startDate} (${plural(w.days, "day")} ago); try window "previous" ("${w.previous.label}").`);
    else out.push("Widen the filters: another placement, an aspect instead of a leader, or another window.");
    return out.join("\n");
  }
  out.push(`Sample: ${taken}${why}; the profile rests on ${plural(shapes.length, "list")}${resolved}.`);
  if (shapes.length && shapes.length < THIN)
    out.push(
      `Note: only ${plural(shapes.length, "list")}, so a single list moves the median and range; treat them as anecdotes.${why || placement === "all" ? "" : ' Placement "all", a wider aspect filter or another window gives more.'}`,
    );
  out.push(...ownNotes);
  if (!shapes.length) {
    out.push("No list could be profiled: swu-db may be slow or down. Try again shortly.");
    return out.join("\n");
  }
  out.push("", ...profileLines(shapes, yours), "");
  out.push(
    `Key: each line is one number per list over the sample, as check_deck prints it for one deck: median${shapes.length >= QUARTILES_FROM ? ", middle half (the middle 50% of lists)" : ""} and range (lowest to highest)${yours ? '; "yours" is the deck given' : ""}. Play cost is printed cost plus the aspect penalty against each list's own leader and base, without a splash base's epic action. The numbers describe the lists' shape, not their card choices, and are not targets.`,
  );
  out.push(
    "Next: check_deck for your own deck's numbers; compare_deck for card choices against one archetype; get_deckbuilding_guide for how to read them.",
  );
  out.push(META_SOURCE);
  return out.join("\n");
}

// ---- Registration ----------------------------------------------------------------------------

export function registerProfileTool(server: McpServer, up: Upstream, opts: MetaToolOptions = {}): void {
  const cap = PROFILE_CAP;
  server.registerTool(
    "get_deck_profile",
    {
      description: `The shape of real tournament lists, as benchmarks for a deck's check_deck numbers: over a sample of lists (one leader or archetype, an aspect, or the whole field; top-8 finishes by default), the median, middle half and range of main deck and sideboard size, units (ground, space), events, upgrades, turn-1 units (play cost ${EARLY_COST} or less) and the chance of one in the opening hand, the play-cost curve by role, top end (play cost ${TOP_COST}+), units costing ${IMPACT_COST}+, average unit stats against cost x 2 + 2, different main-deck cards and how many run at 3+, 2 and 1 copies, splash targets (off-aspect copies and cards) and how many lists run a splash or Force base. Computed per list as check_deck computes them, so they compare directly; it shows the lists' shape, not their card choices (compare_deck and get_archetype do that). Use it to hold a brew against lists of the same leader or of similar aspects (leader_aspect, base_aspect) without copying them; give your deck (deck_json, or your_leader, your_base and deck) to see its value beside each line.
Profiles the newest ${cap.lists} matching lists per call (lists: fewer; a field-wide sample stops earlier at ${cap.names} different cards) and says how many it rests on; lists with a card it cannot look up are left out and counted. For how to read the numbers: get_deckbuilding_guide.
${META_SOURCE}`,
      inputSchema: toolInput({
        leader: z.string().optional().describe(LEADER_DESC),
        base: z.string().optional().describe('Base card id, base name, or group label ("Vigilance 30 HP")'),
        leader_aspect: z.string().optional().describe('Only leaders with this aspect, e.g. "Command". One aspect: for a pairing, give a leader.'),
        base_aspect: z.string().optional().describe('Only bases of this aspect, e.g. "Vigilance". Not together with base.'),
        placement: z
          .enum(SEARCH_PLACEMENTS)
          .optional()
          .describe('"top8" (default: made a top 8), "winners" (won the tournament) or "all".'),
        lists: z.number().int().min(1).max(cap.lists).optional().describe(`Lists to profile, newest first: default and max ${cap.lists}.`),
        ...windowFields,
        deck_json: z.string().optional().describe("Your deck as a SWUDB JSON export (optional), to show it beside the sample; entries may use names."),
        your_leader: z.string().optional().describe("Your deck's leader (id or name), to show your deck beside the sample; with your_base and deck."),
        your_base: z.string().optional().describe("Your deck's base (id or name)."),
        deck: deckFields.deck.describe("Your deck's main deck (optional), entries as check_deck takes them."),
        sideboard: deckFields.sideboard,
      }),
    },
    async (args) => {
      try {
        return text(await deckProfile(args, up, opts));
      } catch (e) {
        return fail(e);
      }
    },
  );
}
