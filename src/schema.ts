// Tool input schemas that reject arguments a tool does not define. zod's z.object strips unknown
// keys silently, so get_meta {leader: ...} answered for the whole field as if it had filtered.
// A strict object fails validation instead; the MCP SDK turns that into a tool error
// ("Input validation error: Invalid arguments for tool <name>: <message>"), and the message below
// names the unknown argument, the valid ones and, where clear, the one probably meant. Protocol
// fields such as _meta travel beside `arguments` in tools/call, not inside it, so they are not
// affected. The published input schemas gain "additionalProperties": false.
import { z } from "zod";
import { type DeckInput, nameKey, parseDeckJson, similarity } from "./deck.ts";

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
 * A published input schema without what carries no information for a caller: "$schema" (MCP's
 * default dialect anyway) and integer bounds that only restate JavaScript's safe-integer range
 * (zod adds them to every .int()). Validation is zod's and keeps them.
 */
export function leanJsonSchema(json: Record<string, unknown>): Record<string, unknown> {
  const walk = (v: unknown, inProperties = false): unknown => {
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (!v || typeof v !== "object") return v;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      // Under "properties" the keys are argument names, never keywords.
      if (!inProperties) {
        if (k === "$schema") continue;
        if ((k === "maximum" && x === Number.MAX_SAFE_INTEGER) || (k === "minimum" && x === -Number.MAX_SAFE_INTEGER)) continue;
      }
      out[k] = walk(x, !inProperties && k === "properties");
    }
    return out;
  };
  return walk(json) as Record<string, unknown>;
}

type Issue = { path?: ReadonlyArray<PropertyKey | { key: PropertyKey }>; code?: string };

/**
 * One issue per argument once its type is wrong: zod also measures a string against an array's
 * length limit, so cards: "Han Solo" said "expected array, received string" and then "expected
 * string to have <=4 characters", which reads as a limit on the name.
 */
export function oneIssuePerArgument<I extends Issue>(issues: readonly I[]): I[] {
  const key = (i: Issue) => JSON.stringify((i.path ?? []).map((p) => (typeof p === "object" ? p.key : p)));
  const wrongType = new Set(issues.filter((i) => i.code === "invalid_type").map(key));
  return issues.filter((i) => i.code === "invalid_type" || !wrongType.has(key(i)));
}

/**
 * z.object for a tool's (or a nested entry's) arguments that rejects unknown keys with
 * unknownArgsMessage. Same shape, parsing and defaults as z.object otherwise; its published JSON
 * Schema is lean (leanJsonSchema) and a wrongly typed argument gets one message.
 */
export function toolInput<T extends z.ZodRawShape>(shape: T, hints: Record<string, string> = {}) {
  const valid = Object.keys(shape);
  const schema = z.strictObject(shape, {
    error: (iss) => (iss.code === "unrecognized_keys" ? unknownArgsMessage(iss.keys, valid, hints) : undefined),
  });
  // The MCP SDK validates with ~standard.validate and lists the schema from ~standard.jsonSchema.
  const std = schema["~standard"];
  type Result = Awaited<ReturnType<typeof std.validate>>;
  const tidy = (r: Result): Result => (r.issues ? { ...r, issues: oneIssuePerArgument(r.issues) } : r);
  schema["~standard"] = {
    ...std,
    validate: (value) => {
      const r = std.validate(value);
      return r instanceof Promise ? r.then(tidy) : tidy(r);
    },
    jsonSchema: {
      input: (o) => leanJsonSchema(std.jsonSchema.input(o)),
      output: (o) => leanJsonSchema(std.jsonSchema.output(o)),
    },
  };
  return schema;
}

// ---- Deck inputs (check_deck and compare_deck) ---------------------------------------------

/** One card entry of a deck or sideboard: an id or a name, and a count. */
const deckEntry = toolInput({
  id: z.string().optional().describe("Card id, e.g. 'SOR_095', or a name"),
  name: z
    .string()
    .optional()
    .describe("Card name instead of id, e.g. 'Battlefield Marine' or 'Leia Organa, These are My Friends'"),
  count: z.number().int().min(1),
});

/** A card entry described once by deck's entries: the same fields, without the examples. */
const shortEntry = toolInput({ id: z.string().optional(), name: z.string().optional(), count: z.number().int().min(1) });

/**
 * A deck as check_deck takes it: deck_json, or leader, base, deck and sideboard. check_deck,
 * listed first, describes it in full; the other deck tools take deckFieldsShort.
 */
export const deckFields = {
  deck_json: z.string().optional().describe("SWUDB deck JSON export, as text; entries may use names too"),
  name: z.string().optional().describe("Deck name for the report and the export"),
  leader: z.string().optional().describe("Leader card id, e.g. 'HMW_010', or name"),
  base: z.string().optional().describe("Base card id, e.g. 'HMW_024', or name"),
  deck: z.array(deckEntry).optional(),
  sideboard: z.array(shortEntry).optional().describe("Entries as in deck"),
};

/** deckFields with short descriptions, for the deck tools after check_deck. Same validation. */
export const deckFieldsShort = {
  deck_json: z.string().optional().describe("SWUDB deck JSON export, as text"),
  name: z.string().optional().describe("Deck name"),
  leader: z.string().optional().describe("Leader card id or name"),
  base: z.string().optional().describe("Base card id or name"),
  deck: z.array(shortEntry).optional().describe("Main deck: {id or name, count} per card, as check_deck takes it"),
  sideboard: z.array(shortEntry).optional().describe("Sideboard, entries as in deck"),
};

type DeckEntryArg = { id?: string; name?: string; count: number };

/** deckFields' arguments as a DeckInput. Throws with a readable message when the deck is missing. */
export function deckInput(args: {
  deck_json?: string;
  name?: string;
  leader?: string;
  base?: string;
  deck?: DeckEntryArg[];
  sideboard?: DeckEntryArg[];
}): DeckInput {
  if (args.deck_json) {
    const input = parseDeckJson(args.deck_json);
    if (args.name) input.name = args.name;
    return input;
  }
  if (!args.leader || !args.base || !args.deck?.length) throw new Error("Provide deck_json, or leader, base and deck.");
  const list = (es: DeckEntryArg[] = []) =>
    es.map((e) => {
      const id = e.id?.trim() || e.name?.trim();
      if (!id) throw new Error(`Each card entry needs an id or a name: ${JSON.stringify(e)}.`);
      return { id, count: e.count };
    });
  return { name: args.name, leader: args.leader, base: args.base, deck: list(args.deck), sideboard: list(args.sideboard) };
}
