import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { ChildServerConfig } from "./config.ts";
import { type JsonRpcMessage, SUPPORTED_PROTOCOL_VERSIONS, type ToolResult } from "./mcp.ts";

export interface RemoteTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  [key: string]: unknown;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export class ChildError extends Error {
  override name = "ChildError";
}

/** MCP client for one child server spoken to over stdio. */
export class StdioMcpClient {
  private child: ChildProcessWithoutNullStreams | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private stderrTail = "";
  serverInfo: { name?: string; version?: string } = {};
  protocolVersion = "";
  readonly name: string;
  readonly config: ChildServerConfig;
  private onExit: ((code: number | null) => void) | undefined;

  constructor(name: string, config: ChildServerConfig) {
    this.name = name;
    this.config = config;
  }

  get running(): boolean {
    return this.child !== undefined && this.child.exitCode === null && !this.child.killed;
  }

  /** Registers a callback invoked when the child process exits. */
  whenExited(callback: (code: number | null) => void): void {
    this.onExit = callback;
  }

  /** Spawns the child and performs the initialize handshake. */
  async start(): Promise<void> {
    const options: Parameters<typeof spawn>[2] = {
      env: { ...process.env, ...this.config.env },
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
    };
    if (this.config.cwd) options.cwd = this.config.cwd;
    const child = spawn(
      this.config.command,
      this.config.args,
      options,
    ) as ChildProcessWithoutNullStreams;
    this.child = child;
    const spawned = new Promise<void>((resolve, reject) => {
      child.once("spawn", () => resolve());
      child.once("error", (error) =>
        reject(new ChildError(`Cannot start '${this.name}': ${error.message}`)),
      );
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-2000);
    });
    createInterface({ input: child.stdout, crlfDelay: Number.POSITIVE_INFINITY }).on(
      "line",
      (line) => this.receive(line),
    );
    child.on("exit", (code) => {
      const detail = this.stderrTail.trim()
        ? `: ${this.stderrTail.trim().split("\n").slice(-3).join(" | ")}`
        : "";
      this.failAll(new ChildError(`Server '${this.name}' exited with code ${code}${detail}`));
      this.child = undefined;
      this.onExit?.(code);
    });
    await spawned;
    const init = (await this.request("initialize", {
      protocolVersion: SUPPORTED_PROTOCOL_VERSIONS[0],
      capabilities: {},
      clientInfo: { name: "owl-mcp-router", version: "0.1.0" },
    })) as { protocolVersion?: string; serverInfo?: { name?: string; version?: string } };
    this.protocolVersion = init.protocolVersion ?? "";
    this.serverInfo = init.serverInfo ?? {};
    this.notify("notifications/initialized");
  }

  private receive(line: string): void {
    if (!line.trim()) return;
    let message: JsonRpcMessage;
    try {
      message = JSON.parse(line) as JsonRpcMessage;
    } catch {
      return;
    }
    if (message.method && message.id !== undefined && message.id !== null) {
      // Server-to-client request (sampling, roots, elicitation): not supported by the router.
      this.send({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32601, message: `owl-mcp-router does not support ${message.method}` },
      });
      return;
    }
    if (typeof message.id !== "number") return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.error) pending.reject(new ChildError(`${this.name}: ${message.error.message}`));
    else pending.resolve(message.result);
  }

  private send(message: JsonRpcMessage): void {
    if (!this.child) throw new ChildError(`Server '${this.name}' is not running`);
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  notify(method: string, params?: Record<string, unknown>): void {
    const message: JsonRpcMessage = { jsonrpc: "2.0", method };
    if (params) message.params = params;
    this.send(message);
  }

  request(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new ChildError(
            `Server '${this.name}' did not answer ${method} within ${this.config.requestTimeoutMs} ms`,
          ),
        );
      }, this.config.requestTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.send({ jsonrpc: "2.0", id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error as Error);
      }
    });
  }

  /** Lists every tool, following pagination cursors. */
  async listTools(): Promise<RemoteTool[]> {
    const tools: RemoteTool[] = [];
    let cursor: string | undefined;
    do {
      const page = (await this.request("tools/list", cursor ? { cursor } : {})) as {
        tools?: RemoteTool[];
        nextCursor?: string;
      };
      tools.push(...(page.tools ?? []));
      cursor = page.nextCursor;
    } while (cursor);
    return tools;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    return (await this.request("tools/call", { name, arguments: args })) as ToolResult;
  }

  private failAll(error: Error): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(error);
      this.pending.delete(id);
    }
  }

  /** Closes stdin, then terminates the child if it does not exit promptly. */
  async close(graceMs = 2000): Promise<void> {
    const child = this.child;
    if (!child || child.pid === undefined || child.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      const kill = setTimeout(() => {
        child.kill("SIGKILL");
        setTimeout(resolve, 200).unref();
      }, graceMs);
      child.once("exit", () => {
        clearTimeout(kill);
        resolve();
      });
      child.stdin.end();
      setTimeout(() => {
        if (child.exitCode === null) child.kill("SIGTERM");
      }, graceMs / 2).unref();
    });
  }
}
