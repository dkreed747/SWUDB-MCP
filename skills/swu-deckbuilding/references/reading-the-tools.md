# Reading the tools' numbers

How check_deck, compare_deck and get_deck_profile report what the owner's principles look
at. The numbers are material for judgement, not verdicts.

## check_deck

Legality first (rotation, suspensions, copy limits). Then the numbers: turn-1 units and
odds, the play-cost curve (also for turns that may leave resources unspent), the top end,
the copies, the splash targets, the stats summary and the 4+ cost units; use
`include_text: true` when roles need judging. Sideboard cards brought in pay aspect
penalties too (the sideboard off-aspect line). Draw odds "by round 3" and "by round 5"
count the cards drawn by that round's action phase: the opening 6 plus 2 per regroup
phase (10 and 14 cards). The card rows leave out rarity and price; get_card has both.
`detail: "summary"` gives the verdict and the numbers without rows, leader and base text
or the 4+ listing: for re-checks after a few swaps, once the full report has been read.

**Stats.** check_deck prints the stat difference on each unit's row (`stats +1`,
`stats -3`) and the average over all unit copies, which describes the deck and is not a
target. A negative number is normal: tournament-winning lists run most units below the
line, their strongest cards often well below, the value being in the text. Question a
clearly negative unit whose ability does not make up for it: "what does its ability buy?"
A `stats -3` unit that removes an enemy unit when played may be the best card in the deck;
the number ignores abilities, so it cannot answer that for you. To know what is usual,
hold the average against get_deck_profile (where the server offers it): the same number
over real tournament lists of the same leader or similar aspects, not against zero.

**Units costing 4+.** check_deck lists each with its stats difference and tags from a
neutral text scan: standard triggers (When Played, When Deployed, When Defeated, On Attack,
Action), other trigger labels as printed, its own keywords, keywords swu-db lists that
appear only inside other text, marked "granted or conditional" (also kept apart in the
deck-wide count), "constant ability", or "no abilities". A tag is not a verdict. For each unit, ask how it swings the board in your favour; use
`include_text: true` to read the abilities.

**Curve.** Turn-1 units (play cost 2 or less; an aspect penalty can push a unit out) with
the chance of at least one in the opening 6 and after one mulligan; the play-cost curve
split into ground units, space units, events and upgrades; and the top end (play cost 7+),
by name. The curve is by play cost (printed cost only when the leader or base did not
resolve): aspect penalties move cards up it. The top end line is by play cost too, so a cheaper card paying an aspect
penalty shows up in it ("cost 5 +2"); it is not a finisher.

**Resource efficiency.** No line of its own. Read the play-cost curve for turns where the
deck is likely to have no way to spend exactly what it has: few plays at a cost, or nothing
to pair with an odd resource left over. Count the leader's action cost and other repeatable
resource sinks as ways to use leftovers.

**Splashing.** check_deck states when the base's epic action lets one card ignore an aspect
penalty (one icon of a main aspect; a card missing two still pays for one). Its splash
targets line lists every off-aspect main-deck card (copies, each penalty and what the epic
action leaves of it) and the chance of having drawn one by round 3 and by round 5; the
epic action covers one play per game, so the other copies pay in full. The play-cost curve
adds every penalty.

**Copies.** The copies line gives the number of different main-deck cards and how many run
at 3x, 2x and 1x, with the chance of having drawn a copy of a 3-of, 2-of and 1-of by round
3 and round 5. The next line names the 1-ofs and 2-ofs by play cost, cheapest first: the
cheap ones there are the ones to question.

## compare_deck and get_archetype

When the leader + base is played in tournaments, they show what the field's lists do
differently: core cards the draft lacks, copy counts, cards nobody plays. Differences are
information in both modes. For a deck of the player's own, a missing core card may be
worth adding, or may be exactly what this deck chose not to be; in competition prep it
needs a reason to stay out. Say why.

## get_deck_profile and the meta tools

get_deck_profile (where offered), given the deck, puts its check_deck numbers beside real
lists of the same leader or similar aspects (shape, not cards): the turn-1 units, curve,
top end and stats average they run. A deck far outside their range should have a reason in
its idea. Respect the tools' sample-size warnings: a thin sample or a wide 95% range is a
hint, not a result.

## Finding bases and their payoffs

search_cards `t:"<location> base"` finds the cards that pay off for a base of that location
(a base's location is its subtitle); `type:base` lists every base with its location after
the comma. A splash base has a location too, so it can carry a location's payoffs. get_meta
and get_archetype group plain bases by aspect and HP, which hides their location;
search_decklists shows the exact base each real list runs.
