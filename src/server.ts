// MCP tool registrations. Kept free of Worker-only imports so tests can build the server in Node.
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { deckFields, deckInput, toolInput } from "./schema.ts";
import {
  analyzeDeck,
  baseName,
  candidate,
  FORMATS,
  formatCard,
  formatPrintings,
  groupPrintings,
  normId,
  parseId,
  pickBySubtitle,
  normName,
  printingLabel,
  tokensOf,
  useLegalReprints,
  type Card,
  type Printings,
} from "./deck.ts";
import { registerCompareTool } from "./compare.ts";
import { registerDiffTool } from "./diff.ts";
import { mainSets, registerMechanicsTool } from "./mechanics.ts";
import { registerMetaTools } from "./metatools.ts";
import { registerProfileTool } from "./profile.ts";
import { formatSets, type SetInfo } from "./sets.ts";
import { GUIDE_TOOL, registerSkill } from "./skill.ts";
import {
  ApiError,
  api,
  asCards,
  catalogNames,
  checkLegality,
  didYouMean,
  getCard,
  nameTerm,
  otherPrintings,
  resolveDeck,
  searchCards,
  tokensFor,
  type Upstream,
} from "./swudb.ts";
import { VERSION } from "./version.ts";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const fail = (e: unknown) => ({
  content: [{ type: "text" as const, text: `Error: ${e instanceof Error ? e.message : String(e)}` }],
  isError: true,
});

const SYNTAX = `Query syntax (swu-db.com), terms are ANDed by default:
name:"Darth Vader" or a bare word (name contains it; subtitles are not searched) | t:"When Played" (rules text) | type:unit|event|upgrade|leader|base|token
a:<letters> aspects: b=Vigilance g=Command r=Aggression y=Cunning w=Heroism k=Villainy (a:rk = Aggression+Villainy; aspect:command also works; a<=rk finds cards whose aspects are all among r and k)
tr:Jedi (trait) | k:sentinel (keyword) | ar:ground|space | r:c|u|r|l|s (rarity) | s:sor (set) | is:unique | is:vanilla (no abilities) | is:reprint, not:reprint (first printed in another set)
c, p, h, pc (cost, power, HP, piloting cost) with = != > < >= <=, e.g. c<=2 p>=3
format:premier|eternal|future (future: Premier once the next set releases) | suspended:premier | v:all (include variant printings)
or, -negation, parentheses: type:unit -tr:droid (c<=2 or k:ambush). Inside an or group, keep quotes and apostrophes out of values (swu-db then drops terms or returns nothing): name:koba, not name:"A'Koba".`;

/**
 * Sent once at initialization: the map of which tool does what. Clients may not show it to the
 * model, so every description stands on its own; this only saves reading all of them.
 */
export function instructions(plan: Plan): string {
  return [
    "Star Wars: Unlimited deckbuilding. Card ids (SOR_010) are shared by every tool.",
    "Cards and rules (swu-db.com): search_cards finds cards, get_card reads one in full, list_sets lists sets and Premier status, get_mechanics explains a set's keywords and tokens, check_deck validates and analyses a deck (rotation and suspensions), diff_decks diffs two decks.",
    `Tournament meta (SWU Meta Stats, from Melee.gg results): what is played and wins. Usual chain: get_meta (the field) -> get_archetype (one leader + base's card choices) -> search_decklists (real lists, also by card; full: true gives check_deck arguments) -> check_deck; compare_deck holds a deck against its archetype's tournament decks${plan === "paid" ? ", get_deck_profile its numbers against real lists' shape" : ""}. Also get_matchups (one archetype against the field)${plan === "paid" ? ", get_matchup_table (the top archetypes against each other)" : ""} and get_card_usage (how widely cards are played).`,
    `Before building, tuning or judging a deck, read ${GUIDE_TOOL} once.`,
  ].join("\n");
}

const TYPES = ["unit", "event", "upgrade", "leader", "base", "token"];
const FORMAT_VALUES = ["premier", "eternal", "future"];

/** Bare values of `fields` in the query's positive terms (not after "-", not quoted), as written. */
function termValues(query: string, fields: string[]): { field: string; value: string }[] {
  const re = new RegExp(`(?:^|[\\s(])(${fields.join("|")}):([A-Za-z0-9]+)(?=$|[\\s)])`, "gi");
  return [...query.matchAll(re)].map((m) => ({ field: m[1], value: m[2] }));
}

/**
 * Why a search that found nothing may have found nothing, when the query itself says so: a set
 * code swu-db does not have (checked against its set list: one cached request, made only here),
 * or a type or format value that is not one. "" when nothing explains it. Valid queries that
 * simply match no card get no hint.
 */
export async function emptyHints(query: string, up: Upstream): Promise<string> {
  const hints: string[] = [];
  const codes = termValues(query, ["s", "set"]);
  if (codes.length) {
    try {
      const json = await api("/sets", up);
      const sets: SetInfo[] = Array.isArray(json) ? json : (json?.data ?? []);
      const known = new Set(sets.map((x) => x.setId.toUpperCase()));
      const unknown = [...new Set(codes.map((c) => c.value.toUpperCase()))].filter((c) => !known.has(c));
      if (sets.length && unknown.length) {
        const main = mainSets(sets)
          .map((x) => x.id)
          .join(", ");
        hints.push(
          `Unknown set code${unknown.length > 1 ? "s" : ""} ${unknown.map((c) => `"${c}"`).join(", ")}: swu-db has no such set. Main sets: ${main}. list_sets lists every set.`,
        );
      }
    } catch {
      /* no hint without the set list */
    }
  }
  const types = termValues(query, ["type", "ty"]).filter((x) => !TYPES.includes(x.value.toLowerCase()));
  if (types.length)
    hints.push(`${types.map((x) => `${x.field}:${x.value}`).join(", ")} is not a card type; type takes ${TYPES.join(", ")} (singular).`);
  const formats = termValues(query, ["format", "suspended"]).filter((x) => !FORMAT_VALUES.includes(x.value.toLowerCase()));
  if (formats.length)
    hints.push(`${formats.map((x) => `${x.field}:${x.value}`).join(", ")} is not a format; use ${FORMAT_VALUES.join(", ")}.`);
  return hints.length ? `\n${hints.join("\n")}` : "";
}

/** Cards get_card shows in full for one name; the rest are listed by id. */
const SHOWN = 8;
/** Cards past SHOWN listed by id before the list is cut short. */
const LISTED = 40;

/**
 * get_card's order for a bare name, which matches every card whose name contains it: cards named
 * exactly that first ("Han Solo" before "Han Solo's Blaster"), leaders first among them (one per
 * deck, and what the meta tools ask for), otherwise swu-db's set and number order. Stable.
 */
export function byNameMatch(name: string, groups: Printings[]): Printings[] {
  const q = normName(name);
  const rank = (g: Printings) => (normName(g.card.Name) === q ? 0 : 2) + (g.card.Type === "Leader" ? 0 : 1);
  return groups
    .map((g, i) => ({ g, i }))
    .sort((a, b) => rank(a.g) - rank(b.g) || a.i - b.i)
    .map((x) => x.g);
}

/** The head line naming the matches get_card does not show in full, or "" when all are shown. */
export function hiddenMatches(groups: Printings[]): string {
  if (groups.length <= SHOWN) return "";
  const rest = groups.slice(SHOWN);
  const listed = rest.slice(0, LISTED).map((g) => candidate(g.card));
  const more = rest.length > LISTED ? `; and ${rest.length - LISTED} more (narrow the name or use search_cards)` : "";
  return `${groups.length} cards matched; the first ${SHOWN} are shown in full below (exact name first, leaders first). The other ${rest.length}, by id for get_card: ${listed.join("; ")}${more}.\n\n`;
}

/**
 * Deployment mode. "free" fits the Workers free plan (10 ms CPU, 50 subrequests per request);
 * "paid" adds tools that need the paid plan's limits.
 */
export type Plan = "free" | "paid";

/**
 * The SWU_PLAN variable as a Plan: "paid" in any case and spacing is paid; unset, empty or
 * anything else is free, so a misconfigured deploy can never exceed the free plan's limits.
 */
export function parsePlan(value: unknown): Plan {
  return typeof value === "string" && value.trim().toLowerCase() === "paid" ? "paid" : "free";
}

export interface ServerOptions {
  /** Default "free". */
  plan?: Plan;
}

export function createServer(up: Upstream, opts: ServerOptions = {}) {
  const plan = opts.plan ?? "free";
  const server = new McpServer({ name: "swu-db", version: VERSION }, { instructions: instructions(plan) });

  server.registerTool(
    "search_cards",
    {
      description: `Find Star Wars: Unlimited cards by name, rules text, type, aspects, stats, traits, keywords, set or format legality. One row per card: id, name, type, aspects, cost, power/HP, arena (where swu-db lists one), traits, rarity, market price and rules text; reprints share a row ("also printed as ...", see all_printings), variant printings are labelled, tokens are cards too (name:beast). For one card in full use get_card; to validate a deck use check_deck, which checks legality itself; for what tournament decks actually run, get_card_usage or get_archetype.
${SYNTAX}`,
      inputSchema: toolInput({
        query: z.string().describe("swu-db search query, e.g. 'a:rk type:unit c<=3 k:raid'"),
        order: z
          .enum(["name", "setnumber", "power", "cost", "hp", "type", "rarity", "traits", "aspects", "artist", "arenas", "price"])
          .optional(),
        dir: z.enum(["asc", "desc"]).optional(),
        limit: z.number().int().min(1).max(60).optional().describe("Rows per page, default 20"),
        offset: z.number().int().min(0).optional().describe("Rows to skip, for the next page"),
        include_text: z
          .boolean()
          .optional()
          .describe('Include rules text (default true). "(no rules text)" then means the card has no abilities.'),
        all_printings: z
          .boolean()
          .optional()
          .describe(
            "List every printing (reprints in other sets, and variants with v:all) as its own row. Default false: printings of the same card share one row that lists the other ids, and the match count, limit and offset count those rows.",
          ),
      }, { q: 'the search goes in "query"' }),
    },
    async ({ query, order, dir, limit, offset, include_text, all_printings }) => {
      try {
        const all = await searchCards(query, order, dir, up);
        if (!all.length) return text(`No cards matched: ${query}${await emptyHints(query, up)}`);
        // Merged over the whole result set, so paging by rows never splits or repeats a card.
        const rows: Printings[] = all_printings ? all.map((card) => ({ card, others: [] })) : groupPrintings(all);
        const merged =
          rows.length < all.length
            ? ` (${all.length} printings; reprints of one card share a row, all_printings lists each)`
            : "";
        const start = offset ?? 0;
        const page = rows.slice(start, start + (limit ?? 20));
        if (!page.length) return text(`${rows.length} match(es) for "${query}"${merged}; offset ${start} is past the end.`);
        const head = `${rows.length} match(es) for "${query}"${merged}, showing ${start + 1}-${start + page.length}`;
        return text([head, ...page.map((r) => formatPrintings(r, include_text ?? true))].join("\n"));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "get_card",
    {
      description:
        "One card in full: rules text of both sides, epic action, keywords, market and low price, art URLs, its other printings (variants labelled), and the stats and text of tokens its text creates or gives (tokens have no price). By id: one card or token. By name, any case: \"Name, Subtitle\" or \"Name | Subtitle\" gives that card; a name alone gives every card whose name contains it, 8 in full and the rest by id (\"Han Solo\" gives each Han Solo; take the id of the one you mean). To find cards by what they do, use search_cards.",
      inputSchema: toolInput({
        id: z.string().optional().describe("Card or token id, e.g. 'SOR_010', 'jtl-106' or 'HMW_T03'"),
        name: z
          .string()
          .optional()
          .describe(
            "Used when id is not given: 'Name, Subtitle' or 'Name | Subtitle' for one card (e.g. 'Han Solo, Worth the Risk'), or a name or part of one, which may match several cards",
          ),
      }),
    },
    async ({ id, name }) => {
      try {
        let groups: Printings[];
        // Tokens the shown cards create or give: one more (cached) search, run alongside the rest.
        let tokens: Promise<Card[]>;
        if (id) {
          const p = parseId(id);
          if (!p) return fail(new Error(`Could not read card id "${id}". Use SET_NUMBER, e.g. SOR_010.`));
          let cards: Card[];
          try {
            cards = await getCard(p, up);
          } catch (e) {
            // Unknown set or number: 404 {"error": "No card found for that set and card number."}
            if (e instanceof ApiError && e.status === 404) return fail(new Error(`Card ${normId(id)} not found.`));
            throw e;
          }
          tokens = tokensFor(cards, up);
          // One extra (cached) search lists the card's reprints in other sets.
          groups = await Promise.all(cards.map(async (card) => ({ card, others: await otherPrintings(card, up) })));
        } else if (name) {
          if (/[,|]/.test(name)) {
            // "Name, Subtitle" or "Name | Subtitle": swu-db's name: never searches subtitles, so
            // search the name part and match the whole text here.
            const r = pickBySubtitle(name, await searchCards(nameTerm(baseName(name)), "setnumber", undefined, up));
            if ("problem" in r) return fail(new Error(r.unknown ? r.problem + didYouMean(name, await catalogNames(up)) : r.problem));
            groups = groupPrintings(r.cards);
          } else {
            groups = byNameMatch(name, groupPrintings(await searchCards(`name:"${name.replace(/"/g, "")}"`, "setnumber", undefined, up)));
          }
          tokens = tokensFor(
            groups.slice(0, SHOWN).map((g) => g.card),
            up,
          );
        } else {
          return fail(new Error("Provide id or name."));
        }
        // By name only: one more (cached) request for swu-db's name list, to offer close names.
        if (!groups.length) return fail(new Error(`Card not found: ${id ?? name}.${name ? didYouMean(name, await catalogNames(up)) : ""}`));
        const made = await tokens;
        return text(
          hiddenMatches(groups) +
          groups
            .slice(0, SHOWN)
            .map(({ card: c, others }) => {
              const extra = [
                c.Keywords?.length ? `Keywords: ${c.Keywords.join(", ")}` : "",
                others.length ? `Also printed as: ${others.map(printingLabel).join(", ")}` : "",
                c.LowPrice ? `Low price: $${c.LowPrice}` : "",
                c.FrontArt ? `Art: ${c.FrontArt}` : "",
                c.BackArt ? `Back art: ${c.BackArt}` : "",
              ].filter(Boolean);
              // Indented one level under the card: "    Token: HMW_T03 | Beast | ...".
              const toks = tokensOf(c, made).map((t) => `Token: ${formatCard(t, true).replace(/\n/g, "\n    ")}`);
              return [formatCard(c, true), ...[...extra, ...toks].map((x) => `    ${x}`)].join("\n");
            })
            .join("\n\n"),
        );
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "list_sets",
    {
      description:
        "Every Star Wars: Unlimited set code (for s: in search_cards and set in get_mechanics) with name, card count and release date: main sets oldest first, each marked Premier legal, legal except N cards (suspended), not Premier legal, or unclear (X of Y cards legal), or unmarked with a note when legality could not be looked up; then promo and special sets.",
      inputSchema: toolInput({}),
    },
    async () => {
      try {
        // Per-set Premier status comes from one (cached) search for every card not legal in
        // Premier; if that search fails the list is still given, without the status.
        const [json, notLegal] = await Promise.all([
          api("/sets", up),
          api(`/cards/search?${new URLSearchParams({ q: "-format:premier" })}`, up).then(
            (r) => {
              const m = new Map<string, number>();
              for (const c of asCards(r)) m.set(c.Set, (m.get(c.Set) ?? 0) + 1);
              return m;
            },
            () => undefined,
          ),
        ]);
        const sets: SetInfo[] = Array.isArray(json) ? json : (json?.data ?? []);
        return text(formatSets(sets, notLegal));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "check_deck",
    {
      description: `Validate and analyse a Premier deck (or Eternal: format). Verdict first: LEGAL; ILLEGAL, naming each problem (a card rotated out of Premier or suspended, more than 3 copies across main deck and sideboard, under 50 cards, sideboard over 10, a card that cannot go where it is, an unknown or ambiguous name with the ids to use instead); or NOT FULLY CHECKED when the legality lookup failed (call again). Then aspect penalties against leader + base; a splash base's epic action (one card ignores an aspect penalty, once per game) and a Force base's text, stated as facts; the off-aspect main-deck cards as splash targets (with a splash base, those its epic action can cover, the others apart), with the chance of having drawn one by rounds 3 and 5; cost curve (printed, and by play cost including aspect penalties: ground and space units, events, upgrades), type/arena/trait breakdown, keywords (the card's own apart from those its text only grants or gains on a condition), turn-1 units (play cost 2 or less) with the chance of one in the opening 6 and after one mulligan, top end (play cost 7+), copies (different cards, how many at 3x, 2x and 1x, the chance of having drawn a copy of a 3-, 2- or 1-of by rounds 3 and 5, and the 1-ofs and 2-ofs by play cost), each unit's power + HP against printed cost x 2 + 2 and its average over unit copies (a heuristic that ignores abilities), each unit costing 4+ listed with its stats difference and the kinds of ability its text shows (When Played, When Defeated, On Attack, Action, other trigger labels as written, its keywords, keywords only granted or conditional, constant ability; a text scan, not a verdict), market price for main deck and sideboard, and JSON to import into SWUDB. Not checked: leader or base text that changes deck-building rules. For how to read these numbers and build with them: get_deckbuilding_guide.
Give deck_json (a pasted SWUDB JSON export) or leader, base and deck (and sideboard). Every card may be an id or a name, any case: "Name", "Name, Subtitle" or "Name | Subtitle"; a base by its name alone ("Sundari"). No need to pre-filter cards with format:premier. search_decklists with full: true gives tournament lists as ready check_deck arguments.`,
      inputSchema: toolInput({
        ...deckFields,
        format: z
          .enum(FORMATS)
          .optional()
          .describe(
            "Card pool to check against: 'premier' (default; rotation and Premier suspensions) or 'eternal' (every set, minus Eternal suspensions). Deck-building limits are the same in both.",
          ),
        include_text: z
          .boolean()
          .optional()
          .describe(
            "Print each main deck and sideboard card's rules text under its row (default false), to judge cards' roles without a get_card call each. Makes the output several times longer.",
          ),
      }),
    },
    async (args) => {
      try {
        const deck = await resolveDeck(deckInput(args), up);
        const legality = await checkLegality([...deck.cards.values()], args.format ?? "premier", up);
        useLegalReprints(deck.input, deck.named, deck.cards, legality);
        return text(analyzeDeck(deck.input, deck.cards, legality, deck.problems, { includeText: args.include_text }));
      } catch (e) {
        return fail(e);
      }
    },
  );

  registerCompareTool(server, up, { plan });
  // Paid mode only: its CPU time does not reliably fit the free plan (see profile.ts).
  if (plan === "paid") registerProfileTool(server, up, { plan });
  registerDiffTool(server, up);
  registerMetaTools(server, up, { plan });
  registerMechanicsTool(server, up);
  registerSkill(server);

  return server;
}
