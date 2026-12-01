# swu-mcp

Remote MCP server for Star Wars: Unlimited deck building, on Cloudflare Workers.
It lets an AI model search cards, validate decks and read the competitive tournament
meta. Card data comes from the public [swu-db.com](https://www.swu-db.com) API; meta data
from [SWU Meta Stats](https://swumetastats.com), which is sourced from Melee.gg tournament
results. Read-only: it only reads public data from those two sites.

Every request needs a token (see [Authentication](#authentication)). The server is meant
for one owner, and its address is deliberately not published anywhere in this repository:
examples use placeholders such as `https://<worker-name>.<your-subdomain>.workers.dev`.

## Supported tools

| Tool | What it is for | Data source | Availability |
| --- | --- | --- | --- |
| `search_cards` | Find cards by name, rules text, type, aspects, stats, traits, keywords, set or format legality (full swu-db query syntax) | swu-db.com | All modes |
| `get_card` | One card in full: both sides, other printings, prices, art, and the tokens it creates | swu-db.com | All modes |
| `list_sets` | Every set code with release date; main sets marked Premier legal or not | swu-db.com | All modes |
| `get_mechanics` | A main set's new and returning keywords and its tokens, or what one keyword means | swu-db.com (derived from card data) | All modes |
| `check_deck` | Validate a deck (Premier or Eternal, rotation and suspensions included) and analyse it: curve, aspect penalties, breakdowns, price, SWUDB import JSON | swu-db.com | All modes |
| `get_meta` | The top archetypes (leader + base) of a meta window: share, win rate, top 8s, tier | SWU Meta Stats | All modes |
| `get_archetype` | What one archetype's tournament decks play (core, popular and flex cards), its matchups and best finishes | SWU Meta Stats | All modes |
| `search_decklists` | Real tournament lists by leader, base, placement, player or event; optionally as ready `check_deck` arguments | SWU Meta Stats | All modes |
| `get_matchups` | One archetype against each opponent archetype, with sample sizes | SWU Meta Stats | All modes |
| `get_matchup_table` | The most played archetypes against each other, in one table | SWU Meta Stats | Paid mode only |
| `get_card_usage` | How many tournament decks run a card, and in how many copies | SWU Meta Stats | All modes |

The usual chain is `get_meta` → `get_archetype` → `search_decklists` (with `full: true`)
→ `check_deck`. The server also sends a short overview of which tool to use when as its
MCP `instructions`; each tool's own description stands on its own for clients that do not
show those.

## Deploy

Needs Node 22+ and a Cloudflare account. The repository is set to paid mode, which needs
the Workers paid plan; see [Deployment mode](#deployment-mode) to run it on the free plan.

    npm install
    npx wrangler login
    openssl rand -hex 32               # the token; keep it somewhere safe
    npx wrangler secret put MCP_AUTH_TOKEN
    npx wrangler deploy

Set the secret before the first deploy of this version: without it the server refuses
every request until it is set. `wrangler deploy` prints the Worker's address,
`https://<worker-name>.<your-subdomain>.workers.dev`; the MCP endpoint is that plus `/mcp`.
Keep the address to yourself.

## Authentication

Every request must present the token held in the Worker secret `MCP_AUTH_TOKEN`, either

- as a header: `Authorization: Bearer <token>`, or
- in the path: `/mcp/<token>`.

The token must be at least 32 characters from `A-Z`, `a-z`, `0-9`, `_` and `-`;
`openssl rand -hex 32` produces one. Anything else (no token, a wrong token, any other
path, CORS preflights without a token) gets an empty 404, so the address does not reveal
that a server is behind it. The same empty 404 is returned for everything when the secret
is unset, too short or malformed; the Worker's logs then say why.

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

### Rotating the token

1. Generate a new token (`openssl rand -hex 32`).
2. `npx wrangler secret put MCP_AUTH_TOKEN` again. It takes effect immediately; the old token stops working.
3. In claude.ai, remove the connector and add it again with the new token: a connector's
   authentication cannot be edited.
4. In Claude Code, remove the server (`claude mcp remove <name>`) and add it again.

## Deployment mode

`SWU_PLAN` in the `vars` block of `wrangler.jsonc` chooses the mode:

- `paid` (the repository's setting) is for the Workers paid plan. Every tool is registered,
  including `get_matchup_table`, which reads a multi-megabyte SWU Meta Stats response and
  needs more CPU time than the free plan's 10 ms per request.
- `free`, unset, empty or any other value is resource-saver mode for the free plan:
  `get_matchup_table` is not registered and no description or output mentions it.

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
    npx wrangler secret put MCP_AUTH_TOKEN
    npx wrangler deploy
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
The cost is that a failed deploy shows no detail there: run `npx wrangler deploy` locally
to see the reason. No GitHub token is passed to the action, so no deployment record or job
summary carries the address either.

One-time setup, in the GitHub repo settings:

1. Create a Cloudflare API token with the "Edit Cloudflare Workers" template.
2. Add repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
3. Optional: add a repository secret `CLOUDFLARE_WORKERS_SUBDOMAIN` holding only your
   workers.dev subdomain label (the part before `.workers.dev`, without the Worker name).
   The deploy job references it, so GitHub masks it should it ever appear in the log.
4. Optional: add a required reviewer to the `production` environment, to get a
   manual approval gate before each deploy. The first deploy run creates the
   environment if it doesn't exist; repository secrets work in it as-is.

CI does not set `MCP_AUTH_TOKEN`; set it once with `wrangler secret put` (see
[Deploy](#deploy)). Worker secrets persist across deploys.

Secret detection needs no setup for a repo owned by a personal account. If the repo
is owned by an organization, gitleaks-action also needs a `GITLEAKS_LICENSE` secret
(free key from gitleaks.io) and the workflow must pass it to the action.

## Development

    npm test           # all tests (node:test)
    npm run lint       # Biome
    npm run typecheck  # tsc --noEmit
    npm run build      # bundle into dist/ without deploying (dist/ is git-ignored)
    npm run dev        # local server at http://localhost:8787/mcp (needs .dev.vars, see above)

Tests run every `test/*.test.ts` under plain Node. Upstreams are faked (`test/helpers.ts`
gives a fake fetch and cache, and calls tools over an in-memory MCP transport exactly as a
client would), so tests need no network. Fixtures, trimmed from real swu-db and SWU Meta
Stats responses, live in `test/fixtures/swudb/` and `test/fixtures/swumetastats/`.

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

## Known limits

- Decks cannot be loaded from a SWUDB deck URL: swudb.com has no documented deck API, and
  its internal endpoint is disallowed by its robots.txt. Pass the deck as a pasted SWUDB
  JSON export (`deck_json`) or as card lists, by id or by name.
- `get_card` by name matches the card name only, not the subtitle: "Han Solo" works,
  "Han Solo, Worth the Risk" finds nothing. Use the id, or `check_deck`/meta tools, which
  accept full names.
- `check_deck` does not check leader or base text that changes deck-building rules.
- The Beast token has no arena in swu-db's data, so none is shown.
- `get_mechanics` derives set mechanics from card data: it covers keywords and tokens
  only, not named abilities, traits or set themes.
- SWU Meta Stats covers Premier and Eternal only. A new meta window can be days old; the
  meta tools say when a sample is thin.
