<p align="center"><img src="docs/banner.svg" alt="owl-mcp-router" width="100%"></p>

# owl-mcp-router

[![CI](https://github.com/fsinama/owl-mcp-router/actions/workflows/ci.yml/badge.svg)](https://github.com/fsinama/owl-mcp-router/actions/workflows/ci.yml)

MCP proxy server that exposes only two meta-tools, `discover_tools` and `call_tool`, and starts the child MCP servers listed in `mcp-servers.json` on demand.

## Problem

Every MCP server you connect injects all of its tool definitions into the model's context on every turn, and spawns a process even when unused. With ten servers that is hundreds of tool schemas and thousands of tokens before the first message. owl-mcp-router replaces them with two small tools and loads a child server only when the model asks for it.

## Quick start

```bash
npm install -g github:fsinama/owl-mcp-router
cp mcp-servers.example.json mcp-servers.json   # list your servers
owl-mcp-router inspect                          # check every server starts
```

Then register the router as the only server in your MCP client:

```json
{
  "mcpServers": {
    "router": { "command": "owl-mcp-router", "args": ["--config", "/path/to/mcp-servers.json"] }
  }
}
```

## Example

The model first asks what exists (no child server is started):

```json
{ "name": "discover_tools", "arguments": {} }
```

```json
{
  "servers": [
    { "name": "math", "description": "Arithmetic", "keywords": ["calculator"], "status": "stopped" },
    { "name": "weather", "description": "Weather and process utilities", "keywords": [], "status": "stopped" }
  ]
}
```

Then it searches for a capability, which starts the servers and ranks their tools:

```json
{ "name": "discover_tools", "arguments": { "query": "sum two numbers", "limit": 1 } }
```

```json
{
  "tools": [
    {
      "server": "math",
      "name": "add",
      "description": "Add two numbers and return the sum",
      "inputSchema": { "type": "object", "properties": { "a": { "type": "number" }, "b": { "type": "number" } }, "required": ["a", "b"] },
      "score": 3
    }
  ]
}
```

And calls it through the router:

```json
{ "name": "call_tool", "arguments": { "server": "math", "tool": "add", "arguments": { "a": 5, "b": 7 } } }
```

```json
{ "content": [{ "type": "text", "text": "12" }] }
```

## Architecture and configuration

```text
MCP client --(stdio | Streamable HTTP | SSE)--> owl-mcp-router --(stdio, on demand)--> child MCP servers
                                                 discover_tools
                                                 call_tool
```

```text
src/
  config.ts   mcp-servers.json parsing, ${VAR} and ${VAR:-default} expansion
  client.ts   stdio MCP client: handshake, pagination, timeouts, crash detection
  router.ts   lazy start, tool cache, query ranking, idle shutdown, restart after crash
  server.ts   the two meta-tools
  http.ts     Streamable HTTP (POST /mcp) and HTTP+SSE (GET /sse, POST /messages) transports
  mcp.ts      dependency-free MCP server core (JSON-RPC 2.0)
  cli.ts      serve and inspect commands
```

The router has no runtime dependencies. It is tested end to end with the official MCP TypeScript SDK as client (stdio, Streamable HTTP and SSE) and as child server.

### mcp-servers.json

The file uses the same `mcpServers` layout as MCP clients, with optional router fields:

| Field | Default | Description |
| --- | --- | --- |
| `command`, `args` | required | Child process to spawn (stdio transport) |
| `env` | `{}` | Extra environment variables, merged over the router's environment |
| `cwd` | router cwd | Working directory, relative to the configuration file |
| `description` | none | Shown by `discover_tools` before the server is started |
| `keywords` | `[]` | Extra words for query routing |
| `idleTimeoutMs` | `600000` | Stop the child after this idle time (`0` keeps it running) |
| `requestTimeoutMs` | `60000` | Timeout for the handshake and each call |
| `disabled` | `false` | Keep the entry without exposing it |

`${VAR}` and `${VAR:-default}` are expanded in `command`, `args` and `env`; a missing variable without a default is a configuration error. See [mcp-servers.example.json](mcp-servers.example.json).

### Behavior

- **Lazy start**: a child is spawned on the first `discover_tools` naming it, on a query, or on `call_tool`.
- **Discovery**: without arguments, lists servers; with `server`, returns that server's tools with input schemas; with `query`, ranks tools across all servers by weighted keyword overlap (tool name, server name, keywords, description).
- **Resilience**: a child that exits is restarted on the next call; startup failures are reported per server without hiding the others.
- **Scope**: only the tools capability is proxied. Server-initiated requests from children (sampling, roots, elicitation) are answered with "method not found".

### Command line

| Option | Description |
| --- | --- |
| `--config <path>` | Configuration file (default `./mcp-servers.json` or `$OWL_MCP_ROUTER_CONFIG`) |
| `--transport stdio\|http` | `http` serves Streamable HTTP at `/mcp` and SSE at `/sse` |
| `--host`, `--port` | HTTP bind address (default `127.0.0.1:3333`) |
| `--allow-origin <origin>` | Extra allowed `Origin` (localhost origins are always allowed) |
| `inspect` | Start every child, list tools and compare definition size, direct versus routed |
| `--quiet` | No logs on stderr |

### Development

```bash
npm install
npm run lint
npm test
```

## License

MIT, see [LICENSE](LICENSE).
