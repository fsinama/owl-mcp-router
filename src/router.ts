import { ChildError, type RemoteTool, StdioMcpClient } from "./client.ts";
import type { RouterConfig } from "./config.ts";
import type { ToolResult } from "./mcp.ts";

export type ServerStatus = "stopped" | "starting" | "running" | "failed";

export interface ServerSummary {
  name: string;
  description?: string;
  keywords: string[];
  status: ServerStatus;
  /** Known once the server has been started at least once. */
  toolCount?: number;
  error?: string;
}

export interface ToolSummary {
  server: string;
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  score?: number;
}

export interface DiscoverOptions {
  server?: string;
  query?: string;
  includeSchemas?: boolean;
  limit?: number;
}

export interface DiscoverResult {
  servers?: ServerSummary[];
  tools?: ToolSummary[];
  errors?: Array<{ server: string; error: string }>;
}

interface ServerState {
  client: StdioMcpClient | undefined;
  starting: Promise<StdioMcpClient> | undefined;
  tools: RemoteTool[] | undefined;
  status: ServerStatus;
  error: string | undefined;
  idleTimer: NodeJS.Timeout | undefined;
}

export class RouterError extends Error {
  override name = "RouterError";
}

function words(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1);
}

/** Scores a tool against a free-text query by weighted word overlap. */
export function scoreTool(
  query: string,
  server: string,
  tool: RemoteTool,
  keywords: string[] = [],
): number {
  const q = new Set(words(query));
  if (!q.size) return 0;
  const fields: Array<[string[], number]> = [
    [words(tool.name), 3],
    [words(server), 2],
    [keywords.flatMap(words), 2],
    [words(tool.description ?? ""), 1],
  ];
  let score = 0;
  for (const term of q) {
    for (const [list, weight] of fields) {
      if (list.includes(term)) score += weight;
      else if (term.length >= 4 && list.some((w) => w.startsWith(term) || term.startsWith(w)))
        score += weight / 2;
    }
  }
  return score;
}

/** Lazily starts child MCP servers and forwards discovery and calls to them. */
export class Router {
  private readonly states = new Map<string, ServerState>();
  readonly config: RouterConfig;
  private log: (message: string) => void;

  constructor(config: RouterConfig, log: (message: string) => void = () => {}) {
    this.config = config;
    this.log = log;
    for (const name of Object.keys(config.servers)) {
      this.states.set(name, {
        client: undefined,
        starting: undefined,
        tools: undefined,
        status: "stopped",
        error: undefined,
        idleTimer: undefined,
      });
    }
  }

  serverNames(): string[] {
    return Object.keys(this.config.servers).filter((n) => !this.config.servers[n]?.disabled);
  }

  summaries(): ServerSummary[] {
    return this.serverNames().map((name) => {
      const cfg = this.config.servers[name];
      const state = this.states.get(name);
      const summary: ServerSummary = {
        name,
        keywords: cfg?.keywords ?? [],
        status: state?.status ?? "stopped",
      };
      if (cfg?.description) summary.description = cfg.description;
      if (state?.tools) summary.toolCount = state.tools.length;
      if (state?.error) summary.error = state.error;
      return summary;
    });
  }

  private state(name: string): ServerState {
    const cfg = this.config.servers[name];
    const state = this.states.get(name);
    if (!cfg || !state || cfg.disabled) {
      throw new RouterError(
        `Unknown server '${name}'. Available: ${this.serverNames().join(", ") || "none"}`,
      );
    }
    return state;
  }

  private touch(name: string, state: ServerState): void {
    const timeout = this.config.servers[name]?.idleTimeoutMs ?? 0;
    if (state.idleTimer) clearTimeout(state.idleTimer);
    if (timeout > 0) {
      state.idleTimer = setTimeout(() => {
        this.log(`stopping idle server '${name}'`);
        void this.stop(name);
      }, timeout);
      state.idleTimer.unref();
    }
  }

  /** Returns a running client for the server, starting it on first use. */
  async ensure(name: string): Promise<StdioMcpClient> {
    const state = this.state(name);
    if (state.client?.running) {
      this.touch(name, state);
      return state.client;
    }
    if (!state.starting) {
      const cfg = this.config.servers[name];
      if (!cfg) throw new RouterError(`Unknown server '${name}'`);
      state.status = "starting";
      this.log(`starting server '${name}'`);
      const client = new StdioMcpClient(name, cfg);
      state.starting = (async () => {
        try {
          await client.start();
          client.whenExited(() => {
            if (state.client === client) {
              state.client = undefined;
              state.status = "stopped";
            }
          });
          state.client = client;
          state.tools = await client.listTools();
          state.status = "running";
          state.error = undefined;
          return client;
        } catch (error) {
          state.status = "failed";
          state.error = (error as Error).message;
          await client.close(500).catch(() => {});
          throw error;
        } finally {
          state.starting = undefined;
        }
      })();
    }
    const client = await state.starting;
    this.touch(name, state);
    return client;
  }

  async tools(name: string, refresh = false): Promise<RemoteTool[]> {
    const client = await this.ensure(name);
    const state = this.state(name);
    if (refresh || !state.tools) state.tools = await client.listTools();
    return state.tools;
  }

  async discover(options: DiscoverOptions = {}): Promise<DiscoverResult> {
    const includeSchemas = options.includeSchemas ?? true;
    const limit = options.limit ?? 20;
    const toSummary = (server: string, tool: RemoteTool, score?: number): ToolSummary => {
      const s: ToolSummary = { server, name: tool.name };
      if (tool.description) s.description = tool.description;
      if (includeSchemas) s.inputSchema = tool.inputSchema;
      if (score !== undefined) s.score = score;
      return s;
    };

    if (options.server) {
      const tools = await this.tools(options.server);
      if (!options.query)
        return { tools: tools.map((t) => toSummary(options.server as string, t)) };
      // Within one server, rank on tool names and descriptions only.
      return {
        tools: tools
          .map((t) => ({ t, score: scoreTool(options.query as string, "", t) }))
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, limit)
          .map((x) => toSummary(options.server as string, x.t, x.score)),
      };
    }

    if (!options.query) return { servers: this.summaries() };

    const errors: Array<{ server: string; error: string }> = [];
    const ranked: ToolSummary[] = [];
    await Promise.all(
      this.serverNames().map(async (server) => {
        try {
          const cfg = this.config.servers[server];
          for (const tool of await this.tools(server)) {
            const score = scoreTool(options.query as string, server, tool, cfg?.keywords);
            if (score > 0) ranked.push(toSummary(server, tool, score));
          }
        } catch (error) {
          errors.push({ server, error: (error as Error).message });
        }
      }),
    );
    ranked.sort(
      (a, b) =>
        (b.score ?? 0) - (a.score ?? 0) ||
        a.server.localeCompare(b.server) ||
        a.name.localeCompare(b.name),
    );
    const result: DiscoverResult = { tools: ranked.slice(0, limit) };
    if (errors.length) result.errors = errors;
    return result;
  }

  /** Forwards a tool call; restarts the child once if it died since the last call. */
  async call(
    server: string,
    tool: string,
    args: Record<string, unknown> = {},
  ): Promise<ToolResult> {
    const tools = await this.tools(server);
    if (!tools.some((t) => t.name === tool)) {
      throw new RouterError(
        `Server '${server}' has no tool '${tool}'. Available: ${tools.map((t) => t.name).join(", ") || "none"}`,
      );
    }
    try {
      return await (await this.ensure(server)).callTool(tool, args);
    } catch (error) {
      if (!(error instanceof ChildError) || this.state(server).client?.running) throw error;
      this.log(`server '${server}' stopped during a call, restarting`);
      return (await this.ensure(server)).callTool(tool, args);
    }
  }

  async stop(name: string): Promise<void> {
    const state = this.states.get(name);
    if (!state) return;
    if (state.idleTimer) clearTimeout(state.idleTimer);
    state.idleTimer = undefined;
    const client = state.client;
    state.client = undefined;
    if (state.status !== "failed") state.status = "stopped";
    await client?.close();
  }

  async close(): Promise<void> {
    await Promise.all([...this.states.keys()].map((name) => this.stop(name)));
  }
}
