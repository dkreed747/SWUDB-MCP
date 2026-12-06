# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- The deck-building guide has an owner's principle on choosing a base (location payoffs,
  a splash, health, a rare base's ability, by the deck's identity), and the
  `reading-the-tools` topic says how to find bases and the cards that pay off for their
  location.

- `search_cards` rows are about a fifth shorter (six deck-building searches: 34,944 to
  28,157 characters): keyword reminder text is left out of rules text (get_mechanics has
  it; other parenthesised rules text stays), as is a leader's usual epic action (it deploys
  at its cost); no rarity; price only with the new `prices: true`; other printings named
  only when variants are among them (v:all); the head line is "76 cards, showing 1-20"
  without the query. `check_deck` `include_text` leaves out keyword reminder text too.

### Added

- `get_karabast_stats` and `get_karabast_cards`: Premier game statistics from Karabast, the
  online simulator, via [SWU Stats](https://swustats.net) (credited in every output). The
  first gives every leader + base by games and win rate, or one leader's bases and one base's
  matchups with its going-first split; the second, per card, games held, the win rate of the
  decks holding it, and plays and resources per game. Both cover the latest 4 weeks by default
  (`weeks`, up to 13), give each win rate a 95% range, and print the recorded decks' average
  win rate (about 55%: only the SWU Stats-linked side is recorded) to judge against. The
  deck-building guide's `weighing-options` topic says when to use them.
- `get_deckbuilding_guide` `topic`: the guidance is split into a core (about 10,500
  characters, down from about 17,600), enough to build a deck and ending with a list of
  topics, and topic files under `skills/swu-deckbuilding/references/` fetched on need:
  `reading-the-tools`, `strategy-review`, `competition-prep` and `weighing-options`. A new
  file there is a new topic. Each topic is also a resource; `build_deck` carries the core.

- `check_deck` copies lines: the number of different main-deck cards and how many run at
  each copy count, the chance of having drawn a copy of a 3-, 2- and 1-of by round 3 and
  round 5, and the 1-ofs and 2-ofs by play cost, cheapest first. `get_deck_profile` gives
  the different cards and the cards at 3+, 2 and 1 copies across its sample. The
  deck-building guide adds the owner's principle "Copies: commit to three".
- `check_deck` with a splash base: the splash targets line counts, and gives the draw
  chances of, only the off-aspect cards the epic action can cover; those it cannot help
  (only a Heroism or Villainy icon missing) are listed apart, without chances.
- The deck-building guide says what to do when winning lists of the same leader sit far
  from a principle (find what explains it, say which was followed and why), and to state
  its assumptions and proceed when the player cannot be asked.
- `check_deck` reads splash and Force bases: a splash base (whose epic action plays a card
  ignoring one Vigilance, Command, Aggression or Cunning aspect penalty) gets a line of its
  own, and a Force base a line with the deck's FORCE units. A splash targets line lists the
  off-aspect main-deck cards (different cards, copies, each penalty and what the epic action
  leaves of it) with the chance of having drawn at least one by round 3 and by round 5. With
  a splash base, the play-cost curve's label says it is the cost without the epic action.
- `get_deck_profile` (paid mode only): the shape of real tournament lists as benchmarks for
  `check_deck`'s numbers. Over a sample chosen with `search_decklists`' filters (top-8 lists
  by default; at most 50 per call), the median, middle half and range of deck size, units by
  arena, events, upgrades, turn-1 units and their opening-hand odds, the play-cost curve by
  role, top end, units costing 4+, average unit stats against cost x 2 + 2 and splash
  targets, and how many lists run a splash or Force base, each computed per list as
  `check_deck` computes it. Optionally a deck of your own, its value beside each line. Lists
  with a card that cannot be looked up are left out and counted; thin samples are flagged.
  Cards are looked up with batched name searches, never whole sets; the guide's curve, stat
  efficiency and reality-check notes point to it.
- The deck-building skill: a principle on splashing (two splash targets, about six copies,
  chosen to complement each other across matchups), and a strategy review stage before the
  deck is presented, which then comes with its game plan.

### Changed

- Deck prices (estimates from swu-db market data, USD): `check_deck`'s price line gives the
  whole deck with leader and base, split into main deck, sideboard and leader + base, how
  many cards have no price, and the priciest cards (up to 4, each a tenth or more of the
  total); `prices: true` puts each row's price back. `diff_decks` gives both decks' price
  and the difference, `get_deck_profile` the sample's deck price beside yours. swu-db's
  low price is left out (it is missing on about a third of cards), and its search has no
  price filter (`search_cards` sorts by price).
- `check_deck` output is about a fifth shorter, and can be much shorter on re-checks. The
  SWUDB import JSON comes only with `export: true` (one line says so otherwise).
  `detail: "summary"` gives the verdict, problems and numbers without the card rows, the
  leader and base text and the units-4+ listing (about a quarter of the full report). The
  full report drops the printed-cost curve when the play-cost curve is given, the
  off-aspect line (the splash targets line lists the same cards), the legality footer (its
  "not checked" note is in the LEGAL verdict), and rarity and price from card rows; the
  explanations in the splash, copies, stats and 4+ lines are shorter.
- Meta card-name lookups build their batched searches in linear time (the query length was
  re-encoded for every name added, several ms of CPU for a few hundred names).
- The server's MCP instructions are a little shorter, to make room for `get_deck_profile` in paid mode.
- `get_deckbuilding_guide` and the `build_deck` prompt leave out SKILL.md's owner-only
  "How to extend this guide" section, marked by an `<!-- owner-only: ... -->` line; the
  resource still serves the file whole. The guide calls itself "this guide", which reads
  the same as a skill file or a tool result.
- The deck-building guide now serves two uses, set by the player's goal: a deck of the
  player's own (fun first, built around their idea, as before) and competition preparation
  (strength first, starting from the field and the archetype's winning lists, departing
  from the stock list on purpose). Its anti-meta phrasing is scoped to the first; the
  workflow, strategy review and weighing of options carry short notes for the second.

- `compare_deck`: compares a deck (given as to `check_deck`) with the card choices of
  tournament decks of its own leader + base (all, top-8 or winning decks, by meta window):
  core cards it lacks or runs fewer of, popular cards it leaves out, copy counts unlike the
  usual, its flex cards and cards no deck in the sample plays, main deck and sideboard apart.
  Reprints and variant printings count as one card. It does not check legality.
- `search_decklists` `cards` (1 to 4 ids or names) and `cards_in` (`either`, `main`,
  `sideboard`): only lists that play all of the cards, each with its copies of them, main
  deck and sideboard apart; reprints and variants count as one card. SWU Meta Stats has no
  card filter, so the tool scans the newest lists matching the other filters: one page of 50
  per call in free mode (parsing a page of 100 rows, 1.2 MB, measured 3 ms warm and 5.6 ms
  cold, too close to the 10 ms CPU limit), up to five pages of 100 (500 lists) in paid mode.
  The output says which lists were scanned, how many play the cards, and when the scan
  stopped short, with the offset to continue. Without `cards` the tool is unchanged.
- `diff_decks` (all modes): two decks, each given as to `check_deck` (a `check_deck`
  object from `search_decklists full: true` pastes in unchanged), compared: leader and base
  first, how many cards they share, cards only in A, only in B and at different counts (main
  deck and sideboard apart), and cards that only moved between main deck and sideboard on one
  line. Reprints and variants are one card. The second deck reuses the first's lookups, so it
  costs about what `check_deck` costs for one deck. No legality check and no meta lookup.
- `check_deck` `include_text` (default false): each main deck and sideboard card's rules
  text under its row.
- A deck-building skill, `skills/swu-deckbuilding/SKILL.md`: its mission, the player's
  priorities, the owner's deck-building principles (stat efficiency, impact on the board from
  cost 4, curve, resource efficiency) with the reasoning behind each, brief general guidance, and a workflow with the tools. Usable as an
  Agent Skill in Claude Code or claude.ai, and served by the server as the MCP resource
  `skill://swu-deckbuilding/SKILL.md` and the prompt `build_deck` (optional `idea` and
  `format`). `npm run build:skill`
  regenerates the bundled copy, `src/skill.generated.ts`, and a test fails while it is out
  of date.
- `get_deckbuilding_guide` (all modes, no arguments): returns the deck-building skill's
  guidance (`SKILL.md` without its frontmatter) as a tool result, the one route that works in
  clients whose model cannot list resources or prompts. The server's instructions point to
  this tool, and the descriptions of `check_deck` and
  `compare_deck` name it for how to read their numbers. The resource and the `build_deck`
  prompt stay.
- `SKILL.md`: the curve principle notes that check_deck's top end line is by play cost, so a
  cheaper card paying an aspect penalty shows up there and is not a finisher.

### Changed

- `check_deck`'s analysis adds the numbers deck-building judgements rest on, as facts: a
  play-cost curve (printed cost + aspect penalty) split into ground units, space units,
  events and upgrades; units playable on turn 1 (play cost 2 or less) with the chance of at
  least one in the opening 6 and with one mulligan; the top end (play cost 7 or more), named;
  each unit's power + HP against printed cost x 2 + 2 on its row (`stats +1`), with its average
  over unit copies (a heuristic that ignores abilities, where most of a deck's strength
  lies); and each unit costing 4 or more, one line each, with its stats difference and the
  kinds of ability its text shows (When Played, When Deployed, When Defeated, On Attack,
  Action, other trigger labels as written, its keywords, keywords it only grants or gains on
  a condition, constant ability, or no abilities): a text scan to judge what it brings to
  the board, not a verdict.
  The existing cost curve is now labelled as printed cost.

### Fixed

- `search_decklists` with `cards` did not say plainly when the scan stopped short (500 of
  1273 lists scanned), and its only offset paged the matches. `offset` now always counts
  lists matching the other filters (with `cards`, where the scan starts). The output says
  `The scan stopped short at list 500 of 1273 (...): lists 501-1273 were not scanned ...;
  offset 500 scans on from list 501`, and, when more matches were found than shown,
  `offset N shows the next matches (scanning from list N+1)`. Matches are numbered 1, 2, 3...,
  each with its list's scan position (`1. list 1, ...`, `2. list 3, ...`).
- `check_deck` with a leader or base that did not resolve computed aspect penalties from the
  other card alone, so legal cards showed as off-aspect, and put the misspelt name, upper
  case, in the SWUDB import JSON as an id. It now says once that aspects are unknown and
  leaves out the play-cost curve, off-aspect lines, splash targets, turn-1 units, top end and
  penalty warning; printed curve, types, stats and price stay. The import JSON is left out
  with a one-line reason, and otherwise holds only ids that resolved to a card (a made-up id
  such as `SOR_999` is no longer exported). `compare_deck` already stops with an error on an
  unresolved leader or base, `diff_decks` shows it as not found and computes nothing from
  aspects, and `get_deck_profile` leaves such a deck out, so they needed no change.
- `check_deck` showed no aspect penalty for sideboard cards: a deck with a sideboard now has
  a `Sideboard off-aspect` line (`2x Direct Hit (Vigilance) +2`, or `none`) and its
  sideboard rows carry the `OFF-ASPECT +N` marker main-deck rows have. The main-deck warning
  and play-cost curve still count the main deck only.
- `check_deck`'s list of units costing 4+ tagged triggers other than the standard ones as
  `other text`, hiding them: "When you play a unit (including this one):" (Luminara Unduli)
  and "When this unit is attacked:" (Captain Typho) now show their label as written. Only
  unlabelled lines remain, tagged `constant ability`.
- `check_deck` counted every keyword swu-db lists for a card as the card's own, although the
  list also holds keywords its text grants to another unit (Mon Mothma, Truth is an Abyss:
  "For this attack, it gains Overwhelm") or gains on a condition. A keyword is now the card's
  own only when a text line starts with it, for units, upgrades and events alike; the others
  are tagged `Overwhelm (granted or conditional)` and counted apart on the `Keywords` line
  (`| granted or conditional (in text only): ...`).
- `check_deck`'s top end was in deck order; it is now by play cost then name, with the total
  copies (`9 cards: ...`).
- `get_archetype` and `compare_deck` described the card groups as popular = 50-90% and
  flex = under 50%, while SWU Meta Stats puts a card in exactly 50% of decks in flex. The
  headings, `compare_deck`'s Key and the tool descriptions now say popular = over 50% and
  under 90%, flex = 50% or less. The groups themselves are SWU Meta Stats' and unchanged.
- `compare_deck` (since its addition): a count tied for most common (`2x 50%, 1x 50%`) is
  usual, so a deck running either is no longer flagged; a core card is short only below
  every tied count. The `Next` line offers `get_card` only when a missing card has an id.
  A sideboard card that is popular but run at another count is listed under "copy counts
  unlike the usual", as in the main deck, not with flex cards. The missing-cards heading is
  "missing core and popular cards, and core cards below their usual count", and the summary
  counts missing core cards apart from short ones (`plays 2 of 3 core cards (1 missing, 1
  below the usual count)`). The Key notes that a tournament list from the window is one of
  its own compared decks, and an archetype with no decks in the window also suggests
  another window.
- A misspelt name whose subtitle matches no card ("Mace Windoo, Wrong Subtitle") got no
  "Did you mean" in `check_deck`, `get_card` or `compare_deck`'s leader and base errors; it
  now offers the close name's cards.
- `check_deck` and `compare_deck` offered a misspelt card as bare names from swu-db's name
  list, ignoring where it was used: the leader "Mace Windoo" got "Mace Windu" (itself two
  leaders) and "Mace Windu's Lightsaber" (an upgrade). The "Did you mean" now lists the close
  names' cards with ids, those that can go where the name was used first
  (`IC27_004 Mace Windu, Here With Backup (Leader, cost 6); TWI_013 Mace Windu, Vaapad Form
  Master (Leader, cost 7)`), from one more swu-db search shared by every misspelt name; if
  that search fails, the bare names as before. Suggestions only: nothing is substituted.

## [2.0.0] - 2026-12-01

Upgrading an existing deployment: the Worker moves to a new, private name, so follow the
README's "Moving an existing deployment to a private name": choose a name, add the
`CLOUDFLARE_WORKER_NAME` repository secret, **set the `MCP_AUTH_TOKEN` secret on the new
name before you deploy** (`openssl rand -hex 32`, then
`npx wrangler secret put MCP_AUTH_TOKEN --name <new-name>`), deploy, delete the old
`swu-mcp` Worker in the Cloudflare dashboard (it otherwise keeps serving the old code,
without authentication, at the old address), then remove your claude.ai connector and add
it again with the new address and the token. Without the secret the server refuses every
request. Every existing tool name and parameter still works; several tools' output changed
shape (see Changed). The repository now deploys in paid mode with a CPU limit; if you are on
the Workers free plan, set `SWU_PLAN` to `free` in `wrangler.jsonc` and delete its `limits`
block.

### Added

- Tournament meta tools backed by SWU Meta Stats (swumetastats.com), sourced from Melee.gg
  tournament results, for Premier and Eternal, by meta window or date range:
  - `get_meta`: the top archetypes (leader + base) of a window, with share, win rate,
    top-8 rate, tournament wins and KyberScore tier; sortable and filterable.
  - `get_archetype`: one archetype's record, the bases it plays, its core, popular and flex
    cards with copy counts (all decks, top 8 or winners), most played matchups and best finishes.
  - `search_decklists`: tournament decklists by leader, base, aspect, placement, tournament
    or player; with `full: true` each list comes as arguments to pass straight to `check_deck`.
  - `get_matchups`: one archetype against each opponent, with a 95% range per matchup and
    small samples hidden.
  - `get_card_usage`: how many decks run a card and in how many copies, for a shortlist or
    the most played cards of a window.
  - `get_matchup_table` (paid mode only): the most played archetypes against each other.
- `get_mechanics`: a main set's new and returning keywords with reminder text and its
  tokens, or one keyword across sets.
- `check_deck` checks the card pool: cards rotated out of Premier and suspended cards are
  named with the reason. New optional `format` parameter (`premier`, the default, or `eternal`).
- `check_deck` accepts card names as well as ids, for leader, base, deck and sideboard
  entries and inside `deck_json`: `Name`, `Name, Subtitle`, `Name | Subtitle`, or a base's
  name alone. Ambiguous or unknown names are reported with the ids to use instead.
- `search_cards` has an `all_printings` parameter to list each printing on its own row.
- `search_cards` explains an empty result when the query itself does: a set code swu-db does
  not have (with the main set codes; one cached request, only then), or a `type:` or
  `format:` value that does not exist.
- A misspelt card name gets a "Did you mean" in `get_card`, `check_deck` and
  `get_card_usage`, from swu-db's list of card names (one extra request, only when a name
  matches nothing). Close names are offered, never used in its place.
- Token ids such as `HMW_T03` work in `get_card` and `check_deck`; `get_card` shows the
  tokens a card's text creates or gives, and the card's other printings.
- `SWU_PLAN` variable in `wrangler.jsonc` to choose between paid mode (all tools) and
  free mode (resource-saver, without `get_matchup_table`).
- Optional `ALLOWED_ORIGIN_HOSTNAMES` variable: hostnames of browser-based MCP clients whose
  `Origin` the server accepts, comma-separated. Unset or empty keeps today's behaviour exactly
  (no `Origin`, localhost, or the Worker's own `workers.dev` hostname). Browsers send CORS
  preflights without the `Authorization` header, so such a client must use the `/mcp/<token>`
  path; refusals before authentication remain an identical empty 404.
- A CPU limit of 2 seconds per request (`limits.cpu_ms` in `wrangler.jsonc`) as a cost guard
  on the paid plan, in place of the 30-second default. Remove the `limits` block when
  switching `SWU_PLAN` to `free`: limits are a paid-plan setting (see the README's
  Deployment mode section).
- Server `instructions`: a short overview of which tool to use when, sent at initialization.
- Offline test suite (`npm test`) with faked upstreams, fixtures and golden files.

### Changed

- `search_cards` merges reprints of one card into one row ("also printed as ..."); the
  match count, `limit` and `offset` now count rows, not printings. Variant printings are
  labelled.
- `get_card` by name returns every card whose name contains the text (up to 8), not only an
  exact match; tokens print without swu-db's placeholder cost, rarity and price. It also
  accepts `Name, Subtitle` and `Name | Subtitle` (any case) for one card, and when no card
  has that subtitle it lists the subtitles that exist, with their ids. A bare name puts
  cards of exactly that name first and leaders first among them; past the 8 shown in full,
  every other match is listed by id, name and type.
- `list_sets` lists main sets first, oldest first, with ISO dates and each set's Premier
  status, then promo and special sets.
- `check_deck` output: the verdict can now also read NOT FULLY CHECKED (the legality lookup
  failed), and the price line gives main deck and sideboard separately with a total.
- Tool descriptions rewritten as one consistent set.
- Every tool rejects an argument it does not define, with an error that names it, lists the
  valid ones and, where clear, the one probably meant (`card_id`: did you mean `id`?). Unknown
  arguments used to be dropped silently, so `get_meta {"leader": ...}` answered for the whole
  field. The published input schemas now say `"additionalProperties": false`.
- Upstream requests time out (10 s; 30 s for the larger meta requests) with an error that
  says what to do.
- The repository's `wrangler.jsonc` sets `SWU_PLAN` to `paid`, which needs the Workers paid plan.
- The MCP `serverInfo` version and the `User-Agent` sent to swu-db.com and SWU Meta Stats
  carry the release version (`swu-mcp/2.0.0`), read from `package.json`.

### Fixed

- A card without abilities printed nothing where its text would be, as if text had been
  left out; it now shows "(no rules text)".
- `get_card` and `check_deck` match card names whatever the spacing around the comma or
  pipe: `Han Solo,Worth the Risk`, `Name , Subtitle` and `Name |Subtitle` find the card that
  `Han Solo, Worth the Risk` does.
- A leader's epic action that carries its own label ("Epic Action [C=4]: ...", or a plain
  action) is printed as written instead of gaining a second "Epic Action:".
- Wording that was not true: `get_archetype`'s hint and `search_decklists`' description said
  leader + `tournament_id` usually finds exactly one list (a tournament can hold several; the
  hint now goes through the standing and the player); a custom date range inside one meta
  window said it "spans" it, and `get_meta`'s key now says the tier is computed over the same
  dates; `list_sets` printed "1 cards"; `check_deck` printed a base's aspect after the leader's
  as if repeated by mistake ("Command, Heroism (leader) + Command (base)" now); `search_cards`'
  description promised an arena on every row, which tokens such as Beast do not have.
- A misspelt leader or base in the meta tools ("Tarful") now lists the close names; the
  short name was compared with the whole "Name | Subtitle" and never came close enough.
- Closed meta windows and custom date ranges no longer lose their last day: SWU Meta Stats
  treats its end date as exclusive, so the server now sends the day after.
- Mirror matchups (an archetype against itself) no longer show a win rate or 95% range in
  `get_matchups` and `get_archetype`: SWU Meta Stats records each mirror match from one
  player's side only, so its W-L-D there is not a result. Every meta tool now shows a mirror's
  match count only, quotes upstream's record as such, and says that the overall W-L-D leaves
  mirrors out (as upstream's does).
- `get_card_usage` no longer prints a window total under the same label as `get_meta` when
  the two disagree: SWU Meta Stats' card usage counts a few more decks per window than its
  archetype figures (560 against 558), so the line now says whose count it is. Card usage is
  cached for 3 hours like the other statistics, not 24.

### Security

- Every request must present the `MCP_AUTH_TOKEN` Worker secret, as an
  `Authorization: Bearer` header or as a `/mcp/<token>` path. Anything else, on any path and
  including CORS preflights, gets an empty 404; a missing or malformed secret refuses
  everything and logs why. **Breaking for existing deployments and connectors.**
- The root path no longer answers with a banner, and per-version Preview URLs are turned off.
- The CI deploy step runs quietly so the Worker's address does not appear in public logs;
  an optional `CLOUDFLARE_WORKERS_SUBDOMAIN` secret makes GitHub mask the subdomain.
- The deployed Worker's name, half of its address, is no longer in the repository.
  `wrangler.jsonc` names a public placeholder (`swu-mcp-placeholder`) for `wrangler dev` and
  the build; CI deploys with `--name` from a new `CLOUDFLARE_WORKER_NAME` repository secret,
  which GitHub masks in the logs, after checking it is a plain Worker name. Without the
  secret CI deploys under the placeholder name and warns on the run. Local commands that
  reach the deployed Worker take the name by hand (`wrangler deploy --name <name>`,
  `wrangler secret put MCP_AUTH_TOKEN --name <name>`, `wrangler tail <name>`).
  **Breaking for existing deployments**: see the upgrade note above.
- `npm run deploy` now needs the name (`npm run deploy -- <name>`); without it Wrangler
  stops before deploying instead of creating a Worker under the placeholder name.
