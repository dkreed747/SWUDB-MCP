// Client for SWU Meta Stats (swumetastats.com): competitive meta data from Melee.gg tournaments.
// Public, unauthenticated, read-only. All network access goes through the Upstream passed in.
// Card name <-> connector id resolution lives in metacards.ts.
import { ApiError, getJson, TIMEOUT_MS, TimeoutError, type Upstream } from "./upstream.ts";

export { ApiError, TimeoutError, type Upstream } from "./upstream.ts";

export const META_API = "https://swumetastats.com";

const HOUR = 60 * 60;
/**
 * Cache lifetimes in seconds, for the edge cache and the in-isolate memo. Upstream sends s-maxage
 * of 86400 for meta-boundaries and cards, 3600 for statistics, 600 for decklists/tournaments; its
 * data changes at most daily, so we keep things at least as long as upstream does.
 */
export const META_TTL = {
  /** /api/meta-boundaries. A new window appears when a set releases or a ban list lands. */
  boundaries: 12 * HOUR,
  /** /api/cards (card lists and searches) without usage. */
  cards: 24 * HOUR,
  /** /api/archetypes, archetype detail, matchups, tierlist, trends, and /api/cards with usage. */
  stats: 3 * HOUR,
  /** /api/decklists, /api/tournaments, /api/players. */
  lists: HOUR,
};

/**
 * Default TTL for a Meta Stats path. Card usage (/api/cards with includeUsage) is a statistic of
 * the window like the archetype figures, so it is kept as long as they are: kept for a day, it
 * could lag get_meta's numbers for the open window by a day of tournaments.
 */
export function metaTtl(path: string, params: MetaParams = {}): number {
  if (path.startsWith("/api/meta-boundaries")) return META_TTL.boundaries;
  if (path.startsWith("/api/cards")) return params.includeUsage ? META_TTL.stats : META_TTL.cards;
  if (/^\/api\/(decklists|tournaments|players)/.test(path)) return META_TTL.lists;
  return META_TTL.stats;
}

export type MetaParams = Record<string, string | number | boolean | null | undefined>;

/** Full URL for a path and query parameters. Empty, null and undefined parameters are left out. */
export function metaUrl(path: string, params: MetaParams = {}): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    q.set(k, String(v));
  }
  const qs = q.toString();
  return `${META_API}${path}${qs ? `?${qs}` : ""}`;
}

/** Path for archetype detail: /api/archetypes/{leader}/{base}, both URL-encoded display names. */
export function archetypePath(leader: string, base: string): string {
  return `/api/archetypes/${encodeURIComponent(leader)}/${encodeURIComponent(base)}`;
}

/**
 * GET a Meta Stats endpoint with caching. Errors come back as ApiError (with `status`) or
 * TimeoutError, with messages written for the model: what happened and what to do next.
 */
export async function metaGet(
  path: string,
  params: MetaParams,
  up: Upstream,
  opts: { ttl?: number; timeoutMs?: number } = {},
): Promise<any> {
  const url = metaUrl(path, params);
  try {
    return await getJson(url, up, {
      name: "SWU Meta Stats",
      host: "swumetastats.com",
      ttl: opts.ttl ?? metaTtl(path, params),
      timeoutMs: opts.timeoutMs,
    });
  } catch (e) {
    throw metaError(e, url.slice(META_API.length), up.timeoutMs ?? opts.timeoutMs);
  }
}

function metaError(e: unknown, what: string, timeoutMs: number | undefined): Error {
  const path = what.split("?")[0];
  if (e instanceof TimeoutError) {
    const secs = (timeoutMs ?? TIMEOUT_MS) / 1000;
    return new TimeoutError(
      `SWU Meta Stats did not respond within ${secs} seconds (${path}). It may be busy; try again shortly, or narrow the request (one meta window rather than a long date range, fewer results).`,
    );
  }
  if (!(e instanceof ApiError)) {
    return new Error(`Could not reach SWU Meta Stats (${e instanceof Error ? e.message : String(e)}). Try again shortly.`);
  }
  const s = e.status;
  const detail = e.message.replace(/^SWU Meta Stats \d+: /, "").trim();
  let msg: string;
  if (s === 429) {
    const secs = Number(e.retryAfter);
    const wait = e.retryAfter && Number.isFinite(secs) && secs > 0 ? `${Math.ceil(secs)} seconds` : "at least a minute";
    msg = `SWU Meta Stats is rate limiting requests (HTTP 429). Wait ${wait} before making another meta request; do not retry immediately, as an immediate retry will be refused again.`;
  } else if (e.message.startsWith("SWU Meta Stats returned non-JSON")) {
    msg = `SWU Meta Stats sent an unreadable (non-JSON) response for ${path}; the site may be under maintenance. Try again in a few minutes.`;
  } else if (s >= 500) {
    msg = `SWU Meta Stats had a server error (HTTP ${s}) for ${path}. The problem is on their side: try again in a few minutes, or narrow the request (one meta window rather than a long date range).`;
  } else if (s === 400) {
    msg = `SWU Meta Stats rejected the request as invalid (HTTP 400) for ${what}: ${detail || "no detail given"}. Check the parameters (dates are YYYY-MM-DD; leader, base and card names must be SWU Meta Stats names); do not retry it unchanged.`;
  } else if (s === 404) {
    msg = `SWU Meta Stats has nothing at ${path} (HTTP 404). If a leader or base name is part of the request, check it; it may have no recorded games.`;
  } else {
    msg = `SWU Meta Stats answered HTTP ${s} for ${path}: ${detail}`;
  }
  const out = new ApiError(s, msg);
  out.retryAfter = e.retryAfter;
  return out;
}

/** A caller's mistake, such as an unknown format or window. The message says how to fix it. */
export class MetaInputError extends Error {}

// ---- In-isolate memo -------------------------------------------------------------------------

const memo = new Map<string, { expires: number; value: Promise<unknown> }>();

/**
 * Memoise `load()` under `key` for `ttl` seconds within this isolate. The Cache API may be a
 * no-op (e.g. on *.workers.dev), so this is what keeps rarely changing data from being refetched.
 * Concurrent callers share one in-flight request; failures are not kept.
 */
export function memoise<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const hit = memo.get(key);
  if (hit && hit.expires > now) return hit.value as Promise<T>;
  const value = load();
  memo.set(key, { expires: now + ttl * 1000, value });
  value.catch(() => {
    if (memo.get(key)?.value === value) memo.delete(key);
  });
  return value;
}

/** Look up a memoised value without loading anything. */
export function memoGet<T>(key: string): Promise<T> | undefined {
  const hit = memo.get(key);
  return hit && hit.expires > Date.now() ? (hit.value as Promise<T>) : undefined;
}

/** Store an already known value. */
export function memoPut<T>(key: string, ttl: number, value: T): void {
  memo.set(key, { expires: Date.now() + ttl * 1000, value: Promise.resolve(value) });
}

/** Forget everything memoised (for tests). */
export function clearMetaMemo(): void {
  memo.clear();
}

// ---- Format ----------------------------------------------------------------------------------

export type MetaFormat = "Premier" | "Eternal";

/**
 * "premier", "ETERNAL", " Premier " -> canonical spelling; nothing -> Premier.
 * Upstream's format parameter is case-sensitive and silently serves Premier for "eternal".
 */
export function parseFormat(input?: string | null): MetaFormat {
  const f = (input ?? "").trim().toLowerCase();
  if (f === "" || f === "premier") return "Premier";
  if (f === "eternal") return "Eternal";
  throw new MetaInputError(
    `Unknown format "${input}". SWU Meta Stats covers only Premier and Eternal; use format "Premier" (the default) or "Eternal".`,
  );
}

// ---- Meta windows ----------------------------------------------------------------------------

/** One window from /api/meta-boundaries: a set release or a balance update. `end` is null for the open one. */
export interface MetaBoundary {
  start: string;
  end: string | null;
  setId: string;
  label: string;
}

/** All windows for a format, oldest first. Memoised; one small request (about 1.3 KB) cold. */
export function getBoundaries(format: MetaFormat, up: Upstream): Promise<MetaBoundary[]> {
  return memoise(`boundaries:${format}`, META_TTL.boundaries, async () => {
    const json = await metaGet("/api/meta-boundaries", { format }, up);
    if (!Array.isArray(json) || json.some((b) => typeof b?.start !== "string" || typeof b?.label !== "string"))
      throw new ApiError(502, "SWU Meta Stats returned its list of meta windows in an unexpected shape. Try again later.");
    return (json as MetaBoundary[])
      .map((b) => ({ start: b.start, end: b.end ?? null, setId: String(b.setId ?? ""), label: b.label }))
      .sort((a, b) => a.start.localeCompare(b.start));
  });
}

/** How a caller picks a window. All optional: nothing means the current window. */
export interface WindowOptions {
  /**
   * "current" (default), "previous" (or "previous 2" for two back), a set code ("HMW": that set's
   * latest window), a window label or a unique part of one ("Homeworlds", "post suspension"), or a
   * date inside the wanted window ("2026-10-20"). Any letter case.
   */
  window?: string | null;
  /** Explicit range instead of a window, YYYY-MM-DD. endDate is optional (open-ended to now). */
  startDate?: string | null;
  endDate?: string | null;
}

export interface MetaWindow {
  format: MetaFormat;
  /** First day, YYYY-MM-DD. Always set. */
  startDate: string;
  /** Last day, or null for the open current window (send no endDate: it runs to now). */
  endDate: string | null;
  /** Window label, e.g. "Icons 2027", or "custom dates". */
  label: string;
  /** Set code of the window, e.g. "IC27"; null for custom dates. */
  setId: string | null;
  /** True for the open, current window. */
  current: boolean;
  /** Length in days, up to today for an open range. */
  days: number;
  /**
   * Spread into metaGet params: always startDate, plus, when the range is closed, endDate as
   * upstream wants it: the day AFTER the last day (see upstreamEnd).
   */
  params: { startDate: string; endDate?: string };
  /** One line for tool output saying which window the numbers cover. */
  description: string;
  /** The window before this one, to suggest when this one is thin; null if none. */
  previous: MetaBoundary | null;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function checkDate(field: string, value: string): string {
  const v = value.trim();
  const d = new Date(`${v}T00:00:00Z`);
  if (!DATE.test(v) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v)
    throw new MetaInputError(`${field} "${value}" is not a valid date; use YYYY-MM-DD, e.g. 2026-11-27.`);
  return v;
}

/**
 * SWU Meta Stats' statistics endpoints treat endDate as exclusive: tournaments are timestamped,
 * and only those starting before 00:00 UTC on endDate count. Checked live on /api/archetypes,
 * /api/decklists and /api/matchups (archetype detail and /api/cards also came back empty for a
 * one-day range): 2026-11-22 to 2026-11-22 gave 0 decks, 2026-11-22 to 2026-11-23 the 67 decks
 * of the 22nd's three tournaments, and Homeworlds (2026-10-09 to 2026-11-08) 1444
 * decklists with endDate 2026-11-08 but 1576 with 2026-11-09, which is what its own tier list
 * counts for the window. So a range's last day, and every window's last day as meta-boundaries
 * gives it, is sent as the day after. (/api/tournaments, not used here, treats endDate as inclusive.)
 */
export function upstreamEnd(lastDay: string): string {
  return new Date(Date.parse(`${lastDay}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000) + 1;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Compact list of windows (newest first) for error messages or a "list windows" output. */
export function describeWindows(bounds: MetaBoundary[]): string {
  return [...bounds]
    .reverse()
    .map((b) => `${b.label} (${b.setId}): ${b.start} to ${b.end ?? "now"}`)
    .join("; ");
}

function pick(bounds: MetaBoundary[], spec: string, format: MetaFormat): { b: MetaBoundary; note?: string } {
  const s = spec.trim().toLowerCase();
  const last = bounds.length - 1;
  const help = () =>
    `Use "current", "previous", a set code, a window label, a date inside the window, or start_date/end_date. ${format} windows: ${describeWindows(bounds)}.`;
  if (s === "" || s === "current" || s === "latest" || s === "now") return { b: bounds[last] };
  const prev = /^(?:previous|prev)(?:\s*(\d+))?$/.exec(s);
  if (prev) {
    const n = prev[1] ? Number(prev[1]) : 1;
    if (n < 1 || last - n < 0)
      throw new MetaInputError(`There is no window ${n} before the current one in ${format}. ${help()}`);
    return { b: bounds[last - n] };
  }
  if (DATE.test(s)) {
    const d = checkDate("window", s);
    const b = bounds.find((x) => x.start <= d && (x.end === null || d <= x.end));
    if (!b) throw new MetaInputError(`No ${format} meta window contains ${d}. ${help()}`);
    return { b };
  }
  const bySet = bounds.filter((b) => b.setId.toLowerCase() === s);
  if (bySet.length) {
    const b = bySet[bySet.length - 1];
    const others = bySet.slice(0, -1);
    const note = others.length
      ? `${b.setId} also has ${others.length === 1 ? "an earlier window" : "earlier windows"}: ${others.map((o) => `"${o.label}" (${o.start} to ${o.end})`).join(", ")}; ask for it by label.`
      : undefined;
    return { b, note };
  }
  const key = norm(s);
  const exact = bounds.filter((b) => norm(b.label) === key);
  if (exact.length) return { b: exact[exact.length - 1] };
  const partial = key ? bounds.filter((b) => norm(b.label).includes(key)) : [];
  if (partial.length === 1) return { b: partial[0] };
  if (partial.length > 1)
    throw new MetaInputError(
      `Meta window "${spec}" matches several windows: ${partial.map((b) => `"${b.label}"`).join(", ")}. Use the full label.`,
    );
  throw new MetaInputError(`Unknown meta window "${spec}". ${help()}`);
}

/** " (inside meta window X)" for a range within one window, " (spans meta windows: X; Y)" for one across several. */
function rangeWindows(spans: MetaBoundary[], first: string, last: string): string {
  if (!spans.length) return "";
  const [one] = spans;
  if (spans.length === 1 && one.start <= first && (one.end === null || last <= one.end))
    return ` (inside meta window "${one.label}", ${one.start} to ${one.end ?? "now"})`;
  return ` (spans meta windows: ${spans.map((b) => b.label).join("; ")})`;
}

/**
 * Turn a caller's window choice into explicit dates plus a description for the output.
 * Fetches /api/meta-boundaries (memoised). `now` is for tests.
 */
export async function resolveWindow(
  format: MetaFormat,
  opts: WindowOptions,
  up: Upstream,
  now: Date = new Date(),
): Promise<MetaWindow> {
  const today = now.toISOString().slice(0, 10);
  const hasDates = !!(opts.startDate?.trim() || opts.endDate?.trim());
  if (hasDates && opts.window?.trim())
    throw new MetaInputError("Give either window or start_date/end_date, not both.");
  const bounds = await getBoundaries(format, up);
  if (!bounds.length) throw new ApiError(502, `SWU Meta Stats returned no ${format} meta windows. Try again later.`);

  if (hasDates) {
    if (!opts.startDate?.trim())
      throw new MetaInputError("end_date needs a start_date too (YYYY-MM-DD); or pick a window instead.");
    const startDate = checkDate("start_date", opts.startDate);
    const endDate = opts.endDate?.trim() ? checkDate("end_date", opts.endDate) : null;
    if (endDate && endDate < startDate)
      throw new MetaInputError(`start_date ${startDate} is after end_date ${endDate}.`);
    const end = endDate ?? today;
    const spans = bounds.filter((b) => b.start <= end && (b.end === null || b.end >= startDate));
    const first = spans.length ? bounds.indexOf(spans[0]) : -1;
    return {
      format,
      startDate,
      endDate,
      label: "custom dates",
      setId: null,
      current: false,
      days: daysBetween(startDate, end),
      params: endDate ? { startDate, endDate: upstreamEnd(endDate) } : { startDate },
      description: `${format}, custom dates ${startDate} to ${endDate ?? "now"}${rangeWindows(spans, startDate, end)}`,
      previous: first > 0 ? bounds[first - 1] : null,
    };
  }

  const { b, note } = pick(bounds, opts.window ?? "", format);
  const i = bounds.indexOf(b);
  const current = i === bounds.length - 1 && b.end === null;
  const days = daysBetween(b.start, b.end ?? today);
  const span = b.end ? `${b.start} to ${b.end}` : `${b.start} to now (${days} day${days === 1 ? "" : "s"} so far)`;
  return {
    format,
    startDate: b.start,
    endDate: b.end,
    label: b.label,
    setId: b.setId || null,
    current,
    days,
    params: b.end ? { startDate: b.start, endDate: upstreamEnd(b.end) } : { startDate: b.start },
    description: `${format} meta window "${b.label}" (${b.setId}), ${span}${current ? ", the current window" : ""}${note ? `. ${note}` : ""}`,
    previous: i > 0 ? bounds[i - 1] : null,
  };
}

/**
 * A note for tool output when a window holds few decks, saying how to ask for a bigger sample.
 * Returns null when `decks` is at least `minDecks`. Assumes the tool's window parameter is "window".
 */
export function thinWindowNote(w: MetaWindow, decks: number, minDecks = 1000): string | null {
  if (decks >= minDecks) return null;
  const age = w.current ? ` (it started ${w.startDate}, ${w.days} day${w.days === 1 ? "" : "s"} ago)` : "";
  let msg = `Note: only ${decks} deck${decks === 1 ? "" : "s"} in this ${w.label === "custom dates" ? "date range" : "window"}${age}, so these numbers are noisy.`;
  if (w.label === "custom dates") msg += " Widen the date range for a larger sample.";
  else if (w.previous) {
    const prev = w.current ? `window "previous"` : `window "${w.previous.label}"`;
    msg += ` For a larger sample, call again with ${prev} ("${w.previous.label}", ${w.previous.start} to ${w.previous.end}).`;
  }
  return msg;
}

// ---- Base groups -----------------------------------------------------------------------------

/** Aspects that base groups exist for. */
export const BASE_ASPECTS = ["Aggression", "Command", "Cunning", "Vigilance"] as const;

/** Meta Stats folds plain bases into groups by aspect and HP. Codes as seen on tierlist/matchups. */
const GROUPS: Record<number, { code: string; suffix: string }> = {
  30: { code: "Generic30HP", suffix: "" },
  27: { code: "Splash27HP", suffix: " - Splash" },
  28: { code: "Force28HP", suffix: " - Force" },
};

export interface BaseGroup {
  /** "Vigilance 27 HP - Splash": what /api/archetypes shows and archetype detail accepts. */
  label: string;
  /** "Splash27HP": what tierlist and matchups show next to an aspect. */
  code: string;
  aspect: string;
  hp: number;
}

function group(aspect: string, hp: number): BaseGroup | null {
  const g = GROUPS[hp];
  const a = BASE_ASPECTS.find((x) => x.toLowerCase() === aspect.toLowerCase());
  if (!g || !a) return null;
  return { label: `${a} ${hp} HP${g.suffix}`, code: g.code, aspect: a, hp };
}

/** All twelve group labels. */
export function baseGroupLabels(): string[] {
  return BASE_ASPECTS.flatMap((a) => [30, 27, 28].map((hp) => group(a, hp)?.label ?? ""));
}

/**
 * Parse a group label in any case and spacing ("vigilance 27 hp - splash", "Command 30HP").
 * The suffix may be left off since HP decides it. Returns null for anything else.
 */
export function parseBaseGroup(text: string): BaseGroup | null {
  const m = /^\s*([a-z]+)\s*(\d+)\s*hp\s*(?:-?\s*(splash|force))?\s*$/i.exec(text);
  if (!m) return null;
  const g = group(m[1], Number(m[2]));
  if (!g) return null;
  if (m[3] && !g.code.toLowerCase().startsWith(m[3].toLowerCase())) return null;
  return g;
}

/**
 * Label for a tierlist/matchups row: ("Splash27HP", "Vigilance") -> "Vigilance 27 HP - Splash".
 * Returns null when the code is not a group code (it is then the base's own name).
 */
export function baseGroupLabel(code: string, aspect: string | null | undefined): string | null {
  const m = /^(Generic|Splash|Force)(\d+)HP$/.exec(code);
  if (!m || !aspect) return null;
  const g = group(aspect, Number(m[2]));
  return g && g.code === code ? g.label : null;
}

/** Group for a base by its aspect and HP, or null if a base like that is not grouped. */
export function baseGroupFor(aspects: string[] | undefined, hp: number | string | undefined): BaseGroup | null {
  if (aspects?.length !== 1) return null;
  return group(aspects[0], Number(hp));
}

/** True for a group label such as "Command 30 HP" (not a single card). */
export function isBaseGroupLabel(name: string): boolean {
  return parseBaseGroup(name)?.label === name.trim();
}
