import { McpServer, textResult } from "./mcp.ts";
import type { DiscoverOptions, Router } from "./router.ts";

export const VERSION = "0.1.0";

/** The router's MCP face: two meta-tools instead of every child tool. */
export function createRouterServer(router: Router): McpServer {
  const names = router.serverNames();
  return new McpServer(
    { name: "owl-mcp-router", version: VERSION },
    [
      {
        name: "discover_tools",
        title: "Discover tools",
        description:
          "Find tools provided by the routed MCP servers. Without arguments, lists servers. With 'server', lists that server's tools and input schemas (starting it if needed). With 'query', ranks matching tools across servers. " +
          `Servers: ${names.join(", ") || "none configured"}.`,
        inputSchema: {
          type: "object",
          properties: {
            server: {
              type: "string",
              description: "Server to inspect",
              ...(names.length ? { enum: names } : {}),
            },
            query: { type: "string", description: "Keywords describing the capability you need" },
            include_schemas: {
              type: "boolean",
              description: "Include input schemas (default true)",
            },
            limit: { type: "integer", description: "Maximum tools to return (default 20)" },
          },
        },
        async handler(args) {
          const options: DiscoverOptions = {};
          if (typeof args.server === "string") options.server = args.server;
          if (typeof args.query === "string" && args.query.trim()) options.query = args.query;
          if (typeof args.include_schemas === "boolean")
            options.includeSchemas = args.include_schemas;
          if (typeof args.limit === "number") options.limit = args.limit;
          const result = await router.discover(options);
          return textResult(JSON.stringify(result, null, 2), { ...result });
        },
      },
      {
        name: "call_tool",
        title: "Call tool",
        description:
          "Call a tool on a routed MCP server. Use discover_tools first to learn the tool name and its input schema.",
        inputSchema: {
          type: "object",
          properties: {
            server: {
              type: "string",
              description: "Server that provides the tool",
              ...(names.length ? { enum: names } : {}),
            },
            tool: { type: "string", description: "Tool name as returned by discover_tools" },
            arguments: {
              type: "object",
              description: "Arguments matching the tool's input schema",
            },
          },
          required: ["server", "tool"],
        },
        handler(args) {
          return router.call(
            String(args.server),
            String(args.tool),
            (args.arguments ?? {}) as Record<string, unknown>,
          );
        },
      },
    ],
    "This server routes to other MCP servers on demand. Call discover_tools to find a capability, then call_tool to use it.",
  );
}
