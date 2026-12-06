// The SWU_PLAN deployment switch: free mode is the default and the fallback for anything
// unrecognised; paid mode adds tools that need the Workers paid plan.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan } from "../src/server.ts";
import { assertGolden, fakeUpstream, listTools, serverInstructions } from "./helpers.ts";

test("parsePlan: only paid (any case, spacing) is paid; unset, empty and unknown are free", () => {
  assert.equal(parsePlan("paid"), "paid");
  assert.equal(parsePlan("PAID"), "paid");
  assert.equal(parsePlan(" Paid\n"), "paid");
  assert.equal(parsePlan("free"), "free");
  assert.equal(parsePlan("FREE"), "free");
  assert.equal(parsePlan(undefined), "free");
  assert.equal(parsePlan(null), "free");
  assert.equal(parsePlan(""), "free");
  assert.equal(parsePlan("   "), "free");
  assert.equal(parsePlan("pro"), "free");
  assert.equal(parsePlan("paid-plan"), "free");
  assert.equal(parsePlan("true"), "free");
  assert.equal(parsePlan(1), "free");
});

test("createServer without options is free mode, the same as plan free", async (t) => {
  const up = fakeUpstream(t, {}).upstream;
  assert.deepEqual(await listTools(up), await listTools(up, { plan: "free" }));
});

test("free mode: no get_matchup_table or get_deck_profile, and no description mentions them", async (t) => {
  const tools = await listTools(fakeUpstream(t, {}).upstream, { plan: "free" });
  assert.ok(!tools.some((x) => x.name === "get_matchup_table" || x.name === "get_deck_profile"));
  const all = JSON.stringify(tools);
  assert.doesNotMatch(all, /matchup_table|matchup table|deck_profile/i);
  const matchups = tools.find((x) => x.name === "get_matchups");
  assert.match(matchups.description, /the full every-archetype-against-every-archetype table is not offered\./);
});

test("paid mode: get_matchup_table after get_matchups, get_deck_profile, and siblings point to them", async (t) => {
  const free = await listTools(fakeUpstream(t, {}).upstream);
  const tools = await listTools(fakeUpstream(t, {}).upstream, { plan: "paid" });
  const names = tools.map((x) => x.name);
  assert.deepEqual(
    names.filter((n) => n !== "get_matchup_table" && n !== "get_deck_profile"),
    free.map((x) => x.name),
  );
  assert.equal(names.indexOf("get_matchup_table"), names.indexOf("get_matchups") + 1);
  const table = tools.find((x) => x.name === "get_matchup_table");
  assert.match(table.description, /\nData from SWU Meta Stats \(swumetastats\.com\), sourced from Melee\.gg tournament results\.$/);
  assert.deepEqual(Object.keys(table.inputSchema.properties), ["format", "window", "start_date", "end_date", "top", "archetypes", "min_matches"]);
  const matchups = tools.find((x) => x.name === "get_matchups");
  assert.doesNotMatch(matchups.description, /not offered/);
  assert.match(matchups.description, /get_matchup_table shows the most played archetypes against each other in one call\./);
  assert.match(tools.find((x) => x.name === "get_meta").description, /get_matchup_table \(the most played archetypes against each other\)/);
  // Apart from the new tool, only those two descriptions differ from free mode, and
  // search_decklists' card scan, which covers more lists per call in paid mode.
  const changed = tools.filter((x) => {
    const f = free.find((y) => y.name === x.name);
    return f && JSON.stringify(f) !== JSON.stringify(x);
  });
  assert.deepEqual(
    changed.map((x) => x.name),
    ["get_meta", "search_decklists", "get_matchups"],
  );
  const scans = (ts: any[]) => ts.find((x) => x.name === "search_decklists").description.match(/scans the newest (\d+) lists/)[1];
  assert.deepEqual([scans(free), scans(tools)], ["50", "500"]);
  assertGolden("tools-list-paid.json", JSON.stringify(tools, null, 2));
});

test("instructions: sent at initialization, naming every registered tool, and get_matchup_table only in paid mode", async (t) => {
  for (const plan of ["free", "paid"] as const) {
    const up = fakeUpstream(t, {}).upstream;
    const text = await serverInstructions(up, { plan });
    assert.ok(text, plan);
    const named = new Set(text.match(/\b[a-z]+(?:_[a-z]+)+\b/g));
    const tools = (await listTools(up, { plan })).map((x) => x.name);
    assert.deepEqual([...named].sort(), [...tools].sort(), plan);
    if (plan === "free") assert.doesNotMatch(text, /matchup_table|matchup table|deck_profile/i);
    assert.ok(text.length < 1000, `${plan}: ${text.length} characters`);
  }
});
