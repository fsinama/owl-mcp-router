import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseConfig, type RouterConfig } from "../src/config.ts";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fixtures = join(root, "test", "fixtures");

export const rawConfig = {
  mcpServers: {
    math: {
      command: process.execPath,
      args: [join(fixtures, "sdk-server.ts")],
      description: "Arithmetic",
      keywords: ["calculator"],
    },
    weather: {
      command: process.execPath,
      args: [join(fixtures, "raw-server.ts")],
      description: "Weather and process utilities",
      requestTimeoutMs: 3000,
    },
    hidden: { command: "does-not-matter", disabled: true },
  },
};

export function testConfig(overrides: Record<string, Record<string, unknown>> = {}): RouterConfig {
  const servers = structuredClone(rawConfig.mcpServers) as Record<string, Record<string, unknown>>;
  for (const [name, value] of Object.entries(overrides))
    servers[name] = { ...servers[name], ...value };
  return parseConfig({ mcpServers: servers }, root);
}

export function writeConfigFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "owl-router-"));
  const file = join(dir, "mcp-servers.json");
  writeFileSync(file, JSON.stringify(rawConfig));
  return file;
}

export function textOf(result: { content: unknown }): string {
  const content = result.content as Array<{ type: string; text?: string }>;
  return content.map((c) => c.text ?? "").join("");
}
