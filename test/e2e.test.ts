import assert from "node:assert/strict";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startHttpServer } from "../src/http.ts";
import { Router } from "../src/router.ts";
import { createRouterServer } from "../src/server.ts";
import { root, testConfig, textOf, writeConfigFile } from "./helpers.ts";

async function exercise(client: Client): Promise<void> {
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((t) => t.name),
    ["discover_tools", "call_tool"],
  );
  const servers = await client.callTool({ name: "discover_tools", arguments: {} });
  assert.match(textOf(servers as { content: unknown }), /"name": "math"/);
  const found = await client.callTool({
    name: "discover_tools",
    arguments: { query: "sum two numbers" },
  });
  const structured = found.structuredContent as { tools: Array<{ server: string; name: string }> };
  assert.equal(structured.tools[0]?.name, "add");
  const sum = await client.callTool({
    name: "call_tool",
    arguments: { server: "math", tool: "add", arguments: { a: 5, b: 7 } },
  });
  assert.equal(textOf(sum as { content: unknown }), "12");
  const missing = await client.callTool({
    name: "call_tool",
    arguments: { server: "math", tool: "pow" },
  });
  assert.equal(missing.isError, true);
}

describe("end to end with the official MCP SDK client", () => {
  const cleanups: Array<() => Promise<void>> = [];
  after(async () => {
    for (const fn of cleanups) await fn();
  });

  it("works over stdio", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [join(root, "src", "bin.ts"), "--config", writeConfigFile(), "--quiet"],
      stderr: "pipe",
    });
    const client = new Client({ name: "e2e", version: "1.0.0" });
    await client.connect(transport);
    cleanups.push(() => client.close());
    await exercise(client);
  });

  it("works over Streamable HTTP and SSE, and rejects foreign origins", async () => {
    const router = new Router(testConfig());
    const http = await startHttpServer(createRouterServer(router), { port: 0 });
    cleanups.push(async () => {
      await http.close();
      await router.close();
    });

    const streamable = new Client({ name: "e2e-http", version: "1.0.0" });
    await streamable.connect(new StreamableHTTPClientTransport(new URL(`${http.url}/mcp`)));
    await exercise(streamable);
    await streamable.close();

    const sse = new Client({ name: "e2e-sse", version: "1.0.0" });
    await sse.connect(new SSEClientTransport(new URL(`${http.url}/sse`)));
    await exercise(sse);
    await sse.close();

    const health = await fetch(`${http.url}/health`);
    assert.equal(health.status, 200);
    const evil = await fetch(`${http.url}/mcp`, {
      method: "POST",
      headers: { origin: "https://evil.example" },
      body: "{}",
    });
    assert.equal(evil.status, 403);
    const unknown = await fetch(`${http.url}/messages?sessionId=nope`, {
      method: "POST",
      body: "{}",
    });
    assert.equal(unknown.status, 404);
    const get = await fetch(`${http.url}/mcp`);
    assert.equal(get.status, 405);
  });
});
