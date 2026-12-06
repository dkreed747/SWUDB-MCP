// diff_decks: what changed between two decks. The diff and its text are pure (diffDecks,
// formatDiff); the tool looks both decks up as check_deck does, the second reusing the first's
// cards, and merges printings as compare_deck does (deckCards), so a reprint is not a change.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type DeckCard, deckCards } from "./compare.ts";
import { type Card, cardId, type DeckPrice, deckPrice, FORMATS, fullName, nameKey, normId } from "./deck.ts";
import { metaName } from "./metacards.ts";
import { deckFieldsShort, deckInput, toolInput } from "./schema.ts";
import { type ResolvedDeck, resolveDeck, type Upstream } from "./swudb.ts";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const fail = (e: unknown) => ({
  content: [{ type: "text" as const, text: `Error: ${e instanceof Error ? e.message : String(e)}` }],
  isError: true,
});

// ---- The diff (pure) -------------------------------------------------------------------------

export interface Copies {
  main: number;
  side: number;
}

/** One card that differs, every printing merged: its copies in A and in B. */
export interface CardDiff {
  name: string;
  /** The printings either deck uses, normalized ids. */
  ids: string[];
  a: Copies;
  b: Copies;
}

export interface SectionDiff {
  onlyA: CardDiff[];
  onlyB: CardDiff[];
  counts: CardDiff[];
}

export interface DeckDiff {
  main: SectionDiff;
  side: SectionDiff;
  /** Cards with the same total in both decks whose copies only changed section. */
  moved: CardDiff[];
  /** Copies both decks have, per section (the smaller count of each card). */
  shared: Copies;
  totals: { a: Copies; b: Copies };
}

const sum = (cs: DeckCard[], f: (d: DeckCard) => number) => cs.reduce((n, d) => n + f(d), 0);

/**
 * The differences between two decks' cards (deckCards: printings merged by name and subtitle).
 * A card whose total is the same in both and only its split between main deck and sideboard
 * changed is "moved", listed once and nowhere else; any other change is shown per section with
 * both decks' counts. Order: A's cards as given, then cards only B has. Pure.
 */
export function diffDecks(a: DeckCard[], b: DeckCard[]): DeckDiff {
  const byKey = new Map<string, CardDiff>();
  const add = (d: DeckCard, which: "a" | "b") => {
    const c = byKey.get(d.key) ?? { name: d.name, ids: [], a: { main: 0, side: 0 }, b: { main: 0, side: 0 } };
    for (const id of d.ids) if (!c.ids.includes(id)) c.ids.push(id);
    c[which] = { main: d.main, side: d.side };
    byKey.set(d.key, c);
  };
  for (const d of a) add(d, "a");
  for (const d of b) add(d, "b");
  const all = [...byKey.values()];
  const moved = all.filter((c) => c.a.main + c.a.side === c.b.main + c.b.side && c.a.main !== c.b.main);
  const section = (k: keyof Copies): SectionDiff => {
    const rest = all.filter((c) => !moved.includes(c) && c.a[k] !== c.b[k]);
    return {
      onlyA: rest.filter((c) => !c.b[k]),
      onlyB: rest.filter((c) => !c.a[k]),
      counts: rest.filter((c) => c.a[k] && c.b[k]),
    };
  };
  return {
    main: section("main"),
    side: section("side"),
    moved,
    shared: {
      main: all.reduce((n, c) => n + Math.min(c.a.main, c.b.main), 0),
      side: all.reduce((n, c) => n + Math.min(c.a.side, c.b.side), 0),
    },
    totals: {
      a: { main: sum(a, (d) => d.main), side: sum(a, (d) => d.side) },
      b: { main: sum(b, (d) => d.main), side: sum(b, (d) => d.side) },
    },
  };
}

// ---- Text ------------------------------------------------------------------------------------

/** One deck as the text needs it. */
export interface DiffSide {
  name?: string;
  /** Leader and base as given, and the card when it resolved. */
  leader: { raw: string; card?: Card };
  base: { raw: string; card?: Card };
  /** Entries that did not resolve, as given. */
  unknown: string[];
  /** The deck's market price (deckPrice), when looked up. */
  price?: DeckPrice;
}

/**
 * "Price (...): A $X, B $Y (B +$Z)": what the change costs. "" without prices, when a leader or
 * base did not resolve (the totals would not compare), or when the totals are the same.
 */
export function priceDiffLine(a?: DeckPrice, b?: DeckPrice): string {
  if (!a || !b || a.copies === a.unpriced || b.copies === b.unpriced || a.leaderBaseFound < 2 || b.leaderBaseFound < 2) return "";
  const $ = (x: number) => `$${x.toFixed(2)}`;
  const d = b.total - a.total;
  if (Math.abs(d) < 0.005) return "";
  const gaps = [a.unpriced ? `A ${a.unpriced}` : "", b.unpriced ? `B ${b.unpriced}` : ""].filter(Boolean);
  const note = gaps.length ? `; cards with no price: ${gaps.join(", ")}` : "";
  return `Price (estimate, swu-db market, USD; whole deck with leader and base): A ${$(a.total)}, B ${$(b.total)} (B ${d < 0 ? "-" : "+"}${$(Math.abs(d))})${note}.`;
}

const cardText = (x: { raw: string; card?: Card }) => (x.card ? `${fullName(x.card)} (${cardId(x.card)})` : `"${x.raw}" (not found)`);
const sameCard = (x: { card?: Card }, y: { card?: Card }) => !!x.card && !!y.card && nameKey(metaName(x.card)) === nameKey(metaName(y.card));
const named = (c: CardDiff) => `${c.name} (${c.ids.join(", ")})`;

/** "Leader: both X" or "Leader: A X; B Y". */
function roleLine(label: string, a: DiffSide["leader"], b: DiffSide["leader"]): string {
  return sameCard(a, b) ? `${label}: both ${cardText(a)}.` : `${label}: A ${cardText(a)}; B ${cardText(b)}.`;
}

function sectionLines(s: SectionDiff, k: keyof Copies): string[] {
  const where = k === "main" ? "Main deck" : "Sideboard";
  const other: keyof Copies = k === "main" ? "side" : "main";
  // The card's copies in the other section, when either deck has some there.
  const also = (c: CardDiff) => (c.a[other] || c.b[other] ? ` (${other === "main" ? "main deck" : "sideboard"}: A ${c.a[other]}, B ${c.b[other]})` : "");
  const out: string[] = [];
  const block = (title: string, cs: CardDiff[], line: (c: CardDiff) => string) => {
    if (cs.length) out.push(`${where}, ${title}:`, ...cs.map((c) => `  ${line(c)}${also(c)}`));
  };
  block("only in A", s.onlyA, (c) => `${c.a[k]}x ${named(c)}`);
  block("only in B", s.onlyB, (c) => `${c.b[k]}x ${named(c)}`);
  block("in both, different counts", s.counts, (c) => `${named(c)}: A ${c.a[k]}, B ${c.b[k]}`);
  return out;
}

const copies = (c: Copies) => [c.main ? `${c.main} main` : "", c.side ? `${c.side} sideboard` : ""].filter(Boolean).join(" + ");

export function formatDiff(a: DiffSide, b: DiffSide, d: DeckDiff): string {
  const t = d.totals;
  const title = (s: DiffSide, c: Copies) => `${s.name ? `"${s.name}"` : "untitled"} (${c.main} main + ${c.side} sideboard)`;
  const out = [`Deck diff: A ${title(a, t.a)} / B ${title(b, t.b)}`, roleLine("Leader", a.leader, b.leader), roleLine("Base", a.base, b.base)];
  const of = (shared: number, na: number, nb: number, what: string) =>
    `${shared} of ${na === nb ? na : `A's ${na} and B's ${nb}`} ${what}`;
  out.push(`A and B share ${of(d.shared.main, t.a.main, t.b.main, "main-deck cards")} and ${of(d.shared.side, t.a.side, t.b.side, "sideboard cards")}.`);
  const price = priceDiffLine(a.price, b.price);
  if (price) out.push(price);
  const changes = [...sectionLines(d.main, "main"), ...sectionLines(d.side, "side")];
  if (d.moved.length)
    changes.push(
      "Moved between main deck and sideboard (same total):",
      ...d.moved.map((c) => `  ${named(c)}: A ${copies(c.a)}; B ${copies(c.b)}`),
    );
  if (changes.length) out.push("", ...changes);
  else out.push("Their cards are the same, copy for copy.");
  const unknown = [a.unknown.length ? `A: ${a.unknown.join(", ")}` : "", b.unknown.length ? `B: ${b.unknown.join(", ")}` : ""].filter(Boolean);
  if (unknown.length) out.push(`Not compared (no such card on swu-db; check_deck says why): ${unknown.join("; ")}.`);
  return out.join("\n");
}

// ---- Registration ----------------------------------------------------------------------------

type DeckArgs = Parameters<typeof deckInput>[0];

function side(r: ResolvedDeck, unknown: string[]): DiffSide {
  const pick = (raw: string) => ({ raw, card: r.cards.get(normId(raw)) });
  return { name: r.input.name, leader: pick(r.input.leader), base: pick(r.input.base), unknown, price: deckPrice(r.input, r.cards) };
}

/** The upstream with each URL requested once per call, so B's lookups reuse A's responses. */
function once(up: Upstream): Upstream {
  const seen = new Map<string, Promise<{ body: string; status: number; headers: Headers }>>();
  const fetch = (url: string, init: RequestInit) => {
    let p = seen.get(url);
    if (!p) {
      p = up.fetch(url, init).then(async (r) => ({ body: await r.text(), status: r.status, headers: r.headers }));
      seen.set(url, p);
    }
    return p.then((r) => new Response(r.body, { status: r.status, headers: r.headers }));
  };
  return { ...up, fetch };
}

async function diff(args: { a: DeckArgs; b: DeckArgs }, upstream: Upstream): Promise<string> {
  const up = once(upstream);
  const input = (x: DeckArgs, label: string) => {
    try {
      return deckInput(x);
    } catch (e) {
      throw new Error(`${label}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const [ia, ib] = [input(args.a, "a"), input(args.b, "b")];
  const ra = await resolveDeck(ia, up);
  // Most of B's sets are A's: B reuses A's cards and fetches only what A did not have.
  const rb = await resolveDeck(ib, up, ra.cards);
  const ca = deckCards(ra.input, ra.cards);
  const cb = deckCards(rb.input, rb.cards);
  return formatDiff(side(ra, ca.unknown), side(rb, cb.unknown), diffDecks(ca.cards, cb.cards));
}

const deckSide = (description: string) =>
  toolInput({
    ...deckFieldsShort,
    // search_decklists' check_deck objects carry format: "eternal" for Eternal lists.
    format: z.enum(FORMATS).optional().describe("Accepted so check_deck arguments paste unchanged; ignored."),
  }).describe(description);

export function registerDiffTool(server: McpServer, up: Upstream): void {
  server.registerTool(
    "diff_decks",
    {
      description: `What changed between two decks (a and b): leader and base, how many cards they share, their price, then the cards only in A, only in B and in both at different counts, main deck and sideboard apart; a card whose total is unchanged and only moved between main deck and sideboard is listed once, under Moved. Cards match by name and subtitle, so reprints and variant printings are one card. Use it to compare two tournament lists, or your deck (a SWUDB export) with a list.
It diffs only: check_deck validates a deck, compare_deck holds one against its archetype's tournament decks.`,
      inputSchema: toolInput({
        a: deckSide(
          'Deck A, as check_deck takes a deck: deck_json (a SWUDB JSON export, as text) or leader, base and deck (and sideboard), each card an id or a name. A "check_deck: {...}" object from search_decklists full: true goes here unchanged.',
        ),
        b: deckSide("Deck B, in the same form as a."),
      }),
    },
    async (args) => {
      try {
        return text(await diff(args, up));
      } catch (e) {
        return fail(e);
      }
    },
  );
}
