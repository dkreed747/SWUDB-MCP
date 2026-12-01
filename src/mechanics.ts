// get_mechanics: the keywords a main set introduced and reuses, with reminder text quoted from a
// card, plus the set's tokens; or one keyword across sets. swu-db has no mechanics or glossary
// data, so everything here is derived from card data at request time and says so.
//
// Workers free plan budget (10 ms CPU, 50 subrequests): a set is read from s:<set> (normal
// printings only, ~170 KB, where /cards/<set> with every variant is ~600 KB). Where a keyword
// first appeared is asked of the earlier main sets in two searches limited to the keywords in
// question: the oldest main set first (it settles most keywords), then every other earlier set
// at once for the rest. For HMW that is 5 requests and ~290 KB in all; one search for every
// keyword over every earlier set would be ~650 KB, one k: search per keyword ~870 KB.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type Card, cardId, formatCard, groupPrintings, isToken } from "./deck.ts";
import { toolInput } from "./schema.ts";
import { isoDate, type SetInfo } from "./sets.ts";
import { api, searchCards, type Upstream } from "./swudb.ts";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const fail = (e: unknown) => ({
  content: [{ type: "text" as const, text: `Error: ${e instanceof Error ? e.message : String(e)}` }],
  isError: true,
});

/** A main set (isBaseSet with a release date), as ordered by release. */
export interface MainSet {
  id: string;
  name: string;
  date: string;
}

/** Main sets oldest first; sets without a readable release date are left out. */
export function mainSets(sets: SetInfo[]): MainSet[] {
  return sets
    .flatMap((s) => {
      const date = isoDate(s.releaseDate);
      return s.isBaseSet && date ? [{ id: s.setId.toUpperCase(), name: s.fullName ?? s.setId, date }] : [];
    })
    .sort((a, b) => (a.date === b.date ? a.id.localeCompare(b.id) : a.date < b.date ? -1 : 1));
}

/** swu-db lists "Keyword" and "Keywords" as keywords of cards that refer to keywords in general. */
const isJunk = (k: string) => /^keywords?$/i.test(k.trim());

/** The card's keywords from swu-db's Keywords field, without the junk entries. */
export function keywordsOf(c: Card): string[] {
  return (c.Keywords ?? []).map((k) => k.trim()).filter((k) => k && !isJunk(k));
}

const hasKeyword = (c: Card, k: string) => keywordsOf(c).some((x) => x.toLowerCase() === k.toLowerCase());

/**
 * A k: term for a keyword. k: matches substrings, and a quote inside an or-group empties the
 * whole result, so the longest run of letters and digits is searched; callers match exactly.
 */
export function keywordTerm(k: string): string {
  const runs = k.match(/[\p{L}\p{N}]+/gu) ?? [k];
  return `k:${runs.reduce((a, b) => (b.length > a.length ? b : a), "").toLowerCase()}`;
}

const anyOf = (terms: string[]) => (terms.length > 1 ? `(${terms.join(" or ")})` : terms[0]);

/** A keyword's reminder text as one card prints it. */
export interface Reminder {
  card: Card;
  /** The whole line, e.g. "Raid 1 (This unit gets +1/+0 while attacking.)". */
  line: string;
  /** The parenthetical normalized for grouping wordings (numbers, pronouns, quotes, case). */
  wording: string;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function normWording(s: string): string {
  return s
    .replace(/[’‘]/g, "'")
    .replace(/\d+/g, "#")
    .replace(/\b(he|she)\b/gi, "it")
    .replace(/\b(him|her)\b/gi, "it")
    .replace(/\bhis\b/gi, "its")
    .toLowerCase()
    .trim();
}

const reminderRe = (keyword: string) => new RegExp(`^${esc(keyword)}(?![\\p{L}\\p{N}])(.*?)\\s*\\(([^()]*)\\)$`, "iu");

/**
 * Lines of the card's text that start with the keyword and end in a parenthetical: the keyword
 * printed as the card's own ability with its reminder text ("Sentinel (...)", "Raid 2 (...)",
 * "Bounty - Draw a card. (...)", "Smuggle [C=3 Aggression] (...)").
 */
export function remindersOn(c: Card, keyword: string, re = reminderRe(keyword)): Reminder[] {
  const out: Reminder[] = [];
  for (const t of [c.FrontText, c.BackText, c.EpicAction]) {
    for (const raw of (t ?? "").split("\n")) {
      const line = raw.trim();
      const m = re.exec(line);
      if (m) out.push({ card: c, line, wording: normWording(m[2]) });
    }
  }
  return out;
}

/** Reminder wordings among the cards, most printed first; each with its shortest line. */
export function wordings(cards: Card[], keyword: string): { best: Reminder; cards: Card[] }[] {
  // Quote the shortest line, preferring one that spells the keyword as given ("Sentinel", not "SENTINEL").
  const rank = (r: Reminder) => r.line.length + (r.line.startsWith(keyword) ? 0 : 10_000);
  const re = reminderRe(keyword);
  const groups = new Map<string, { best: Reminder; cards: Card[] }>();
  const seen = new Set<string>();
  for (const c of cards) {
    if (seen.has(cardId(c))) continue;
    seen.add(cardId(c));
    for (const r of remindersOn(c, keyword, re)) {
      const g = groups.get(r.wording);
      if (!g) groups.set(r.wording, { best: r, cards: [c] });
      else {
        if (!g.cards.includes(c)) g.cards.push(c);
        if (rank(r) < rank(g.best)) g.best = r;
      }
    }
  }
  return [...groups.values()].sort((a, b) => b.cards.length - a.cards.length);
}

/** The most printed reminder wording among the cards, quoted from its shortest line. */
export function pickReminder(cards: Card[], keyword: string): Reminder | undefined {
  return wordings(cards, keyword)[0]?.best;
}

/**
 * The main set each keyword first appeared in, among `earlier` (oldest first). Two searches at
 * most: the oldest set, then all others at once for the keywords not found there. Returns the
 * cards found too, as a source of reminder text.
 */
export async function firstSets(
  keywords: string[],
  earlier: MainSet[],
  up: Upstream,
): Promise<{ first: Map<string, string>; found: Card[] }> {
  const first = new Map<string, string>();
  const found: Card[] = [];
  const order = new Map(earlier.map((s, i) => [s.id, i]));
  const note = (cards: Card[]) => {
    const sorted = cards.filter((c) => order.has(c.Set.toUpperCase()));
    sorted.sort((a, b) => (order.get(a.Set.toUpperCase()) ?? 0) - (order.get(b.Set.toUpperCase()) ?? 0));
    for (const c of sorted) {
      found.push(c);
      for (const k of keywords) if (!first.has(k) && hasKeyword(c, k)) first.set(k, c.Set.toUpperCase());
    }
  };
  if (!keywords.length || !earlier.length) return { first, found };
  const sets = (ss: MainSet[]) => anyOf(ss.map((s) => `s:${s.id.toLowerCase()}`));
  note(await searchCards(`${sets(earlier.slice(0, 1))} ${anyOf(keywords.map(keywordTerm))}`, undefined, undefined, up));
  const rest = keywords.filter((k) => !first.has(k));
  if (rest.length && earlier.length > 1)
    note(await searchCards(`${sets(earlier.slice(1))} ${anyOf(rest.map(keywordTerm))}`, undefined, undefined, up));
  return { first, found };
}

const DERIVED =
  "Derived from swu-db card data at request time (normal printings), not from a rules document.";

function quote(r: Reminder | undefined, keyword: string, note = ""): string {
  if (!r) return `no card checked prints its reminder text (try get_mechanics with keyword "${keyword}")`;
  return `reminder text quoted from ${cardId(r.card)} ${r.card.Name}${note}: "${r.line}"`;
}

/** Input for formatSetMechanics: everything already fetched. */
export interface SetData {
  set: MainSet;
  /** Earlier main sets, oldest first. */
  earlier: MainSet[];
  /** The set's normal printings, tokens included. */
  cards: Card[];
  /** First main set per keyword used in the set (absent: no earlier main set has it). */
  first: Map<string, string>;
  /** Cards from earlier sets with the set's keywords: reminder text when the set prints none. */
  older: Card[];
  /** Every token printing (type:token). */
  tokens: Card[];
}

export function formatSetMechanics(d: SetData): string {
  const code = d.set.id;
  const own = d.cards.filter((c) => c.Set.toUpperCase() === code);
  const units = own.filter((c) => !isToken(c));
  // Keyword spelled as the set's cards spell it -> the set's cards listing it.
  const used = new Map<string, Card[]>();
  for (const c of units)
    for (const k of keywordsOf(c)) {
      const key = [...used.keys()].find((x) => x.toLowerCase() === k.toLowerCase()) ?? k;
      const list = used.get(key) ?? [];
      if (!list.includes(c)) list.push(c);
      used.set(key, list);
    }
  const sorted = [...used.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const line = ([k, cards]: [string, Card[]], firstIn?: string) => {
    const mine = pickReminder(cards, k);
    const r = mine ?? pickReminder(d.older.filter((c) => hasKeyword(c, k)), k);
    const where = firstIn ? ` (first in ${firstIn})` : "";
    return `- ${k}${where}, ${cards.length} card(s); ${quote(r, k, mine || !r ? "" : ` (no ${code} card prints it)`)}`;
  };
  const fresh = sorted.filter(([k]) => !d.first.has(k));
  const old = sorted.filter(([k]) => d.first.has(k));

  const out = [
    `${code} ${d.set.name}, main set released ${d.set.date}: keywords and tokens. ${DERIVED}`,
    "",
    d.earlier.length
      ? `Keywords new in ${code} (no card in an earlier main set has them):`
      : `Keywords new in ${code} (${code} is the first main set, so every keyword it uses is new):`,
    ...(fresh.length ? fresh.map((e) => line(e)) : ["- none"]),
  ];
  if (old.length) {
    out.push("", `Keywords from earlier sets used in ${code}:`, ...old.map((e) => line(e, d.first.get(e[0]))));
  }
  if (!used.size) out.push("", `No ${code} card lists a keyword.`);

  // Each token once (Beast HMW_T03-T05 are one token in three arts), marked new or not.
  const order = new Map(d.earlier.map((s, i) => [s.id, i]));
  const tokenKey = (c: Card) => `${c.Name}|${c.Type}`.toLowerCase();
  const firstToken = new Map<string, string>();
  for (const t of d.tokens) {
    const s = t.Set.toUpperCase();
    if (!order.has(s)) continue;
    const k = tokenKey(t);
    const prev = firstToken.get(k);
    if (!prev || (order.get(s) ?? 0) < (order.get(prev) ?? 0)) firstToken.set(k, s);
  }
  const toks = groupPrintings(
    own.filter(isToken).sort((a, b) => a.Number.localeCompare(b.Number, undefined, { numeric: true })),
  );
  out.push("", `Token cards printed in ${code}:`);
  if (!toks.length) out.push("- none");
  for (const { card: t, others } of toks) {
    const since = firstToken.get(tokenKey(t));
    const bits = [formatCard(t, false), since ? `also in earlier sets (first in ${since})` : `new in ${code}`];
    if (others.length) bits.push(`same token as ${others.map(cardId).join(", ")}`);
    const body = t.FrontText?.trim() ? ` "${t.FrontText.trim().replace(/\s*\n\s*/g, " / ")}"` : " (no rules text)";
    out.push(`- ${bits.join(" | ")}:${body}`);
  }

  out.push(
    "",
    `Notes: card counts are ${code} cards whose swu-db Keywords list the keyword, including cards that only give it to another unit. "First in" is the oldest main set with a card listing it. Reminder text is quoted from the named card; wording can differ between printings. Only keywords and tokens are covered, not named abilities, traits or set themes: search_cards with s:${code.toLowerCase()} and t:"..." or tr:... finds those, and k:<keyword> s:${code.toLowerCase()} lists the cards.`,
  );
  return out.join("\n");
}

/** Input for formatKeyword: k:<keyword> results and the main sets. */
export function formatKeyword(keyword: string, cards: Card[], main: MainSet[]): string {
  const order = new Map(main.map((s, i) => [s.id, i]));
  const inMain = cards
    .filter((c) => order.has(c.Set.toUpperCase()) && hasKeyword(c, keyword))
    .sort((a, b) => (order.get(a.Set.toUpperCase()) ?? 0) - (order.get(b.Set.toUpperCase()) ?? 0));
  const name = keywordsOf(inMain[0]).find((k) => k.toLowerCase() === keyword.toLowerCase()) ?? keyword;
  const perSet = new Map<string, number>();
  for (const c of inMain) perSet.set(c.Set.toUpperCase(), (perSet.get(c.Set.toUpperCase()) ?? 0) + 1);
  const firstSet = main[order.get(inMain[0].Set.toUpperCase()) ?? 0];

  const out = [`Keyword ${name}. ${DERIVED}`, `First main set with it: ${firstSet.id} ${firstSet.name} (released ${firstSet.date}).`];
  // Newest wording first: the latest set that prints the reminder decides the quote.
  const re = reminderRe(name);
  const latest = [...inMain].reverse().find((c) => remindersOn(c, name, re).length);
  if (!latest) out.push(`No card prints its reminder text; read the cards with search_cards k:${keywordTerm(name).slice(2)}.`);
  else {
    const fromLatest = pickReminder(
      inMain.filter((c) => c.Set.toUpperCase() === latest.Set.toUpperCase()),
      name,
    ) as Reminder;
    out.push(`Its ${quote(fromLatest, name, " (the newest set that prints it)")}`);
    const others = wordings(inMain, name).filter((w) => w.best.wording !== fromLatest.wording);
    if (others.length) {
      out.push("Other wordings printed (numbers and pronouns aside):");
      for (const w of others.slice(0, 3)) {
        const sets = [...new Set(w.cards.map((c) => c.Set.toUpperCase()))];
        out.push(`- "${w.best.line}" (${w.cards.length} card(s) in ${sets.join(", ")}, e.g. ${cardId(w.best.card)})`);
      }
      if (others.length > 3) out.push(`- and ${others.length - 3} more`);
    }
  }
  out.push(
    `Cards listing it, per main set: ${main
      .filter((s) => perSet.has(s.id))
      .map((s) => `${s.id} ${perSet.get(s.id)}`)
      .join(", ")}.`,
    `Notes: counts are normal printings whose swu-db Keywords list ${name}, including cards that only give it to another unit. Reminder text is quoted from the named card. search_cards with k:${keywordTerm(name).slice(2)} lists the cards.`,
  );
  return out.join("\n");
}

async function getMainSets(up: Upstream): Promise<{ all: SetInfo[]; main: MainSet[] }> {
  const json = await api("/sets", up);
  const all: SetInfo[] = Array.isArray(json) ? json : (json?.data ?? []);
  return { all, main: mainSets(all) };
}

export async function setMechanics(code: string, up: Upstream): Promise<string> {
  const want = code.trim().toUpperCase();
  if (!/^[A-Z0-9]{1,12}$/.test(want)) throw new Error(`"${code}" is not a set code. Use a code like HMW (list_sets lists them).`);
  const [{ all, main }, cards, tokens] = await Promise.all([
    getMainSets(up),
    searchCards(`s:${want.toLowerCase()}`, undefined, undefined, up),
    searchCards("type:token", undefined, undefined, up),
  ]);
  const set = main.find((s) => s.id === want);
  if (!set) {
    const codes = main.map((s) => s.id).join(", ");
    const other = all.find((s) => s.setId.toUpperCase() === want);
    if (other)
      throw new Error(
        `${want} (${other.fullName ?? "?"}) is not a main set${other.parentSetId ? `; it is a promo set for ${other.parentSetId}` : ""}. get_mechanics covers main sets: ${codes}.`,
      );
    throw new Error(`Unknown set code "${code}". Main sets: ${codes}. list_sets lists every set.`);
  }
  const earlier = main.filter((s) => s.date < set.date);
  const keywords: string[] = [];
  for (const c of cards)
    if (c.Set.toUpperCase() === want && !isToken(c))
      for (const k of keywordsOf(c)) if (!keywords.some((x) => x.toLowerCase() === k.toLowerCase())) keywords.push(k);
  const { first, found } = await firstSets(keywords, earlier, up);
  return formatSetMechanics({ set, earlier, cards, first, older: found, tokens });
}

export async function keywordMechanics(raw: string, up: Upstream): Promise<string> {
  // "Raid 2", "Smuggle [C=3]", "Bounty - ..." name the keyword Raid, Smuggle, Bounty.
  const keyword = raw.trim().replace(/\s*(\d+|\[.*|\(.*|[—–-].*)$/, "").trim();
  if (!/[\p{L}\p{N}]/u.test(keyword)) throw new Error(`"${raw}" is not a keyword.`);
  const [{ main }, cards] = await Promise.all([
    getMainSets(up),
    searchCards(keywordTerm(keyword), undefined, undefined, up),
  ]);
  const mainIds = new Set(main.map((s) => s.id));
  if (!isJunk(keyword) && cards.some((c) => mainIds.has(c.Set.toUpperCase()) && hasKeyword(c, keyword)))
    return formatKeyword(keyword, cards, main);
  const near = [...new Set(cards.flatMap(keywordsOf))].filter((k) => k.toLowerCase().includes(keyword.toLowerCase()));
  if (near.length) throw new Error(`No keyword "${keyword}". Did you mean: ${near.sort().join(", ")}?`);
  const json = await api("/catalog/keywords", up);
  const known: string[] = (Array.isArray(json) ? json : (json?.data ?? [])).filter((k: string) => !isJunk(k));
  throw new Error(`No keyword "${keyword}" on any card. Keywords swu-db lists: ${known.join(", ")}.`);
}

export function registerMechanicsTool(server: McpServer, up: Upstream): void {
  server.registerTool(
    "get_mechanics",
    {
      description: `What a Star Wars: Unlimited main set's keywords and tokens are, or what one keyword means, in one call.
With set (e.g. "HMW"): the keywords the set introduced (no card in an earlier main set has them) and the earlier keywords it uses with the set each first appeared in, each with a card count and its reminder text quoted from a named card, then the set's token cards, marked new or not.
With keyword (e.g. "Fortify"): the first main set with it, its reminder text and older wordings, and how many cards per main set have it.
Use it instead of reading cards to learn what a set adds or what a keyword does; then search_cards with k:<keyword> (and s:<set>) lists the cards. Derived from swu-db card data at request time: keywords and tokens only, not named abilities, traits or set themes.`,
      inputSchema: toolInput({
        set: z.string().optional().describe('Main set code, any case, e.g. "HMW" or "sor" (list_sets has the codes)'),
        keyword: z.string().optional().describe('One keyword, any case, e.g. "Fortify" or "raid"'),
      }),
    },
    async ({ set, keyword }) => {
      try {
        if (set?.trim() && keyword?.trim()) return fail(new Error("Give set or keyword, not both."));
        if (set?.trim()) return text(await setMechanics(set, up));
        if (keyword?.trim()) return text(await keywordMechanics(keyword, up));
        return fail(new Error('Give set (e.g. "HMW") or keyword (e.g. "Fortify").'));
      } catch (e) {
        return fail(e);
      }
    },
  );
}
