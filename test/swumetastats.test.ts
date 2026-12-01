import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import {
  ApiError,
  archetypePath,
  baseGroupLabel,
  baseGroupLabels,
  clearMetaMemo,
  isBaseGroupLabel,
  META_API,
  META_TTL,
  MetaInputError,
  metaGet,
  metaUrl,
  parseBaseGroup,
  parseFormat,
  resolveWindow,
  TimeoutError,
  thinWindowNote,
} from "../src/swumetastats.ts";
import type { Upstream } from "../src/upstream.ts";
import { fakeUpstream, fixture, hang, memoryCache } from "./helpers.ts";

const BOUNDS = `${META_API}/api/meta-boundaries?format=Premier`;
const NOW = new Date("2026-12-01T12:00:00Z");

beforeEach(() => clearMetaMemo());

test("metaUrl drops empty parameters and encodes the rest", () => {
  assert.equal(
    metaUrl("/api/decklists", { startDate: "2026-11-27", endDate: undefined, leaderName: "Han Solo | Reluctant Hero", take: 10, x: "" }),
    `${META_API}/api/decklists?startDate=2026-11-27&leaderName=Han+Solo+%7C+Reluctant+Hero&take=10`,
  );
  assert.equal(
    archetypePath("Han Solo | Reluctant Hero", "Vigilance 30 HP"),
    "/api/archetypes/Han%20Solo%20%7C%20Reluctant%20Hero/Vigilance%2030%20HP",
  );
});

test("metaGet caches responses; a cache hit avoids a second fetch", async (t) => {
  const cache = memoryCache();
  const url = `${META_API}/api/archetypes?startDate=2026-11-27`;
  const fake = fakeUpstream(t, { [url]: fixture("swumetastats/archetypes.json") }, { cache });
  const first = await metaGet("/api/archetypes", { startDate: "2026-11-27" }, fake.upstream);
  assert.equal(first.archetypes[0].leaderName, "Luke Skywalker | Hero of Yavin");
  await Promise.all(fake.background);
  assert.ok(cache.store.has(url));
  assert.deepEqual(await metaGet("/api/archetypes", { startDate: "2026-11-27" }, fake.upstream), first);
  assert.deepEqual(fake.calls, [url]);
});

test("429 tells the model to wait rather than retry", async (t) => {
  const fake = fakeUpstream(t, { [`${META_API}/*`]: { status: 429, body: "Too Many Requests" } });
  await assert.rejects(metaGet("/api/matchups", { startDate: "2026-11-27" }, fake.upstream), {
    name: "Error",
    status: 429,
    message:
      "SWU Meta Stats is rate limiting requests (HTTP 429). Wait at least a minute before making another meta request; do not retry immediately, as an immediate retry will be refused again.",
  });
});

test("429 with Retry-After names the wait", async () => {
  const up: Upstream = {
    fetch: async () => new Response("slow down", { status: 429, headers: { "Retry-After": "30" } }),
  };
  await assert.rejects(metaGet("/api/tierlist", { mode: "raw" }, up), (e) => {
    assert.ok(e instanceof ApiError);
    assert.equal(e.retryAfter, "30");
    assert.match(e.message, /^SWU Meta Stats is rate limiting requests \(HTTP 429\)\. Wait 30 seconds before/);
    return true;
  });
});

test("5xx and non-JSON say the problem is upstream and what to try", async (t) => {
  const fake = fakeUpstream(t, {
    [`${META_API}/api/matchups?startDate=2026-11-27`]: { status: 503, body: "Service Unavailable" },
    [`${META_API}/api/archetypes`]: { body: "<html>maintenance</html>" },
  });
  await assert.rejects(metaGet("/api/matchups", { startDate: "2026-11-27" }, fake.upstream), {
    status: 503,
    message:
      "SWU Meta Stats had a server error (HTTP 503) for /api/matchups. The problem is on their side: try again in a few minutes, or narrow the request (one meta window rather than a long date range).",
  });
  await assert.rejects(metaGet("/api/archetypes", {}, fake.upstream), {
    status: 502,
    message:
      "SWU Meta Stats sent an unreadable (non-JSON) response for /api/archetypes; the site may be under maintenance. Try again in a few minutes.",
  });
});

test("400 quotes the request and upstream's reason", async (t) => {
  const fake = fakeUpstream(t, {
    [`${META_API}/api/tierlist?format=Premier`]: fixture("swumetastats/tierlist-missing-mode-400.json", 400),
  });
  await assert.rejects(metaGet("/api/tierlist", { format: "Premier" }, fake.upstream), {
    status: 400,
    message:
      'SWU Meta Stats rejected the request as invalid (HTTP 400) for /api/tierlist?format=Premier: {"error":"Missing mode parameter"}. Check the parameters (dates are YYYY-MM-DD; leader, base and card names must be SWU Meta Stats names); do not retry it unchanged.',
  });
});

test("a hung upstream times out with a TimeoutError", async (t) => {
  const fake = fakeUpstream(t, { [`${META_API}/*`]: hang() }, { timeoutMs: 20 });
  await assert.rejects(metaGet("/api/decklists", { startDate: "2026-11-27" }, fake.upstream), (e) => {
    assert.ok(e instanceof TimeoutError);
    assert.equal(
      e.message,
      "SWU Meta Stats did not respond within 0.02 seconds (/api/decklists). It may be busy; try again shortly, or narrow the request (one meta window rather than a long date range, fewer results).",
    );
    return true;
  });
});

test("parseFormat accepts any case and rejects other formats", () => {
  assert.equal(parseFormat(undefined), "Premier");
  assert.equal(parseFormat(""), "Premier");
  assert.equal(parseFormat("PREMIER"), "Premier");
  assert.equal(parseFormat(" eternal "), "Eternal");
  assert.throws(() => parseFormat("twin suns"), {
    name: "Error",
    message:
      'Unknown format "twin suns". SWU Meta Stats covers only Premier and Eternal; use format "Premier" (the default) or "Eternal".',
  });
  assert.throws(() => parseFormat("twin suns"), MetaInputError);
});

test("the default window is the current one, open-ended, with a description", async (t) => {
  const fake = fakeUpstream(t, { [BOUNDS]: fixture("swumetastats/boundaries-premier.json") });
  const w = await resolveWindow("Premier", {}, fake.upstream, NOW);
  assert.equal(w.startDate, "2026-11-27");
  assert.equal(w.endDate, null);
  assert.deepEqual(w.params, { startDate: "2026-11-27" });
  assert.equal(w.current, true);
  assert.equal(w.days, 5);
  assert.equal(w.setId, "IC27");
  assert.equal(
    w.description,
    'Premier meta window "Icons 2027" (IC27), 2026-11-27 to now (5 days so far), the current window',
  );
  assert.equal(w.previous?.label, "HMW (Post Suspension)");
  // Memoised: a second resolution makes no request.
  await resolveWindow("Premier", { window: "current" }, fake.upstream, NOW);
  assert.deepEqual(fake.calls, [BOUNDS]);
});

test("a thin window gets a note pointing at the previous window", async (t) => {
  const fake = fakeUpstream(t, { [BOUNDS]: fixture("swumetastats/boundaries-premier.json") });
  const w = await resolveWindow("Premier", {}, fake.upstream, NOW);
  assert.equal(
    thinWindowNote(w, 558),
    'Note: only 558 decks in this window (it started 2026-11-27, 5 days ago), so these numbers are noisy. For a larger sample, call again with window "previous" ("HMW (Post Suspension)", 2026-11-09 to 2026-11-26).',
  );
  assert.equal(thinWindowNote(w, 5000), null);
});

test("previous, previous N, set code, label, and a date pick named windows", async (t) => {
  const fake = fakeUpstream(t, { [BOUNDS]: fixture("swumetastats/boundaries-premier.json") });
  const up = fake.upstream;
  const prev = await resolveWindow("Premier", { window: "Previous" }, up, NOW);
  // Upstream's endDate is exclusive: the window's last day (2026-11-26) is sent as the day after.
  assert.deepEqual(prev.params, { startDate: "2026-11-09", endDate: "2026-11-27" });
  assert.equal(prev.endDate, "2026-11-26");
  assert.equal(prev.current, false);
  assert.equal(prev.description, 'Premier meta window "HMW (Post Suspension)" (HMW), 2026-11-09 to 2026-11-26');

  assert.equal((await resolveWindow("Premier", { window: "previous 2" }, up, NOW)).label, "Homeworlds");

  const bySet = await resolveWindow("Premier", { window: "hmw" }, up, NOW);
  assert.equal(bySet.label, "HMW (Post Suspension)");
  assert.equal(
    bySet.description,
    'Premier meta window "HMW (Post Suspension)" (HMW), 2026-11-09 to 2026-11-26. HMW also has an earlier window: "Homeworlds" (2026-10-09 to 2026-11-08); ask for it by label.',
  );

  const byLabel = await resolveWindow("Premier", { window: "homeworlds" }, up, NOW);
  assert.deepEqual(byLabel.params, { startDate: "2026-10-09", endDate: "2026-11-09" });
  assert.equal((await resolveWindow("Premier", { window: "v4.0" }, up, NOW)).label, "ASH (Suspension Update v4.0)");
  assert.equal((await resolveWindow("Premier", { window: "2025-01-15" }, up, NOW)).setId, "TWI");
  assert.equal(fake.calls.length, 1);
});

test("explicit dates are validated and described", async (t) => {
  const fake = fakeUpstream(t, { [BOUNDS]: fixture("swumetastats/boundaries-premier.json") });
  const up = fake.upstream;
  const w = await resolveWindow("Premier", { startDate: "2026-11-01", endDate: "2026-11-15" }, up, NOW);
  assert.deepEqual(w.params, { startDate: "2026-11-01", endDate: "2026-11-16" });
  assert.equal(w.days, 15);
  assert.equal(
    w.description,
    "Premier, custom dates 2026-11-01 to 2026-11-15 (spans meta windows: Homeworlds; HMW (Post Suspension))",
  );
  // A single day: upstream gives nothing for startDate == endDate, so the end goes out as the next day.
  const day = await resolveWindow("Premier", { startDate: "2026-11-22", endDate: "2026-11-22" }, up, NOW);
  assert.deepEqual(day.params, { startDate: "2026-11-22", endDate: "2026-11-23" });
  assert.equal(day.days, 1);
  // A range inside one window says so, rather than "spans" one window.
  assert.equal(day.description, 'Premier, custom dates 2026-11-22 to 2026-11-22 (inside meta window "HMW (Post Suspension)", 2026-11-09 to 2026-11-26)');
  // Month and year ends roll over.
  assert.equal((await resolveWindow("Premier", { startDate: "2026-12-31", endDate: "2026-12-31" }, up, NOW)).params.endDate, "2027-01-01");
  assert.equal((await resolveWindow("Premier", { startDate: "2028-02-28", endDate: "2028-02-28" }, up, NOW)).params.endDate, "2028-02-29");
  const open = await resolveWindow("Premier", { startDate: "2026-11-20" }, up, NOW);
  assert.deepEqual(open.params, { startDate: "2026-11-20" });
  assert.equal(open.endDate, null);

  await assert.rejects(resolveWindow("Premier", { startDate: "2026-02-30" }, up, NOW), {
    message: 'start_date "2026-02-30" is not a valid date; use YYYY-MM-DD, e.g. 2026-11-27.',
  });
  await assert.rejects(resolveWindow("Premier", { startDate: "11/01/2026" }, up, NOW), MetaInputError);
  await assert.rejects(resolveWindow("Premier", { startDate: "2026-11-15", endDate: "2026-11-01" }, up, NOW), {
    message: "start_date 2026-11-15 is after end_date 2026-11-01.",
  });
  await assert.rejects(resolveWindow("Premier", { endDate: "2026-11-01" }, up, NOW), {
    message: "end_date needs a start_date too (YYYY-MM-DD); or pick a window instead.",
  });
  await assert.rejects(resolveWindow("Premier", { window: "current", startDate: "2026-11-01" }, up, NOW), {
    message: "Give either window or start_date/end_date, not both.",
  });
});

test("an unknown or ambiguous window lists what exists", async (t) => {
  const fake = fakeUpstream(t, { [BOUNDS]: fixture("swumetastats/boundaries-premier.json") });
  await assert.rejects(resolveWindow("Premier", { window: "Coruscant Calamity" }, fake.upstream, NOW), (e) => {
    assert.ok(e instanceof MetaInputError);
    assert.match(
      e.message,
      /^Unknown meta window "Coruscant Calamity"\. Use "current", "previous", a set code, a window label, a date inside the window, or start_date\/end_date\. Premier windows: Icons 2027 \(IC27\): 2026-11-27 to now; HMW \(Post Suspension\) \(HMW\): 2026-11-09 to 2026-11-26; /,
    );
    return true;
  });
  await assert.rejects(resolveWindow("Premier", { window: "suspension" }, fake.upstream, NOW), {
    message:
      'Meta window "suspension" matches several windows: "SHD (Suspension Update v1.0)", "JTL (Suspension Update v2.0)", "LOF (Suspension Update v3.0)", "ASH (Suspension Update v4.0)", "HMW (Post Suspension)". Use the full label.',
  });
  await assert.rejects(resolveWindow("Premier", { window: "previous 20" }, fake.upstream, NOW), MetaInputError);
});

test("Eternal windows come from the Eternal boundaries", async (t) => {
  const url = `${META_API}/api/meta-boundaries?format=Eternal`;
  const fake = fakeUpstream(t, { [url]: fixture("swumetastats/boundaries-eternal.json") });
  const w = await resolveWindow(parseFormat("eternal"), { window: "previous" }, fake.upstream, NOW);
  assert.equal(w.description, 'Eternal meta window "LAW - Eternal" (LAW), 2026-03-13 to 2026-07-16');
  assert.deepEqual(fake.calls, [url]);
});

test("base group labels and codes", () => {
  assert.deepEqual(parseBaseGroup("vigilance 27 hp - splash"), {
    label: "Vigilance 27 HP - Splash",
    code: "Splash27HP",
    aspect: "Vigilance",
    hp: 27,
  });
  assert.equal(parseBaseGroup("Command 30HP")?.label, "Command 30 HP");
  assert.equal(parseBaseGroup("cunning 28 hp")?.label, "Cunning 28 HP - Force");
  assert.equal(parseBaseGroup("Cunning 28 HP - Splash"), null);
  assert.equal(parseBaseGroup("Heroism 30 HP"), null);
  assert.equal(parseBaseGroup("Data Vault"), null);
  assert.equal(baseGroupLabel("Splash27HP", "Vigilance"), "Vigilance 27 HP - Splash");
  assert.equal(baseGroupLabel("Generic30HP", "Aggression"), "Aggression 30 HP");
  assert.equal(baseGroupLabel("Data Vault", "Command"), null);
  assert.equal(isBaseGroupLabel("Command 27 HP - Splash"), true);
  assert.equal(isBaseGroupLabel("Data Vault"), false);
  assert.equal(baseGroupLabels().length, 12);
  assert.equal(META_TTL.boundaries, 12 * 3600);
});
