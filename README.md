# swu-mcp

Remote MCP server for Star Wars: Unlimited deck building, on Cloudflare Workers.
It lets an AI model search cards, validate decks and read the competitive tournament
meta. Card data comes from the public [swu-db.com](https://www.swu-db.com) API; meta data
from [SWU Meta Stats](https://swumetastats.com), which is sourced from Melee.gg tournament
results; Karabast game statistics from [SWU Stats](https://swustats.net). Read-only: it only
reads public data from those sites.

Every request needs a token (see [Authentication](#authentication)). The server is meant
for one owner, and its address is deliberately not published anywhere in this repository,
not even the Worker's name, which is half of it: examples use placeholders such as
`https://<worker-name>.<your-subdomain>.workers.dev`.

## Supported tools

| Tool | What it is for | Data source | Availability |
| --- | --- | --- | --- |
| `search_cards` | Find cards by name, rules text, type, aspects, stats, traits, keywords, set or format legality (full swu-db query syntax; compact rows without keyword reminder text; prices on request with `prices`, sort by price, no price filter) | swu-db.com | All modes |
| `get_card` | One card in full: both sides, other printings, prices, art, and the tokens it creates | swu-db.com | All modes |
| `list_sets` | Every set code with release date; main sets marked Premier legal or not | swu-db.com | All modes |
| `get_mechanics` | A main set's new and returning keywords and its tokens, or what one keyword means | swu-db.com (derived from card data) | All modes |
| `check_deck` | Validate a deck (Premier or Eternal, rotation and suspensions included) and analyse it: curve by role, turn-1 odds, stats against cost, aspect penalties, splash targets and what a splash or Force base does, breakdowns, price (whole deck with leader and base, and its priciest cards); rules text, per-card prices (`prices`), SWUDB import JSON (`export`) and a short re-check report (`detail: "summary"`) on request | swu-db.com | All modes |
| `get_meta` | The top archetypes (leader + base) of a meta window: share, win rate, top 8s, tier | SWU Meta Stats | All modes |
| `get_archetype` | What one archetype's tournament decks play (core, popular and flex cards), its matchups and best finishes | SWU Meta Stats | All modes |
| `search_decklists` | Real tournament lists by leader, base, placement, player or event, or by the cards they play (`cards`; scans 50 lists per call in free mode, 500 in paid mode); optionally as ready `check_deck` arguments | SWU Meta Stats | All modes |
| `get_matchups` | One archetype against each opponent archetype, with sample sizes | SWU Meta Stats | All modes |
| `get_matchup_table` | The most played archetypes against each other, in one table | SWU Meta Stats | Paid mode only |
| `get_card_usage` | How many tournament decks run a card, and in how many copies | SWU Meta Stats | All modes |
| `get_karabast_stats` | Win rates in Karabast (online simulator) games: every leader + base, or one leader's bases and one base's matchups with its going-first split, against the recorded decks' average | SWU Stats | All modes |
| `get_karabast_cards` | Per card in Karabast games: games held, win rate of the decks holding it, plays and resources per game | SWU Stats and swu-db.com | All modes |
| `compare_deck` | A deck against what its archetype's tournament decks play: core and popular cards it lacks, copy counts unlike the usual, its rare picks (does not check legality) | swu-db.com and SWU Meta Stats | All modes |
| `get_deck_profile` | The shape of real tournament lists (one leader, an aspect or the field; top 8 by default, up to 50 per call): median and range of turn-1 units, play-cost curve by role, top end, unit stats against cost, splash targets, deck price and more, computed as `check_deck` does, optionally beside your own deck's | SWU Meta Stats and swu-db.com | Paid mode only |
| `get_deckbuilding_guide` | The deck-building guidance (priorities, principles, workflow with these tools), to read before building or judging a deck; optional `topic` for more detail on one subject | This server ([`SKILL.md`](skills/swu-deckbuilding/SKILL.md) and its `references/`) | All modes |
| `diff_decks` | Two decks side by side: leader and base, price difference, cards only in one, different counts, cards moved between main deck and sideboard (reprints are one card) | swu-db.com | All modes |

The usual chain is `get_meta` → `get_archetype` → `search_decklists` (with `full: true`)
→ `check_deck`; `compare_deck` then holds your own list against the archetype's decks,
`get_deck_profile` its numbers against the shape of real lists, and `diff_decks` shows what
changed between two lists. The server also sends a short overview of which tool to use when as its
MCP `instructions`; each tool's own description stands on its own for clients that do not
show those (only the data's source is named there alone). What is the same on every call,
such as what a column means, is in the tool's description; the output keeps what depends on
the call: sample-size warnings, the 95% range caveat, and next-call hints that carry this
call's ids or offsets.

## Deck-building skill

[`skills/swu-deckbuilding/SKILL.md`](skills/swu-deckbuilding/SKILL.md) is an
Agent Skill (a folder with a `SKILL.md`: YAML frontmatter, then markdown) that guides a model's deck construction: the player's priorities (fun first, then strength,
honesty about the meta, cost always shown), the owner's deck-building principles with the
reasoning behind them, and how to use the tools above to check a deck. It holds principles,
not card lists or meta claims; those come from the tools.

- **Claude Code:** copy or symlink the folder into a project's `.claude/skills/` (or
  `~/.claude/skills/` for every project), e.g.
  `ln -s "$PWD/skills/swu-deckbuilding" ~/.claude/skills/swu-deckbuilding`.
- **claude.ai:** zip the `swu-deckbuilding` folder and upload it as a custom skill in
  claude.ai's settings.
- **Any MCP client:** the tool `get_deckbuilding_guide` returns the guidance (the body of
  `SKILL.md`, without its frontmatter and owner-only section), which is enough to build a
  deck and ends with a list of topics; `topic` returns one of them, a file in
  `references/`. It is the route that works in every client, since
  every client gives the model the server's tools; the server's `instructions` and the
  descriptions of `check_deck` and `compare_deck` point the model to it. For clients that
  show them, the server also serves the files as resources
  (`skill://swu-deckbuilding/SKILL.md` and `skill://swu-deckbuilding/references/<topic>.md`,
  `text/markdown`), and the guidance as the prompt `build_deck`
  (optional arguments `idea`, what to build around, and `format`, `premier` or `eternal`),
  which starts a conversation with the guidance and the idea.

To change it, edit `SKILL.md` or a topic file (SKILL.md's last section says how to extend
it; a new file in `references/` is a new topic), then run `npm run build:skill`, which
regenerates `src/skill.generated.ts`, the copy the server bundles; commit both. `npm test`
fails while they differ.

## Deploy

Needs Node 22+ and a Cloudflare account. The repository is set to paid mode, which needs
the Workers paid plan; see [Deployment mode](#deployment-mode) to run it on the free plan.

A Worker's address is `https://<worker-name>.<your-subdomain>.workers.dev`, so its name
is not kept in this public repository. The `name` in `wrangler.jsonc` is a placeholder,
`swu-mcp-placeholder`, used by `npm run dev` and `npm run build`; every command that
reaches your deployed Worker names it with `--name` instead. Choose a name that says
nothing about what the Worker is (not `swu-mcp`, nothing about Star Wars or MCP): up to 63
lowercase letters, digits and dashes, not starting or ending with a dash.

    npm install
    npx wrangler login
    openssl rand -hex 32               # the token; keep it somewhere safe
    npx wrangler secret put MCP_AUTH_TOKEN --name <worker-name>
    npx wrangler deploy --name <worker-name>

`npm run deploy -- <worker-name>` does the same as the last line. A bare `npm run deploy`
stops with "Not enough arguments following: name" rather than deploying anything. Do not
run a bare `npx wrangler deploy`: it creates a second Worker under the placeholder name.

Set the secret before the first deploy: without it the server refuses every request. A
secret belongs to one Worker. When no Worker of that name exists yet, `wrangler secret put`
asks "Do you want to create a new Worker with that name and add secrets to it?" (answered
yes by default, and automatically when not run in a terminal), creates the Worker with a
one-line stub script that serves nothing useful, and stores the secret on it; the deploy
right after replaces the stub and keeps the secret. `wrangler deploy` prints the Worker's
address; the MCP endpoint is that plus `/mcp`. Keep the address to yourself.

To read the Worker's logs, `npx wrangler tail <worker-name>` (here the name is a plain
argument; `wrangler tail` has no `--name`).

### Moving an existing deployment to a private name

Deployments made before 2.0.0 run under the name `swu-mcp`, which this repository's
history shows, so anyone who learns the subdomain knows the address. To move:

1. Choose a new name that says nothing about what the Worker is (see above). Not
   `swu-mcp` with something added: the point is that it cannot be guessed from here.
2. In the GitHub repo settings, add a repository secret `CLOUDFLARE_WORKER_NAME` holding
   only that name (see [CI/CD](#cicd-github-actions)).
3. Set the token on the new name before its first deploy:
   `npx wrangler secret put MCP_AUTH_TOKEN --name <new-name>`. Secrets belong to one Worker,
   so the one set on `swu-mcp` does not carry over. The new Worker does not exist yet, so
   wrangler offers to create it (with a stub script) and stores the secret on it; answer yes.
   You can reuse the old token or make a new one.
4. Deploy: push to `main` and let CI deploy, or run `npx wrangler deploy --name <new-name>`.
5. Delete the old Worker: Cloudflare dashboard → Workers & Pages → `swu-mcp` → Settings →
   Delete. Until you do, it keeps serving whatever code it last ran at the old address,
   which for a deployment from before the token requirement means without authentication.
6. In claude.ai, remove the connector and add it again with the new address (see
   [Connecting from claude.ai](#connecting-from-claudeai)); in Claude Code,
   `claude mcp remove <name>` and add it again.

## Authentication

Every request must present the token held in the Worker secret `MCP_AUTH_TOKEN`, either

- as a header: `Authorization: Bearer <token>`, or
- in the path: `/mcp/<token>`.

The token must be at least 32 characters from `A-Z`, `a-z`, `0-9`, `_` and `-`;
`openssl rand -hex 32` produces one. Anything else (no token, a wrong token, any other
path, CORS preflights without a token) gets an empty 404, so the address does not reveal
that a server is behind it. The same empty 404 is returned for everything when the secret
is unset, too short or malformed; the Worker's logs (`npx wrangler tail <worker-name>`)
then say why.

### Connecting from claude.ai

Settings → Connectors → Add custom connector. Claude Desktop uses the same account-level
connector, so there is nothing to add there.

- If the dialog shows a "Request headers" section (a beta not available to every
  organisation): URL `https://<worker-name>.<your-subdomain>.workers.dev/mcp`, "No sign-in",
  and a header `authorization` with the value `Bearer <token>`.
- Otherwise: URL `https://<worker-name>.<your-subdomain>.workers.dev/mcp/<token>`, "No sign-in".

A token in the URL is recorded in Cloudflare's request logs, visible to anyone with access
to the Cloudflare account, so use the header where it is offered.

### Connecting from Claude Code

    claude mcp add --transport http <name> https://<worker-name>.<your-subdomain>.workers.dev/mcp --header "Authorization: Bearer <token>"

### Local development

Put a throwaway token in `.dev.vars` (git-ignored):

    MCP_AUTH_TOKEN=<throwaway token>

then `npm run dev` and connect to `http://localhost:8787/mcp` with that token, as a header
or as `http://localhost:8787/mcp/<token>`.

### Browser-based MCP clients (optional)

Requests from claude.ai's servers and Claude Code carry no `Origin` header and are always
accepted (with the token). A client running in a web page sends its page's `Origin`, and the
MCP handler refuses any Origin other than `localhost`-class names and the Worker's own
`workers.dev` hostname with 403 "Invalid Origin". To allow such a client, set
`ALLOWED_ORIGIN_HOSTNAMES` to its hostnames, comma-separated (for example
`"ALLOWED_ORIGIN_HOSTNAMES": "app.example.com"` in the `vars` block of `wrangler.jsonc`, or
`npx wrangler dev --var ALLOWED_ORIGIN_HOSTNAMES:app.example.com`). Unset or empty keeps the
default exactly. Plain hostnames only: `*`, schemes, ports and paths are ignored and logged.

Authentication still comes first. A browser sends a CORS preflight (`OPTIONS`) without the
`Authorization` header, and a preflight without a token gets the same empty 404 as every
other refusal, so a browser client must use the path form `/mcp/<token>`. With the token in
the path, a preflight from an allowed Origin is answered with the CORS headers, and one from
any other Origin with the 403 "Invalid Origin". Someone without the token learns nothing
either way: they get the empty 404 whatever the Origin. The token in a browser client's URL
is as exposed as anywhere else it is written down (and is recorded in Cloudflare's request
logs), so allow only clients you trust with it.

### Rotating the token

1. Generate a new token (`openssl rand -hex 32`).
2. `npx wrangler secret put MCP_AUTH_TOKEN --name <worker-name>` again. It takes effect immediately; the old token stops working.
3. In claude.ai, remove the connector and add it again with the new token: a connector's
   authentication cannot be edited.
4. In Claude Code, remove the server (`claude mcp remove <name>`) and add it again.

## Deployment mode

`SWU_PLAN` in the `vars` block of `wrangler.jsonc` chooses the mode:

- `paid` (the repository's setting) is for the Workers paid plan. Every tool is registered,
  including `get_matchup_table`, which reads a multi-megabyte SWU Meta Stats response, and
  `get_deck_profile`, which looks up every card of up to 50 tournament lists (measured
  12-25 ms of CPU cold); both need more CPU time than the free plan's 10 ms per request.
- `free`, unset, empty or any other value is resource-saver mode for the free plan:
  `get_matchup_table` and `get_deck_profile` are not registered and no description or output
  mentions them (the deck-building guide, shared by both modes, names `get_deck_profile`
  "where the server offers it").

The repository also sets a CPU limit, `"limits": { "cpu_ms": 2000 }` in `wrangler.jsonc`,
as Cloudflare's pricing page recommends against runaway bills: a request that runs past
2 seconds of CPU time is stopped (the client gets Cloudflare's error 1102) instead of being
billed up to the paid plan's 30-second default. The heaviest call, `get_matchup_table` over
a four-month window, measured about 67 ms cold in Node, so 2 seconds leaves wide room.
Cloudflare does not enforce the limit under `wrangler dev`.

**To switch to free mode, set `SWU_PLAN` to `free` and delete the `limits` block.**
Cloudflare's documentation says limits are only supported on the paid (Standard) usage
model, and does not say what a free-plan deploy that includes one does. Other projects
report that the deploy is rejected ("CPU limits are not supported for the Free plan",
code 100328); that has not been verified for this repository. The free plan's own 10 ms
CPU limit applies either way.

To change mode, edit `wrangler.jsonc` and deploy. A value edited only in the Cloudflare
dashboard is overwritten by the next `wrangler deploy`. Locally,
`npx wrangler dev --var SWU_PLAN:free` overrides the file.

On the free plan the heavier calls run close to the CPU limit: a `check_deck` on a deck
that draws from several sets, and large meta responses. Those timings were measured in
Node, not inside Workers, so treat free mode as best effort.

## In a dev container

Open the folder in VS Code and choose "Reopen in Container" (needs Docker and the
Dev Containers extension). `npm install` runs automatically. Then, in the container terminal:

    npx wrangler login     # port 8976 is forwarded for the browser callback
    npx wrangler secret put MCP_AUTH_TOKEN --name <worker-name>
    npx wrangler deploy --name <worker-name>
    claude                 # Claude Code CLI, log in on first run

Logins are kept in named volumes, so they survive rebuilds.

To skip `wrangler login`, create a Cloudflare API token ("Edit Cloudflare Workers"
template) and set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as environment
variables on the host (on Windows: user environment variables). Restart VS Code and
rebuild the container; `devcontainer.json` passes them through, so they never touch
a file in the repo.

The GitHub CLI (`gh`) is installed too, so you and Claude Code can read issues and
check Actions runs (`gh issue list`, `gh run list`). Run `gh auth login` once, or set
`GH_TOKEN` on the host the same way as the Cloudflare variables.

## CI/CD (GitHub Actions)

`.github/workflows/ci.yml` runs on every pull request and every push to `main`:
secret detection (gitleaks, over the full history), lint + type-check, unit tests, and
build (`wrangler deploy --dry-run`). On pushes to `main`, if all four pass, it deploys
through the `production` environment, one deploy at a time.

The deploy step runs `cloudflare/wrangler-action` with `quiet: true`, so the Worker's
address, which `wrangler deploy` prints, does not appear in this public repository's logs.
The cost is that a failed deploy shows no detail there: run
`npx wrangler deploy --name <worker-name>` locally to see the reason. No GitHub token is
passed to the action, so no deployment record or job summary carries the address either.

The Worker's name comes from the `CLOUDFLARE_WORKER_NAME` secret: the job runs
`wrangler deploy --name <secret>`, and GitHub masks the value in the job's logs. A step
before the deploy checks that the secret is a plain Worker name (up to 63 lowercase
letters, digits and dashes, not starting or ending with a dash) and fails the job,
without deploying, if it is not. If the secret is not set, the job deploys under the
placeholder name from `wrangler.jsonc` and puts a warning on the run ("CLOUDFLARE_WORKER_NAME
is not set"). That is deliberate, so a fork deploys without extra setup, but for an
existing deployment it means a new, separate Worker (with no `MCP_AUTH_TOKEN`, so it
refuses every request) and your own Worker left unchanged: if you see the warning, add the
secret and delete the placeholder Worker in the dashboard.

One-time setup, in the GitHub repo settings:

1. Create a Cloudflare API token with the "Edit Cloudflare Workers" template.
2. Add repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
3. Add a repository secret `CLOUDFLARE_WORKER_NAME` holding only the Worker's name (see
   [Deploy](#deploy)); without it CI deploys under the placeholder name, as described above.
4. Optional: add a repository secret `CLOUDFLARE_WORKERS_SUBDOMAIN` holding only your
   workers.dev subdomain label (the part before `.workers.dev`, without the Worker name).
   The deploy job references it, so GitHub masks it should it ever appear in the log.
5. Optional: add a required reviewer to the `production` environment, to get a
   manual approval gate before each deploy. The first deploy run creates the
   environment if it doesn't exist; repository secrets work in it as-is.

CI does not set `MCP_AUTH_TOKEN`; set it once with
`wrangler secret put MCP_AUTH_TOKEN --name <worker-name>` (see [Deploy](#deploy)). Worker
secrets persist across deploys.

Secret detection needs no setup for a repo owned by a personal account. If the repo
is owned by an organization, gitleaks-action also needs a `GITLEAKS_LICENSE` secret
(free key from gitleaks.io) and the workflow must pass it to the action.

## Development

    npm test           # all tests (node:test)
    npm run lint       # Biome
    npm run typecheck  # tsc --noEmit
    npm run build      # bundle into dist/ without deploying (dist/ is git-ignored)
    npm run dev        # local server at http://localhost:8787/mcp (needs .dev.vars, see above)
    npm run build:skill  # regenerate src/skill.generated.ts after editing the skill's markdown

Tests run every `test/*.test.ts` under plain Node. Upstreams are faked (`test/helpers.ts`
gives a fake fetch and cache, and calls tools over an in-memory MCP transport exactly as a
client would), so tests need no network. Fixtures, trimmed from real swu-db and SWU Meta
Stats and SWU Stats responses, live in `test/fixtures/swudb/`, `test/fixtures/swumetastats/` and
`test/fixtures/swustats/`.

Golden files in `test/golden/` pin each tool's output and the `tools/list` result
(`tools-list.json` for free mode, `tools-list-paid.json` for paid mode). When a change alters
output on purpose, rewrite the goldens of the affected test file only, then review the diff:

    UPDATE_GOLDEN=1 node --experimental-strip-types --test test/tools.test.ts
    git diff test/golden/

Do not run `UPDATE_GOLDEN=1 npm test`: update mode rewrites every golden without comparing.

## Data sources and attribution

- Card data: [swu-db.com](https://www.swu-db.com), cached for 6 hours where the Workers
  Cache API is active.
- Meta data: [SWU Meta Stats](https://swumetastats.com), sourced from Melee.gg tournament
  results. Every meta tool's description and output credits it. Cached for one to 24 hours
  depending on the endpoint.
- Karabast game statistics: [SWU Stats](https://swustats.net), through the APIs its
  [API page](https://swustats.net/TCGEngine/Stats/APIs.php) documents for free use with
  visible credit; each Karabast tool's description and first output line credit it. Cached
  for 3 hours.

## Known limits

- Decks cannot be loaded from a SWUDB deck URL: swudb.com has no documented deck API, and
  its internal endpoint is disallowed by its robots.txt. Pass the deck as a pasted SWUDB
  JSON export (`deck_json`) or as card lists, by id or by name.
- `check_deck` does not check leader or base text that changes deck-building rules.
- The Beast token has no arena in swu-db's data, so none is shown.
- SWU Meta Stats' card usage counts a few more decks per window than its archetype figures
  (560 against 558 in one window); `get_card_usage` says that its total is the card-usage
  count. Its record of a mirror matchup counts each match from one player's side, so the
  meta tools show only a mirror's match count.
- `get_mechanics` derives set mechanics from card data: it covers keywords and tokens
  only, not named abilities, traits or set themes.
- SWU Stats records only Premier Karabast games that reached round 2 and were not draws,
  and only when a player loaded their deck from an SWU Stats link; only that player's side
  is counted, so recorded decks win about 55% on average. Card statistics are field-wide
  (no per-leader split). The Karabast tools cover the latest 1 to 13 weeks.
- SWU Meta Stats covers Premier and Eternal only. A new meta window can be days old; the
  meta tools say when a sample is thin.
