// The deck-building skill (skills/swu-deckbuilding/SKILL.md), served to MCP clients that do not load
// repository skills: as the get_deckbuilding_guide tool (the one route every client gives the model),
// as a resource to read, and as the build_deck prompt that starts a session with it.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { toolInput } from "./schema.ts";
import { SKILL_MD } from "./skill.generated.ts";

export const SKILL_URI = "skill://swu-deckbuilding/SKILL.md";

/**
 * The line in SKILL.md from which the rest of the file is for the owner editing it (how to extend
 * the guide); the tool and the prompt end before it. The resource serves the file whole.
 */
export const OWNER_ONLY_MARKER = "<!-- owner-only:";

/**
 * SKILL.md as the guide a model reads: without its YAML frontmatter (which is for skill loaders)
 * and without the owner-only part from OWNER_ONLY_MARKER on. A file without the marker is kept
 * whole; a test requires the marker.
 */
export function skillBody(markdown: string = SKILL_MD): string {
  const m = markdown.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/);
  const body = m ? markdown.slice(m[0].length) : markdown;
  const cut = body.indexOf(`\n${OWNER_ONLY_MARKER}`);
  return (cut < 0 ? body : body.slice(0, cut)).trim();
}

/** The build_deck prompt's text: the skill, then the player's request. */
export function buildDeckPrompt(idea?: string, format?: string): string {
  const wish = idea?.trim()
    ? `The player wants to build around: ${idea.trim()}`
    : "The player has not said yet what to build around: start by asking what excites them (a leader, a trait, a combo, a favourite card).";
  const fmt = format ? `Format: ${format === "eternal" ? "Eternal" : "Premier"}.` : "Format: Premier, unless the player says otherwise.";
  return `Help me build a Star Wars: Unlimited deck, following the deck-building guidance below and using the SWU tools to check it.\n\n${wish}\n${fmt}\n\n<deck-building-guidance>\n${skillBody()}\n</deck-building-guidance>`;
}

export const GUIDE_TOOL = "get_deckbuilding_guide";

export function registerSkill(server: McpServer) {
  // No arguments yet. Reference files under skills/swu-deckbuilding/references/ would become an
  // optional `topic` enum here, with no topic still answering with the SKILL.md body.
  server.registerTool(
    GUIDE_TOOL,
    {
      description:
        "The owner's Star Wars: Unlimited deck-building guidance: the player's priorities, deck-building principles (stat efficiency, impact on the board from cost 4, curve, resource efficiency) and the workflow with these tools, including how to read check_deck and compare_deck. Read it once per conversation before building, tuning, judging or comparing decks or choosing between cards. Not needed for plain card or meta lookups.",
      inputSchema: toolInput({}),
    },
    async () => ({ content: [{ type: "text" as const, text: skillBody() }] }),
  );

  server.registerResource(
    "swu-deckbuilding",
    SKILL_URI,
    {
      title: "Star Wars: Unlimited deck-building guidance",
      description:
        "How to build, tune or judge a deck with a player: priorities, the owner's principles (stat efficiency, impact on the board from cost 4, curve, resource efficiency), and how to use check_deck, compare_deck and the meta tools. Read before building or judging a deck.",
      mimeType: "text/markdown",
    },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: "text/markdown", text: SKILL_MD }] }),
  );

  server.registerPrompt(
    "build_deck",
    {
      title: "Build a Star Wars: Unlimited deck",
      description: "Start building a deck with the deck-building guidance loaded: from the player's idea to a checked, priced list.",
      argsSchema: z.object({
        idea: z.string().optional().describe("What to build around: a leader, a trait, a combo or a favourite card"),
        format: z.enum(["premier", "eternal"]).optional().describe("premier (default) or eternal"),
      }),
    },
    ({ idea, format }) => ({
      messages: [{ role: "user" as const, content: { type: "text" as const, text: buildDeckPrompt(idea, format) } }],
    }),
  );
}
