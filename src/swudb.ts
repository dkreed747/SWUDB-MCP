// Client for the swu-db.com card API. All network access goes through the Upstream passed in.
import {
  cardId,
  groupPrintings,
  namesToken,
  normId,
  parseId,
  printingKey,
  refNumber,
  tokenNames,
  type Card,
  type CardRef,
} from "./deck.ts";
import { ApiError, getJson, TimeoutError, type Upstream } from "./upstream.ts";

export { ApiError, TimeoutError, type Upstream } from "./upstream.ts";

export const API = "https://api.swu-db.com";
export const CACHE_TTL = 6 * 60 * 60; // seconds

/** GET JSON from swu-db with edge caching where a cache is available. */
export function api(path: string, up: Upstream): Promise<any> {
  return getJson(`${API}${path}`, up, { name: "swu-db", host: "swu-db.com", ttl: CACHE_TTL });
}

export function asCards(json: any): Card[] {
  if (Array.isArray(json)) return json;
  if (Array.isArray(json?.data)) return json.data;
  if (json && typeof json === "object" && json.Name) return [json];
  return [];
}

export async function searchCards(q: string, order: string | undefined, dir: string | undefined, up: Upstream) {
  const p = new URLSearchParams({ q });
  if (order) p.set("order", order);
  if (dir) p.set("dir", dir);
  try {
    return asCards(await api(`/cards/search?${p}`, up));
  } catch (e) {
    // No matches is 200 {total_cards: 0, data: []}; an empty q is a 400.
    if (e instanceof ApiError && (e.status === 404 || e.status === 400)) return [];
    // A query swu-db cannot parse (e.g. unbalanced parentheses) comes back as 502 "Internal server error".
    if (e instanceof ApiError && e.status >= 500)
      throw new ApiError(e.status, `${e.message} (swu-db could not run this query; check the query syntax)`);
    throw e;
  }
}

/**
 * The card's other normal printings (reprints in other sets), found with one name search.
 * Best effort: an empty list if the search fails, since the card itself is already in hand.
 */
export async function otherPrintings(c: Card, up: Upstream): Promise<Card[]> {
  try {
    const same = printingKey(c);
    const all = await searchCards(`name:"${c.Name.replace(/"/g, "")}"`, "setnumber", undefined, up);
    return all.filter((o) => printingKey(o) === same && cardId(o) !== cardId(c));
  } catch {
    return [];
  }
}

/** GET one card by set and number: /cards/sor/10, or /cards/hmw/T03 for a token. */
export async function getCard(p: CardRef, up: Upstream): Promise<Card[]> {
  return asCards(await api(`/cards/${p.set.toLowerCase()}/${refNumber(p)}`, up));
}

/**
 * The tokens the cards' text refers to ("create a Beast token"), one printing each, found with
 * a single search for all names. Best effort: an empty list if the search fails.
 */
export async function tokensFor(cards: Card[], up: Upstream): Promise<Card[]> {
  const names = [...new Set(cards.flatMap(tokenNames))].slice(0, 8);
  if (!names.length) return [];
  const terms = names.map((n) => `name:"${n.replace(/"/g, "")}"`);
  const q = `type:token ${terms.length > 1 ? `(${terms.join(" or ")})` : terms[0]}`;
  try {
    const found = await searchCards(q, "setnumber", undefined, up);
    // name: matches substrings; keep only the tokens the phrases name.
    const named = found.filter((t) => names.some((n) => namesToken(n, t.Name)));
    return groupPrintings(named).map((g) => g.card);
  } catch {
    return [];
  }
}

/** Resolve ids by fetching whole sets (few requests), then single cards for variants. */
export async function resolveCards(ids: string[], up: Upstream): Promise<Map<string, Card>> {
  const found = new Map<string, Card>();
  const wanted = new Map<string, CardRef>();
  for (const raw of ids) {
    const p = parseId(raw);
    if (p) wanted.set(normId(raw), p);
  }
  const sets = [...new Set([...wanted.values()].map((w) => w.set))];
  await Promise.all(
    sets.map(async (set) => {
      try {
        for (const c of asCards(await api(`/cards/${set.toLowerCase()}`, up))) {
          const id = cardId(c);
          if (wanted.has(id)) found.set(id, c);
        }
      } catch (e) {
        // A timeout is reported as such rather than as "card not found".
        if (e instanceof TimeoutError) throw e;
        /* otherwise fall through to single lookups */
      }
    }),
  );
  const missing = [...wanted.entries()].filter(([id]) => !found.has(id)).slice(0, 25);
  await Promise.all(
    missing.map(async ([id, w]) => {
      try {
        const [c] = await getCard(w, up);
        if (c) found.set(id, c);
      } catch (e) {
        if (e instanceof TimeoutError) throw e;
        /* otherwise reported as not found by the analyzer */
      }
    }),
  );
  return found;
}
