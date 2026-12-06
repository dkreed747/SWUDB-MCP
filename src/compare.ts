// compare_deck: a deck against what tournament decks of its archetype (its leader + base) play.
// The comparison and its text are pure (deckCards, compareSection, formatComparison); the tool
// looks the deck up as check_deck does and the archetype as get_archetype does, through the same
// loaders and caches, so it fetches nothing those two do not.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type Card, cardId, type DeckInput, nameKey, normId } from "./deck.ts";
import { type CardIdResult, metaName, splitDisplayName, withId } from "./metacards.ts";
import {
  type ArchetypeArgs,
  BREAKDOWNS,
  type Breakdown,
  byUse,
  type CardUse,
  cardRefs,
  cardUseText,
  formatBases,
  ids,
  type LoadedArchetype,
  loadArchetype,
  type MetaToolOptions,
  num,
  playedBy,
  plural,
  SECTION_KEYS,
  sampleNotes,
  windowFieldsShort,
} from "./metatools.ts";
import { deckFieldsShort, deckInput, toolInput } from "./schema.ts";
import { isBaseGroupLabel, type Upstream } from "./swumetastats.ts";
import { resolveDeck } from "./swudb.ts";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const fail = (e: unknown) => ({
  content: [{ type: "text" as const, text: `Error: ${e instanceof Error ? e.message : String(e)}` }],
  isError: true,
});

// ---- The comparison (pure) -------------------------------------------------------------------

/** SWU Meta Stats' groups: core in 90%+ of decks, popular over 50% and under 90%, flex 50% or less (exactly 50% is flex). */
export type Tier = "core" | "popular" | "flex";
const TIERS: [Tier, string][] = [
  ["core", "Core"],
  ["popular", "Popular"],
  ["flex", "Flex"],
];

/** One card of one section (main deck or sideboard) of the archetype's decks. */
export interface FieldCard {
  use: CardUse;
  tier: Tier;
}

/** One of the deck's cards, every printing of it merged. */
export interface DeckCard {
  /** Identity across printings: nameKey of the card's Meta Stats name ("Name | Subtitle"). */
  key: string;
  /** The Meta Stats name, as get_archetype prints cards. */
  name: string;
  /** The deck's printings of it, normalized ids in the order given. */
  ids: string[];
  main: number;
  side: number;
}

/**
 * The deck's cards merged by identity, not printing: a reprint in another set or a variant
 * (Hyperspace, Showcase...) has the card's name and subtitle, so 2x SOR_010 and 1x its variant
 * are one card with 3 copies. Entries whose card did not resolve come back in `unknown`.
 */
export function deckCards(input: DeckInput, cards: Map<string, Card>): { cards: DeckCard[]; unknown: string[] } {
  const out = new Map<string, DeckCard>();
  const unknown: string[] = [];
  const add = (id: string, n: number, side: boolean) => {
    const c = cards.get(normId(id));
    if (!c) {
      if (!unknown.includes(id)) unknown.push(id);
      return;
    }
    const name = metaName(c);
    const key = nameKey(name);
    const d = out.get(key) ?? { key, name, ids: [], main: 0, side: 0 };
    if (!d.ids.includes(cardId(c))) d.ids.push(cardId(c));
    if (side) d.side += n;
    else d.main += n;
    out.set(key, d);
  };
  for (const e of input.deck) add(e.id, e.count, false);
  for (const e of input.sideboard ?? []) add(e.id, e.count, true);
  return { cards: [...out.values()], unknown };
}

/** The cards of one section's groups (detail.mainboardGroups etc.), most played first. */
export function fieldCards(groups: any): FieldCard[] {
  const out: FieldCard[] = [];
  for (const [tier, k] of TIERS)
    for (const use of Array.isArray(groups?.[k]) ? [...groups[k]].sort(byUse) : []) if (playedBy(use) > 0) out.push({ use, tier });
  return out;
}

/** The most common copy counts among decks playing the card, highest first: more than one when tied. */
export function usualCopies(u: CardUse): number[] {
  const n: [number, number][] = [
    [3, num(u.raw3)],
    [2, num(u.raw2)],
    [1, num(u.raw1)],
  ];
  const top = Math.max(...n.map(([, k]) => k));
  return n.filter(([, k]) => k === top).map(([c]) => c);
}

/**
 * Whether a deck card is the field card: same name and subtitle (any printing), a name Meta Stats
 * cut short ("…") that the card's starts with, or the id the field name resolved to.
 */
export function sameCard(d: DeckCard, f: FieldCard, idMap: Map<string, CardIdResult>): boolean {
  const { name, subtitle, truncated } = splitDisplayName(f.use.cardName);
  const k = nameKey(subtitle ? `${name} | ${subtitle}` : name);
  const id = idMap.get(f.use.cardName)?.id;
  return d.key === k || (truncated && k.length > 0 && d.key.startsWith(k)) || (!!id && d.ids.includes(id));
}

/** A field card with the deck's copies of it in this section and in the other one. */
export interface Row {
  field: FieldCard;
  card: DeckCard | null;
  yours: number;
  other: number;
}

export interface SectionComparison {
  side: boolean;
  core: { total: number; played: number };
  popular: { total: number; played: number };
  /** Core cards missing or below their usual count (below every count tied for usual), popular cards not played in this section. */
  missing: Row[];
  /** Core and popular cards played at a count that is not a usual one (and not in missing). */
  copies: Row[];
  /** Flex cards the deck plays here. */
  flex: Row[];
  /** The deck's cards in this section that no deck of the sample plays there, with the other section's use if any. */
  unlisted: { card: DeckCard; other: FieldCard | null }[];
  /** The deck's distinct cards in this section. */
  cards: number;
}

/** One section of the deck against the same section of the archetype's decks. */
export function compareSection(
  deck: DeckCard[],
  field: FieldCard[],
  otherField: FieldCard[],
  side: boolean,
  idMap: Map<string, CardIdResult>,
): SectionComparison {
  const here = (d: DeckCard) => (side ? d.side : d.main);
  const there = (d: DeckCard) => (side ? d.main : d.side);
  const rows: Row[] = field.map((f) => {
    const card = deck.find((d) => sameCard(d, f, idMap)) ?? null;
    return { field: f, card, yours: card ? here(card) : 0, other: card ? there(card) : 0 };
  });
  const count = (t: Tier) => ({
    total: rows.filter((r) => r.field.tier === t).length,
    played: rows.filter((r) => r.field.tier === t && r.yours > 0).length,
  });
  // A count tied for most common is as usual as the other: below means below all of them.
  const missing = rows.filter(
    (r) => (r.field.tier === "core" && r.yours < Math.min(...usualCopies(r.field.use))) || (r.field.tier === "popular" && !r.yours),
  );
  const mine = deck.filter((d) => here(d) > 0);
  return {
    side,
    core: count("core"),
    popular: count("popular"),
    missing,
    copies: rows.filter((r) => r.field.tier !== "flex" && r.yours > 0 && !usualCopies(r.field.use).includes(r.yours) && !missing.includes(r)),
    flex: rows.filter((r) => r.field.tier === "flex" && r.yours > 0),
    unlisted: mine
      .filter((d) => !rows.some((r) => r.card === d))
      .map((d) => ({ card: d, other: otherField.find((f) => sameCard(d, f, idMap)) ?? null })),
    cards: mine.length,
  };
}

// ---- Text ------------------------------------------------------------------------------------

export interface CompareView {
  input: DeckInput;
  a: LoadedArchetype;
  breakdown: Breakdown;
  deck: DeckCard[];
  /** Deck entries that did not resolve, as given. */
  unknown: string[];
  idMap: Map<string, CardIdResult>;
  /** The window arguments as given, for the get_archetype hint. */
  windowArgs: Record<string, string>;
}

const copiesText = (n: number) => (n ? `${n}x` : "none");

/** "Name (ID)" for a field card: the deck's own printing when it has the card, else the id looked up. */
function fieldName(r: Row, idMap: Map<string, CardIdResult>): string {
  return r.card ? `${r.field.use.cardName} (${r.card.ids.join(", ")})` : withId(r.field.use.cardName, idMap);
}

function rowLine(r: Row, decks: number, side: boolean, idMap: Map<string, CardIdResult>): string {
  const elsewhere = r.other ? ` (${r.other}x in your ${side ? "main deck" : "sideboard"})` : "";
  return `  ${fieldName(r, idMap)} | yours ${copiesText(r.yours)}${elsewhere} | ${cardUseText(r.field.use, decks)}`;
}

/** Cards only the given deck plays, named in a section's summary line before "and N more". */
const UNLISTED_NAMED = 5;

function sectionText(s: SectionComparison, decks: number, idMap: Map<string, CardIdResult>): string[] {
  const where = s.side ? "Sideboard" : "Main deck";
  const core = s.missing.filter((r) => r.field.tier === "core");
  const gaps: string[] = [];
  const absent = core.filter((r) => !r.yours).length;
  if (absent) gaps.push(`${absent} missing`);
  if (core.length > absent) gaps.push(`${core.length - absent} below the usual count`);
  const section = s.side ? "sideboard" : "main deck";
  // Named, up to UNLISTED_NAMED, so the count is never all the reader gets.
  const named = s.unlisted.slice(0, UNLISTED_NAMED).map((u) => u.card.name);
  const more = s.unlisted.length - named.length;
  const yoursAlone = s.unlisted.length
    ? `${s.unlisted.length} ${s.unlisted.length === 1 ? "is" : "are"} yours alone, in no sampled deck's ${section}: ${named.join("; ")}${more ? `; and ${more} more` : ""}`
    : `every one is in some sampled deck's ${section}`;
  const out = [
    `${where}: plays ${s.core.played} of ${s.core.total} core cards${gaps.length ? ` (${gaps.join(", ")})` : ""} and ${s.popular.played} of ${s.popular.total} popular cards; of its ${plural(s.cards, "different card")}, ${s.flex.length} ${s.flex.length === 1 ? "is" : "are"} flex and ${yoursAlone}.`,
  ];
  const block = (title: string, lines: string[]) => {
    if (lines.length) out.push(`${where}, ${title}:`, ...lines);
  };
  const lines = (rows: Row[]) => rows.map((r) => rowLine(r, decks, s.side, idMap));
  block("missing core and popular cards, and core cards below their usual count", lines(s.missing));
  block("copy counts unlike the usual", lines(s.copies));
  block("your flex cards (in 50% of decks or less)", lines(s.flex));
  block(
    `your cards no deck in the sample ${s.side ? "sideboards" : "main-decks"}`,
    s.unlisted.map(
      ({ card, other }) =>
        `  ${card.name} (${card.ids.join(", ")}) | yours ${copiesText(s.side ? card.side : card.main)}${other ? ` | ${s.side ? "main deck" : "sideboard"}: ${cardUseText(other.use, decks)}` : ""}`,
    ),
  );
  return out;
}

const leaderText = (a: LoadedArchetype) => `${a.leader.name}${a.leader.id ? ` (${a.leader.id})` : ""}`;

function head(v: Pick<CompareView, "input" | "a">): string[] {
  const { a } = v;
  const out = [`${v.input.name ? `Deck "${v.input.name}"` : "Your deck"} against ${leaderText(a)} / ${a.baseName || a.base?.group}`];
  out.push(`Window: ${a.w.description}`);
  if (a.base && a.base.kind === "base" && a.base.group !== a.base.name)
    out.push(`Base: ${a.base.description}; the comparison covers the whole group.`);
  return out;
}

/** Text for an archetype with no decks in the window: where to look instead. */
export function formatNoDecks(v: Pick<CompareView, "input" | "a" | "idMap" | "windowArgs">): string {
  const { a } = v;
  const out = head(v);
  // The Base line above already names a plain base's group.
  const base = a.base && a.base.group !== a.base.name ? `base group "${a.base.group}"` : (a.base?.description ?? a.baseName);
  out.push(`No ${leaderText(a)} decks with ${base} were recorded in this window, so there is nothing to compare with.`);
  if (a.bases?.length) {
    const top = a.bases[0].baseName;
    out.push(
      `This leader's bases in the window: ${formatBases(a.bases, a.windowDecks, v.idMap)}. compare_deck uses the deck's own base; get_archetype ${JSON.stringify({ leader: a.leader.id ?? a.leader.name, base: top, ...v.windowArgs })} shows what those decks play.`,
    );
  }
  if (a.w.previous && a.w.current)
    out.push(`The current window started ${a.w.startDate}; try window "previous" ("${a.w.previous.label}").`);
  else if (a.bases?.length) out.push("Another window may have decks of this archetype: try window, or start_date and end_date.");
  else out.push("Try another window, or get_meta to see which leaders are played.");
  return out.join("\n");
}

export function formatComparison(v: CompareView): string {
  const { a, idMap } = v;
  const d = a.detail;
  const k = SECTION_KEYS[v.breakdown];
  const counts = d.deckCounts ?? {};
  const decks = num(counts[k.count]);
  const others = BREAKDOWNS.filter((b) => b !== v.breakdown)
    .map((b) => `"${b}" ${plural(num(counts[SECTION_KEYS[b].count]), "deck")}`)
    .join(", ");
  const out = head(v);
  if (!decks) {
    out.push(`No ${k.label} decks of this archetype in the window (breakdown ${others}), so there is nothing to compare with; try breakdown "all".`);
    return out.join("\n");
  }
  const which = v.breakdown === "all" ? `all ${plural(decks, "deck")}` : `the ${plural(decks, `${k.label} deck`)}`;
  out.push(
    `Compared with the card choices of ${which} of this archetype (breakdown "${v.breakdown}"; also ${others}). Legality is not checked here: check_deck does that.`,
  );
  out.push(...sampleNotes(a, decks, v.breakdown === "all" ? "deck" : `${k.label} deck`));
  const main = fieldCards(d[k.main]);
  const side = fieldCards(d[k.side]);
  const m = compareSection(v.deck, main, side, false, idMap);
  const s = compareSection(v.deck, side, main, true, idMap);
  out.push("", ...sectionText(m, decks, idMap), "", ...sectionText(s, decks, idMap));
  if (v.unknown.length)
    out.push(`Not compared (no such card on swu-db; check_deck says why): ${v.unknown.join(", ")}.`);
  // Call-specific arguments only: the first missing card the deck has in neither section (when
  // its id is known), and get_archetype's arguments, window included, for this archetype.
  const id = [...m.missing, ...s.missing]
    .filter((r) => !r.card)
    .map((r) => idMap.get(r.field.use.cardName)?.id)
    .find(Boolean);
  const archArgs = { leader: a.leader.id ?? a.leader.name, base: a.baseName, ...v.windowArgs, ...(v.breakdown === "all" ? {} : { breakdown: v.breakdown }) };
  out.push(
    "",
    `Next: ${id ? `get_card {"id": "${id}"} for a missing card's text; ` : ""}get_archetype ${JSON.stringify(archArgs)} for the full card list, matchups and best finishes.`,
  );
  return out.join("\n");
}

// ---- Registration ----------------------------------------------------------------------------

interface CompareArgs {
  deck_json?: string;
  name?: string;
  leader?: string;
  base?: string;
  deck?: { id?: string; name?: string; count: number }[];
  sideboard?: { id?: string; name?: string; count: number }[];
  format?: string;
  window?: string;
  start_date?: string;
  end_date?: string;
  breakdown?: Breakdown;
}

async function compareDeck(args: CompareArgs, up: Upstream, opts: MetaToolOptions): Promise<string> {
  const deck = await resolveDeck(deckInput(args), up);
  // The archetype is the deck's own leader and base; get_archetype's loader resolves them by id.
  const card = (raw: string, what: string) => {
    const c = deck.cards.get(normId(raw));
    if (!c) throw new Error(`${what}: ${deck.problems.get(normId(raw)) ?? `${normId(raw)} not found.`}`);
    return cardId(c);
  };
  const windowArgs: Record<string, string> = {};
  for (const f of ["format", "window", "start_date", "end_date"] as const) if (args[f]?.trim()) windowArgs[f] = args[f].trim();
  const arch: ArchetypeArgs = { leader: card(deck.input.leader, "Leader"), base: card(deck.input.base, "Base"), ...windowArgs };
  const a = await loadArchetype(arch, up, opts);
  const { cards, unknown } = deckCards(deck.input, deck.cards);
  if (!a.detail) {
    const refs = (a.bases ?? []).filter((b) => !isBaseGroupLabel(b.baseName)).map((b) => ({ name: b.baseName, type: "Base" }));
    return formatNoDecks({ input: deck.input, a, idMap: await ids(refs, up), windowArgs });
  }
  const breakdown = args.breakdown ?? "all";
  const k = SECTION_KEYS[breakdown];
  const names = [...fieldCards(a.detail[k.main]), ...fieldCards(a.detail[k.side])].map((f) => f.use.cardName);
  const idMap = await ids(cardRefs([...new Set(names)], a.detail), up);
  return formatComparison({ input: deck.input, a, breakdown, deck: cards, unknown, idMap, windowArgs });
}

export function registerCompareTool(server: McpServer, up: Upstream, opts: MetaToolOptions = {}): void {
  server.registerTool(
    "compare_deck",
    {
      description: `Compare a deck with what tournament decks of its archetype (its own leader + base) actually play, to see where the list departs from the consensus: the core cards (in 90%+ of decks) it lacks or runs fewer of, the popular ones (over 50% and under 90%) it leaves out, copy counts unlike the usual, its flex cards (50% or less) and the cards no deck in the sample plays; main deck and sideboard apart. Each line: your copies (and any in your other section), the % of decks playing the card there, then the % of all compared decks running 3, 2 or 1 copies; the usual count is the most common one (ties are all usual). Reprints and variants count as one card. A plain base counts as its aspect and HP group, as in get_meta. A tournament list from the window is itself one of the compared decks, which weighs most in a small sample.
Give the deck as check_deck takes it. It compares only and does not check legality: use check_deck for that. For how to read these numbers and build with them: get_deckbuilding_guide.`,
      inputSchema: toolInput({
        ...deckFieldsShort,
        ...windowFieldsShort,
        breakdown: z
          .enum(BREAKDOWNS)
          .optional()
          .describe('Which decks to compare with: "all" decks of the archetype (default), "top8" or "winners".'),
      }),
    },
    async (args) => {
      try {
        return text(await compareDeck(args, up, opts));
      } catch (e) {
        return fail(e);
      }
    },
  );
}
