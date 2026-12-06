// The deck-building skill: SKILL.md is the source, src/skill.generated.ts its checked-in copy, and
// the server serves it as the get_deckbuilding_guide tool, a resource and the build_deck prompt.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { createServer } from "../src/server.ts";
import { SKILL_MD, TOPICS } from "../src/skill.generated.ts";
import { buildDeckPrompt, GUIDE_TOOL, OWNER_ONLY_MARKER, SKILL_URI, skillBody, TOPIC_NAMES, topicUri } from "../src/skill.ts";
import { callTool, fakeUpstream, initializeResult, listTools, mcpRequest } from "./helpers.ts";

const SOURCE = new URL("../skills/swu-deckbuilding/SKILL.md", import.meta.url);
const REFERENCES = new URL("../skills/swu-deckbuilding/references/", import.meta.url);

test("src/skill.generated.ts matches skills/swu-deckbuilding/SKILL.md and every topic file", () => {
  const stale = "src/skill.generated.ts is out of date with skills/swu-deckbuilding/: run npm run build:skill and commit the result";
  assert.ok(SKILL_MD === readFileSync(SOURCE, "utf8"), stale);
  const files = readdirSync(REFERENCES).filter((f) => f.endsWith(".md")).sort();
  assert.deepEqual(Object.keys(TOPICS), files.map((f) => f.slice(0, -3)), stale);
  for (const f of files) assert.ok(TOPICS[f.slice(0, -3)] === readFileSync(new URL(f, REFERENCES), "utf8"), `${stale} (${f})`);
});

test("the guide's core lists every topic, links its file, and stays short", () => {
  const body = skillBody();
  assert.ok(TOPIC_NAMES.length >= 1);
  for (const topic of TOPIC_NAMES) {
    assert.ok(body.includes(`[\`${topic}\`](references/${topic}.md): `), `the core's Topics list lacks ${topic}`);
    assert.match(TOPICS[topic], /^# \S/, `${topic}.md starts with a title`);
  }
  assert.ok(body.length <= 11000, `the core is ${body.length} characters; move detail into a topic`);
});

test("SKILL.md has the skill frontmatter (name, description) and a body", () => {
  const front = SKILL_MD.match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(front, "frontmatter");
  assert.match(front[1], /^name: swu-deckbuilding$/m);
  assert.match(front[1], /^description: .{50,}$/m);
  const body = skillBody();
  assert.ok(body.startsWith("# "), body.slice(0, 40));
  assert.doesNotMatch(body, /^name: /m);
});

test("SKILL.md marks its owner-only part, and the guide ends before it", () => {
  const lines = SKILL_MD.split("\n").filter((l) => l.startsWith(OWNER_ONLY_MARKER));
  assert.equal(
    lines.length,
    1,
    `SKILL.md needs exactly one line starting "${OWNER_ONLY_MARKER}" before the owner-only "How to extend" section; the guide tool and prompt cut there`,
  );
  assert.match(SKILL_MD.slice(SKILL_MD.indexOf(lines[0])), /\n## How to extend this guide\n/);
  const body = skillBody();
  assert.doesNotMatch(body, /How to extend|owner-only|build:skill/);
  assert.match(body, /\n## Topics\n/);
  // Without the marker nothing is cut.
  assert.equal(skillBody("# T\n\nText.\n\n## How to extend\n\nx\n"), "# T\n\nText.\n\n## How to extend\n\nx");
});

test("get_deckbuilding_guide: listed in both modes, returns SKILL.md's body without frontmatter or the owner-only part", async (t) => {
  const up = fakeUpstream(t, {}).upstream;
  for (const plan of ["free", "paid"] as const) {
    const tool = (await listTools(up, { plan })).find((x) => x.name === GUIDE_TOOL);
    assert.ok(tool, plan);
    assert.deepEqual(Object.keys(tool.inputSchema.properties ?? {}), ["topic"], plan);
    assert.deepEqual(tool.inputSchema.properties.topic.enum, TOPIC_NAMES, plan);
    assert.match(tool.description, /once per conversation before building/);
  }
  const res = await callTool(up, GUIDE_TOOL, {});
  assert.equal(res.isError, false);
  assert.equal(res.text, skillBody());
  // Independently of skillBody: the source file between its closing frontmatter fence and the owner-only marker.
  const source = readFileSync(SOURCE, "utf8");
  assert.equal(res.text, source.slice(source.indexOf("\n---\n", 4) + 5, source.indexOf("\n<!-- owner-only:")).trim());
  assert.ok(res.text.startsWith("# "));
  assert.doesNotMatch(res.text, /^name: swu-deckbuilding/m);
  for (const topic of TOPIC_NAMES) {
    const got = await callTool(up, GUIDE_TOOL, { topic });
    assert.equal(got.isError, false, topic);
    assert.equal(got.text, readFileSync(new URL(`${topic}.md`, REFERENCES), "utf8").trim(), topic);
  }
  const bad = await callTool(up, GUIDE_TOOL, { topic: "curve" });
  assert.equal(bad.isError, true);
  assert.match(bad.text, /topic/);
});

test("capabilities: the server declares prompts and resources besides tools", async (t) => {
  const init = await initializeResult(fakeUpstream(t, {}).upstream);
  assert.ok(init.capabilities.tools);
  assert.ok(init.capabilities.prompts);
  assert.ok(init.capabilities.resources);
});

test("resources: SKILL.md and each topic file are listed and read as text/markdown, verbatim", async (t) => {
  const up = fakeUpstream(t, {}).upstream;
  const { resources } = await mcpRequest(up, "resources/list");
  assert.deepEqual(resources.map((r: any) => r.uri), [SKILL_URI, ...TOPIC_NAMES.map(topicUri)]);
  assert.equal(topicUri("strategy-review"), "skill://swu-deckbuilding/references/strategy-review.md");
  for (const topic of TOPIC_NAMES) {
    const { contents } = await mcpRequest(up, "resources/read", { uri: topicUri(topic) });
    assert.deepEqual(contents, [{ uri: topicUri(topic), mimeType: "text/markdown", text: TOPICS[topic] }]);
  }
  assert.equal(resources[0].uri, SKILL_URI);
  assert.equal(resources[0].uri, "skill://swu-deckbuilding/SKILL.md");
  assert.equal(resources[0].mimeType, "text/markdown");
  assert.ok(resources[0].description);
  const { contents } = await mcpRequest(up, "resources/read", { uri: SKILL_URI });
  assert.deepEqual(contents, [{ uri: SKILL_URI, mimeType: "text/markdown", text: SKILL_MD }]);
});

test("prompts: build_deck is listed with optional idea and format", async (t) => {
  const { prompts } = await mcpRequest(fakeUpstream(t, {}).upstream, "prompts/list");
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].name, "build_deck");
  assert.deepEqual(
    prompts[0].arguments.map((a: any) => [a.name, a.required ?? false]),
    [
      ["idea", false],
      ["format", false],
    ],
  );
});

test("prompts: build_deck carries the player's idea, the format and the skill text", async (t) => {
  const up = fakeUpstream(t, {}).upstream;
  const got = await mcpRequest(up, "prompts/get", { name: "build_deck", arguments: { idea: "Tarfful and Beast tokens", format: "eternal" } });
  assert.equal(got.messages.length, 1);
  const { role, content } = got.messages[0];
  assert.equal(role, "user");
  assert.equal(content.type, "text");
  assert.equal(content.text, buildDeckPrompt("Tarfful and Beast tokens", "eternal"));
  assert.match(content.text, /build around: Tarfful and Beast tokens\nFormat: Eternal\./);
  assert.ok(content.text.includes(skillBody()));
  assert.doesNotMatch(content.text, /^name: swu-deckbuilding/m);

  const bare = await mcpRequest(up, "prompts/get", { name: "build_deck", arguments: {} });
  assert.match(bare.messages[0].content.text, /has not said yet what to build around/);
  assert.match(bare.messages[0].content.text, /Format: Premier, unless/);

  await assert.rejects(mcpRequest(up, "prompts/get", { name: "build_deck", arguments: { format: "limited" } }));
});

test("stateless HTTP handler (as in the Worker): prompts and resources answer without a session", async (t) => {
  const up = fakeUpstream(t, {}).upstream;
  const handler = createMcpHandler(() => createServer(up));
  const post = async (method: string, params: unknown = {}) => {
    const res = await handler.fetch(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
    );
    const body = await res.text();
    assert.equal(res.status, 200, body);
    const data = body.startsWith("{") ? body : (body.match(/^data: (.*)$/m)?.[1] ?? "");
    return JSON.parse(data).result;
  };
  try {
    assert.equal((await post("prompts/list")).prompts[0].name, "build_deck");
    assert.equal((await post("resources/read", { uri: SKILL_URI })).contents[0].text, SKILL_MD);
  } finally {
    await handler.close();
  }
});
