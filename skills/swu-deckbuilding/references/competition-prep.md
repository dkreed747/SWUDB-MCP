# Competition preparation

Building the strongest deck possible for an event. Strength comes first; fun and price are
secondary unless the player says otherwise.

## The tournament data is the main input

An established archetype is a legitimate, often right, starting point, and the tournament
data is the main input, not just a reality check:

- **The field:** what it looks like and what the player is likely to face (get_meta,
  get_matchups, and get_matchup_table where available).
- **The chosen archetype:** what its winning lists run and where they differ (get_archetype
  and compare_deck with breakdown top8 or winners, search_decklists by placement or by the
  cards a list plays, diff_decks between two lists).
- **Where to depart from the stock list, on purpose:** card options and combinations others
  may not be playing that answer the expected field, in the main deck and the sideboard.
  Creativity still matters, aimed at an edge against known opponents rather than at
  self-expression.

Plan sideboard and splash choices against the expected matchups. Be honest about sample
sizes and about what is reasoning rather than data.

## How the workflow changes

- **Start** from the field and the winning lists of the archetype the player is
  considering, and ask about the event.
- **Draft:** a winning list (search_decklists, full: true) is a fine base to change.
- **Differences from the field's lists:** a missing core card needs a reason to stay out.
- **Reality check:** look for changes anywhere in the list, not only within an idea.
- **Strategy review:** walk it against each expected opponent in turn; it sets the
  sideboard plan.
- **Present** a plan for each expected matchup and a sideboard guide (what comes in and out
  against each), besides what the core workflow lists.
