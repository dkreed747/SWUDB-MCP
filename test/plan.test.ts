// The SWU_PLAN deployment switch: free mode is the default and the fallback for anything
// unrecognised; paid mode adds tools that need the Workers paid plan.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan } from "../src/server.ts";
import { fakeUpstream, listTools } from "./helpers.ts";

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
