// MCP tools for the competitive meta, backed by SWU Meta Stats (swumetastats.com).
// Network access goes through the Upstream; formatting is in pure, exported functions.
//
// Workers free plan budget (10 ms CPU, 50 subrequests per request): every tool uses only
// endpoints whose responses parse in about a millisecond or two (/api/archetypes, /api/tierlist,
// /api/archetypes/{leader}/{base}, /api/decklists). /api/matchups is deliberately not used: it
// returns every pairing of actual bases (2 MB for an 18-day window, 6 MB for a four-month one)
// and parsing it alone takes 4-16 ms.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type CardIdResult, type NameRef, resolveCardIds, withId } from "./metacards.ts";
import {
  isBaseGroupLabel,
  MetaInputError,
  type MetaWindow,
  metaGet,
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
    .describe('"Premier" (default) or "Eternal", any case. SWU Meta Stats has no other formats.'),
  window: z
    .string()
    .optional()
    .describe(
      'Meta window (the period since a set release or balance update): "current" (default), "previous", "previous 2" (two back), a set code such as "HMW" (that set\'s latest window), a window label or part of one such as "Homeworlds", or a date inside the window (YYYY-MM-DD). Not together with start_date/end_date.',
    ),
  start_date: z.string().optional().describe("Custom range instead of a window: first day, YYYY-MM-DD."),
  end_date: z.string().optional().describe("Custom range: last day, YYYY-MM-DD (optional; default today)."),
};

interface WindowArgs {
  format?: string;
  window?: string;
  start_date?: string;
  end_date?: string;
}

export interface MetaToolOptions {
  /** Today, for tests. */
  now?: () => Date;
}

function metaWindow(args: WindowArgs, up: Upstream, opts: MetaToolOptions): Promise<MetaWindow> {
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

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Upstream sends some counts as strings ("18"). */
const num = (v: unknown): number => {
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
async function ids(refs: NameRef[], up: Upstream): Promise<Map<string, CardIdResult>> {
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

export function formatMetaRow(r: MetaRow, i: number, windowDecks: number, idMap: Map<string, CardIdResult>): string {
  const base = isBaseGroupLabel(r.baseName) ? r.baseName : withId(r.baseName, idMap);
  const parts = [
    `${i}. ${withId(r.leaderName, idMap)} / ${base}`,
    `${plural(r.decks, "deck")} (${windowDecks ? pct(r.decks / windowDecks) : "?"})`,
    `WR ${pct(r.winRate)} over ${plural(r.matches, "match", "matches")} (${r.wins}-${r.losses}-${r.draws})`,
    `top 8: ${r.top8} (${pct(top8Rate(r))}), ${plural(r.firsts, "win")}`,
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
  /** Why tiers are missing, if they are. */
  tierNote?: string;
  idMap: Map<string, CardIdResult>;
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
  const out = [`Meta: ${v.window.description}`];
  out.push(
    `${v.windowDecks ? `${plural(v.windowDecks, "deck")} in the window. ` : ""}${v.filters.length ? `Filters: ${v.filters.join("; ")}. ` : ""}Ranked by ${sortText[v.sort]}.`,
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
      out.push(formatMetaRow(r, v.offset + i + 1, v.windowDecks, v.idMap));
    });
  }
  const note = v.windowDecks ? thinWindowNote(v.window, v.windowDecks) : null;
  if (note) out.push(note);
  out.push(
    "Key: deck % = share of all decks in the window; WR = matches won / matches played (W-L-D, draws count as not won); top 8 = decks that made a top 8 (% of the archetype's decks), wins = tournaments won; tier = KyberScore tier for the whole window (lower is better) and its trend. Plain bases are grouped by aspect and HP (\"Vigilance 30 HP\"); special bases are named.",
  );
  if (v.tierNote) out.push(v.tierNote);
  if (page.length)
    out.push(
      'Next: get_archetype with the leader id and the base exactly as shown (e.g. leader "' +
        (v.idMap.get(page[0].leaderName)?.id ?? page[0].leaderName) +
        `", base "${page[0].baseName}") for its card choices, matchups and best finishes; search_decklists for complete lists.`,
    );
  return out.join("\n");
}

// ---- Registration ----------------------------------------------------------------------------

const PLACEMENT_DESC =
  'Count only decks that finished: "all" (default), "top8", "top16", "top32" or "winners" (tournament winners).';

export function registerMetaTools(server: McpServer, up: Upstream, opts: MetaToolOptions = {}): void {
  server.registerTool(
    "get_meta",
    {
      description: `What is winning in competitive Star Wars: Unlimited right now: the top archetypes (leader + base) of a meta window with deck count and meta share, match win rate and record, top-8 count and rate, tournament wins, and SWU Meta Stats' KyberScore tier and trend. Every leader comes with its card id. Use it first when building or judging a deck for tournament play, to see the field and how a leader performs; then get_archetype (one leader + base: card choices, matchups, best lists), get_matchups (one archetype against the field) or search_decklists (complete tournament lists, ready for check_deck). Card details come from get_card / search_cards.
Bases: plain bases are grouped by aspect and HP ("Vigilance 30 HP", "Command 27 HP - Splash", "Cunning 28 HP - Force"); bases with their own text are named ("Data Vault").
Ranking (sort): "share" (default, most played first), "win_rate", "top8_rate" or "kyberscore". Rankings by a rate hide archetypes with fewer than min_decks decks (default 5; 1 for share) so one lucky deck does not top the list; the output says how many were hidden.
Filters: placement, leader_aspect (leaders with all the given aspects), base_aspect, search (part of a leader or base name), window or start_date/end_date, format. The current window can be only days old; the output says when the sample is thin and how to ask for the previous window.
${META_SOURCE}`,
      inputSchema: z.object({
        ...windowFields,
        sort: z.enum(META_SORTS).optional().describe('Ranking, default "share". See the description.'),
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
          placement ? `placement ${placement} (deck counts and records cover only those decks)` : "",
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
            tierNote: tier.rows ? undefined : `Tiers are missing: ${tier.error}`,
            idMap: await ids(refs, up),
          }),
        );
      } catch (e) {
        return fail(e);
      }
    },
  );
}
