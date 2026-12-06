---
name: swu-deckbuilding
description: "How to build, tune or judge a Star Wars: Unlimited deck with a player: turning their idea (a leader, a trait, a combo, a favourite card) into a strong, legal deck, or preparing the strongest deck for a competition; weighing card options against each other, and reading the numbers of the SWU deck and meta tools (check_deck, compare_deck, get_meta, get_archetype, get_matchups). Use it whenever asked to build, brew, fix, improve or evaluate a deck, or to choose between cards for one."
---

# Building Star Wars: Unlimited decks

This guide covers building a deck with a player and checking it with the SWU tools. It
holds principles, not card lists.
Anything about specific cards or the current meta comes from the tools at the time of
use, never from memory: card pools rotate, cards get suspended, and the field moves.

## Two uses: the player's goal sets the mode

Find out which one applies, and ask when it is unclear.

**A deck of the player's own.** The goal is to make deck building fun and to produce
decks that are surprisingly good without playing direct meta decks. It is crushing to
build a deck idea and have it dominated by the current meta; this guide and the tools
should help level the playing field and find creative ways to make fun new decks work.
The priorities below apply.

**Competition preparation.** Build the strongest deck possible for the event. Strength
comes first; fun and price are secondary unless the player says otherwise. An established
archetype is a legitimate, often right, starting point, and the tournament data is the
main input; depart from the stock list on purpose, with cards others may not play that
answer the expected field. Fetch the `competition-prep` topic in this mode.

## Priorities for a deck of the player's own

They decide every trade-off, in order.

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

check_deck's stats average is not a target: winning lists run most units below the line.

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

check_deck's curve is by play cost: a card at 7+ play cost only through an aspect
penalty ("cost 5 +2") is not a finisher.

### Resource efficiency

To play at the best level you should not be leaving resources unspent at the end of each
action phase. Whether through a leader action that uses some of your resources, or
playing two one-cost units, a deck should be built so it can always make use of its
available resources, or at least be honest about where it may be hard to use them all.

Why: a resource left unspent is part of a turn given away, and over a game those turns
add up. A deck with ways to spend odd amounts tends to keep pace on board.

### Splashing

Playing some cards off-aspect ("splashing") is very common. A strong card with two
icons of one main aspect is often good enough to be played with a splash base, paying
its printed cost once through the base's epic action, or some decks simply pay the higher
cost with one aspect penalty. A pro heuristic: usually run **two splash targets for a total
of about 6 cards**, so the odds of having one to splash are good. The two targets are also
an opportunity to complement each other across matchups, since you can only splash once per
game: if one splash option deals with space and the opponent is playing space, that is the
one to splash in that game. Only the four main aspects (Vigilance, Command, Aggression,
Cunning) can be splashed: a missing Heroism or Villainy icon is always paid for.

Why: the epic action is used once per game, and only on a card in hand; with few copies it
is often not there when wanted. Two different targets also turn that one use into a choice
fitted to the opponent.

### Choosing a base

It depends on the deck's identity:

- Does the deck play better with cards that pay off for a base of a given location? (They
  check "a <location> base": the location is its subtitle.)
- Does the deck function better when able to splash cards in?
- Does the deck play late and want more health? (A splash base: 27 HP; plain: 30.)
- Does the rare base selected have a powerful ability that synergizes well with the cards
  already in the deck?

Why: the base is in play every game, and each kind buys one of these at the cost of the
others. Finding them: topic `reading-the-tools`.

### Copies: commit to three

Playing lots of 2-ofs makes the deck play less predictably and keeps you from seeing the
really good cards you need. In general, **commit to playing 3 copies of the best units**,
and take into account that having many different cards affects how often you will see
each of them. One real use for 2-ofs or 1-ofs: higher-cost cards can sometimes be played
in fewer copies, because you have more turns to draw them before they can be played.

Why: each copy fewer makes a card markedly less likely to be in hand when it is wanted,
and a deck of many different cards is a different deck each game. An expensive card has
more draws to arrive before it can be played.

## General guidance (weaker than the owner's principles)

The game designers' rules of thumb: decks usually skew heavily to units; a deck with few
units needs non-units that answer units; do not leave the space arena unguarded.

## Workflow with the tools

1. **Start from the player's idea** (or, for competition prep, the field and the
   archetype's winning lists). Ask the format (Premier unless they say otherwise). When
   the player cannot be asked or has not said, state the assumptions made (the goal, the
   format, the field assumed) and proceed, not stall.
2. **Find cards** (search_cards, get_card, get_mechanics) for what the idea needs:
   enablers, payoffs, turn-1 units, answers, space units, not "good cards".
3. **Draft** a 50-card main deck, and a sideboard if wanted: start from 3 copies of the
   best cards, and have a reason for each 1-of and 2-of. Choose the base with the deck's
   plan, and revisit it after the draft.
4. **check_deck** it: legality first, then the numbers against the principles. Revise and
   check again (`detail: "summary"` for re-checks after a few swaps).
5. **Hold it against real lists and the field** where they exist: compare_deck,
   get_archetype, get_deck_profile, get_meta, get_matchups; a thin sample is a hint, not a
   result.
6. **Strategy review (required):** walk the early action phases in order with the
   resources at each: what the deck plays, what it does with leftovers, when the leader
   deploys and when the splash is used, against what the most played opponents do at the
   same point and how the deck answers. If it shows a plan that will rarely come together,
   go back to step 3.
7. **Present the deck:** the idea and key choices; the game plan; check_deck's numbers;
   an honest view of where it stands, with the likely hard matchups and concrete
   suggestions; where it may leave resources unused; the price; the SWUDB import JSON
   (check_deck `export: true`).

## Topics

Fetch only when needed (get_deckbuilding_guide `topic`, or the file):

- [`reading-the-tools`](references/reading-the-tools.md): what check_deck's, compare_deck's
  and get_deck_profile's numbers mean; finding bases and their payoffs.
- [`strategy-review`](references/strategy-review.md): the full walk-through of step 6.
- [`competition-prep`](references/competition-prep.md): for an event: meta tools, workflow,
  matchup plan, sideboard guide.
- [`weighing-options`](references/weighing-options.md): choosing between two cards or
  builds; a budget; a brew with no tournament data.

<!-- owner-only: everything below this line is for the owner editing this file. The get_deckbuilding_guide tool and the build_deck prompt leave it out. -->

## How to extend this guide

For the owner, adding knowledge over time:

- Add new principles to "The owner's principles", one per subsection or bullet, each
  with its reasoning (why it holds) and its exceptions (when it does not). The reasoning
  is what lets a model apply it with judgement instead of as a rule.
- Keep "General guidance" for borrowed rules of thumb, so the owner's own experience
  stays clearly marked as the stronger source.
- Keep this file to what a model needs for every deck. Detail it needs only sometimes
  goes in a topic: a file `references/<topic>.md` next to this one, served by
  get_deckbuilding_guide with `topic: "<topic>"` (the file name is the topic). Add one line
  for it under "Topics" saying when to fetch it.
- After editing this file or a topic, run `npm run build:skill` so the MCP server serves
  the new text, and commit the files and `src/skill.generated.ts`.
