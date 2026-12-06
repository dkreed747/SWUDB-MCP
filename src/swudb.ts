// Client for the swu-db.com card API. All network access goes through the Upstream passed in.
import {
  baseName,
  cardId,
  closest,
  closestScored,
  headName,
  type DeckInput,
  type Entry,
  flagNotLegal,
  type Format,
  groupPrintings,
  type Legality,
  type NotLegal,
  namesToken,
  nearCards,
  normId,
  parseId,
  pickByName,
  printingKey,
  type Role,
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
 * Every card name on swu-db, from its documented /catalog/card-names (about 2,600 names, 70 KB,
 * one request, cached like every swu-db response), spelled "Name - Subtitle". [] if unavailable.
 * Fetched only after a name found nothing, for a "did you mean".
 */
export async function catalogNames(up: Upstream): Promise<string[]> {
  try {
    const json = await api("/catalog/card-names", up);
    const all: unknown[] = Array.isArray(json?.data) ? json.data : [];
    return all.filter((x): x is string => typeof x === "string");
  } catch {
    return [];
  }
}

/**
 * Names in `names` (catalogNames) close to `name`, as "Name, Subtitle", best first; never picks
 * one, callers offer them. Card names first (about 1,500 distinct, short), then the subtitles of
 * only the close ones: scoring every full name against the input cost about 5 ms of CPU, half the
 * free plan's budget; this is about 2 ms.
 */
export function nearNames(name: string, names: string[], n = 5): string[] {
  const head = headName(name.trim());
  const heads = closest(head, [...new Set(names.map(headName))], n, 0.5);
  if (!heads.length) return [];
  const subtitled = head !== name.trim();
  const pool = subtitled ? names.filter((x) => heads.includes(headName(x))) : heads;
  // With a subtitle, only the subtitles about as close as the best (not every Darth Vader).
  let scored = closestScored(name, pool, n, subtitled ? 0.5 : 0);
  // A misspelt name with a subtitle no card has scores low against every full name: offer the
  // close names' cards rather than nothing ("Mace Windoo, Wrong Subtitle").
  if (!scored.length && subtitled) scored = closestScored(name, pool, n, 0);
  const best = scored[0]?.s ?? 0;
  // swu-db spells these "Name - Subtitle"; the tools take "Name, Subtitle".
  return scored.filter((x) => !subtitled || x.s >= best - 0.1).map((x) => x.o.replace(" - ", ", "));
}

/** " Did you mean: A; B?" for `name` from `names` (catalogNames), or "" when nothing is close. */
export function didYouMean(name: string, names: string[]): string {
  const near = nearNames(name, names);
  return near.length ? ` Did you mean: ${near.join("; ")}?` : "";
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

/**
 * A term for swu-db's name: filter that finds `name`. name: matches substrings, and a quote or
 * apostrophe inside an or-group makes swu-db return nothing for the whole group, so search the
 * longest stretch without one ("A'Koba" -> "Koba") and keep exact matches locally.
 */
export function nameTerm(name: string): string {
  const parts = name.split(/['"‘’“”]/).map((s) => s.trim());
  return `name:"${parts.reduce((a, b) => (b.length > a.length ? b : a), "")}"`;
}

/**
 * Cards matching any of the names (substring matches included) and the `filter` terms, one
 * search per 40 names. Unlike searchCards, every upstream error is thrown: callers that judge
 * legality must not read a failed search as "no matches".
 */
export async function searchNames(names: string[], up: Upstream, filter = ""): Promise<Card[]> {
  const terms = [...new Set(names.map(nameTerm))];
  const chunks: string[][] = [];
  for (let i = 0; i < terms.length; i += 40) chunks.push(terms.slice(i, i + 40));
  const found = await Promise.all(
    chunks.map((c) => {
      const q = `${filter}${c.length > 1 ? `(${c.join(" or ")})` : c[0]}`;
      return api(`/cards/search?${new URLSearchParams({ q, order: "setnumber" })}`, up).then(asCards);
    }),
  );
  return found.flat();
}

/**
 * Legality of the deck's cards in `format`. swu-db has no legality field, only search filters,
 * so this asks for the printings of the deck's card names that are not legal (-format:X) and
 * those suspended (suspended:X): a few KB, where the full -format:premier list is ~530 KB and
 * too costly to parse within a Workers free-plan request. Printings flagged as not in the pool
 * get one more search, because swu-db marks a few old printings not legal although the card was
 * reprinted in a legal set (SOR_237 vs LAW_253), and legality follows the card.
 * If the lookup fails, the result says so instead of passing every card.
 */
export async function checkLegality(cards: Card[], format: Format, up: Upstream): Promise<Legality> {
  const names = [...new Set(cards.map((c) => c.Name))];
  const unchecked = (e: unknown): Legality => ({
    format,
    notLegal: new Map(),
    viaReprint: new Map(),
    unchecked: e instanceof Error ? e.message : String(e),
  });
  if (!names.length) return unchecked(new Error("no cards resolved"));
  let notLegal: Map<string, NotLegal>;
  try {
    const [out, suspended] = await Promise.all([
      searchNames(names, up, `-format:${format} `),
      searchNames(names, up, `suspended:${format} `),
    ]);
    notLegal = flagNotLegal(cards, out, suspended);
  } catch (e) {
    return unchecked(e);
  }
  const rotated = cards.filter((c) => notLegal.get(cardId(c)) === "not in pool");
  const viaReprint = new Map<string, Card>();
  if (rotated.length) {
    try {
      const legal = await searchNames(
        rotated.map((c) => c.Name),
        up,
        `format:${format} `,
      );
      for (const c of rotated) {
        const r = legal.find((o) => printingKey(o) === printingKey(c) && cardId(o) !== cardId(c));
        if (r) {
          notLegal.delete(cardId(c));
          viaReprint.set(cardId(c), r);
        }
      }
    } catch {
      /* keep the flags: swu-db does list these printings as not legal */
    }
  }
  return { format, notLegal, viaReprint };
}

/**
 * Resolve ids by fetching whole sets (few requests), then single cards for variants.
 * Set codes whose set came back empty (no such set) are added to `emptySets` when given.
 * `singles` skips the whole sets (0.4-0.75 MB each, and slow when several are fetched at once on
 * a cold cache): one small request per card, at most 25; a 404 then counts its set as empty.
 */
export async function resolveCards(ids: string[], up: Upstream, emptySets?: Set<string>, singles = false): Promise<Map<string, Card>> {
  const found = new Map<string, Card>();
  const wanted = new Map<string, CardRef>();
  for (const raw of ids) {
    const p = parseId(raw);
    if (p) wanted.set(normId(raw), p);
  }
  const sets = singles ? [] : [...new Set([...wanted.values()].map((w) => w.set))];
  await Promise.all(
    sets.map(async (set) => {
      try {
        const all = asCards(await api(`/cards/${set.toLowerCase()}`, up));
        if (!all.length) emptySets?.add(set);
        for (const c of all) {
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
        if (singles && e instanceof ApiError && e.status === 404) emptySets?.add(w.set);
        /* otherwise reported as not found by the analyzer */
      }
    }),
  );
  return found;
}

/** A deck with its cards looked up, by id or by name. */
export interface ResolvedDeck {
  /** The input with each name that resolved replaced by the id of the card picked. */
  input: DeckInput;
  /** Normalized id -> Card for everything that resolved. */
  cards: Map<string, Card>;
  /** Why a name did not resolve (ambiguous or unknown), keyed by normId of the name as given. */
  problems: Map<string, string>;
  /** The places in `input` that were given as names: entries, and "leader" / "base". */
  named: Set<Entry | "leader" | "base">;
}

/**
 * Look up a deck's cards. Each leader, base and entry may be an id or a name ("Name",
 * "Name, Subtitle", "Name | Subtitle", any case; see pickByName). Ids come from whole-set
 * fetches as before; all names share one search (per 40 names) run alongside them. A string
 * shaped like an id whose set does not exist ("IG-88", "BB-8") is tried as a name afterwards.
 * Ids already in `known` (another deck's cards, by normalized id) are not fetched again.
 * `singles`: fetch ids one card at a time (resolveCards).
 */
export async function resolveDeck(input: DeckInput, up: Upstream, known?: Map<string, Card>, singles = false): Promise<ResolvedDeck> {
  const side = input.sideboard ?? [];
  const raws = [input.leader, input.base, ...input.deck.map((e) => e.id), ...side.map((e) => e.id)];
  const ids = raws.filter((r) => parseId(r));
  const searchable = (rs: string[]) => [...new Set(rs.map(baseName).filter((n) => /[\p{L}\p{N}]/u.test(n)))];
  const emptySets = new Set<string>();
  const [cards, found] = await Promise.all([
    resolveCards(
      ids.filter((r) => !known?.has(normId(r))),
      up,
      emptySets,
      singles,
    ).then((m) => {
      for (const r of ids) {
        const c = known?.get(normId(r));
        if (c) m.set(normId(r), c);
      }
      return m;
    }),
    (async () => {
      const names = searchable(raws.filter((r) => !parseId(r)));
      return names.length ? searchNames(names, up) : [];
    })(),
  ]);
  const late = new Set(ids.filter((r) => !cards.has(normId(r)) && emptySets.has(parseId(r)?.set ?? "")));
  const lateNames = searchable([...late]);
  const pool = lateNames.length ? [...found, ...(await searchNames(lateNames, up))] : found;

  const problems = new Map<string, string>();
  const named: ResolvedDeck["named"] = new Set();
  // The id to use for one leader, base or entry; the raw string when it is an id or did not resolve.
  const resolve = (raw: string, role: Role): string | undefined => {
    const isLate = late.has(raw);
    if (parseId(raw) && !isLate) return undefined;
    const r = pickByName(raw, role, pool);
    if ("card" in r) {
      const id = cardId(r.card);
      cards.set(id, r.card);
      return id;
    }
    // An id-shaped string that is not a name either stays an id that was not found.
    if (!(isLate && r.unknown)) problems.set(normId(raw), r.problem);
    // Offered from swu-db's name list below, unless the search already found similar names.
    if (r.unknown && !isLate && !r.problem.includes("Similar names")) unknown.push({ raw, role });
    return undefined;
  };
  const unknown: { raw: string; role: Role }[] = [];
  const entries = (list: Entry[]) =>
    list.map((e) => {
      const id = resolve(e.id, "deck");
      if (!id) return e;
      const out = { id, count: e.count };
      named.add(out);
      return out;
    });
  const leader = resolve(input.leader, "leader");
  const base = resolve(input.base, "base");
  if (leader) named.add("leader");
  if (base) named.add("base");
  const deck = entries(input.deck);
  const sideboard = entries(side);
  // Names no card has: close names from swu-db's name list, then cards with ids for them.
  if (unknown.length) await suggest(unknown, problems, up);
  return {
    input: {
      ...input,
      leader: leader ?? input.leader,
      base: base ?? input.base,
      deck,
      sideboard,
    },
    cards,
    problems,
    named,
  };
}

/**
 * A few main-deck or sideboard cards by id or name, as check_deck takes deck entries, without
 * resolveDeck's whole-set fetches (a set is 0.4-0.75 MB, too much CPU for the free plan when only
 * a card or two is wanted): one request per id, one search for all names. Throws one Error naming
 * every card that did not resolve, with the ids to use or a "Did you mean".
 */
export async function resolveDeckCards(raws: string[], up: Upstream): Promise<Card[]> {
  const names = [...new Set(raws.filter((r) => !parseId(r)).map(baseName))];
  const [byId, found] = await Promise.all([
    Promise.all(
      raws.map(async (raw) => {
        const p = parseId(raw);
        if (!p) return undefined;
        try {
          return (await getCard(p, up))[0];
        } catch (e) {
          if (e instanceof ApiError && (e.status === 404 || e.status === 400)) return undefined;
          throw e;
        }
      }),
    ),
    names.length ? searchNames(names, up) : Promise.resolve([] as Card[]),
  ]);
  const out: Card[] = [];
  const problems = new Map<string, string>();
  const unknown: { raw: string; role: Role }[] = [];
  raws.forEach((raw, i) => {
    if (parseId(raw)) {
      const c = byId[i];
      if (c) out.push(c);
      else problems.set(normId(raw), `No card with id ${normId(raw)}.`);
      return;
    }
    const r = pickByName(raw, "deck", found);
    if ("card" in r) {
      out.push(r.card);
      return;
    }
    problems.set(normId(raw), r.problem);
    if (r.unknown && !r.problem.includes("Similar names")) unknown.push({ raw, role: "deck" });
  });
  if (unknown.length) await suggest(unknown, problems, up);
  if (problems.size) throw new Error([...problems.values()].join(" "));
  return out;
}

/**
 * Add a "Did you mean" to the problem of each name no card has: the close names in swu-db's name
 * list (one cached request), offered as cards with ids, those that fit the role first
 * (nearCards), found with one search shared by all of them; as bare names if that search fails.
 * Suggestions only: nothing is substituted.
 */
async function suggest(unknown: { raw: string; role: Role }[], problems: Map<string, string>, up: Upstream): Promise<void> {
  const names = await catalogNames(up);
  const near = unknown.map((u) => ({ ...u, near: nearNames(u.raw, names) }));
  const lines = await nearCardLines(near, up);
  near.forEach((u, i) => {
    if (!u.near.length) return;
    const key = normId(u.raw);
    const p = problems.get(key);
    if (p) problems.set(key, p.replace(" Check the spelling", ` Did you mean: ${lines[i].join("; ")}? Check the spelling`));
  });
}

/**
 * Close names ("Name, Subtitle" or a bare "Name") offered as cards with ids, those that fit the
 * role first (nearCards, at most `n` per group), found with one swu-db search shared by every
 * group; a group's bare names when the search fails or finds none of them.
 */
export async function nearCardLines(groups: { near: string[]; role: Role }[], up: Upstream, n = 6): Promise<string[][]> {
  // name: matches substrings, so searching "Mace Windu" also finds "Mace Windu's Lightsaber".
  const heads = [...new Set(groups.flatMap((g) => g.near.map(headName)))];
  const searched = heads.filter((h) => !heads.some((o) => o !== h && h.toLowerCase().includes(o.toLowerCase())));
  let found: Card[] = [];
  if (searched.length)
    try {
      found = await searchNames(searched, up);
    } catch {
      /* bare names below */
    }
  return groups.map((g) => {
    const cards = nearCards(g.near, g.role, found, n);
    return cards.length ? cards : g.near;
  });
}
