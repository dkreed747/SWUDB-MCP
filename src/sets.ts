// Pure formatting for list_sets: no network, so it can be unit-tested in Node.

/** One entry of swu-db's /sets. */
export interface SetInfo {
  setId: string;
  fullName?: string;
  numberCards?: number;
  maxElement?: string;
  releaseDate?: string;
  isBaseSet?: boolean;
  parentSetId?: string;
}

/** swu-db's "3/8/24" -> "2024-03-08"; undefined if it is not in that shape. */
export function isoDate(d: string | undefined): string | undefined {
  const m = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})\s*$/.exec(d ?? "");
  if (!m) return undefined;
  const year = m[3].length === 2 ? `20${m[3]}` : m[3];
  return `${year}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
}

/**
 * Premier status of a main set from how many of its cards a `-format:premier` search returned.
 * swu-db keeps legality per card, so a legal set shows only its suspended cards there and a
 * rotated (or non-Premier) set shows nearly all of them, minus reprints that stay legal by name.
 * Anything in between is reported as unclear rather than guessed.
 */
export function premierStatus(notLegal: number, total: number | undefined): string {
  if (!total) return "Premier legality unknown";
  const share = notLegal / total;
  if (share <= 0.2) return notLegal ? `Premier legal except ${notLegal} card(s) (see suspended:premier)` : "Premier legal";
  if (share >= 0.8) return "not Premier legal";
  return `Premier legality unclear (${total - notLegal} of ${total} cards legal)`;
}

/**
 * Main sets by release date, then promo and special sets (promos under their parent's date).
 * `notLegal` counts cards per set from a `-format:premier` search; undefined if unavailable.
 */
export function formatSets(sets: SetInfo[], notLegal: Map<string, number> | undefined): string {
  if (!sets.length) return "No sets returned.";
  const byId = new Map(sets.map((s) => [s.setId, s]));
  const date = (s: SetInfo) => isoDate(s.releaseDate);
  // Undated sets sort last; ties by code so the order is stable.
  const cmp = (a: [string | undefined, string], b: [string | undefined, string]) =>
    (a[0] ?? "9999") === (b[0] ?? "9999") ? a[1].localeCompare(b[1]) : (a[0] ?? "9999") < (b[0] ?? "9999") ? -1 : 1;
  const row = (s: SetInfo, extra: (string | undefined)[]) =>
    [s.setId, s.fullName ?? "?", `${s.numberCards ?? "?"} card${s.numberCards === 1 ? "" : "s"}`, ...extra].filter(Boolean).join(" | ");

  const main = sets.filter((s) => s.isBaseSet).sort((a, b) => cmp([date(a), a.setId], [date(b), b.setId]));
  const other = sets
    .filter((s) => !s.isBaseSet)
    .map((s) => {
      const parent = s.parentSetId ? byId.get(s.parentSetId) : undefined;
      return { s, key: [date(s) ?? (parent && date(parent)), s.setId] as [string | undefined, string] };
    })
    .sort((a, b) => cmp(a.key, b.key))
    .map(({ s }) => s);

  const out = ["Main sets, oldest first:"];
  for (const s of main) {
    const d = date(s);
    out.push(
      row(s, [
        d ? `released ${d}` : "release date unknown",
        notLegal ? premierStatus(notLegal.get(s.setId) ?? 0, s.numberCards) : undefined,
      ]),
    );
  }
  out.push("", "Promo and special sets:");
  for (const s of other) {
    const d = date(s);
    out.push(row(s, [s.parentSetId ? `promo for ${s.parentSetId}` : undefined, d ? `released ${d}` : undefined]));
  }
  out.push(
    "",
    notLegal
      ? "Premier legality per main set is derived from swu-db's format:premier search; check single cards with format:premier or suspended:premier in search_cards."
      : "Premier legality is unavailable right now (swu-db's format:premier search failed); check cards with format:premier in search_cards.",
  );
  return out.join("\n");
}
