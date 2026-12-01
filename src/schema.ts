// Tool input schemas that reject arguments a tool does not define. zod's z.object strips unknown
// keys silently, so get_meta {leader: ...} answered for the whole field as if it had filtered.
// A strict object fails validation instead; the MCP SDK turns that into a tool error
// ("Input validation error: Invalid arguments for tool <name>: <message>"), and the message below
// names the unknown argument, the valid ones and, where clear, the one probably meant. Protocol
// fields such as _meta travel beside `arguments` in tools/call, not inside it, so they are not
// affected. The published input schemas gain "additionalProperties": false.
import { z } from "zod";
import { nameKey, similarity } from "./deck.ts";

/** The valid argument an unknown one probably means: a typo ("windw") or one with more words ("card_id", "set_code"). */
function meant(unknown: string, valid: string[]): string | undefined {
  const k = nameKey(unknown);
  const scored = valid
    .map((v) => {
      const vk = nameKey(v);
      // "card_id" holds "id", "set_code" holds "set"; the reverse ("leader" in "leader_aspect") is
      // a different argument, not a spelling of it.
      const holds = vk.length >= 2 && (k.endsWith(vk) || k.startsWith(vk));
      return { v, s: holds ? 1 : vk.includes(k) ? 0 : similarity(k, vk) };
    })
    .filter((x) => x.s >= 0.6)
    .sort((a, b) => b.s - a.s);
  return scored[0]?.v;
}

/** The message for unknown arguments. `hints` explains an argument name a caller may expect. */
export function unknownArgsMessage(keys: string[], valid: string[], hints: Record<string, string> = {}): string {
  const parts = keys.map((k) => {
    if (hints[k]) return `"${k}" (${hints[k]})`;
    const m = meant(k, valid);
    return m ? `"${k}" (did you mean "${m}"?)` : `"${k}"`;
  });
  const list = valid.length ? `Valid arguments: ${valid.join(", ")}.` : "This tool takes no arguments.";
  return `Unknown argument${keys.length > 1 ? "s" : ""} ${parts.join(", ")}; nothing was run. ${list}`;
}

/**
 * z.object for a tool's (or a nested entry's) arguments that rejects unknown keys with
 * unknownArgsMessage. Same shape, parsing and defaults as z.object otherwise.
 */
export function toolInput<T extends z.ZodRawShape>(shape: T, hints: Record<string, string> = {}) {
  const valid = Object.keys(shape);
  return z.strictObject(shape, {
    error: (iss) => (iss.code === "unrecognized_keys" ? unknownArgsMessage(iss.keys, valid, hints) : undefined),
  });
}
