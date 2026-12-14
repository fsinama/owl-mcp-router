import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { Router, scoreTool } from "../src/router.ts";
import { testConfig, textOf } from "./helpers.ts";

const routers: Router[] = [];
function makeRouter(overrides: Record<string, Record<string, unknown>> = {}): Router {
  const router = new Router(testConfig(overrides));
  routers.push(router);
  return router;
}
after(async () => {
  await Promise.all(routers.map((r) => r.close()));
});

describe("Router", () => {
  it("lists servers without starting them", async () => {
    const router = makeRouter();
    const result = await router.discover();
    assert.deepEqual(
      result.servers?.map((s) => [s.name, s.status, s.toolCount]),
      [
        ["math", "stopped", undefined],
        ["weather", "stopped", undefined],
      ],
    );
  });

  it("starts a server on demand and follows tools/list pagination", async () => {
    const router = makeRouter();
    const result = await router.discover({ server: "weather" });
    assert.deepEqual(
      result.tools?.map((t) => t.name),
      ["get_weather", "pid", "crash", "slow"],
    );
    assert.ok(result.tools?.[0]?.inputSchema);
    const summaries = router.summaries();
    assert.equal(summaries.find((s) => s.name === "weather")?.status, "running");
    assert.equal(summaries.find((s) => s.name === "math")?.status, "stopped");
    const noSchemas = await router.discover({
      server: "weather",
      includeSchemas: false,
      query: "weather city",
    });
    assert.deepEqual(
      noSchemas.tools?.map((t) => [t.name, t.inputSchema]),
      [["get_weather", undefined]],
    );
  });

  it("ranks tools across servers for a query", async () => {
    const router = makeRouter();
    const result = await router.discover({ query: "add two numbers", limit: 2 });
    assert.equal(result.tools?.[0]?.server, "math");
    assert.equal(result.tools?.[0]?.name, "add");
    const byKeyword = await router.discover({ query: "calculator" });
    assert.deepEqual([...new Set(byKeyword.tools?.map((t) => t.server))], ["math"]);
  });

  it("forwards calls to an official SDK server and to a raw server", async () => {
    const router = makeRouter();
    assert.equal(textOf(await router.call("math", "add", { a: 2, b: 40 })), "42");
    const division = await router.call("math", "divide", { a: 1, b: 0 });
    assert.equal(division.isError, true);
    assert.equal(
      textOf(await router.call("weather", "get_weather", { city: "Lyon" })),
      "Sunny in Lyon",
    );
  });

  it("rejects unknown servers and tools", async () => {
    const router = makeRouter();
    await assert.rejects(
      router.call("nope", "x"),
      /Unknown server 'nope'. Available: math, weather/,
    );
    await assert.rejects(router.call("hidden", "x"), /Unknown server 'hidden'/);
    await assert.rejects(
      router.call("math", "multiply"),
      /has no tool 'multiply'. Available: add, divide/,
    );
  });

  it("restarts a crashed child on the next call", async () => {
    const router = makeRouter();
    const before = textOf(await router.call("weather", "pid"));
    await assert.rejects(router.call("weather", "crash"), /exited with code 3/);
    const afterPid = textOf(await router.call("weather", "pid"));
    assert.notEqual(afterPid, before);
  });

  it("times out slow calls", async () => {
    const router = makeRouter({ weather: { requestTimeoutMs: 200 } });
    await assert.rejects(
      router.call("weather", "slow", { ms: 1000 }),
      /did not answer tools\/call within 200 ms/,
    );
  });

  it("stops idle servers", async () => {
    const router = makeRouter({ weather: { idleTimeoutMs: 150 } });
    await router.discover({ server: "weather" });
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(router.summaries().find((s) => s.name === "weather")?.status, "stopped");
    assert.equal(
      textOf(await router.call("weather", "get_weather", { city: "Nice" })),
      "Sunny in Nice",
    );
  });

  it("marks servers that fail to start", async () => {
    const router = makeRouter({ math: { command: "/nonexistent/binary" } });
    const result = await router.discover({ query: "weather" });
    assert.equal(result.tools?.[0]?.name, "get_weather");
    assert.match(result.errors?.[0]?.error ?? "", /Cannot start 'math'/);
    assert.equal(router.summaries().find((s) => s.name === "math")?.status, "failed");
  });

  it("scores tools by weighted overlap", () => {
    const tool = { name: "create_issue", description: "Open a GitHub issue", inputSchema: {} };
    assert.ok(
      scoreTool("create github issue", "github", tool) > scoreTool("issue", "github", tool),
    );
    assert.equal(scoreTool("weather", "github", tool), 0);
    assert.equal(scoreTool("", "github", tool), 0);
  });
});
