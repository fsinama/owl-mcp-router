import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { McpServer } from "./mcp.ts";

export interface HttpOptions {
  host?: string;
  port?: number;
  /** Extra origins allowed to call the server (localhost origins are always allowed). */
  allowedOrigins?: string[];
  maxBodyBytes?: number;
  log?: (message: string) => void;
}

export interface RunningHttpServer {
  url: string;
  close: () => Promise<void>;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function originAllowed(origin: string | undefined, allowed: string[]): boolean {
  if (!origin) return true;
  if (allowed.includes(origin)) return true;
  try {
    return LOCAL_HOSTS.has(new URL(origin).hostname);
  } catch {
    return false;
  }
}

function readBody(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function send(res: ServerResponse, status: number, body?: unknown): void {
  if (body === undefined) {
    res.writeHead(status).end();
    return;
  }
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

/**
 * Serves an MCP server over HTTP with two transports:
 * - Streamable HTTP (stateless, JSON responses) at POST /mcp
 * - Legacy HTTP+SSE: GET /sse opens the stream, POST /messages?sessionId=... sends messages
 */
export function startHttpServer(
  mcp: McpServer,
  options: HttpOptions = {},
): Promise<RunningHttpServer> {
  const host = options.host ?? "127.0.0.1";
  const limit = options.maxBodyBytes ?? 4 * 1024 * 1024;
  const allowed = options.allowedOrigins ?? [];
  const log = options.log ?? (() => {});
  const sessions = new Map<string, ServerResponse>();

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (!originAllowed(req.headers.origin, allowed)) {
        send(res, 403, { error: "Origin not allowed" });
        return;
      }
      if (req.method === "GET" && url.pathname === "/health") {
        send(res, 200, { status: "ok", sessions: sessions.size });
        return;
      }
      if (req.method === "GET" && url.pathname === "/sse") {
        const id = randomUUID();
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
        });
        res.write(`event: endpoint\ndata: /messages?sessionId=${id}\n\n`);
        sessions.set(id, res);
        const heartbeat = setInterval(() => res.write(": ping\n\n"), 15_000);
        heartbeat.unref();
        req.on("close", () => {
          clearInterval(heartbeat);
          sessions.delete(id);
        });
        log(`sse session ${id} opened`);
        return;
      }
      if (req.method === "POST" && url.pathname === "/messages") {
        const stream = sessions.get(url.searchParams.get("sessionId") ?? "");
        if (!stream) {
          send(res, 404, { error: "Unknown session" });
          return;
        }
        const body = await readBody(req, limit);
        send(res, 202);
        const response = await mcp.handleRaw(body);
        if (response) stream.write(`event: message\ndata: ${JSON.stringify(response)}\n\n`);
        return;
      }
      if (url.pathname === "/mcp") {
        if (req.method !== "POST") {
          res.writeHead(405, { allow: "POST" }).end();
          return;
        }
        const body = await readBody(req, limit);
        const response = await mcp.handleRaw(body);
        if (response) send(res, 200, response);
        else send(res, 202);
        return;
      }
      send(res, 404, { error: "Not found" });
    })().catch((error: Error) => {
      if (!res.headersSent)
        send(res, error.message.includes("too large") ? 413 : 500, { error: error.message });
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 3333, host, () => {
      const address = server.address() as AddressInfo;
      const shownHost = address.family === "IPv6" ? `[${address.address}]` : address.address;
      resolve({
        url: `http://${shownHost}:${address.port}`,
        close: () =>
          new Promise<void>((done) => {
            for (const stream of sessions.values()) stream.end();
            sessions.clear();
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
}
