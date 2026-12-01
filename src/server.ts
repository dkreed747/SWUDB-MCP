// MCP tool registrations. Kept free of Worker-only imports so tests can build the server in Node.
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  analyzeDeck,
  FORMATS,
  formatCard,
  formatPrintings,
  groupPrintings,
  normId,
  parseDeckJson,
  parseId,
  printingLabel,
  tokensOf,
  useLegalReprints,
  type Card,
  type DeckInput,
  type Printings,
} from "./deck.ts";
import { registerMechanicsTool } from "./mechanics.ts";
import { registerMetaTools } from "./metatools.ts";
import { formatSets, type SetInfo } from "./sets.ts";
import {
  ApiError,
  api,
  asCards,
  checkLegality,
  getCard,
  otherPrintings,
  resolveDeck,
  searchCards,
  tokensFor,
  type Upstream,
} from "./swudb.ts";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const fail = (e: unknown) => ({
  content: [{ type: "text" as const, text: `Error: ${e instanceof Error ? e.message : String(e)}` }],
  isError: true,
});

const SYNTAX = `Query syntax (swu-db.com), terms are ANDed by default:
name:"Darth Vader" or a bare word | t:"When Played" (rules text) | type:unit|event|upgrade|leader|base
a:<letters> aspects: b=Vigilance g=Command r=Aggression y=Cunning w=Heroism k=Villainy (a:rk = Aggression+Villainy; aspect:command also works; a<=rk style comparisons find cards playable in those aspects)
tr:Jedi (trait) | k:sentinel (keyword) | ar:ground|space | r:c|u|r|l|s (rarity) | s:sor (set) | is:unique
c, p, h (cost, power, HP) with = != > < >= <=, e.g. c<=2 p>=3
format:premier | suspended:premier | v:all (include variant printings)
or, -negation, parentheses: type:unit -tr:droid (c<=2 or k:ambush)`;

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
  const server = new McpServer({ name: "swu-db", version: "1.0.0" });

  server.registerTool(
    "search_cards",
    {
      description: `Search Star Wars: Unlimited cards. Returns id, name, type, aspects, cost, power/HP, arena, traits, rarity, price and rules text.\n${SYNTAX}`,
      inputSchema: z.object({
        query: z.string().describe("swu-db search query, e.g. 'a:rk type:unit c<=3 k:raid'"),
        order: z
          .enum(["name", "setnumber", "power", "cost", "hp", "type", "rarity", "traits", "aspects", "artist", "arenas", "price"])
          .optional(),
        dir: z.enum(["asc", "desc"]).optional(),
        limit: z.number().int().min(1).max(60).optional().describe("Default 20"),
        offset: z.number().int().min(0).optional(),
        include_text: z.boolean().optional().describe("Include rules text (default true)"),
        all_printings: z
          .boolean()
          .optional()
          .describe(
            "List every printing (reprints in other sets, and variants with v:all) as its own row. Default false: printings of the same card share one row that lists the other ids, and limit/offset count those rows.",
          ),
      }),
    },
    async ({ query, order, dir, limit, offset, include_text, all_printings }) => {
      try {
        const all = await searchCards(query, order, dir, up);
        if (!all.length) return text(`No cards matched: ${query}`);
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
        "Get one card in full by id (e.g. 'SOR_010') or by exact name. Includes both sides, epic action, prices and art URLs.",
      inputSchema: z.object({
        id: z.string().optional().describe("Set and number, e.g. 'SOR_010' or 'jtl-106'"),
        name: z.string().optional().describe("Card name, used when id is not given"),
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
          groups = groupPrintings(await searchCards(`name:"${name.replace(/"/g, "")}"`, "setnumber", undefined, up));
          tokens = tokensFor(
            groups.slice(0, 8).map((g) => g.card),
            up,
          );
        } else {
          return fail(new Error("Provide id or name."));
        }
        if (!groups.length) return fail(new Error(`Card not found: ${id ?? name}.`));
        const made = await tokens;
        const more = groups.length > 8 ? `${groups.length} cards matched, showing the first 8; use an id or search_cards for the rest.\n\n` : "";
        return text(
          more +
          groups
            .slice(0, 8)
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
      description: "List all Star Wars: Unlimited sets with their codes, card counts and release dates.",
      inputSchema: z.object({}),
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

  const entry = z.object({
    id: z.string().optional().describe("Card id, e.g. 'SOR_095'; a name works too: 'Name', 'Name, Subtitle' or 'Name | Subtitle', any case"),
    name: z
      .string()
      .optional()
      .describe("Card name instead of id, e.g. 'Battlefield Marine' or 'Leia Organa, These are My Friends'"),
    count: z.number().int().min(1),
  });

  server.registerTool(
    "check_deck",
    {
      description:
        "Validate and analyze a Premier deck: legality (50+ cards, max 3 copies, sideboard <= 10), aspect penalties against leader+base, cost curve, type/arena/keyword/trait breakdown and price. Ends with JSON ready to import into SWUDB. Pass either deck_json (a SWUDB JSON export) or leader/base/deck.",
      inputSchema: z.object({
        deck_json: z.string().optional().describe("SWUDB deck JSON export, as text"),
        name: z.string().optional(),
        leader: z.string().optional().describe("Leader card id, e.g. 'HMW_010'; a name works too: 'Name', 'Name, Subtitle' or 'Name | Subtitle', any case"),
        base: z
          .string()
          .optional()
          .describe("Base card id, e.g. 'HMW_024'; a name works too: 'Name', 'Name, Subtitle' or 'Name | Subtitle', any case (a base name alone is enough, e.g. 'Sundari')"),
        deck: z.array(entry).optional(),
        sideboard: z.array(entry).optional(),
        format: z
          .enum(FORMATS)
          .optional()
          .describe(
            "Card pool to check against: 'premier' (default; rotation and Premier suspensions) or 'eternal' (every set, minus Eternal suspensions). Deck-building limits are the same in both.",
          ),
      }),
    },
    async (args) => {
      try {
        let input: DeckInput;
        if (args.deck_json) {
          input = parseDeckJson(args.deck_json);
          if (args.name) input.name = args.name;
        } else {
          if (!args.leader || !args.base || !args.deck?.length)
            return fail(new Error("Provide deck_json, or leader, base and deck."));
          const list = (es: { id?: string; name?: string; count: number }[] = []) =>
            es.map((e) => {
              const id = e.id?.trim() || e.name?.trim();
              if (!id) throw new Error(`Each card entry needs an id or a name: ${JSON.stringify(e)}.`);
              return { id, count: e.count };
            });
          input = { name: args.name, leader: args.leader, base: args.base, deck: list(args.deck), sideboard: list(args.sideboard) };
        }
        const deck = await resolveDeck(input, up);
        const legality = await checkLegality([...deck.cards.values()], args.format ?? "premier", up);
        useLegalReprints(deck.input, deck.named, deck.cards, legality);
        return text(analyzeDeck(deck.input, deck.cards, legality, deck.problems));
      } catch (e) {
        return fail(e);
      }
    },
  );

  registerMetaTools(server, up, { plan });
  registerMechanicsTool(server, up);

  return server;
}
