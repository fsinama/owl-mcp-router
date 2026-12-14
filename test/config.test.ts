import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { ConfigError, expandEnv, loadConfig, parseConfig } from "../src/config.ts";
import { writeConfigFile } from "./helpers.ts";

describe("config", () => {
  it("parses mcpServers entries with defaults", () => {
    const config = parseConfig(
      { mcpServers: { git: { command: "uvx", args: ["mcp-server-git"], cwd: "repo" } } },
      "/base",
    );
    assert.deepEqual(config.servers.git, {
      command: "uvx",
      args: ["mcp-server-git"],
      env: {},
      keywords: [],
      disabled: false,
      idleTimeoutMs: 600000,
      requestTimeoutMs: 60000,
      cwd: "/base/repo",
    });
  });

  it("expands environment variables with defaults", () => {
    // biome-ignore-start lint/suspicious/noTemplateCurlyInString: testing literal ${VAR} placeholders
    const env = { TOKEN: "abc", EMPTY: "" };
    assert.equal(expandEnv("Bearer ${TOKEN}", env), "Bearer abc");
    assert.equal(expandEnv("${EMPTY:-fallback}", env), "fallback");
    assert.throws(() => expandEnv("${MISSING}", env), /MISSING is not set/);
    const config = parseConfig(
      { servers: { s: { command: "x", env: { KEY: "${TOKEN}" } } } },
      "/",
      env,
    );
    assert.equal(config.servers.s?.env.KEY, "abc");
    // biome-ignore-end lint/suspicious/noTemplateCurlyInString: testing literal ${VAR} placeholders
  });

  it("rejects invalid configurations", () => {
    assert.throws(() => parseConfig([]), ConfigError);
    assert.throws(() => parseConfig({}), /mcpServers/);
    assert.throws(
      () => parseConfig({ mcpServers: { "bad name": { command: "x" } } }),
      /may only use/,
    );
    assert.throws(() => parseConfig({ mcpServers: { s: { url: "https://x" } } }), /not supported/);
    assert.throws(
      () => parseConfig({ mcpServers: { s: { command: "x", args: [1] } } }),
      /array of strings/,
    );
    assert.throws(
      () => parseConfig({ mcpServers: { s: { command: "x", env: [] } } }),
      /'env' must be an object/,
    );
  });

  it("loads files and reports unreadable or invalid ones", () => {
    const file = writeConfigFile();
    assert.deepEqual(Object.keys(loadConfig(file).servers), ["math", "weather", "hidden"]);
    assert.throws(() => loadConfig(join(file, "..", "missing.json")), /Cannot read/);
    const bad = join(file, "..", "bad.json");
    writeFileSync(bad, "{ nope");
    assert.throws(() => loadConfig(bad), /Invalid JSON/);
  });
});
