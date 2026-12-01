import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import {
  analyzeDeck,
  cardId,
  formatCard,
  normId,
  parseDeckJson,
  parseId,
  type Card,
  type DeckInput,
} from "./deck.ts";

const API = "https://api.swu-db.com";
const CACHE_TTL = 6 * 60 * 60; // seconds
const UA = "swu-mcp/1.0 (personal deck-building connector)";

class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** GET JSON from swu-db with edge caching where the Cache API is available. */
async function api(path: string, ctx?: ExecutionContext): Promise<any> {
  const url = `${API}${path}`;
  const key = new Request(url);
  let cache: Cache | undefined;
  try {
    cache = (caches as any).default as Cache;
    const hit = await cache.match(key);
    if (hit) return await hit.json();
  } catch {
    cache = undefined;
  }
  const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
  const body = await res.text();
  if (!res.ok) throw new ApiError(res.status, `swu-db ${res.status}: ${body.slice(0, 200)}`);
  let json: any;
  try {
    json = JSON.parse(body);
  } catch {
    throw new ApiError(502, `swu-db returned non-JSON: ${body.slice(0, 200)}`);
  }
  if (cache) {
    const put = cache.put(
      key,
      new Response(body, {
        headers: { "Content-Type": "application/json", "Cache-Control": `max-age=${CACHE_TTL}` },
      }),
    );
    if (ctx) ctx.waitUntil(put.catch(() => {}));
  }
  return json;
}

function asCards(json: any): Card[] {
  if (Array.isArray(json)) return json;
  if (Array.isArray(json?.data)) return json.data;
  if (json && typeof json === "object" && json.Name) return [json];
  return [];
}

async function searchCards(q: string, order?: string, dir?: string, ctx?: ExecutionContext) {
  const p = new URLSearchParams({ q });
  if (order) p.set("order", order);
  if (dir) p.set("dir", dir);
  try {
    return asCards(await api(`/cards/search?${p}`, ctx));
  } catch (e) {
    // No matches is 200 {total_cards: 0, data: []}; an empty q is a 400.
    if (e instanceof ApiError && (e.status === 404 || e.status === 400)) return [];
    // A query swu-db cannot parse (e.g. unbalanced parentheses) comes back as 502 "Internal server error".
    if (e instanceof ApiError && e.status >= 500)
      throw new ApiError(e.status, `${e.message} (swu-db could not run this query; check the query syntax)`);
    throw e;
  }
}

/** Resolve ids by fetching whole sets (few requests), then single cards for variants. */
async function resolveCards(ids: string[], ctx?: ExecutionContext): Promise<Map<string, Card>> {
  const found = new Map<string, Card>();
  const wanted = new Map<string, { set: string; num: number }>();
  for (const raw of ids) {
    const p = parseId(raw);
    if (p) wanted.set(normId(raw), p);
  }
  const sets = [...new Set([...wanted.values()].map((w) => w.set))];
  await Promise.all(
    sets.map(async (set) => {
      try {
        for (const c of asCards(await api(`/cards/${set.toLowerCase()}`, ctx))) {
          const id = cardId(c);
          if (wanted.has(id)) found.set(id, c);
        }
      } catch {
        /* fall through to single lookups */
      }
    }),
  );
  const missing = [...wanted.entries()].filter(([id]) => !found.has(id)).slice(0, 25);
  await Promise.all(
    missing.map(async ([id, w]) => {
      try {
        const [c] = asCards(await api(`/cards/${w.set.toLowerCase()}/${w.num}`, ctx));
        if (c) found.set(id, c);
      } catch {
        /* reported as not found by the analyzer */
      }
    }),
  );
  return found;
}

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

function createServer(ctx?: ExecutionContext) {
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
      }),
    },
    async ({ query, order, dir, limit, offset, include_text }) => {
      try {
        const all = await searchCards(query, order, dir, ctx);
        if (!all.length) return text(`No cards matched: ${query}`);
        const start = offset ?? 0;
        const page = all.slice(start, start + (limit ?? 20));
        if (!page.length) return text(`${all.length} match(es) for "${query}"; offset ${start} is past the end.`);
        const head = `${all.length} match(es) for "${query}", showing ${start + 1}-${start + page.length}`;
        return text([head, ...page.map((c) => formatCard(c, include_text ?? true))].join("\n"));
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
        let cards: Card[] = [];
        if (id) {
          const p = parseId(id);
          if (!p) return fail(new Error(`Could not read card id "${id}". Use SET_NUMBER, e.g. SOR_010.`));
          try {
            cards = asCards(await api(`/cards/${p.set.toLowerCase()}/${p.num}`, ctx));
          } catch (e) {
            // Unknown set or number: 404 {"error": "No card found for that set and card number."}
            if (e instanceof ApiError && e.status === 404) return fail(new Error(`Card ${normId(id)} not found.`));
            throw e;
          }
        } else if (name) {
          cards = await searchCards(`name:"${name.replace(/"/g, "")}"`, "setnumber", undefined, ctx);
        } else {
          return fail(new Error("Provide id or name."));
        }
        if (!cards.length) return fail(new Error(`Card not found: ${id ?? name}.`));
        const more = cards.length > 8 ? `${cards.length} cards matched, showing the first 8; use an id or search_cards for the rest.\n\n` : "";
        return text(
          more +
          cards
            .slice(0, 8)
            .map((c) => {
              const extra = [
                c.Keywords?.length ? `Keywords: ${c.Keywords.join(", ")}` : "",
                c.LowPrice ? `Low price: $${c.LowPrice}` : "",
                c.FrontArt ? `Art: ${c.FrontArt}` : "",
                c.BackArt ? `Back art: ${c.BackArt}` : "",
              ].filter(Boolean);
              return [formatCard(c, true), ...extra.map((x) => `    ${x}`)].join("\n");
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
        const json = await api("/sets", ctx);
        const sets: any[] = Array.isArray(json) ? json : (json?.data ?? []);
        return text(
          sets
            .map((s) => `${s.setId} | ${s.fullName} | ${s.numberCards ?? "?"} cards | ${s.releaseDate ?? "?"}`)
            .join("\n") || "No sets returned.",
        );
      } catch (e) {
        return fail(e);
      }
    },
  );

  const entry = z.object({
    id: z.string().describe("Card id, e.g. 'SOR_095'"),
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
        leader: z.string().optional().describe("Leader card id"),
        base: z.string().optional().describe("Base card id"),
        deck: z.array(entry).optional(),
        sideboard: z.array(entry).optional(),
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
          input = { name: args.name, leader: args.leader, base: args.base, deck: args.deck, sideboard: args.sideboard };
        }
        const ids = [input.leader, input.base, ...input.deck.map((e) => e.id), ...(input.sideboard ?? []).map((e) => e.id)];
        const cards = await resolveCards(ids, ctx);
        return text(analyzeDeck(input, cards));
      } catch (e) {
        return fail(e);
      }
    },
  );

  return server;
}

export default {
  fetch(request: Request, env: unknown, ctx: ExecutionContext) {
    const url = new URL(request.url);
    if (url.pathname === "/") {
      return new Response("SWU deck-building MCP server. Connect an MCP client to /mcp", {
        headers: { "Content-Type": "text/plain" },
      });
    }
    return createMcpHandler(() => createServer(ctx))(request, env as any, ctx);
  },
} satisfies ExportedHandler;
