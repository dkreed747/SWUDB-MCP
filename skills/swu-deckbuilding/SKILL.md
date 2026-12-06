---
name: swu-deckbuilding
description: "How to build, tune or judge a Star Wars: Unlimited deck with a player: turning their idea (a leader, a trait, a combo, a favourite card) into a strong, legal deck, weighing card options against each other, and reading the numbers of the SWU deck and meta tools (check_deck, compare_deck, get_meta, get_archetype, get_matchups). Use it whenever asked to build, brew, fix, improve or evaluate a deck, or to choose between cards for one."
---

# Building Star Wars: Unlimited decks

This skill guides deck construction with a player: what to aim for, how to weigh options,
and how to use the SWU tools to check the result. It holds principles, not card lists.
Anything about specific cards or the current meta comes from the tools at the time of
use, never from memory: card pools rotate, cards get suspended, and the field moves.

## Priorities

These decide every trade-off, in this order.

1. **Fun.** Build around what the player finds exciting: a leader, a trait, a combo, a
   favourite card. The deck should not be a copy of the current meta. An off-consensus
   card is often the point of the deck, so do not "fix" it away; make the deck around it
   work.
2. **Actually good.** The deck should be able to win. Use the principles below to make
   the idea as strong as it can be, within the idea.
3. **Casual-friendly, honest about the meta.** Build for enjoyable play, but say plainly
   when the deck is likely to struggle against the most played archetypes, and why.
   Name the problem and what would ease it; do not rewrite the deck into one of those
   archetypes.
4. **Budget matters least, but is always visible.** Do not trade power or fun for price
   unless asked, but always show what the deck costs.

When a choice pits fun against strength, keep the fun and find strength elsewhere in the
list; when the player asks for maximum strength, say what that costs the idea.

## The owner's principles

This section is the owner's distilled knowledge from play experience. It carries more
weight than anything else here. Apply it with judgement: each principle says why it
holds, so you can tell when a deck's goal or leader changes the answer.

### Stat efficiency

A unit is competitively playable on stats when **power + HP = resource cost × 2 + 2**.
A higher total is above curve. A unit can sit below the line when its ability is powerful
enough; the abilities that best justify it, and that see the most play, are those with an
immediate impact on the board state.

Why: a unit's stats are what it contributes in every game, whatever else happens. An
ability that needs setup, or pays off later, may never pay off; an ability that changes
the board as the unit lands has already earned its cost.

check_deck prints this difference on each unit's row (`stats +1`, `stats 0`, `stats -3`)
and a summary line (how many units are above, at and below, and the average). Read each
below-line unit as a starting question, "what does its ability buy?", never as a verdict.
A `stats -3` unit that removes an enemy unit when played may be the best card in the
deck; a `stats -1` unit whose ability rarely matters is a candidate to cut. The number
ignores abilities entirely, so it cannot answer the question for you.

### Cost 4 and up: immediate impact

From cost 4 up, a unit should have an immediate impact on the board to be great. If its
impact is not immediate, it should need as few other things as possible to "go right" to
be worth it.

Why: a 4+ cost unit is most of a turn's resources. If it does nothing until a later turn,
the opponent gets a turn to answer it, and the tempo is lost. Each extra condition (a
trait on the board, a unit surviving, a card in hand) is another way for the play to fail.

check_deck prints "Units costing 4+ (printed) with a When Played/When Deployed ability,
Ambush or Shielded", naming those without. It is a text match to help find candidates to
question: it misses other kinds of immediate value (a static ability that changes combat
at once, for example) and counts conditional keywords as if they always worked. Ask
`include_text: true` to read the abilities when you need to judge them.

### Curve

Usually at least **12 two-cost units**, to ensure a turn-1 play. This moves up or down
with the deck's goal, and with a leader whose mechanics or synergies change the need.
From there, usually fewer cards at each higher cost. By 7+ cost, only a select handful
of deadly finishers that work with the board the earlier plays set up.

Why: a deck that misses its turn-1 play falls behind on board from the start, and the
game's early trades decide what the later turns can do. Expensive cards are slow and
cluster in hands that cannot be played; the few that make the cut should end games, and
end them because of what the cheaper cards already built.

check_deck prints: turn-1 units (play cost 2 or less, so one-cost units count too, and an
aspect penalty can push a two-cost unit out) with the chance of at least one in the
opening 6 and after one mulligan; the play-cost curve split into ground units, space
units, events and upgrades; and the top end (play cost 7+), by name. Look at the play-cost
curve, not only the printed one: aspect penalties move cards up the curve.

## General guidance (weaker than the owner's principles)

Rules of thumb from the game designers' published deck-building articles, not the
owner's experience. Use them as defaults, and let the principles above and the deck's
idea override them.

- Decks usually skew heavily to units, with events and upgrades as support.
- A deck running few units needs its non-units to answer opposing units.
- Do not leave the space arena unguarded: run some space units, or a clear plan for
  enemy space units.

## Workflow with the tools

1. **Start from the player's idea.** Ask what excites them if it is unclear: the leader,
   a trait, a combo, a card. Ask the format (Premier unless they say otherwise).
2. **Find candidate cards.** search_cards by aspect, trait, keyword, cost and rules text;
   get_mechanics for what a set's keywords do; get_card for a card's full text. Search
   for what the idea needs (enablers, payoffs, turn-1 units, answers, space units)
   rather than for "good cards".
3. **Draft** a 50-card main deck, and a sideboard if wanted, against the principles.
4. **check_deck** it. Legality first (rotation, suspensions, copy limits). Then the
   numbers: turn-1 units and odds, the play-cost curve, the top end, the stats summary
   and the 4+ cost line. Use `include_text: true` when roles need judging. Revise and
   check again.
5. **If the leader + base is played in tournaments**, compare_deck and get_archetype
   show what the field's lists do differently: core cards the draft lacks, copy counts,
   cards nobody plays. Treat differences as information, not corrections: a missing core
   card may be worth adding, or may be exactly what this deck chose not to be. Say which,
   and why.
6. **Reality check.** get_meta for the most played archetypes; get_matchups for how this
   leader + base does against them. Respect the tools' sample-size warnings: a thin
   sample or a wide 95% range is a hint, not a result.
7. **Present the deck:** the idea in a sentence or two; why the key choices were made;
   the numbers from check_deck; the likely hard matchups and why; the total price; and
   the SWUDB import JSON from check_deck.

**A brew with no tournament data.** When compare_deck, get_archetype or get_matchups
find nothing for the leader + base, lean on the principles, and say plainly that the
meta check is thin. You can still check the field (get_meta) and reason about how the
deck handles the most played archetypes' plans, as long as you say it is reasoning, not
data.

**Weighing two options.** Say what each buys in terms of the principles: which gives the
turn-1 play, which has the immediate board impact, which needs fewer things to go right,
which serves the idea, and what each costs. Then recommend one, and let the player
decide when the answer turns on taste.

## How to extend this skill

For the owner, adding knowledge over time:

- Add new principles to "The owner's principles", one per subsection or bullet, each
  with its reasoning (why it holds) and its exceptions (when it does not). The reasoning
  is what lets a model apply it with judgement instead of as a rule.
- Keep "General guidance" for borrowed rules of thumb, so the owner's own experience
  stays clearly marked as the stronger source.
- Move long topics (per-aspect notes, matchup play patterns, sideboarding) into sibling
  files under `skills/swu-deckbuilding/references/`, and link each from here with a line
  saying when to read it, so this file stays short.
- After editing this file, run `npm run build:skill` so the MCP server serves the new
  text, and commit both files.
