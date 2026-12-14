// Hand-written child MCP server exercising pagination, crashes and slow calls.
import { createInterface } from "node:readline";

const tools = [
  {
    name: "get_weather",
    description: "Current weather for a city",
    inputSchema: { type: "object", properties: { city: { type: "string" } } },
  },
  {
    name: "pid",
    description: "Return the process id",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "crash",
    description: "Exit the process immediately",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "slow",
    description: "Answer after a delay",
    inputSchema: { type: "object", properties: { ms: { type: "number" } } },
  },
];

function reply(id: unknown, result: unknown): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line) as { id?: number; method: string; params?: Record<string, unknown> };
  if (msg.id === undefined) return;
  if (msg.method === "initialize") {
    reply(msg.id, {
      protocolVersion: "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "raw", version: "1" },
    });
  } else if (msg.method === "tools/list") {
    const page = msg.params?.cursor === "page2" ? 1 : 0;
    reply(
      msg.id,
      page === 0 ? { tools: tools.slice(0, 2), nextCursor: "page2" } : { tools: tools.slice(2) },
    );
  } else if (msg.method === "tools/call") {
    const name = msg.params?.name;
    const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
    if (name === "get_weather")
      reply(msg.id, { content: [{ type: "text", text: `Sunny in ${String(args.city)}` }] });
    else if (name === "pid")
      reply(msg.id, { content: [{ type: "text", text: String(process.pid) }] });
    else if (name === "crash") process.exit(3);
    else if (name === "slow")
      setTimeout(
        () => reply(msg.id, { content: [{ type: "text", text: "done" }] }),
        Number(args.ms ?? 0),
      );
  } else {
    process.stdout.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "nope" } })}\n`,
    );
  }
});
