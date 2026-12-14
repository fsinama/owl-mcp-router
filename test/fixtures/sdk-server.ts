// Child MCP server built with the official SDK, used to prove interoperability.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({ name: "math", version: "1.0.0" });

server.registerTool(
  "add",
  {
    description: "Add two numbers and return the sum",
    inputSchema: { a: z.number(), b: z.number() },
  },
  async ({ a, b }) => ({ content: [{ type: "text", text: String(a + b) }] }),
);

server.registerTool(
  "divide",
  { description: "Divide a by b", inputSchema: { a: z.number(), b: z.number() } },
  async ({ a, b }) =>
    b === 0
      ? { content: [{ type: "text", text: "Division by zero" }], isError: true }
      : { content: [{ type: "text", text: String(a / b) }] },
);

await server.connect(new StdioServerTransport());
