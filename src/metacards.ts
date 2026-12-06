// Card names on SWU Meta Stats <-> connector card ids (swu-db), in both directions.
//
// Meta Stats names cards "Name | Subtitle" (bases: just "Name") and gives no set/number in most
// payloads (decklists, archetype detail). We resolve names with one batched swu-db search
// (`name:"A" or name:"B" ...`, about 50 names per request), match client-side, and fall back to
// a Meta Stats card search for the few names swu-db spells differently. Results are memoised per
// isolate. Leaders and bases given by a caller are resolved against Meta Stats' own leader and
// base lists so the name sent upstream is exactly the one Meta Stats uses.
import { type Card, cardId, closest, fullName, nameKey, normId, parseId, similarity } from "./deck.ts";
import { api, asCards, nearCardLines } from "./swudb.ts";
import {
  ApiError,
  baseGroupFor,
  baseGroupLabels,
  getBoundaries,
  isBaseGroupLabel,
  META_TTL,
  MetaInputError,
  memoGet,
  memoise,
  memoPut,
  metaGet,
  parseBaseGroup,
  type Upstream,
} from "./swumetastats.ts";

// ---- Name keys -------------------------------------------------------------------------------

export { nameKey } from "./deck.ts";

/** "Han Solo | Reluctant Hero" -> name and subtitle. A trailing "…" (Meta Stats truncates some) is reported. */
export function splitDisplayName(display: string): { name: string; subtitle: string | null; truncated: boolean } {
  const truncated = /(…|\.\.\.)\s*$/.test(display);
  const clean = display.replace(/(…|\.\.\.)\s*$/, "");
  const i = clean.indexOf(" | ");
  if (i < 0) return { name: clean.trim(), subtitle: null, truncated };
  return { name: clean.slice(0, i).trim(), subtitle: clean.slice(i + 3).trim() || null, truncated };
}

/** Meta Stats display name for a swu-db card: leaders and units "Name | Subtitle", bases just "Name". */
export function metaName(c: Card): string {
  const name = front(c.Name);
  if (c.Type === "Base" || !c.Subtitle) return name;
  return `${name} | ${front(c.Subtitle)}`;
}

// Double-sided leaders: swu-db "Grand Moff Tarkin // The Death Star"; Meta Stats uses the front.
const front = (s: string | undefined) => (s ?? "").split(" // ")[0].trim();

// ---- Names -> ids ----------------------------------------------------------------------------

/** A Meta Stats card name, optionally with the set (any case) and type Meta Stats gives alongside it. */
export interface NameRef {
  name: string;
  set?: string | null;
  type?: string | null;
}

/** id is the connector id (e.g. "HMW_010") or null; reason says why it is null. */
export interface CardIdResult {
  id: string | null;
  reason?: string;
}

const ID_TTL = 24 * 60 * 60;
const MISS_TTL = 60 * 60;
/** Encoded query length per swu-db search; about 50 names. */
const MAX_QUERY = 1800;

/**
 * The longest run of plain characters in the card's name, for a swu-db name: search.
 * swu-db treats an apostrophe as a quote, so "Boba Fett's Rancor" searches "Boba Fett".
 */
function searchTerm(display: string): string | null {
  const { name } = splitDisplayName(display);
  const frags = name
    .split(/[^A-Za-z0-9 ,.-]+/)
    .map((f) =>
      f
        .trim()
        .replace(/^\S\s+/, "")
        .replace(/\s+\S$/, "")
        .trim(),
    )
    .filter((f) => f.length > 1);
  frags.sort((a, b) => b.length - a.length);
  return frags[0] ?? null;
}

function sameType(swu: string, meta: string): boolean {
  return swu.toLowerCase().includes(meta.trim().toLowerCase());
}

/** swu-db printings that are the card `ref` names, or [] if none or ambiguous. */
function matchPrintings(ref: NameRef, pool: Card[]): Card[] {
  const { name, subtitle, truncated } = splitDisplayName(ref.name);
  const n = nameKey(name);
  let cands = pool.filter((c) => nameKey(front(c.Name)) === n || nameKey(c.Name) === n);
  if (ref.type) {
    const typed = cands.filter((c) => sameType(c.Type, ref.type as string));
    if (typed.length) cands = typed;
  }
  if (!cands.length) return [];
  const sub = (c: Card) => nameKey(front(c.Subtitle));
  if (subtitle) {
    const s = nameKey(subtitle);
    const exact = cands.filter(
      (c) => sub(c) === s || nameKey(c.Subtitle ?? "") === s || (truncated && s.length > 0 && sub(c).startsWith(s)),
    );
    if (exact.length) return exact;
    // swu-db typos such as "Infero Squad Commander": accept one clearly closest subtitle.
    const scored = cands.map((c) => ({ c, s: similarity(sub(c), s) })).filter((x) => x.s >= 0.8);
    if (!scored.length) return [];
    const best = Math.max(...scored.map((x) => x.s));
    const top = scored.filter((x) => x.s >= best - 0.05);
    if (new Set(top.map((x) => sub(x.c))).size > 1) return [];
    return top.map((x) => x.c);
  }
  // No subtitle: Meta Stats drops base subtitles ("Sundari" is "Sundari, Mandalore" on swu-db).
  const bare = cands.filter((c) => !c.Subtitle);
  if (bare.length) return bare;
  if (new Set(cands.map(sub)).size === 1) return cands;
  const bases = cands.filter((c) => c.Type === "Base");
  if (bases.length && new Set(bases.map(sub)).size === 1) return bases;
  return [];
}

/** Set codes in release order, from the Premier meta windows; [] if unavailable. */
async function setOrder(up: Upstream): Promise<string[]> {
  try {
    const bounds = await getBoundaries("Premier", up);
    return [...new Set(bounds.map((b) => b.setId.toUpperCase()))];
  } catch {
    return [];
  }
}

/**
 * Pick one printing: the hinted set if given, else the newest tournament set (by meta window
 * order), so a reprint resolves to its currently legal printing. Tokens only as a last resort.
 */
async function choosePrinting(cands: Card[], hint: string | null | undefined, order: () => Promise<string[]>): Promise<Card> {
  const real = cands.filter((c) => !/token/i.test(c.Type));
  const pool = real.length ? real : cands;
  if (hint) {
    const h = pool.find((c) => c.Set.toUpperCase() === hint.toUpperCase());
    if (h) return h;
  }
  if (new Set(pool.map((c) => c.Set.toUpperCase())).size === 1) return pool[0];
  const sets = await order();
  let best = pool[0];
  for (const c of pool) if (sets.indexOf(c.Set.toUpperCase()) > sets.indexOf(best.Set.toUpperCase())) best = c;
  return best;
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Connector ids for Meta Stats card names. Never throws for upstream trouble: a name that cannot
 * be resolved comes back with id null and a reason, and tools print it without an id.
 * The map is keyed by the name exactly as given. Base group labels ("Command 30 HP") map to null.
 *
 * Cold cost: one swu-db search per ~50 distinct names (at most `maxSearches`, default 3), plus
 * one Meta Stats search per name swu-db does not know (at most `maxFallbacks`, default 4), plus
 * the Premier meta windows (1.3 KB) when a reprint has to be ordered. Warm: no requests.
 * With `cards`, the swu-db card each name resolved to is put there too (and memoised): names
 * found by the Meta Stats fallback have an id but no card.
 */
export async function resolveCardIds(
  names: Array<string | NameRef>,
  up: Upstream,
  opts: { maxSearches?: number; maxFallbacks?: number; cards?: Map<string, Card> } = {},
): Promise<Map<string, CardIdResult>> {
  const maxSearches = opts.maxSearches ?? 3;
  const maxFallbacks = opts.maxFallbacks ?? 4;
  const out = new Map<string, CardIdResult>();
  const refs = new Map<string, NameRef>();
  for (const n of names) {
    const ref = typeof n === "string" ? { name: n } : n;
    const prev = refs.get(ref.name);
    if (!prev) refs.set(ref.name, { ...ref });
    else {
      prev.set ??= ref.set;
      prev.type ??= ref.type;
    }
  }

  const pending: NameRef[] = [];
  for (const ref of refs.values()) {
    if (isBaseGroupLabel(ref.name)) {
      out.set(ref.name, { id: null, reason: "a base group, not a single card" });
      continue;
    }
    const hit = memoGet<CardIdResult>(`id:${nameKey(ref.name)}`);
    // A caller that wants the card needs it memoised too, or searches again; a miss stays a miss.
    const card = opts.cards && memoGet<Card>(`card:${nameKey(ref.name)}`);
    const result = hit && (await hit);
    if (result && (!opts.cards || card || !result.id)) {
      out.set(ref.name, result);
      if (card) opts.cards?.set(ref.name, await card);
    } else pending.push(ref);
  }
  if (!pending.length) return out;

  // 1. Batched swu-db name searches.
  const termOf = new Map<NameRef, string | null>(pending.map((r) => [r, searchTerm(r.name)]));
  const terms = [...new Set([...termOf.values()].filter((t): t is string => !!t))];
  // The encoded query's length, kept as a sum (encoding is per character), not re-encoded per
  // name: that was quadratic, several ms of CPU for get_deck_profile's 250+ names.
  const chunks: string[][] = [];
  const OR = encodeURIComponent(" or ").length;
  let used = 0;
  for (const t of terms) {
    const last = chunks[chunks.length - 1];
    const len = encodeURIComponent(`name:"${t}"`).length;
    if (last && used + OR + len <= MAX_QUERY) {
      last.push(t);
      used += OR + len;
    } else {
      chunks.push([t]);
      used = len;
    }
  }
  const searched = new Set(chunks.slice(0, maxSearches).flat());
  const pool: Card[] = [];
  const failed = new Map<string, string>(); // search term or fallback name -> error message
  await Promise.all(
    chunks.slice(0, maxSearches).map(async (chunk) => {
      const q = chunk.map((x) => `name:"${x}"`).join(" or ");
      try {
        pool.push(...asCards(await api(`/cards/search?${new URLSearchParams({ q })}`, up)));
      } catch (e) {
        for (const t of chunk) failed.set(t, message(e));
      }
    }),
  );

  let order: Promise<string[]> | undefined;
  const lazyOrder = () => {
    order ??= setOrder(up);
    return order;
  };
  // Index the pool by name once: matching each name against the whole pool computed name keys
  // for every card again and again (about 10 ms of CPU for the ~190 names of 20 decklists).
  const byName = new Map<string, Card[]>();
  for (const c of pool)
    for (const k of new Set([nameKey(front(c.Name)), nameKey(c.Name)])) {
      const list = byName.get(k);
      if (list) list.push(c);
      else byName.set(k, [c]);
    }
  const left: NameRef[] = [];
  for (const ref of pending) {
    const term = termOf.get(ref);
    if (!term || !searched.has(term)) {
      out.set(ref.name, { id: null, reason: term ? "not looked up: too many names in one call" : "no searchable name" });
      continue;
    }
    const cands = matchPrintings(ref, byName.get(nameKey(splitDisplayName(ref.name).name)) ?? []);
    if (!cands.length) {
      left.push(ref);
      continue;
    }
    const card = await choosePrinting(cands, ref.set, lazyOrder);
    const result = { id: cardId(card) };
    out.set(ref.name, result);
    memoPut(`id:${nameKey(ref.name)}`, ID_TTL, result);
    memoPut(`card:${nameKey(ref.name)}`, ID_TTL, card);
    opts.cards?.set(ref.name, card);
  }

  // 2. Meta Stats card search for names swu-db spells differently (it has set and number).
  const leftByName = new Map<string, NameRef[]>();
  for (const ref of left) {
    const n = splitDisplayName(ref.name).name;
    leftByName.set(n, [...(leftByName.get(n) ?? []), ref]);
  }
  const fallbackNames = [...leftByName.keys()].slice(0, maxFallbacks);
  await Promise.all(
    fallbackNames.map(async (n) => {
      let rows: any[];
      try {
        const json = await metaGet("/api/cards", { type: "all", search: n, pageSize: 50 }, up);
        rows = Array.isArray(json?.cards) ? json.cards : [];
      } catch (e) {
        failed.set(n, message(e));
        return;
      }
      for (const ref of leftByName.get(n) ?? []) {
        const k = nameKey(ref.name);
        const row = rows.find(
          (r) => typeof r?.name === "string" && nameKey(r.name) === k && r.set && r.number && !/token/i.test(String(r.type)),
        );
        if (!row) continue;
        const result = { id: cardId({ Set: String(row.set).toUpperCase(), Number: String(row.number) } as Card) };
        out.set(ref.name, result);
        memoPut(`id:${nameKey(ref.name)}`, ID_TTL, result);
      }
    }),
  );

  for (const ref of left) {
    if (out.has(ref.name)) continue;
    const n = splitDisplayName(ref.name).name;
    const err = failed.get(n) ?? failed.get(termOf.get(ref) ?? "");
    if (err) out.set(ref.name, { id: null, reason: `lookup failed: ${err}` });
    else if (!fallbackNames.includes(n))
      out.set(ref.name, { id: null, reason: "not looked up: too many unusual names in one call" });
    else {
      const result = { id: null, reason: "no card with this name on swu-db or SWU Meta Stats" };
      out.set(ref.name, result);
      memoPut(`id:${nameKey(ref.name)}`, MISS_TTL, result);
    }
  }
  return out;
}

/** "Name (HMW_010)" when the id is known, else just the name. */
export function withId(name: string, ids: Map<string, CardIdResult>): string {
  const id = ids.get(name)?.id;
  return id ? `${name} (${id})` : name;
}

// ---- Catalogs --------------------------------------------------------------------------------

/** A leader as SWU Meta Stats lists it. `aspect` is "Cunning, Heroism"; `set` is lowercase. */
export interface MetaLeader {
  name: string;
  aspect: string;
  set: string;
}

/** A base or base group as SWU Meta Stats lists it. Groups have a label as name and a code as baseGroup. */
export interface MetaBase {
  name: string;
  aspect: string;
  set: string;
  baseGroup: string;
}

function list<T>(json: any, what: string): T[] {
  if (!Array.isArray(json) || json.some((x) => typeof x?.name !== "string"))
    throw new ApiError(502, `SWU Meta Stats returned its ${what} list in an unexpected shape. Try again later.`);
  return json;
}

/** Every leader on Meta Stats (about 180, 33 KB). Memoised. */
export function getMetaLeaders(up: Upstream): Promise<MetaLeader[]> {
  return memoise("leaders", META_TTL.cards, async () =>
    list<MetaLeader>(await metaGet("/api/cards", { type: "leaders" }, up), "leader"),
  );
}

/** Named bases plus the twelve base groups (about 40, 9 KB). Memoised. */
export function getMetaBases(up: Upstream): Promise<MetaBase[]> {
  return memoise("bases", META_TTL.cards, async () =>
    list<MetaBase>(await metaGet("/api/cards", { type: "bases" }, up), "base"),
  );
}

/** Every base on swu-db (about 110, 52 KB). Memoised. For plain bases given by name, and the Karabast tools' base labels. */
export function getSwuBases(up: Upstream): Promise<Card[]> {
  return memoise("swubases", ID_TTL, async () => {
    const cards = asCards(await api(`/cards/search?${new URLSearchParams({ q: "type:base" })}`, up));
    return cards.map((c) => ({
      Set: c.Set,
      Number: c.Number,
      Name: c.Name,
      Subtitle: c.Subtitle,
      Type: c.Type,
      Aspects: c.Aspects,
      HP: c.HP,
      Rarity: c.Rarity,
    }));
  });
}

/** One card by connector id from swu-db, or null if there is none. Other errors propagate. */
async function cardById(text: string, up: Upstream): Promise<Card | null> {
  const p = parseId(text);
  if (!p) return null;
  try {
    return asCards(await api(`/cards/${p.set.toLowerCase()}/${p.num}`, up))[0] ?? null;
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 400)) return null;
    throw e;
  }
}

// ---- Leader and base inputs ------------------------------------------------------------------

export interface ResolvedLeader {
  /** Exactly as SWU Meta Stats names it: send this upstream. */
  name: string;
  /** Connector id, or null if it could not be found. */
  id: string | null;
  /** "Cunning, Heroism". */
  aspects: string;
}

async function idsFor(refs: NameRef[], up: Upstream): Promise<Map<string, CardIdResult>> {
  try {
    return await resolveCardIds(refs, up);
  } catch {
    return new Map();
  }
}

/**
 * A caller's leader (connector id such as "HMW_010", or a name with or without subtitle, any
 * case and punctuation) -> the Meta Stats leader name. Throws MetaInputError listing candidates
 * when the input is ambiguous or unknown.
 */
export async function resolveLeader(input: string, up: Upstream): Promise<ResolvedLeader> {
  const text = (input ?? "").trim();
  if (!text)
    throw new MetaInputError('Give a leader: a card id such as SOR_010, or a name such as "Han Solo | Reluctant Hero".');
  const leaders = await getMetaLeaders(up);
  const k = nameKey(text);
  const done = async (l: MetaLeader, id?: string | null): Promise<ResolvedLeader> => {
    if (id === undefined) id = (await idsFor([{ name: l.name, set: l.set, type: "Leader" }], up)).get(l.name)?.id ?? null;
    return { name: l.name, id, aspects: l.aspect };
  };

  let hits = leaders.filter((l) => nameKey(l.name) === k);
  let idNote = "";
  if (!hits.length && parseId(text)) {
    const card = await cardById(text, up);
    if (card) {
      if (card.Type !== "Leader")
        throw new MetaInputError(`${cardId(card)} is ${fullName(card)}, a ${card.Type}, not a leader.`);
      const full = nameKey(metaName(card));
      const set = card.Set.toLowerCase();
      const sameSet = leaders.filter((l) => l.set?.toLowerCase() === set);
      let m = sameSet.find((l) => nameKey(l.name) === full) ?? leaders.find((l) => nameKey(l.name) === full);
      if (!m) {
        const scored = sameSet.map((l) => ({ l, s: similarity(nameKey(l.name), full) })).sort((a, b) => b.s - a.s);
        if (scored[0] && scored[0].s >= 0.75) m = scored[0].l;
      }
      if (!m)
        throw new MetaInputError(
          `${cardId(card)} (${fullName(card)}) is not in SWU Meta Stats' leader list, so it has no meta data there.`,
        );
      return done(m, cardId(card));
    }
    idNote = ` swu-db has no card ${normId(text)} either.`;
  }
  if (!hits.length && k) hits = leaders.filter((l) => nameKey(l.name).startsWith(k));
  if (hits.length === 1) return done(hits[0]);
  if (hits.length > 1) {
    const shown = hits.slice(0, 10);
    const ids = await idsFor(
      shown.map((l) => ({ name: l.name, set: l.set, type: "Leader" })),
      up,
    );
    throw new MetaInputError(
      `Leader "${text}" is ambiguous; SWU Meta Stats has ${hits.length} matching leaders: ${shown.map((l) => withId(l.name, ids)).join("; ")}${hits.length > shown.length ? "; ..." : ""}. Pass the full name or the card id.`,
    );
  }
  const near = await closeCards(
    closest(
      text,
      leaders.map((l) => l.name),
      SUGGEST,
    ),
    "leader",
    up,
  );
  throw new MetaInputError(
    `No leader matches "${text}" on SWU Meta Stats.${idNote}${near.length ? ` Closest: ${near.join("; ")}.` : ""} Pass a full leader name ("Name | Subtitle") or a card id such as SOR_010.`,
  );
}

/** Close names offered when a leader or base matches nothing. */
const SUGGEST = 3;

/**
 * Meta Stats names ("Name | Subtitle") close to an unknown leader or base, as cards with ids in
 * check_deck's format ("IC27_004 Mace Windu, Here With Backup (Leader, cost 6)"), one per name;
 * the names as they are when swu-db cannot be searched.
 */
async function closeCards(names: string[], role: "leader" | "base", up: Upstream): Promise<string[]> {
  if (!names.length) return [];
  // One group per name, sharing one search, so each name gets its own card (or stays a name).
  const lines = await nearCardLines(names.map((n) => ({ near: [n.replace(" | ", ", ")], role })), up, 1);
  return lines.map((l, i) => (l[0] === names[i].replace(" | ", ", ") ? names[i] : l[0]));
}

export interface ResolvedBase {
  /** "group" for a base group label; "base" for a single base card. */
  kind: "group" | "base";
  /** What SWU Meta Stats calls it: the group label, or the base's name without subtitle. */
  name: string;
  /**
   * How Meta Stats files archetypes with this base: a group label ("Vigilance 30 HP") for plain
   * bases, else the base's own name. Use this as the base of an archetype.
   */
  group: string;
  /** Connector id of the base card; null for a group or if not found. */
  id: string | null;
  /** The base's aspect ("Vigilance"); null for a base without one. */
  aspect: string | null;
  /** One line for output, e.g. 'Sundari (HMW_026), counted in the group "Vigilance 30 HP"'. */
  description: string;
}

function fromSwuBase(card: Card, named: MetaBase[]): ResolvedBase {
  const id = cardId(card);
  const name = front(card.Name);
  const own = named.find((b) => nameKey(b.name) === nameKey(name));
  const g = own ? null : baseGroupFor(card.Aspects, card.HP);
  const group = own?.name ?? g?.label ?? name;
  return {
    kind: "base",
    name: own?.name ?? name,
    group,
    id,
    aspect: own?.aspect || card.Aspects?.[0] || null,
    description: g ? `${name} (${id}), counted by SWU Meta Stats in the group "${group}"` : `${name} (${id})`,
  };
}

/**
 * A caller's base (connector id, base name with or without subtitle, or a group label such as
 * "Vigilance 30 HP") -> what Meta Stats expects. Throws MetaInputError listing candidates when
 * ambiguous or unknown.
 */
export async function resolveBase(input: string, up: Upstream): Promise<ResolvedBase> {
  const text = (input ?? "").trim();
  if (!text)
    throw new MetaInputError('Give a base: a card id such as SOR_026, a base name, or a group such as "Vigilance 30 HP".');
  const g = parseBaseGroup(text);
  if (g)
    return { kind: "group", name: g.label, group: g.label, id: null, aspect: g.aspect, description: `base group "${g.label}"` };

  const bases = await getMetaBases(up);
  const named = bases.filter((b) => !parseBaseGroup(b.name));
  const k = nameKey(text);
  const own = named.find((b) => nameKey(b.name) === k);
  if (own) {
    const id = (await idsFor([{ name: own.name, set: own.set, type: "Base" }], up)).get(own.name)?.id ?? null;
    return {
      kind: "base",
      name: own.name,
      group: own.name,
      id,
      aspect: own.aspect || null,
      description: id ? `${own.name} (${id})` : own.name,
    };
  }

  let idNote = "";
  if (parseId(text)) {
    const card = await cardById(text, up);
    if (card) {
      if (card.Type !== "Base") throw new MetaInputError(`${cardId(card)} is ${fullName(card)}, a ${card.Type}, not a base.`);
      return fromSwuBase(card, named);
    }
    idNote = ` swu-db has no card ${normId(text)} either.`;
  }

  const all = await getSwuBases(up);
  const keys = (c: Card) => [nameKey(front(c.Name)), nameKey(front(c.Name) + front(c.Subtitle))];
  let cands = all.filter((c) => keys(c).includes(k));
  if (!cands.length && k.length >= 3) cands = all.filter((c) => keys(c).some((x) => x.startsWith(k)));
  const distinct = [...new Map(cands.map((c) => [nameKey(front(c.Name)), c])).values()];
  if (distinct.length === 1) {
    const same = cands.filter((c) => nameKey(front(c.Name)) === nameKey(front(distinct[0].Name)));
    return fromSwuBase(await choosePrinting(same, null, () => setOrder(up)), named);
  }
  if (distinct.length > 1)
    throw new MetaInputError(
      `Base "${text}" is ambiguous: ${distinct
        .slice(0, 10)
        .map((c) => `${fullName(c)} (${cardId(c)})`)
        .join("; ")}. Pass the full name or the card id.`,
    );
  const labels = baseGroupLabels();
  const close = closest(text, [...named.map((b) => b.name), ...all.map((c) => front(c.Name)), ...labels], SUGGEST);
  const cards = await closeCards(close, "base", up);
  const near = close.map((x, i) => (labels.includes(x) ? x : cards[i]));
  throw new MetaInputError(
    `No base matches "${text}".${idNote}${near.length ? ` Closest: ${near.join("; ")}.` : ""} Pass a base name, a card id such as SOR_026, or a group label such as "Vigilance 30 HP".`,
  );
}
