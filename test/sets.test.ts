import assert from "node:assert/strict";
import { test } from "node:test";
import { formatSets, isoDate, premierStatus, type SetInfo } from "../src/sets.ts";

test("swu-db dates become ISO dates", () => {
  assert.equal(isoDate("3/8/24"), "2024-03-08");
  assert.equal(isoDate("11/20/26"), "2026-11-20");
  assert.equal(isoDate(undefined), undefined);
  assert.equal(isoDate("soon"), undefined);
});

test("Premier status is given only when the per-set counts are clear-cut", () => {
  // Counts from a live -format:premier search: SOR 221 of 252, ASH 3 of 264 (suspended), JTL 0.
  assert.equal(premierStatus(221, 252), "not Premier legal");
  assert.equal(premierStatus(3, 264), "Premier legal except 3 card(s) (see suspended:premier)");
  assert.equal(premierStatus(0, 262), "Premier legal");
  assert.equal(premierStatus(130, 260), "Premier legality unclear (130 of 260 cards legal)");
  assert.equal(premierStatus(0, undefined), "Premier legality unknown");
});

test("main sets sort by date; promos follow their parent's date; undated sets go last", () => {
  // Shapes as swu-db's /sets returns them.
  const sets: SetInfo[] = [
    { setId: "LOF", fullName: "Legends of the Force", isBaseSet: true, numberCards: 264, releaseDate: "7/11/25" },
    { setId: "HMWP", fullName: "Homeworlds - OP Promo", numberCards: 40, parentSetId: "HMW" },
    { setId: "P26", fullName: "2026 Promos", numberCards: 48 },
    { setId: "SOR", fullName: "Spark of Rebellion", isBaseSet: true, numberCards: 252, releaseDate: "3/8/24" },
    { setId: "C25", fullName: "2025 Conventions Exclusives", numberCards: 6, releaseDate: "7/25/25" },
    { setId: "HMW", fullName: "Homeworlds", isBaseSet: true, numberCards: 272, releaseDate: "10/9/26" },
  ];
  const out = formatSets(sets, new Map([["SOR", 221]]));
  assert.equal(
    out,
    [
      "Main sets, oldest first:",
      "SOR | Spark of Rebellion | 252 cards | released 2024-03-08 | not Premier legal",
      "LOF | Legends of the Force | 264 cards | released 2025-07-11 | Premier legal",
      "HMW | Homeworlds | 272 cards | released 2026-10-09 | Premier legal",
      "",
      "Promo and special sets:",
      "C25 | 2025 Conventions Exclusives | 6 cards | released 2025-07-25",
      "HMWP | Homeworlds - OP Promo | 40 cards | promo for HMW",
      "P26 | 2026 Promos | 48 cards",
      "",
      "Premier legality per main set is derived from swu-db's format:premier search; check single cards with format:premier or suspended:premier in search_cards.",
    ].join("\n"),
  );
});
