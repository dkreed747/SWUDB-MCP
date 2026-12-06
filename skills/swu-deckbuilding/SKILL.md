---
name: swu-deckbuilding
description: "How to build, tune or judge a Star Wars: Unlimited deck with a player: turning their idea (a leader, a trait, a combo, a favourite card) into a strong, legal deck, or preparing the strongest deck for a competition; weighing card options against each other, and reading the numbers of the SWU deck and meta tools (check_deck, compare_deck, get_meta, get_archetype, get_matchups). Use it whenever asked to build, brew, fix, improve or evaluate a deck, or to choose between cards for one."
---

# Building Star Wars: Unlimited decks

This guide covers deck construction with a player: what to aim for, how to weigh options,
and how to use the SWU tools to check the result. It holds principles, not card lists.
Anything about specific cards or the current meta comes from the tools at the time of
use, never from memory: card pools rotate, cards get suspended, and the field moves.

## Two uses: the player's goal sets the mode

Find out which one applies, and ask when it is unclear. The owner's principles and the
workflow below serve both.

**A deck of the player's own.** The goal is to make deck building fun and to produce
decks that are surprisingly good without playing direct meta decks. It is crushing to
build a deck idea and have it dominated by the current meta; this guide and the tools
should help level the playing field and find creative ways to make fun new decks work.
The priorities below apply.

**Competition preparation.** Build the strongest deck possible for the event. Strength
comes first; fun and price are secondary unless the player says otherwise. An established
archetype is a legitimate, often right, starting point, and the tournament data is the
main input, not just a reality check: what the field looks like and what the player is
likely to face (get_meta, get_matchups, and get_matchup_table where available); what the
winning lists of the chosen archetype run and where they differ (get_archetype and
compare_deck with breakdown top8 or winners, search_decklists by placement or by the
cards a list plays, diff_decks between two lists); then where
to depart from the stock list on purpose: card options and combinations others may not
be playing that answer the expected field, in the main deck and the sideboard. Creativity
still matters, aimed at an edge against known opponents rather than at self-expression.
Plan sideboard and splash choices against the expected matchups. Be honest about sample
sizes and about what is reasoning rather than data.

## Priorities for a deck of the player's own

These decide every trade-off in this mode, in this order.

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

Not every fun deck will be strong, and that is accepted. Be honest about where it stands,
then offer concrete ways to strengthen it within the idea: think about what the most played
decks will try to do to it, and how its synergies hold up against that or answer it.

## The owner's principles

This section is the owner's distilled knowledge from play experience. It carries more
weight than anything else here. Apply it with judgement: the "Why" notes suggest why each
principle holds, so you can tell when a deck's goal or leader changes the answer.
The principles are defaults. When real winning lists of the same leader sit far from one
(get_deck_profile where offered, get_archetype, search_decklists), that is usually the
leader-specific exception the principle allows for: find out what in the leader or the
deck's plan explains it before following either, and say which you followed and why.

### Stat efficiency

A unit is competitively playable on stats when **power + HP = resource cost × 2 + 2**.
A higher total is above curve. A unit can sit below the line when its ability is powerful
enough; the abilities that best justify it, and that see the most play, are those with an
immediate impact on the board state. The score is just a heuristic for the stats being
good: most winning strategies come from synergy and powerful interaction abilities, not
raw stats alone.

Why: a unit's stats are what it contributes in every game, whatever else happens. An
ability that needs setup, or pays off later, may never pay off; an ability that changes
the board as the unit lands has already earned its cost.

check_deck prints this difference on each unit's row (`stats +1`, `stats -3`) and the
average over all unit copies, which describes the deck and is not a target. A negative
number is normal: tournament-winning lists run most units below the line, their strongest
cards often well below, the value being in the text. Question a clearly negative unit
whose ability does not make up for it: "what does its ability buy?" A `stats -3` unit that
removes an enemy unit when played may be the best card in the deck; the number ignores
abilities, so it cannot answer that for you. To know what is usual, hold the average against
get_deck_profile (where the server offers it): the same number over real tournament lists
of the same leader or similar aspects, not against zero.

### Cost 4 and up: impact on the board

Beyond cost 4, make sure cards are impacting the board in your favour. This is a loose
rule that takes judgement, not a checklist. Impact when played is the most common and
most reliable way a 4+ cost card earns its place, and the fewer other things that have
to go right, the better. Equally valid ways: stats strong enough for the cost that the
unit swings the board just by being there, or a powerful When Defeated (or other delayed
but dependable) effect that helps ensure victory even though it does not happen on play.

Why: in the turns when a 4+ cost card is first castable, it takes much of the turn's
resources, so it should move the board in your favour, now or dependably later. Each
extra condition (a trait on the board, a unit surviving, a card in hand) is another way
for the play to fail.

check_deck lists each unit costing 4+ with its stats difference and tags from a neutral
text scan: standard triggers (When Played, When Deployed, When Defeated, On Attack,
Action), other trigger labels as printed, its own keywords, keywords only granted or
gained on a condition (also kept apart in the deck-wide count), "constant ability", or "no
abilities". It is material for the judgement: for each unit, ask how it swings the board in
your favour. Use `include_text: true` to read the abilities.

### Curve

Usually at least **12 units playable on turn 1** (one-cost and two-cost units both
count), to ensure a turn-1 play. This moves up or down with the deck's goal, and with a
leader whose mechanics or synergies change the need. The clearest case: a leader whose
action spends a resource on something useful every turn (weakening an enemy unit, making
a token), usually in a control strategy. A resource that would otherwise be left behind is
used, so missing a turn-1 play costs such a deck much less, and it can run far fewer
turn-1 units.
From there, usually fewer cards at each higher cost. By 7+ cost, only a select handful
of deadly finishers that work with the board the earlier plays set up.

Why: a deck that misses its turn-1 play falls behind on board from the start, and the
game's early trades decide what the later turns can do. Expensive cards are slow and
cluster in hands that cannot be played; the few that make the cut should end games, and
end them because of what the cheaper cards already built.

check_deck prints: turn-1 units (play cost 2 or less; an aspect penalty can push a unit
out) with the chance of at least one in the opening 6 and after one mulligan; the
play-cost curve split into ground units, space units, events and upgrades; and the top
end (play cost 7+), by name. Look at the play-cost curve, not only the printed one:
aspect penalties move cards up the curve. The top end line is by play cost too, so a
cheaper card paying an aspect penalty shows up in it ("cost 5 +2"); it is not a finisher.
get_deck_profile shows the turn-1 units, curve and top end real lists of the same leader
or aspects run: a deck far outside their range should have a reason in its idea.

### Resource efficiency

To play at the best level you should not be leaving resources unspent at the end of each
action phase. Whether through a leader action that uses some of your resources, or
playing two one-cost units, a deck should be built so it can always make use of its
available resources, or at least be honest about where it may be hard to use them all.

Why: a resource left unspent is part of a turn given away, and over a game those turns
add up. A deck with ways to spend odd amounts tends to keep pace on board.

check_deck has no line for this. Read the play-cost curve for turns where the deck
is likely to have no way to spend exactly what it has: few plays at a cost, or nothing to
pair with an odd resource left over. Count the leader's action cost and other repeatable
resource sinks as ways to use leftovers.

### Splashing

Playing some cards off-aspect ("splashing") is very common. A strong card with two
icons of one main aspect is often good enough to be played with a splash base, paying
its printed cost once through the base's epic action, or some decks simply pay the higher
cost with one aspect penalty. A pro heuristic: usually run **two splash targets for a total
of about 6 cards**, so the odds of having one to splash are good. The two targets are also
an opportunity to complement each other across matchups, since you can only splash once per
game: if one splash option deals with space and the opponent is playing space, that is the
one to splash in that game. Only the four main aspects (Vigilance, Command, Aggression,
Cunning) can be splashed this way: a splash base never covers a missing Heroism or
Villainy icon, so a card off-aspect in Heroism or Villainy always pays for it.

Why: the epic action is used once per game, and only on a card in hand; with few copies it
is often not there when wanted. Two different targets also turn that one use into a choice
fitted to the opponent.

check_deck states when the base's epic action lets one card ignore an aspect penalty (one
icon of a main aspect; a card missing two still pays for one). Its splash targets line lists the off-aspect
main-deck cards (copies, each penalty and what the epic action leaves of it) and the chance
of having drawn one by round 3 and by round 5. The play-cost curve adds every penalty.

### Copies: commit to three

Playing lots of 2-ofs makes the deck play less predictably and keeps you from seeing the
really good cards you need. In general, **commit to playing 3 copies of the best units**,
and take into account that having many different cards affects how often you will see
each of them. One real use for 2-ofs or 1-ofs: higher-cost cards can sometimes be played
in fewer copies, because you have more turns to draw them before they can be played.

Why: each copy fewer makes a card markedly less likely to be in hand when it is wanted,
and a deck of many different cards is a different deck each game. An expensive card has
more draws to arrive before it can be played.

check_deck's copies line gives the number of different main-deck cards and how many run
at 3x, 2x and 1x, with the chance of having drawn a copy of a 3-of, 2-of and 1-of by round
3 and round 5. The next line names the 1-ofs and 2-ofs by play cost, cheapest first: the
cheap ones there are the ones to question.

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
   a trait, a combo, a card. Ask the format (Premier unless they say otherwise). For
   competition prep, start from the field and the winning lists of the archetype the
   player is considering (above), and ask about the event. When the request is direct
   and the player cannot be asked or has not said, state the assumptions made (the goal,
   the format, the field assumed) and proceed, not stall.
2. **Find candidate cards.** search_cards by aspect, trait, keyword, cost and rules text;
   get_mechanics for what a set's keywords do; get_card for a card's full text. Search
   for what the idea needs (enablers, payoffs, turn-1 units, answers, space units)
   rather than for "good cards".
3. **Draft** a 50-card main deck, and a sideboard if wanted, against the principles:
   start from 3 copies of the best cards, and have a reason for each 1-of and 2-of. For
   competition prep, a winning list (search_decklists, full: true) is a fine base to change.
4. **check_deck** it. Legality first (rotation, suspensions, copy limits). Then the
   numbers: turn-1 units and odds, the play-cost curve (also for turns that may leave
   resources unspent), the top end, the copies, the splash targets, the stats summary and
   the 4+ cost units; `include_text: true` when roles need judging. Sideboard cards
   brought in pay aspect penalties too (sideboard off-aspect line). Revise, check again.
5. **If the leader + base is played in tournaments**, compare_deck and get_archetype
   show what the field's lists do differently: core cards the draft lacks, copy counts,
   cards nobody plays. Differences are information in both modes. For a deck of the
   player's own, a missing core card may be worth adding, or may be exactly what this
   deck chose not to be; in competition prep it needs a reason to stay out. Say why.
6. **Reality check.** get_meta for the most played archetypes; get_matchups for how this
   leader + base does against them; get_deck_profile (where offered), given the deck, for
   its check_deck numbers beside real lists of the same leader or similar aspects (shape,
   not cards). Respect the tools' sample-size warnings: a thin sample or a wide 95% range
   is a hint, not a result. Think through what those decks will try to do to this one,
   and whether its synergies hold up against that or answer it; where they do not, look
   for changes that would (within the idea, for a deck of the player's own).
7. **Strategy review** (below): play the deck through in your head, turn by turn, against
   the most played opponents (in competition prep, each expected one). If it shows a plan
   that will rarely come together, go back to step 3.
8. **Present the deck:** the idea in a sentence or two; why the key choices were made;
   the game plan from the strategy review; the numbers from check_deck; an honest view of
   where it stands, with the likely hard matchups and why, and concrete suggestions to
   strengthen it (within the idea, for a deck of the player's own); where it may leave
   resources unused; the total price; and the SWUDB import JSON from check_deck. For
   competition prep, add a plan for each expected matchup and a sideboard guide (what
   comes in and out against each).

**A brew with no tournament data.** When compare_deck, get_archetype or get_matchups
find nothing for the leader + base, lean on the principles and say the meta check is
thin. You can still check the field (get_meta) and reason about how the deck handles the
most played archetypes' plans, saying it is reasoning, not data.

**Weighing two options.** Say what each buys in terms of the principles: which gives the
turn-1 play, which impacts the board more in your favour, which needs fewer things to go
right, which helps spend all the resources, which serves the idea (in competition prep,
which does better against the expected field), and what each costs. A third copy of the
better card is usually stronger than a first copy of the next one. Then recommend one,
and let the player decide when the answer turns on taste.

## Strategy review

The owner's stage after building: go over the strategy for each action phase and
anticipate the opponent's moves. It forces the model and the human to think about how the
deck will actually play, and can catch decks whose cards work together on paper but, as
they get played in a real game, do not work out.

Walk the early action phases in order, with the resources available at each (2 in the
first round, normally one more each round after). For each: what the deck wants to play,
what it does with leftover resources, when the leader deploys, and when the splash is used
and on what. Alongside, what the most played opponents (get_meta) are likely to be doing
at the same point, and how the deck answers it. Note where a synergy needs several pieces
at once, and how often they will be in hand or on the board together. In competition
prep, walk it against each expected opponent in turn; it sets the sideboard plan. When the
walk-through shows a combination that will rarely come together in a real game, go back
and change the list.

This is judgement, not a form to fill in: spend the time where the deck's plan is most at
risk, and keep the result short enough to present as the game plan.

<!-- owner-only: everything below this line is for the owner editing this file. The get_deckbuilding_guide tool and the build_deck prompt leave it out. -->

## How to extend this guide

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
