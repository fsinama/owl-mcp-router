import { readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";

export interface ChildServerConfig {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd?: string;
  /** Short description shown by discover_tools before the server is started. */
  description?: string;
  /** Extra words that help discover_tools route queries to this server. */
  keywords: string[];
  disabled: boolean;
  /** Stop the child after this many idle milliseconds (0 keeps it running). */
  idleTimeoutMs: number;
  /** Maximum time for the child to answer initialize and each request. */
  requestTimeoutMs: number;
}

export interface RouterConfig {
  servers: Record<string, ChildServerConfig>;
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

/** Expands ${VAR} and ${VAR:-default} from the given environment. */
export function expandEnv(value: string, env: NodeJS.ProcessEnv = process.env): string {
  return value.replace(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g,
    (_m, name: string, fallback?: string) => {
      const v = env[name];
      if (v !== undefined && v !== "") return v;
      if (fallback !== undefined) return fallback;
      throw new ConfigError(`Environment variable ${name} is not set`);
    },
  );
}

function stringArray(value: unknown, where: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
    throw new ConfigError(`${where} must be an array of strings`);
  }
  return value as string[];
}

/**
 * Parses a configuration object. Accepts the common `{ "mcpServers": { ... } }`
 * layout used by MCP clients, or `{ "servers": { ... } }`.
 */
export function parseConfig(
  raw: unknown,
  baseDir = process.cwd(),
  env: NodeJS.ProcessEnv = process.env,
): RouterConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new ConfigError("Configuration must be a JSON object");
  const obj = raw as Record<string, unknown>;
  const entries = obj.mcpServers ?? obj.servers;
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) {
    throw new ConfigError("Configuration must contain an 'mcpServers' object");
  }
  const servers: Record<string, ChildServerConfig> = {};
  for (const [name, value] of Object.entries(entries as Record<string, unknown>)) {
    if (!/^[A-Za-z0-9_.-]+$/.test(name))
      throw new ConfigError(`Server name '${name}' may only use letters, digits, '.', '_' and '-'`);
    if (!value || typeof value !== "object")
      throw new ConfigError(`Server '${name}' must be an object`);
    const v = value as Record<string, unknown>;
    if (typeof v.command !== "string" || !v.command.trim()) {
      if (typeof v.url === "string")
        throw new ConfigError(
          `Server '${name}': remote 'url' servers are not supported, use a stdio 'command'`,
        );
      throw new ConfigError(`Server '${name}' needs a 'command'`);
    }
    const envEntries = v.env ?? {};
    if (typeof envEntries !== "object" || Array.isArray(envEntries))
      throw new ConfigError(`Server '${name}': 'env' must be an object`);
    const childEnv: Record<string, string> = {};
    for (const [k, val] of Object.entries(envEntries as Record<string, unknown>)) {
      childEnv[k] = expandEnv(String(val), env);
    }
    const server: ChildServerConfig = {
      command: expandEnv(v.command, env),
      args: stringArray(v.args, `Server '${name}': 'args'`).map((a) => expandEnv(a, env)),
      env: childEnv,
      keywords: stringArray(v.keywords, `Server '${name}': 'keywords'`),
      disabled: v.disabled === true,
      idleTimeoutMs: typeof v.idleTimeoutMs === "number" ? v.idleTimeoutMs : 10 * 60_000,
      requestTimeoutMs: typeof v.requestTimeoutMs === "number" ? v.requestTimeoutMs : 60_000,
    };
    if (typeof v.cwd === "string") server.cwd = isAbsolute(v.cwd) ? v.cwd : resolve(baseDir, v.cwd);
    if (typeof v.description === "string") server.description = v.description;
    servers[name] = server;
  }
  return { servers };
}

export function loadConfig(path: string, env: NodeJS.ProcessEnv = process.env): RouterConfig {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new ConfigError(`Cannot read configuration file ${path}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new ConfigError(`Invalid JSON in ${path}: ${(error as Error).message}`);
  }
  return parseConfig(raw, dirname(resolve(path)), env);
}
