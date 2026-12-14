import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadConfig } from "./config.ts";
import { startHttpServer } from "./http.ts";
import { Router } from "./router.ts";
import { createRouterServer, VERSION } from "./server.ts";

const HELP = `Usage: owl-mcp-router [command] [options]

Commands:
  serve (default)   Run the router as an MCP server
  inspect           Start every child server, list its tools and compare context cost

Options:
  -c, --config <path>     Configuration file (default: ./mcp-servers.json or $OWL_MCP_ROUTER_CONFIG)
  -t, --transport <name>  stdio (default) or http (Streamable HTTP at /mcp and SSE at /sse)
  -p, --port <port>       HTTP port (default 3333)
      --host <host>       HTTP host (default 127.0.0.1)
      --allow-origin <o>  Extra allowed Origin for HTTP requests (repeatable)
      --quiet             Do not log to stderr
  -h, --help              Show this help
  -v, --version           Show the version
`;

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export async function main(argv: string[]): Promise<number> {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        config: { type: "string", short: "c" },
        transport: { type: "string", short: "t", default: "stdio" },
        port: { type: "string", short: "p", default: "3333" },
        host: { type: "string", default: "127.0.0.1" },
        "allow-origin": { type: "string", multiple: true },
        quiet: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
        version: { type: "boolean", short: "v", default: false },
      },
    });
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (values.version) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  const command = positionals[0] ?? "serve";
  const log = values.quiet
    ? () => {}
    : (m: string) => process.stderr.write(`[owl-mcp-router] ${m}\n`);
  const configPath = resolve(
    (values.config as string | undefined) ??
      process.env.OWL_MCP_ROUTER_CONFIG ??
      "mcp-servers.json",
  );
  if (!existsSync(configPath)) {
    process.stderr.write(`Configuration file not found: ${configPath}\n`);
    return 2;
  }
  let router: Router;
  try {
    router = new Router(loadConfig(configPath), log);
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    return 2;
  }

  if (command === "inspect") {
    let full = 0;
    let failed = 0;
    for (const name of router.serverNames()) {
      try {
        const tools = await router.tools(name);
        const cost = estimateTokens(JSON.stringify(tools));
        full += cost;
        process.stdout.write(
          `${name}: ${tools.length} tools, about ${cost} tokens of definitions\n`,
        );
        for (const t of tools)
          process.stdout.write(
            `  - ${t.name}${t.description ? `: ${t.description.split("\n")[0]}` : ""}\n`,
          );
      } catch (error) {
        failed++;
        process.stdout.write(`${name}: failed to start (${(error as Error).message})\n`);
      }
    }
    const routed = estimateTokens(JSON.stringify(createRouterServer(router).listTools()));
    process.stdout.write(
      `\nDirect exposure: about ${full} tokens. Through owl-mcp-router: about ${routed} tokens.\n`,
    );
    await router.close();
    return failed ? 1 : 0;
  }
  if (command !== "serve") {
    process.stderr.write(`Unknown command '${command}'\n\n${HELP}`);
    return 2;
  }

  const mcp = createRouterServer(router);
  const shutdown = async () => {
    await router.close();
  };
  if (values.transport === "http") {
    const port = Number(values.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      process.stderr.write("--port must be an integer between 0 and 65535\n");
      return 2;
    }
    const http = await startHttpServer(mcp, {
      host: String(values.host),
      port,
      allowedOrigins: (values["allow-origin"] as string[] | undefined) ?? [],
      log,
    });
    log(`listening on ${http.url} (Streamable HTTP: /mcp, SSE: /sse)`);
    await new Promise<void>((done) => {
      const stop = () => {
        void http
          .close()
          .then(shutdown)
          .then(() => done());
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
    return 0;
  }
  if (values.transport !== "stdio") {
    process.stderr.write(
      `Unknown transport '${String(values.transport)}' (expected stdio or http)\n`,
    );
    return 2;
  }
  log(`routing ${router.serverNames().length} servers over stdio`);
  await mcp.connectStdio();
  await shutdown();
  return 0;
}
