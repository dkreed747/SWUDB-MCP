// Pure deck logic: no network, no Workers APIs, so it can be unit-tested in Node.

export interface Card {
  Set: string;
  Number: string;
  Name: string;
  Subtitle?: string;
  Type: string;
  Aspects?: string[];
  Traits?: string[];
  Arenas?: string[];
  Cost?: string;
  Power?: string;
  HP?: string;
  FrontText?: string;
  BackText?: string;
  EpicAction?: string;
  DoubleSided?: boolean;
  Rarity?: string;
  Unique?: boolean;
  Keywords?: string[];
  VariantType?: string;
  MarketPrice?: string;
  LowPrice?: string;
  FrontArt?: string;
  BackArt?: string;
}

export interface Entry {
  id: string;
  count: number;
}

export interface DeckInput {
  name?: string;
  leader: string;
  base: string;
  deck: Entry[];
  sideboard?: Entry[];
}

/** Deck-building limits. Premier and Eternal share them; they differ only in the card pool. */
export const PREMIER = { minDeck: 50, maxCopies: 3, maxSideboard: 10 };

/** Formats check_deck can judge the card pool of, as swu-db's format: filter spells them. */
export const FORMATS = ["premier", "eternal"] as const;
export type Format = (typeof FORMATS)[number];
const FORMAT_LABEL: Record<Format, string> = { premier: "Premier", eternal: "Eternal" };

/** Why a card is not legal: suspended (banned for now) or outside the card pool (e.g. rotated out). */
export type NotLegal = "suspended" | "not in pool";

export interface Legality {
  format: Format;
  /** Deck cards that are not legal, by card id. */
  notLegal: Map<string, NotLegal>;
  /** Printings swu-db lists as not legal whose card is legal through a reprint: id -> the reprint. */
  viaReprint: Map<string, Card>;
  /** Set when the lookup failed (the reason); the maps above are then empty and mean nothing. */
  unchecked?: string;
}

/**
 * Which of `cards` swu-db's search results say are not legal. `out` holds normal printings not
 * legal in the format (suspended ones included), `suspended` the suspended ones. A normal printing
 * is judged by its id, since swu-db judges each printing and passes an old printing whose card was
 * reprinted legally; a variant printing (Hyperspace, Showcase...) by the card it prints, since
 * searches return normal printings only.
 */
export function flagNotLegal(cards: Card[], out: Card[], suspended: Card[]): Map<string, NotLegal> {
  const index = (list: Card[]) => ({ ids: new Set(list.map(cardId)), keys: new Set(list.map(printingKey)) });
  const o = index(out);
  const s = index(suspended);
  const flags = new Map<string, NotLegal>();
  for (const c of cards) {
    const variant = !!c.VariantType && c.VariantType !== "Normal";
    const has = (x: { ids: Set<string>; keys: Set<string> }) => x.ids.has(cardId(c)) || (variant && x.keys.has(printingKey(c)));
    if (has(s)) flags.set(cardId(c), "suspended");
    else if (has(o)) flags.set(cardId(c), "not in pool");
  }
  return flags;
}

export interface CardRef {
  set: string;
  num: number;
  /** Token numbers carry a T: HMW_T03 is a different card from HMW_003. */
  token?: boolean;
}

/**
 * "SOR_005", "sor-5", "SOR 005" -> { set: "SOR", num: 5 }; tokens "HMW_T03", "hmw-t3" ->
 * { set: "HMW", num: 3, token: true }. The T must follow a separator, so "CST_001" stays a card.
 */
export function parseId(id: string): CardRef | null {
  const m = /^\s*([A-Za-z][A-Za-z0-9]*?)(?:[_\-\s#]+([Tt])|[_\-\s#]*)0*(\d+)\s*$/.exec(id);
  if (!m) return null;
  const ref: CardRef = { set: m[1].toUpperCase(), num: parseInt(m[3], 10) };
  if (m[2]) ref.token = true;
  return ref;
}

/** The number as swu-db spells it in /cards/{set}/{number}: tokens only answer to "T03", not "T3". */
export function refNumber(p: CardRef): string {
  return p.token ? `T${String(p.num).padStart(2, "0")}` : String(p.num);
}

export function isToken(c: Card): boolean {
  return /token/i.test(c.Type);
}

export function cardId(c: Card): string {
  return `${c.Set.toUpperCase()}_${String(c.Number).padStart(3, "0")}`;
}

export function normId(id: string): string {
  const p = parseId(id);
  if (!p) return id.trim().toUpperCase();
  // Same spelling as cardId() gives for swu-db's own numbers ("T03", "010").
  return `${p.set}_${p.token ? refNumber(p) : String(p.num).padStart(3, "0")}`;
}

export function fullName(c: Card): string {
  return c.Subtitle ? `${c.Name}, ${c.Subtitle}` : c.Name;
}

/**
 * Identity of a card across printings. Name and subtitle alone are not enough: Snapshot Reflexes
 * is an Event in SOR and an Upgrade in SHD. Stats are included so printings whose data disagrees
 * (SOR_083 vs SHD_085 Superlaser Technician) stay visible as separate rows. Rarity, traits, price,
 * art and reminder-text wording vary between reprints of the same card, so they are left out.
 */
export function printingKey(c: Card): string {
  const parts = [c.Name, c.Subtitle, c.Type, c.Cost, c.Power, c.HP, c.Aspects?.join("/"), c.Arenas?.join("/")];
  return parts.map((p) => (p ?? "").trim().toLowerCase()).join("|");
}

export interface Printings {
  /** The printing shown: the first one in the order given. */
  card: Card;
  /** The card's other printings, in the order given. */
  others: Card[];
}

/** Merge printings of the same card, keeping the order of each card's first printing. */
export function groupPrintings(cards: Card[]): Printings[] {
  const groups = new Map<string, Printings>();
  for (const c of cards) {
    const k = printingKey(c);
    const g = groups.get(k);
    if (g) g.others.push(c);
    else groups.set(k, { card: c, others: [] });
  }
  return [...groups.values()];
}

/** Card id plus its variant when not a normal printing, e.g. "HMW_T08 (Hyperspace)". */
export function printingLabel(c: Card): string {
  return c.VariantType && c.VariantType !== "Normal" ? `${cardId(c)} (${c.VariantType})` : cardId(c);
}

/**
 * Keyword reminder text, as swu-db prints it inside parentheses: the definitions of the keywords
 * swu-db lists (Sentinel, Raid 2, Coordinate - ...), which get_mechanics explains, and the
 * search reminder "put the other cards on the bottom". Matched on the whole parenthetical, so
 * rules text that happens to be in parentheses ("(including this one)", "(lose your Force
 * token)", indirect damage, capture) stays.
 */
const REMINDER = (() => {
  const it = "(?:this unit|that unit|it|he|she|they|either of those units)";
  const defs = [
    "(?:enemy )?units in (?:this|its) arena (?:must attack a sentinel when they attack you|can't attack your non-sentinel units or your base)\\.",
    "(?:(?:when|while) attacking an enemy unit, )?deal excess damage to the opponent's base\\.",
    `(?:when ${it} attacks?, )?ignore sentinel and defeat the defender's shields\\.`,
    "this unit can't be attacked if (?:it|he|she) was (?:played|deployed) this phase\\.",
    "(?:when|after) you (?:play|deploy) (?:this unit|this leader|that unit|the unit|it), (?:it|he|she) may (?:immediately )?(?:ready and )?attack an enemy unit\\.",
    "when you deploy a leader, you may play this card from your resources, paying its cost\\. replace it with the top card of your deck\\.",
    `when ${it} attacks?, heal \\d+ damage from (?:your|its controller's) base\\.`,
    `${it} gets? \\+\\d+/\\+0 while attacking\\.`,
    "when you (?:play this unit|deploy this leader), you may attack with another unit\\. it gains this unit's other abilities for this attack\\.",
    "you may play this as an upgrade on a friendly vehicle without a pilot\\.",
    "when you (?:play|deploy|create) (?:this|that) (?:unit|leader|card|token), give (?:a shield token to (?:it|him|her)|(?:it|him|her) a shield token)\\.",
    `${it} gets? \\+1/\\+0 for each damage on (?:it|him|her)\\.`,
    "if this card is a resource, you may play (?:it|him|her) for (?:its|his|her) smuggle cost\\. replace (?:it|him|her) with the top card of your deck\\.",
    "attach this to your base, not (?:to )?a unit\\.",
    "while playing this card, defeat up to \\d+ units? you control\\. this card costs 2 less for each unit defeated this way\\.",
    "when this unit is defeated or captured, (?:your|its) opponent collects (?:its|his|her) bounty\\.",
    "put the (?:other|rest of the) cards on the bottom of your deck in a random order\\.?",
  ];
  const coordinate = "gain this (?:ability|keyword) while you control 3 or more units(?:, including this one)?\\.";
  return new RegExp(`^(?:${coordinate})?\\s*(?:${defs.join("|")})?$`, "i");
})();

/** Rules text without keyword reminder text (REMINDER). */
export function stripReminders(t: string): string {
  return t.replace(/\s*\(([^()]*)\)/g, (m, inner: string) => {
    const s = inner.replace(/’/g, "'").trim();
    return s && REMINDER.test(s) ? "" : m;
  });
}

/**
 * The usual leader deploy ("If you control N or more resources, deploy this leader.", N its cost),
 * with or without its reminder "(Flip him, ready him, and move him to the ground arena.)".
 */
function standardEpic(c: Card): boolean {
  const flip = String.raw`(?: \(Flip (?<p>\w+), ready \k<p>, and move \k<p> to the ground arena\.\))?`;
  const re = new RegExp(String.raw`^Epic Action: If you control (?<n>\d+) or more resources, deploy this leader\.${flip}$`);
  const m = re.exec(c.EpicAction?.trim() ?? "");
  return m?.groups?.n === c.Cost;
}

/**
 * `lean` leaves out rarity and price: a deck's card rows, where get_card has both. `brief` (a
 * search row) leaves out rarity, keyword reminder text and a leader's usual epic action (its
 * cost says when it deploys).
 */
export function formatCard(c: Card, withText = true, lean = false, brief = false): string {
  // swu-db gives tokens cost "0", rarity "Common" and price "0.00"; none of it means anything.
  const token = isToken(c);
  const traits = c.Traits?.filter((t) => t.trim()) ?? []; // The Force token has [""]
  const bits = [cardId(c), fullName(c), c.Type];
  if (c.Aspects?.length) bits.push(c.Aspects.join("/"));
  if (!token && c.Cost !== undefined && c.Cost !== "") bits.push(`cost ${c.Cost}`);
  if (c.Power || c.HP) bits.push(`${c.Power ?? "-"}/${c.HP ?? "-"}`);
  if (c.Arenas?.length) bits.push(c.Arenas.join("/"));
  if (traits.length) bits.push(traits.join(", "));
  if (c.Rarity && !token && !lean && !brief) bits.push(c.Rarity);
  if (c.Unique) bits.push("unique");
  // Otherwise a Hyperspace or Foil printing looks exactly like the normal one.
  if (c.VariantType && c.VariantType !== "Normal") bits.push(`${c.VariantType} printing`);
  if (c.MarketPrice && !token && !lean) bits.push(`$${c.MarketPrice}`);
  let out = bits.join(" | ");
  if (withText) {
    const t = (s: string) =>
      brief
        ? s
            .split("\n")
            .map((l) => stripReminders(l).trim())
            .filter(Boolean)
            .join(" / ")
        : s.replace(/\s*\n\s*/g, " / ");
    if (c.FrontText) out += `\n    ${t(c.FrontText)}`;
    if (c.EpicAction && !(brief && standardEpic(c))) out += `\n    ${epicAction(c.EpicAction)}`;
    if (c.BackText) out += `\n    Back: ${t(c.BackText)}`;
    // Say so, so a card with no abilities is not mistaken for text being left out.
    if (!c.FrontText?.trim() && !c.EpicAction?.trim() && !c.BackText?.trim()) out += "\n    (no rules text)";
  }
  return out;
}

/**
 * Names of the tokens a card's text refers to, from the capitalised words before "token":
 * "create a Beast token" -> Beast, "Create a TIE Fighter token" -> TIE Fighter,
 * "give a Shield token" -> Shield. Tokens themselves are skipped.
 */
export function tokenNames(c: Card): string[] {
  if (isToken(c)) return [];
  const text = [c.FrontText, c.EpicAction, c.BackText].filter(Boolean).join("\n");
  const names = new Set<string>();
  for (const m of text.matchAll(/((?:[A-Z][\w'-]*[ \t]+){1,3}?)[Tt]okens?\b/g)) names.add(m[1].trim());
  return [...names];
}

/** Whether a phrase before "token" names this token: "Beast", "Force" (The Force), "Enemy Credit". */
export function namesToken(phrase: string, tokenName: string): boolean {
  const [a, b] = [phrase.toLowerCase(), tokenName.toLowerCase()];
  return a === b || a.endsWith(` ${b}`) || b.endsWith(` ${a}`);
}

/** Of the given tokens, those this card's text refers to. */
export function tokensOf(c: Card, tokens: Card[]): Card[] {
  const names = tokenNames(c);
  return tokens.filter((t) => names.some((n) => namesToken(n, t.Name)));
}

/**
 * A search_cards row: formatCard `brief`, price only with `prices`. Other printings go at the end
 * of the first line only when variants are among them (v:all asked for them); reprints in other
 * sets are the same card in a deck (check_deck follows legal reprints), so they are not listed.
 */
export function formatPrintings(p: Printings, withText = true, prices = false): string {
  const out = formatCard(p.card, withText, !prices, true);
  if (!p.others.some((o) => o.VariantType && o.VariantType !== "Normal")) return out;
  const nl = out.indexOf("\n");
  const also = ` | also printed as ${p.others.map(printingLabel).join(", ")}`;
  return nl < 0 ? out + also : out.slice(0, nl) + also + out.slice(nl);
}

/**
 * swu-db's EpicAction usually carries its own label ("Epic Action: ...", "Epic Action [C=4]: ...");
 * a few leaders deploy through a plain action or trigger ("Action [C=3, Exhaust]: ...",
 * "When you play ...: ..."). Keep any label as written, so costs stay visible and nothing is
 * mislabelled; add "Epic Action:" only to unlabelled text.
 */
function epicAction(t: string): string {
  const s = t.trim().replace(/\s*\n\s*/g, " / ");
  return /^[A-Z][^:.]*:/.test(s) ? s : `Epic Action: ${s}`;
}

/** Where a card goes in a deck; a name is matched against the card types that fit there. */
export type Role = "leader" | "base" | "deck";

function fits(c: Card, role: Role): boolean {
  if (role === "leader") return c.Type === "Leader";
  if (role === "base") return c.Type === "Base";
  return c.Type !== "Leader" && c.Type !== "Base" && !isToken(c);
}

/**
 * A name compared loosely: any case, curly quotes, runs of whitespace, and "Name | Subtitle",
 * "Name,Subtitle" or "Name , Subtitle" as "Name, Subtitle". Every card name and subtitle on
 * swu-db spells its own commas ", ", so this leaves them as they are and only evens out input.
 */
export function normName(s: string): string {
  return s
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s*[,|]\s*/g, ", ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * The card name part of "Name", "Name, Subtitle" or "Name | Subtitle": what to search swu-db for.
 * Spaced as normName spaces it, so "Han  Solo ,Worth the Risk" searches what "Han Solo, Worth the
 * Risk" does.
 */
export function baseName(s: string): string {
  return s.split("|")[0].split(",")[0].replace(/\s+/g, " ").trim();
}

/** "SOR_010 Name, Subtitle (Leader, cost 6)": one card in a list of choices. */
export const candidate = (c: Card) => `${cardId(c)} ${fullName(c)} (${c.Type}${c.Cost && !isToken(c) && c.Type !== "Base" ? `, cost ${c.Cost}` : ""})`;

/**
 * The card a name means, from swu-db search results for it (substring matches included).
 * The name may be "Name", "Name, Subtitle" or "Name | Subtitle" in any case; a bare name matches
 * every card of that name, so "Sundari" finds the base Sundari, Mandalore. Cards that cannot go
 * where the name is used (a leader named in the main deck) are set aside when others remain.
 * Reprints of one card (groupPrintings) are not an ambiguity: the first printing in the results
 * is taken, the one search_cards and get_card list first. Several different cards are, and the
 * problem lists them with ids.
 */
export function pickByName(
  raw: string,
  role: Role,
  found: Card[],
): { card: Card } | { problem: string; /** No card has this name at all. */ unknown?: boolean } {
  const q = normName(raw);
  const full = found.filter((c) => normName(fullName(c)) === q);
  const matches = full.length ? full : found.filter((c) => normName(c.Name) === q);
  const quoted = JSON.stringify(raw.trim());
  if (!matches.length) {
    const part = normName(baseName(raw));
    const near = groupPrintings(found.filter((c) => normName(c.Name).includes(part) && fits(c, role))).slice(0, 5);
    const hint = near.length ? ` Similar names: ${near.map((g) => candidate(g.card)).join("; ")}.` : "";
    return { problem: `No card named ${quoted}.${hint} Check the spelling, or give the card's id.`, unknown: true };
  }
  const fitting = matches.filter((c) => fits(c, role));
  const groups = groupPrintings(fitting.length ? fitting : matches);
  if (groups.length === 1) return { card: groups[0].card };
  const list = groups.slice(0, 10).map((g) => candidate(g.card));
  const more = groups.length > 10 ? `; and ${groups.length - 10} more` : "";
  return { problem: `${quoted} matches ${groups.length} different cards; give one of these ids instead: ${list.join("; ")}${more}.` };
}

/**
 * The cards a "did you mean" offers, from close names (nearNames: "Name, Subtitle" or a bare
 * "Name") and swu-db search results for them, as candidate() lines with ids. A bare name stands
 * for each of its cards, so "Mace Windoo" as a leader offers both Mace Windu leaders rather than
 * the name "Mace Windu", which is itself ambiguous. Cards that fit the role come first, and only
 * they when any do; at most `n` in the order of `near`, then how many more. [] when the search
 * found none of them.
 */
export function nearCards(near: string[], role: Role, found: Card[], n = 6): string[] {
  const cards = near.flatMap((x) => {
    const q = normName(x);
    return found.filter((c) => normName(x.includes(", ") ? fullName(c) : c.Name) === q);
  });
  const fitting = cards.filter((c) => fits(c, role));
  const groups = groupPrintings(fitting.length ? fitting : cards);
  const out = groups.slice(0, n).map((g) => candidate(g.card));
  return groups.length > n ? [...out, `and ${groups.length - n} more`] : out;
}

/**
 * get_card's lookup of "Name, Subtitle" or "Name | Subtitle" (any case), from swu-db search
 * results for its baseName (substring matches included). The cards whose name and subtitle are
 * the text; else, for a name that itself holds a comma ("Every Day, More Lies", a base given
 * without its subtitle), every card whose name contains the text, as a bare name gets. If a card
 * name matches but no subtitle does, the problem lists that name's cards with their ids.
 */
export function pickBySubtitle(raw: string, found: Card[]): { cards: Card[] } | { problem: string; /** No card has this name. */ unknown?: boolean } {
  const q = normName(raw);
  const full = found.filter((c) => normName(fullName(c)) === q);
  if (full.length) return { cards: full };
  const named = found.filter((c) => normName(c.Name).includes(q));
  if (named.length) return { cards: named };
  // The longest card name the text starts with: "Nevarro City, Restored, X" is Nevarro City, Restored.
  const name = found
    .map((c) => c.Name)
    .filter((n) => q.startsWith(`${normName(n)}, `))
    .reduce((a, b) => (b.length > a.length ? b : a), "");
  if (!name) return { problem: `Card not found: ${raw.trim()}.`, unknown: true };
  const subtitle = raw.trim().split(/\s*[,|]\s*/).slice(name.split(",").length).join(", ");
  const cards = groupPrintings(found.filter((c) => normName(c.Name) === normName(name))).map((g) => candidate(g.card));
  return { problem: `No ${name} has the subtitle "${subtitle}". Cards named ${name}: ${cards.join("; ")}.` };
}

/** Parse a SWUDB-style JSON export into DeckInput. Throws with a readable message. */
export function parseDeckJson(text: string): DeckInput {
  let j: any;
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error("deck_json is not valid JSON.");
  }
  if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error("deck_json must be a JSON object.");
  // Ids or names (see pickByName), as in the direct parameters.
  const one = (x: any) => (typeof x === "string" ? x : (x?.id ?? x?.name));
  const list = (x: any): Entry[] =>
    Array.isArray(x)
      ? x.map((e) => {
          const id = e?.id ?? e?.name;
          const count = Number(e?.count ?? 1);
          if (typeof id !== "string" || !id.trim() || !Number.isInteger(count) || count < 1)
            throw new Error(`deck_json has an invalid card entry: ${JSON.stringify(e)} (need {"id": "SET_NUM", "count": 1+}).`);
          return { id, count };
        })
      : [];
  const leader = one(j.leader);
  const base = one(j.base);
  if (!leader || !base) throw new Error("deck_json needs leader.id and base.id.");
  return {
    name: j.metadata?.name ?? j.name,
    leader,
    base,
    deck: list(j.deck),
    sideboard: list(j.sideboard),
  };
}

/** Aspect icons on a card not covered by leader+base icons (multiset), one entry per icon. */
export function missingAspects(card: Card, provided: string[]): string[] {
  const pool = [...provided];
  const missing: string[] = [];
  for (const a of card.Aspects ?? []) {
    const i = pool.indexOf(a);
    if (i >= 0) pool.splice(i, 1);
    else missing.push(a);
  }
  return missing;
}

/** Aspect icons on a card not covered by leader+base icons (multiset). 2 extra cost per icon. */
export function aspectPenalty(card: Card, provided: string[]): number {
  return missingAspects(card, provided).length * 2;
}

/**
 * The aspects whose penalty a base's epic action lets one card ignore, from its text as swu-db
 * prints it on the splash bases ("Epic Action: Play a card from your hand, ignoring 1 of its
 * Vigilance, Command, Aggression, or Cunning aspect penalties."); undefined for any other base.
 * Matched strictly, so a reworded text is missed rather than misread.
 */
export function splashAspects(base: Card | undefined): string[] | undefined {
  const text = [base?.FrontText, base?.EpicAction].filter(Boolean).join("\n");
  const m = /Epic Action:\s*Play a card from your hand, ignoring 1 of its ([A-Za-z, ]+?) aspect penalties\./.exec(text);
  if (!m) return undefined;
  const aspects = m[1].split(/,\s*(?:or\s+)?|\s+or\s+/).map((a) => a.trim()).filter(Boolean);
  return aspects.length ? aspects : undefined;
}

/** The penalty left when a splash base's epic action ignores one of the card's missing icons it covers. */
export function splashPenalty(card: Card, provided: string[], aspects: string[]): number {
  const missing = missingAspects(card, provided);
  return (missing.length - (missing.some((a) => aspects.includes(a)) ? 1 : 0)) * 2;
}

/** Whether a base's text makes the Force with you when a friendly Force unit attacks (the LOF 28 HP bases). */
export function isForceBase(base: Card | undefined): boolean {
  return /When a friendly Force unit attacks: The Force is with you\b/.test(base?.FrontText ?? "");
}

// ---- Deck maths ------------------------------------------------------------------------------

/** A plain whole number from swu-db's string stats ("3"), or undefined ("", "-", "X", missing). */
function num(s: string | undefined): number | undefined {
  return s !== undefined && /^\s*\d+\s*$/.test(s) ? Number(s) : undefined;
}

/** What the card costs to play from this deck: printed cost plus aspect penalty. Undefined without a numeric cost. */
export function playCost(card: Card, provided: string[]): number | undefined {
  const cost = num(card.Cost);
  return cost === undefined ? undefined : cost + aspectPenalty(card, provided);
}

/** Opening hand size. Each player may mulligan once, into a fresh hand of the same size. */
export const OPENING_HAND = 6;

/**
 * Chance that `hand` cards drawn from a deck of `deck` cards, `hits` of them the kind wanted,
 * hold at least one (hypergeometric: 1 - C(deck-hits, hand) / C(deck, hand), as a product).
 * A deck smaller than the hand is drawn whole.
 */
export function chanceOfAny(deck: number, hits: number, hand = OPENING_HAND): number {
  const h = Math.min(hand, deck);
  let miss = 1;
  for (let i = 0; i < h; i++) miss *= Math.max(0, deck - hits - i) / (deck - i);
  return 1 - miss;
}

/** Cards each player draws in each regroup phase. */
export const REGROUP_DRAW = 2;

/** Cards drawn by the action phase of `round`: the opening hand plus a regroup draw after each earlier round. */
export function cardsDrawnBy(round: number): number {
  return OPENING_HAND + REGROUP_DRAW * (round - 1);
}

/**
 * Rounds at whose action phase the splash targets line gives the chance of having drawn one. A
 * player starts with 2 resources and adds 1 each regroup phase, so round 3 has 4 resources and
 * round 5 has 6: the rounds where a 4-cost card is first playable at its printed cost, and with
 * one aspect penalty.
 */
const SPLASH_ROUNDS = [3, 5];

/**
 * "by round 3 (10 cards): x; by round 5 (14): y": a value for the cards drawn by the action phase
 * of each of SPLASH_ROUNDS (the tool description says what "by round N" counts).
 */
function byRounds(deckSize: number, value: (cards: number) => string): string {
  return SPLASH_ROUNDS.map((r, i) => {
    const n = Math.min(cardsDrawnBy(r), deckSize);
    return `by round ${r} (${n}${i ? "" : " cards"}): ${value(n)}`;
  }).join("; ");
}

/** An off-aspect main-deck card, for the splash targets line. */
export interface SplashTarget {
  name: string;
  copies: number;
  /** Its aspect penalty. */
  penalty: number;
  /** Its penalty when played through a splash base's epic action; undefined without one. */
  viaBase?: number;
}

/**
 * The splash targets line: the off-aspect main-deck cards, how many there are, the chance of
 * having drawn at least one by the action phase of each of SPLASH_ROUNDS, and what a splash
 * base's epic action does for them (`splash`: the aspects it covers). With a splash base the
 * targets, their count and the chances are of the cards the epic action can cover; off-aspect
 * cards it cannot help (only Heroism or Villainy missing) are listed apart, without chances.
 * Facts, no verdict.
 */
export function splashTargetsLine(targets: SplashTarget[], deckSize: number, splash?: string[]): string {
  const count = (ts: SplashTarget[]) => {
    const copies = ts.reduce((a, t) => a + t.copies, 0);
    return { copies, text: `${ts.length} different card${ts.length === 1 ? "" : "s"}, ${copies} cop${copies === 1 ? "y" : "ies"}` };
  };
  const covered = splash ? targets.filter((t) => t.viaBase !== undefined && t.viaBase < t.penalty) : targets;
  const uncovered = splash ? targets.filter((t) => !covered.includes(t)) : [];
  const label = splash ? "Splash targets (off-aspect main-deck cards the base's epic action can cover)" : "Splash targets (off-aspect main-deck cards)";
  const apart = uncovered.length
    ? ` Off-aspect, not helped by the epic action (no icon it covers): ${count(uncovered).text}: ${uncovered.map((t) => `${t.copies}x ${t.name} +${t.penalty}`).join("; ")}.`
    : "";
  if (!covered.length) return `${label}: none${splash && !targets.length ? "; the base's epic action has nothing to cover" : "."}${apart}`;
  const { copies, text } = count(covered);
  const each = covered.map((t) => `${t.copies}x ${t.name} +${t.penalty}${splash ? ` (+${t.viaBase} through the epic action)` : ""}`);
  const cover = splash ? "The epic action covers one play per game; other copies pay in full." : "No splash base: each copy pays its penalty.";
  return `${label}: ${text}: ${each.join("; ")}. At least one drawn ${byRounds(deckSize, (n) => pct(chanceOfAny(deckSize, copies, n)))}. ${cover}${apart}`;
}

/** A main-deck card for the copies lines: its name, copies, and the cost to show (play cost, or printed without one). */
export interface CopyEntry {
  name: string;
  copies: number;
  cost?: number;
}

/** How many 1-ofs and 2-ofs the copies lines name before cutting the list with a count. */
const SHORT_LIST_MAX = 12;

/**
 * The copies lines: different main-deck cards and how many of them run at each copy count (with
 * their copies), the chance of having drawn at least one copy of a card run at 3x, 2x and 1x by
 * the action phase of each of SPLASH_ROUNDS, and the 1-ofs and 2-ofs by cost, cheapest first.
 * `costLabel` names the cost shown ("play cost"). Facts, no verdict.
 */
export function copiesLines(entries: CopyEntry[], deckSize: number, costLabel = "play cost"): string[] {
  if (!entries.length) return ["Copies: no main-deck cards"];
  const byCount = new Map<number, number>();
  for (const e of entries) byCount.set(e.copies, (byCount.get(e.copies) ?? 0) + 1);
  const buckets = [...byCount.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([k, cards], i) => `${cards} at ${k}x (${i ? cards * k : `${cards * k} cards`})`);
  const odds = byRounds(deckSize, (n) => [3, 2, 1].map((k) => pct(chanceOfAny(deckSize, k, n))).join(" / "));
  const out = [
    `Copies: ${entries.length} different card${entries.length === 1 ? "" : "s"}: ${buckets.join(", ")}. A given 3x / 2x / 1x card drawn ${odds}`,
  ];
  const short = entries
    .filter((e) => e.copies < 3)
    .sort((a, b) => (a.cost ?? Infinity) - (b.cost ?? Infinity) || a.name.localeCompare(b.name));
  if (short.length) {
    const shown = short.slice(0, SHORT_LIST_MAX).map((e) => `${e.copies}x ${e.name} (${e.cost ?? "?"})`);
    const more = short.length > SHORT_LIST_MAX ? `; and ${short.length - SHORT_LIST_MAX} more` : "";
    out.push(`Run at 1x or 2x, by ${costLabel}, cheapest first: ${shown.join("; ")}${more}`);
  }
  return out;
}

/** The same chance when a hand without one is mulliganed once into a fresh, independent hand. */
export function withMulligan(p: number): number {
  return 1 - (1 - p) ** 2;
}

/**
 * A unit's power + HP against the rule of thumb printed cost x 2 + 2 (a 3-cost 4/4 is 0, a
 * 3-cost 3/3 is -2). Ignores abilities and aspect penalties. Undefined for non-units and for
 * units whose cost, power or HP is not a plain number.
 */
export function statDiff(c: Card): number | undefined {
  if (c.Type !== "Unit") return undefined;
  const [cost, power, hp] = [num(c.Cost), num(c.Power), num(c.HP)];
  if (cost === undefined || power === undefined || hp === undefined) return undefined;
  return power + hp - (cost * 2 + 2);
}

/** Ability labels abilityTags names by these names, in this order, before any other label. */
const TRIGGERS = ["When Played", "When Deployed", "When Defeated", "On Attack", "Action"];
/** Longest label abilityTags prints as written; longer ones are cut with "...". */
const LABEL_MAX = 50;

/** Whether a text line starts with keyword `k` ("Raid 2 (...)", "SENTINEL", "Smuggle [C=9 ...]"). */
function startsWithKeyword(line: string, k: string): boolean {
  const l = line.trim().toLowerCase();
  return l.startsWith(k.toLowerCase()) && /^[\s([]?$/.test(l.charAt(k.length));
}

/**
 * swu-db's keyword list for a card, split by what its text shows. `own`: a text line starts
 * with the keyword, so the card has it. `inText`: the keyword appears only inside other text,
 * because the card grants it ("For this attack, it gains Overwhelm", "Attached unit gains
 * Sentinel") or gains it on a condition ("While ..., this unit gains Sentinel"); swu-db lists
 * both alike. The rule is the same for units, upgrades and events: an upgrade's or event's
 * keyword is its own only on a line of its own ("Fortify (...)", "Smuggle [...]").
 */
export function splitKeywords(c: Card): { own: string[]; inText: string[] } {
  const lines = (c.FrontText ?? "").split("\n");
  const own: string[] = [];
  const inText: string[] = [];
  for (const k of (c.Keywords ?? []).filter((k) => k.trim())) (lines.some((l) => startsWithKeyword(l, k)) ? own : inText).push(k);
  return { own, inText };
}

/**
 * The kinds of ability a card's front text shows, from a scan of its lines, for a reader to
 * judge; not a rating. Per line:
 * - a label before ":" names a triggered or activated ability. The standard ones are named as
 *   in TRIGGERS ("Action [C=2, Exhaust]:" is Action), and "When Played/When Defeated:" gives
 *   both; any other label is printed as written ("When you play a unit (including this one)",
 *   "When this unit is attacked", "On Defense"), cut at a word to at most LABEL_MAX characters;
 * - a line starting with one of the card's own keywords is that keyword;
 * - any other line is a "constant ability", as is a labelled line whose label ends in "gains"
 *   ("While ..., she can't ready and gains: ..."), which grants rather than triggers.
 * Keywords swu-db lists that appear only inside other text are tagged "(granted or
 * conditional)" (splitKeywords). A Piloting unit's upgrade-mode lines ("Attached unit gains:
 * ...", "When played as an upgrade: ...") count under Piloting, so an "On Attack" its pilot
 * form grants is not the unit's. No text and no keywords is "no abilities". Labels are
 * matched as swu-db capitalises them.
 */
export function abilityTags(c: Card): string[] {
  const { own, inText } = splitKeywords(c);
  const pilot = own.includes("Piloting");
  const tags = new Set<string>();
  const labels: string[] = [];
  let constant = false;
  for (const raw of (c.FrontText ?? "").split("\n")) {
    const line = raw.trim();
    if (!line || own.some((k) => startsWithKeyword(line, k))) continue;
    if (pilot && /^(Attached unit gains|When played as an upgrade)\b/i.test(line)) continue;
    // Up to the first colon, parentheses allowed ("(including this one)"); a "." or quote first means a sentence.
    const label = /^([A-Z][^:."“”]{0,120}?)\s*:/.exec(line)?.[1];
    if (!label || /\bgains?$/.test(label)) {
      constant = true;
      continue;
    }
    const parts = /^Action\s*(\[[^\]]*\])?$/.test(label) ? ["Action"] : label.split("/").map((p) => p.trim());
    for (const p of parts) {
      const shown = p.length > LABEL_MAX ? `${p.slice(0, LABEL_MAX - 2).replace(/\s+\S*$/, "")}...` : p;
      if (TRIGGERS.includes(p)) tags.add(p);
      else if (!labels.includes(shown)) labels.push(shown);
    }
  }
  const out = [...TRIGGERS.filter((t) => tags.has(t)), ...labels, ...own, ...inText.map((k) => `${k} (granted or conditional)`)];
  if (constant) out.push("constant ability");
  return out.length ? out : ["no abilities"];
}

const pct = (p: number) => `${(p * 100).toFixed(1)}%`;
const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

function mergeEntries(entries: Entry[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const e of entries) {
    const id = normId(e.id);
    m.set(id, (m.get(id) ?? 0) + e.count);
  }
  return m;
}

function bump(m: Map<string, number>, k: string, n: number) {
  m.set(k, (m.get(k) ?? 0) + n);
}

function table(m: Map<string, number>, sortNumeric = false): string {
  const rows = [...m.entries()];
  rows.sort(sortNumeric ? (a, b) => Number(a[0]) - Number(b[0]) : (a, b) => b[1] - a[1]);
  return rows.map(([k, v]) => `${k}: ${v}`).join(", ") || "none";
}

/** Columns of the play-cost curve: units by arena, then the other main-deck types. */
export const ROLES = ["ground", "space", "events", "upgrades", "total"] as const;
export type RoleCounts = Record<(typeof ROLES)[number], number>;

/** The play-cost curve as a small aligned table, one row per exact cost ("?" last). */
function roleTable(m: Map<string, RoleCounts>): string[] {
  const keys = [...m.keys()].sort((a, b) => (a === "?" ? 1 : b === "?" ? -1 : Number(a) - Number(b)));
  const rows = [["cost", ...ROLES], ...keys.map((k) => [k, ...ROLES.map((r) => String(m.get(k)?.[r] ?? 0))])];
  return rows.map((r) => `  ${r.map((x, i) => x.padStart(Math.max(i ? ROLES[i - 1].length : 4, 4))).join("  ")}`);
}

/** How much check_deck prints: everything, or the verdict and the numbers (re-checks). */
export const DETAILS = ["full", "summary"] as const;
export type Detail = (typeof DETAILS)[number];

/** Units playable on the first turn: each player starts with 2 resources. */
export const EARLY_COST = 2;
/** Play cost from which a card counts as the deck's top end. */
export const TOP_COST = 7;
/** Printed cost from which units are listed with what each brings to the board. */
export const IMPACT_COST = 4;

/**
 * Build the deck report. `cards` maps normalized id -> Card for everything that resolved.
 * Without `legality` the card pool counts as not checked. `problems` explains, by normalized
 * id (normId of what was given), why a card did not resolve, e.g. an ambiguous name.
 * `includeText` prints each deck and sideboard card's rules text under its row. `detail`
 * "summary" (for re-checks) keeps the verdict and the numbers and leaves out the leader and base
 * text, keywords, traits, the units-4+ listing and the card rows. `export` adds the SWUDB import
 * JSON; `prices` puts each card's market price on its row.
 */
export function analyzeDeck(
  input: DeckInput,
  cards: Map<string, Card>,
  legality: Legality = { format: "premier", notLegal: new Map(), viaReprint: new Map(), unchecked: "not looked up" },
  problems: Map<string, string> = new Map(),
  opts: { includeText?: boolean; detail?: Detail; export?: boolean; prices?: boolean } = {},
): string {
  const full = opts.detail !== "summary";
  const errors: string[] = [];
  const warnings: string[] = [];
  const out: string[] = [];
  const F = FORMAT_LABEL[legality.format];
  // Card pool: one problem per card, naming where it is and why, so the next step is clear.
  const pooled = new Set<string>();
  const pool = (c: Card, where: string): string => {
    const id = cardId(c);
    const why = legality.notLegal.get(id);
    if (!pooled.has(id)) {
      pooled.add(id);
      if (why === "suspended")
        errors.push(`${fullName(c)} (${id}, ${where}) is suspended in ${F}: not allowed while the suspension lasts. Replace it.`);
      else if (why)
        errors.push(
          legality.format === "premier"
            ? `${fullName(c)} (${id}, ${where}) has rotated out of Premier (not in the Premier card pool, no legal reprint). Replace it.`
            : `${fullName(c)} (${id}, ${where}) is not in the ${F} card pool. Replace it.`,
        );
      const r = legality.viaReprint.get(id);
      if (r)
        warnings.push(
          `${fullName(c)} (${id}) is legal through its reprint ${cardId(r)}, but swu-db lists this printing as not ${F}-legal; use ${cardId(r)} if a deck site objects.`,
        );
    }
    return why === "suspended" ? " | SUSPENDED" : why ? ` | NOT IN ${F.toUpperCase()} POOL` : "";
  };

  const leaderId = normId(input.leader);
  const baseId = normId(input.base);
  const leader = cards.get(leaderId);
  const base = cards.get(baseId);
  const main = mergeEntries(input.deck);
  const side = mergeEntries(input.sideboard ?? []);

  if (!leader) errors.push(problems.has(leaderId) ? `Leader: ${problems.get(leaderId)}` : `Leader ${leaderId} not found.`);
  else if (leader.Type !== "Leader") errors.push(`${fullName(leader)} is a ${leader.Type}, not a Leader.`);
  const leaderMark = leader ? pool(leader, "leader") : "";
  if (!base) errors.push(problems.has(baseId) ? `Base: ${problems.get(baseId)}` : `Base ${baseId} not found.`);
  else if (base.Type !== "Base") errors.push(`${fullName(base)} is a ${base.Type}, not a Base.`);
  const baseMark = base ? pool(base, "base") : "";

  const provided = [...(leader?.Aspects ?? []), ...(base?.Aspects ?? [])];
  const splash = splashAspects(base);
  // Penalties need both the leader's and the base's aspects: without one, every card would look
  // off-aspect or on-aspect by chance, so the lines built on them are left out (missingAspects).
  const unknownAspects = [leader ? "" : "leader", base ? "" : "base"].filter(Boolean).join(" and ");

  const mainTotal = [...main.values()].reduce((a, b) => a + b, 0);
  const sideTotal = [...side.values()].reduce((a, b) => a + b, 0);
  if (mainTotal < PREMIER.minDeck)
    errors.push(`Main deck has ${mainTotal} cards; ${F} minimum is ${PREMIER.minDeck} (before any base text that changes it).`);
  if (sideTotal > PREMIER.maxSideboard)
    errors.push(`Sideboard has ${sideTotal} cards; ${F} maximum is ${PREMIER.maxSideboard}.`);

  // Copy limit counts main + sideboard together, keyed by card name so reprints combine.
  const copies = new Map<string, { n: number; card: Card }>();
  // Main-deck copies by card name (reprints together), for the copies lines.
  const mainCopies = new Map<string, CopyEntry>();
  const curve = new Map<string, number>();
  const types = new Map<string, number>();
  const arenas = new Map<string, number>();
  const keywords = new Map<string, number>();
  // Keywords swu-db lists that the card's text only grants or gains on a condition (splitKeywords).
  const keywordsInText = new Map<string, number>();
  const traits = new Map<string, number>();
  const targets: SplashTarget[] = [];
  // Main-deck units with the Force trait, for a Force base: [different cards, copies].
  const forceUnits = [0, 0];
  // Sideboard cards that would pay a penalty when brought in; not counted in the main deck's warning.
  const sideOffAspect: string[] = [];
  const lines: string[] = [];
  const sideLines: string[] = [];
  let penaltyCards = 0;
  // Play-cost curve by role, main deck: play cost (printed + aspect penalty) -> copies.
  const roles = new Map<string, RoleCounts>();
  let early = 0;
  const topEnd: { pc: number; name: string; n: number; line: string }[] = [];
  // Stat line differences of main-deck units: their sum over copies, for the average.
  let statSum = 0;
  let statCopies = 0;
  // Main-deck units of printed cost IMPACT_COST+, for the listing of what each brings.
  const big: { cost: number; name: string; line: string }[] = [];
  // A card's row; the suffix goes on its first line, before any rules text.
  // Rules text without keyword reminder text, as in search_cards.
  const row = (c: Card, suffix: string) => formatCard(c, !!opts.includeText, true, true).replace(/\n|$/, (m) => suffix + m);
  // With `prices`, each row's market price goes before its stats (a budget pass).
  const stats = (c: Card) => {
    const d = statDiff(c);
    const p = opts.prices && marketPrice(c) !== undefined ? ` | $${c.MarketPrice}` : "";
    return d === undefined ? p : `${p} | stats ${signed(d)}`;
  };

  const walk = (m: Map<string, number>, isMain: boolean) => {
    for (const [id, n] of m) {
      const c = cards.get(id);
      if (!c) {
        errors.push(problems.get(id) ?? `Card ${id} not found.`);
        continue;
      }
      if (c.Type === "Leader" || c.Type === "Base" || /token/i.test(c.Type))
        errors.push(`${fullName(c)} (${id}) is a ${c.Type} and cannot be in the ${isMain ? "main deck" : "sideboard"}.`);
      const mark = pool(c, isMain ? "main deck" : "sideboard");
      const key = fullName(c);
      const prev = copies.get(key);
      copies.set(key, { n: (prev?.n ?? 0) + n, card: c });
      const pen = unknownAspects ? 0 : aspectPenalty(c, provided);
      const off = pen > 0 ? `${n}x ${fullName(c)} (${(c.Aspects ?? []).join("/")}) +${pen}` : "";
      const penMark = pen ? ` | OFF-ASPECT +${pen}` : "";
      if (!isMain) {
        if (off) sideOffAspect.push(off);
        sideLines.push(`${n}x ${row(c, `${stats(c)}${penMark}${mark}`)}`);
        continue;
      }
      bump(curve, c.Cost ?? "?", n);
      const pc = playCost(c, provided);
      const entry = mainCopies.get(key) ?? { name: key, copies: 0, cost: unknownAspects ? num(c.Cost) : pc };
      entry.copies += n;
      mainCopies.set(key, entry);
      const counts = roles.get(String(pc ?? "?")) ?? { ground: 0, space: 0, events: 0, upgrades: 0, total: 0 };
      roles.set(String(pc ?? "?"), counts);
      counts.total += n;
      const unit = c.Type === "Unit";
      // A unit in both arenas (or none listed) counts as ground; swu-db lists one arena per unit.
      if (unit) counts[c.Arenas?.length === 1 && c.Arenas[0] === "Space" ? "space" : "ground"] += n;
      else if (c.Type === "Event") counts.events += n;
      else if (c.Type === "Upgrade") counts.upgrades += n;
      if (unit && pc !== undefined && pc <= EARLY_COST) early += n;
      if (pc !== undefined && pc >= TOP_COST)
        topEnd.push({ pc, name: fullName(c), n, line: `${n}x ${fullName(c)} (${pen ? `cost ${c.Cost} +${pen}` : `cost ${pc}`})` });
      const d = statDiff(c);
      if (d !== undefined) {
        statSum += d * n;
        statCopies += n;
      }
      const cost = num(c.Cost);
      if (unit && cost !== undefined && cost >= IMPACT_COST) {
        const bits = [`${n}x ${fullName(c)}`, `cost ${cost}${pen ? ` +${pen}` : ""}`];
        if (d !== undefined) bits.push(`stats ${signed(d)}`);
        bits.push(abilityTags(c).join(", "));
        big.push({ cost, name: fullName(c), line: `  ${bits.join(" | ")}` });
      }
      bump(types, c.Type, n);
      for (const a of c.Arenas ?? []) bump(arenas, a, n);
      const kw = splitKeywords(c);
      for (const k of kw.own) bump(keywords, k, n);
      for (const k of kw.inText) bump(keywordsInText, k, n);
      for (const t of c.Traits ?? []) bump(traits, t, n);
      if (off) {
        penaltyCards += n;
        targets.push({ name: fullName(c), copies: n, penalty: pen, viaBase: splash && splashPenalty(c, provided, splash) });
      }
      if (unit && c.Traits?.includes("FORCE")) {
        forceUnits[0]++;
        forceUnits[1] += n;
      }
      lines.push(`${n}x ${row(c, `${stats(c)}${penMark}${mark}`)}`);
    }
  };
  walk(main, true);
  walk(side, false);

  for (const [name, { n, card }] of copies) {
    if (n > PREMIER.maxCopies) {
      const exempt = /any number of|up to \d+ copies/i.test(card.FrontText ?? "");
      (exempt ? warnings : errors).push(
        `${n} copies of ${name} (limit ${PREMIER.maxCopies})${exempt ? " - card text appears to allow extra copies, confirm." : "."}`,
      );
    }
  }
  if (penaltyCards) warnings.push(`${penaltyCards} main-deck cards pay an aspect penalty.`);
  if (legality.unchecked)
    warnings.unshift(`${F} rotation and suspensions were NOT checked: the lookup failed (${legality.unchecked}). Run check_deck again before relying on legality.`);

  out.push(`# ${input.name ?? "Deck"} (${F} check${full ? "" : ", summary"})`);
  out.push(
    errors.length
      ? `ILLEGAL: ${errors.length} problem(s)`
      : legality.unchecked
        ? `NOT FULLY CHECKED: no problems found, but ${F} rotation and suspensions were not checked`
        : "LEGAL (not checked: leader or base text that changes deck-building rules)",
  );
  for (const e of errors) out.push(`  ERROR: ${e}`);
  for (const w of warnings) out.push(`  WARN: ${w}`);
  out.push("");
  if (full) {
    // The mark goes on the card's first line, before its rules text.
    const marked = (c: Card, mark: string) => formatCard(c).replace(/\n|$/, `${mark}$&`);
    if (leader) out.push(`Leader: ${marked(leader, leaderMark)}`);
    if (base) out.push(`Base: ${marked(base, baseMark)}`);
  } else if (leader || base) {
    const named = [leader && `Leader: ${cardId(leader)} ${fullName(leader)}${leaderMark}`, base && `Base: ${cardId(base)} ${fullName(base)}${baseMark}`];
    out.push(named.filter(Boolean).join(" | "));
  }
  // Leader and base each provide their aspects, so one can appear twice and pay for two icons.
  const from = (c: Card | undefined, who: string) => (c?.Aspects?.length ? `${c.Aspects.join(", ")} (${who})` : "");
  out.push(`Aspects provided: ${[from(leader, "leader"), from(base, "base")].filter(Boolean).join(" + ") || "none"}`);
  if (unknownAspects)
    out.push(
      `Aspects unknown: the ${unknownAspects} was not found, so aspect penalties, the play-cost curve, splash targets (off-aspect cards), turn-1 units and the top end are left out.`,
    );
  if (splash)
    out.push(
      `Splash base: its epic action plays a card from your hand ignoring 1 of its ${splash.slice(0, -1).join(", ")}${splash.length > 1 ? " or " : ""}${splash.at(-1)} aspect penalties, once per game.`,
    );
  if (isForceBase(base))
    out.push(
      `Force base: when a friendly Force unit attacks, the Force is with you (you create your Force token). Main-deck units with the FORCE trait: ${forceUnits[1]} cop${forceUnits[1] === 1 ? "y" : "ies"} of ${forceUnits[0]} card${forceUnits[0] === 1 ? "" : "s"} (the leader not counted).`,
    );
  out.push(`Main deck: ${mainTotal} cards | Sideboard: ${sideTotal}`);
  // With known aspects the printed curve is left out: it differs from the play-cost curve only by
  // the penalties, which every off-aspect card shows ("+2") in its row, the splash targets and the top end.
  if (unknownAspects) out.push(`Cost curve (printed cost): ${table(curve, true)}`);
  else {
    out.push(
      `Play-cost curve (printed cost + aspect penalty${penaltyCards ? (splash ? "; without the base's epic action" : "") : "; no penalties here"}), copies by role:`,
    );
    out.push(...roleTable(roles));
  }
  out.push(`Types: ${table(types)} | Arenas: ${table(arenas)}`);
  if (full) {
    out.push(
      `Keywords: ${table(keywords)}${keywordsInText.size ? ` | granted or conditional (in text only): ${table(keywordsInText)}` : ""}`,
    );
    out.push(`Top traits: ${table(new Map([...traits.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)))}`);
  }
  if (!unknownAspects) {
    // Every off-aspect main-deck card, with its penalty: the one off-aspect line.
    out.push(splashTargetsLine(targets, mainTotal, splash));
    if (side.size) out.push(`Sideboard off-aspect: ${sideOffAspect.join("; ") || "none"}`);
    // The facts deck-building rules of thumb rest on; what they mean is left to the reader.
    const first = chanceOfAny(mainTotal, early);
    out.push(
      `Turn-1 units (play cost ${EARLY_COST} or less): ${early} of ${mainTotal} cards; at least one in the opening ${Math.min(OPENING_HAND, mainTotal)}: ${pct(first)}, with one mulligan: ${pct(withMulligan(first))}`,
    );
    topEnd.sort((a, b) => a.pc - b.pc || a.name.localeCompare(b.name));
    const topCopies = topEnd.reduce((a, t) => a + t.n, 0);
    out.push(
      `Top end (play cost ${TOP_COST} or more): ${topEnd.length ? `${topCopies} card${topCopies === 1 ? "" : "s"}: ${topEnd.map((t) => t.line).join("; ")}` : "none"}`,
    );
  }
  out.push(...copiesLines([...mainCopies.values()], mainTotal, unknownAspects ? "printed cost" : "play cost"));
  out.push(
    statCopies
      ? `Unit stats (power + HP against printed cost x 2 + 2; ignores abilities): average ${signed(Number((statSum / statCopies).toFixed(1)))} over ${statCopies} unit copies`
      : "Unit stats against printed cost x 2 + 2: no units with plain-number stats",
  );
  const priceText = priceLine(deckPrice(input, cards));
  if (priceText) out.push(priceText);
  if (full && big.length) {
    out.push(`Units costing ${IMPACT_COST}+ (printed): stats and the kinds of ability their text shows (a text scan, not a verdict):`);
    big.sort((a, b) => a.cost - b.cost || a.name.localeCompare(b.name));
    out.push(...big.map((b) => b.line));
  }
  if (full) {
    out.push("", "## Main deck", ...lines);
    if (side.size) {
      out.push("", "## Sideboard", ...sideLines);
      for (const [id, n] of side) if (!cards.has(id)) out.push(`${n}x ${id} (not found)`);
    }
  }
  if (opts.export) {
    out.push("", "## SWUDB import JSON");
    // SWUDB imports ids only, and a leader or base that did not resolve has none.
    out.push(
      unknownAspects
        ? `Left out: the ${unknownAspects} was not found, and an import needs real ids. Fix it and run check_deck again.`
        : JSON.stringify(exportJson(input, (id) => cards.has(id))),
    );
  } else if (!unknownAspects) out.push("", "SWUDB import JSON: call again with export: true.");
  return out.join("\n");
}

// ---- Price -----------------------------------------------------------------------------------

/** A card's swu-db market price in USD, or undefined when swu-db has none (tokens have none that means anything). */
export function marketPrice(c: Card): number | undefined {
  if (isToken(c) || !c.MarketPrice?.trim()) return undefined;
  const p = Number(c.MarketPrice);
  return Number.isFinite(p) ? p : undefined;
}

/**
 * A deck's estimated market price: the whole deck (leader and base, main deck, sideboard), each
 * part, how many of its resolved cards have no price, and the cards by what their copies cost
 * (copies x price, main deck and sideboard together, priciest first). Cards that did not resolve
 * are left out. LowPrice is not used: swu-db gives it for only about two cards in three. Pure.
 */
export interface DeckPrice {
  total: number;
  main: number;
  side: number;
  leaderBase: number;
  /** Copies of resolved cards (leader and base count one each) and how many have no price. */
  copies: number;
  unpriced: number;
  /** How many of the leader and base resolved (0 to 2). */
  leaderBaseFound: number;
  costly: { name: string; copies: number; cost: number }[];
}

export function deckPrice(input: DeckInput, cards: Map<string, Card>): DeckPrice {
  const p: DeckPrice = { total: 0, main: 0, side: 0, leaderBase: 0, copies: 0, unpriced: 0, leaderBaseFound: 0, costly: [] };
  const byName = new Map<string, { name: string; copies: number; cost: number }>();
  const add = (id: string, n: number, part: "main" | "side" | "leaderBase") => {
    const c = cards.get(normId(id));
    if (!c) return;
    if (part === "leaderBase") p.leaderBaseFound++;
    p.copies += n;
    const each = marketPrice(c);
    if (each === undefined) {
      p.unpriced += n;
      return;
    }
    p[part] += each * n;
    p.total += each * n;
    const e = byName.get(fullName(c)) ?? { name: fullName(c), copies: 0, cost: 0 };
    e.copies += n;
    e.cost += each * n;
    byName.set(e.name, e);
  };
  add(input.leader, 1, "leaderBase");
  add(input.base, 1, "leaderBase");
  for (const [id, n] of mergeEntries(input.deck)) add(id, n, "main");
  for (const [id, n] of mergeEntries(input.sideboard ?? [])) add(id, n, "side");
  p.costly = [...byName.values()].sort((a, b) => b.cost - a.cost || a.name.localeCompare(b.name));
  return p;
}

/** The priciest cards named in the price line: at most this many, each at least COSTLY_SHARE of the total. */
const COSTLY_MAX = 4;
const COSTLY_SHARE = 0.1;

/** check_deck's price line, or "" when no card has a price. */
export function priceLine(p: DeckPrice): string {
  if (p.copies === p.unpriced) return "";
  const $ = (x: number) => `$${x.toFixed(2)}`;
  const parts = [`main ${$(p.main)}`, ...(p.side ? [`sideboard ${$(p.side)}`] : []), `leader + base ${$(p.leaderBase)}`];
  const unpriced = p.unpriced ? `; ${p.unpriced} of ${p.copies} cards have no price` : "";
  const costly = p.costly.filter((c) => c.cost >= p.total * COSTLY_SHARE).slice(0, COSTLY_MAX);
  const most = costly.length
    ? ` Priciest: ${costly.map((c) => `${c.copies}x ${c.name} ${$(c.cost)} (${Math.round((c.cost / p.total) * 100)}%)`).join("; ")}.`
    : "";
  const whole = p.leaderBaseFound === 2 ? "the whole deck with leader and base" : "the deck, less the leader or base not found";
  return `Price (estimate, swu-db market, USD): ${$(p.total)} for ${whole} (${parts.join(", ")})${unpriced}.${most}`;
}

/** A deck's shape: the numbers analyzeDeck prints, as numbers, for get_deck_profile. Main deck only unless named. */
export interface DeckShape {
  main: number;
  side: number;
  units: number;
  events: number;
  upgrades: number;
  /** Units by arena, as the play-cost curve counts them (a unit not listed as space only is ground). */
  ground: number;
  space: number;
  /** Turn-1 units (play cost EARLY_COST or less) and the chance of one in the opening hand. */
  early: number;
  earlyOdds: number;
  /** Copies by play cost (printed + aspect penalty); cards without a numeric cost are left out. */
  curve: Map<number, RoleCounts>;
  /** Top end: copies of play cost TOP_COST or more. */
  top: number;
  /** Unit copies of printed cost IMPACT_COST or more. */
  big: number;
  /** Average stats difference over unit copies, to one decimal as check_deck prints it; undefined without one. */
  stats?: number;
  /** Off-aspect main-deck cards: copies and different cards. */
  offCopies: number;
  offCards: number;
  /** Different main-deck cards (by name, reprints together), and how many run at 3+, 2 and 1 copies. */
  distinct: number;
  at3: number;
  at2: number;
  at1: number;
  splashBase: boolean;
  forceBase: boolean;
  /** Market price of the whole deck (deckPrice); undefined when any card has no price. */
  price?: number;
}

/**
 * The shape of a deck whose cards all resolved (`cards` by normalized id), from the same helpers
 * and thresholds as analyzeDeck, so a profile of tournament lists reads like check_deck's lines.
 * Pure. Cards missing from `cards` are skipped; callers leave such decks out.
 */
export function deckShape(input: DeckInput, cards: Map<string, Card>): DeckShape {
  const leader = cards.get(normId(input.leader));
  const base = cards.get(normId(input.base));
  const provided = [...(leader?.Aspects ?? []), ...(base?.Aspects ?? [])];
  const s: DeckShape = {
    main: 0,
    side: [...mergeEntries(input.sideboard ?? []).values()].reduce((a, b) => a + b, 0),
    units: 0,
    events: 0,
    upgrades: 0,
    ground: 0,
    space: 0,
    early: 0,
    earlyOdds: 0,
    curve: new Map(),
    top: 0,
    big: 0,
    offCopies: 0,
    offCards: 0,
    distinct: 0,
    at3: 0,
    at2: 0,
    at1: 0,
    splashBase: !!splashAspects(base),
    forceBase: isForceBase(base),
  };
  let statSum = 0;
  let statCopies = 0;
  const byName = new Map<string, number>();
  for (const [id, n] of mergeEntries(input.deck)) {
    s.main += n;
    const c = cards.get(id);
    if (!c) continue;
    byName.set(fullName(c), (byName.get(fullName(c)) ?? 0) + n);
    const unit = c.Type === "Unit";
    const space = unit && c.Arenas?.length === 1 && c.Arenas[0] === "Space";
    if (unit) {
      s.units += n;
      s[space ? "space" : "ground"] += n;
    } else if (c.Type === "Event") s.events += n;
    else if (c.Type === "Upgrade") s.upgrades += n;
    const pc = playCost(c, provided);
    if (pc !== undefined) {
      const row = s.curve.get(pc) ?? { ground: 0, space: 0, events: 0, upgrades: 0, total: 0 };
      s.curve.set(pc, row);
      row.total += n;
      if (unit) row[space ? "space" : "ground"] += n;
      else if (c.Type === "Event") row.events += n;
      else if (c.Type === "Upgrade") row.upgrades += n;
      if (unit && pc <= EARLY_COST) s.early += n;
      if (pc >= TOP_COST) s.top += n;
    }
    const cost = num(c.Cost);
    if (unit && cost !== undefined && cost >= IMPACT_COST) s.big += n;
    const d = statDiff(c);
    if (d !== undefined) {
      statSum += d * n;
      statCopies += n;
    }
    if (aspectPenalty(c, provided) > 0) {
      s.offCopies += n;
      s.offCards++;
    }
  }
  s.earlyOdds = chanceOfAny(s.main, s.early);
  s.distinct = byName.size;
  for (const n of byName.values()) s[n >= 3 ? "at3" : n === 2 ? "at2" : "at1"]++;
  if (statCopies) s.stats = Number((statSum / statCopies).toFixed(1));
  const p = deckPrice(input, cards);
  if (p.copies && !p.unpriced) s.price = p.total;
  return s;
}

export function exportJson(input: DeckInput, found: (id: string) => boolean = () => true) {
  // A name, or an id, that did not resolve to a card is left out: SWUDB imports real ids only.
  const list = (m: Map<string, number>) =>
    [...m.entries()].filter(([id]) => parseId(id) && found(id)).map(([id, count]) => ({ id, count }));
  return {
    metadata: { name: input.name ?? "Untitled deck", author: "" },
    leader: { id: normId(input.leader), count: 1 },
    base: { id: normId(input.base), count: 1 },
    deck: list(mergeEntries(input.deck)),
    sideboard: list(mergeEntries(input.sideboard ?? [])),
  };
}

/**
 * Where a card given by name got a printing that swu-db lists as not legal although a reprint
 * is (Legality.viaReprint), switch to the reprint: the name did not ask for a printing.
 * Updates `input`, `cards` and `legality` in place.
 */
export function useLegalReprints(
  input: DeckInput,
  named: Set<Entry | "leader" | "base">,
  cards: Map<string, Card>,
  legality: Legality,
): void {
  const swap = (id: string): string => {
    const r = legality.viaReprint.get(normId(id));
    if (!r) return id;
    cards.set(cardId(r), r);
    return cardId(r);
  };
  const swapped = new Set<string>();
  const one = (id: string) => {
    const to = swap(id);
    if (to !== id) swapped.add(normId(id));
    return to;
  };
  if (named.has("leader")) input.leader = one(input.leader);
  if (named.has("base")) input.base = one(input.base);
  for (const e of [...input.deck, ...(input.sideboard ?? [])]) if (named.has(e)) e.id = one(e.id);
  // The warning is only for printings still in the deck because they were given by id.
  const still = new Set([input.leader, input.base, ...input.deck.map((e) => e.id), ...(input.sideboard ?? []).map((e) => e.id)].map(normId));
  for (const id of swapped) if (!still.has(id)) legality.viaReprint.delete(id);
}

// ---- Close names -----------------------------------------------------------------------------

/** Comparison key: accents, case, punctuation and spacing dropped. "Padmé Amidala | Follow My Lead" -> "padmeamidalafollowmylead". */
export function nameKey(s: string): string {
  // NFD only where needed: it is the costly step, and most names are plain ASCII.
  const t = /[^ -~]/.test(s) ? s.normalize("NFD").replace(/[\u0300-\u036f]/g, "") : s;
  return t.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Dice coefficient over character bigrams, 0..1. */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const grams = new Map<number, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const g = a.charCodeAt(i) * 65536 + a.charCodeAt(i + 1);
    grams.set(g, (grams.get(g) ?? 0) + 1);
  }
  let hits = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const g = b.charCodeAt(i) * 65536 + b.charCodeAt(i + 1);
    const n = grams.get(g) ?? 0;
    if (n > 0) {
      hits++;
      grams.set(g, n - 1);
    }
  }
  return (2 * hits) / (a.length + b.length - 2);
}

/** The name part of "Name | Subtitle", "Name - Subtitle" (swu-db's catalog) or "Name, Subtitle". */
export function headName(s: string): string {
  const m = / \| | - |, /.exec(s);
  return m ? s.slice(0, m.index) : s;
}

/**
 * Up to `n` of `options` closest to `input`, best first, scoring at least `min`. Each option is
 * compared whole and by its name alone (headName), so "Tarful" finds "Tarfful | Fighting From the
 * Shadowlands" as well as "Tarful, Fighting From the Shadowlands" does. An option that contains
 * the input (a start typed, "Tarkin") scores higher; an input that contains a short option does
 * not ("Shadowlands" is not close to "Tarful, Fighting From the Shadowlands").
 */
export function closest(input: string, options: string[], n = 5, min = 0.3): string[] {
  return closestScored(input, options, n, min).map((x) => x.o);
}

/** closest with each option's score (0 to 1.5), best first. */
export function closestScored(input: string, options: string[], n = 5, min = 0.3): { o: string; s: number }[] {
  const k = nameKey(input);
  const scored = [...new Set(options)].map((o) => {
    const whole = nameKey(o);
    const head = headName(o);
    const keys = head === o ? [whole] : [whole, nameKey(head)];
    let s = 0;
    for (const ok of keys) {
      const contains = k.length >= 3 && (ok.includes(k) || (ok === whole && ok.length >= 3 && k.includes(ok)));
      s = Math.max(s, similarity(k, ok) + (contains ? 0.5 : 0));
    }
    return { o, s };
  });
  const best = Math.max(0, ...scored.map((x) => x.s));
  // Also well behind the best is noise: "Tarful" is close to Tarfful (0.91), not to Darth Maul (0.31).
  return scored
    .filter((x) => x.s >= min && x.s >= best * 0.6)
    .sort((a, b) => b.s - a.s)
    .slice(0, n);
}
