// The release version has one source, package.json; the server and the User-Agent read it there.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { UA } from "../src/upstream.ts";
import { VERSION } from "../src/version.ts";
import { fakeUpstream, initializeResult } from "./helpers.ts";

const readJson = (file: string) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"));
const pkg = readJson("package.json");

test("VERSION is package.json's version, and package-lock.json agrees", () => {
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(VERSION, pkg.version);
  const lock = readJson("package-lock.json");
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);
});

test("initialize reports the package version as serverInfo", async (t) => {
  const init = await initializeResult(fakeUpstream(t, {}).upstream);
  assert.deepEqual(init.serverInfo, { name: "swu-db", version: pkg.version });
});

test("the User-Agent sent upstream carries the package version", () => {
  assert.equal(UA, `swu-mcp/${pkg.version} (personal deck-building connector)`);
});
