import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, test } from "node:test";
import { ProviderManager } from "../src/providers.ts";
import type { RuntimeProviderInput } from "../src/types.ts";

const servers: Server[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  })));
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function discover(input: Omit<RuntimeProviderInput, "baseUrl"> & { baseUrl?: string }, response: unknown) {
  let request: { url?: string; headers?: Record<string, string | string[] | undefined> } = {};
  const server = createServer((req, res) => {
    request = { url: req.url, headers: req.headers };
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(response));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address === "object");
  const botDir = mkdtempSync(path.resolve(process.cwd(), "../../.tmp", "sbot-provider-test-"));
  tempDirs.push(botDir);
  const manager = new ProviderManager({ botId: "test", botDir, logger: { debug() {}, info() {}, warn() {}, error() {} } });
  await manager.init([{ ...input, baseUrl: `http://127.0.0.1:${address.port}` }]);
  const models = await manager.fetchProviderModels(input.id);
  return { models, request };
}

function provider(api: string, extra: Partial<RuntimeProviderInput> = {}): RuntimeProviderInput {
  return {
    id: "provider",
    name: "Test provider",
    preset: "custom",
    api,
    baseUrl: "",
    headers: [],
    authMethod: "api_key",
    apiKey: "test-key",
    loginState: "idle",
    models: [],
    ...extra,
  };
}

test("discovers OpenAI-compatible models with custom headers and bearer auth", async () => {
  const { models, request } = await discover(provider("openai-completions", {
    headers: [{ name: "x-tenant", value: "tenant-a" }],
  }), { data: [{ id: "gpt-z" }, { id: "gpt-a", name: "GPT A" }, { id: "gpt-z" }] });
  assert.equal(request.url, "/models");
  assert.equal(request.headers?.authorization, "Bearer test-key");
  assert.equal(request.headers?.["x-tenant"], "tenant-a");
  assert.deepEqual(models, [{ id: "gpt-a" }, { id: "gpt-z" }]);
});

test("uses Anthropic model endpoint and key headers", async () => {
  const { models, request } = await discover(provider("anthropic-messages"), {
    data: [{ id: "claude-3", display_name: "Claude 3" }],
  });
  assert.equal(request.url, "/v1/models");
  assert.equal(request.headers?.["x-api-key"], "test-key");
  assert.equal(request.headers?.["anthropic-version"], "2023-06-01");
  assert.deepEqual(models, [{ id: "claude-3", name: "Claude 3" }]);
});

test("uses Google Generative AI endpoint and strips resource prefix", async () => {
  const { models, request } = await discover(provider("google-generative-ai"), {
    models: [{ name: "models/gemini-flash", displayName: "Gemini Flash" }],
  });
  assert.equal(request.url, "/v1beta/models?pageSize=1000");
  assert.equal(request.headers?.["x-goog-api-key"], "test-key");
  assert.deepEqual(models, [{ id: "gemini-flash", name: "Gemini Flash" }]);
});

test("reports upstream HTTP failures without returning credentials", async () => {
  const server = createServer((_req, res) => {
    res.statusCode = 401;
    res.end("unauthorized");
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address === "object");
  const botDir = mkdtempSync(path.resolve(process.cwd(), "../../.tmp", "sbot-provider-test-"));
  tempDirs.push(botDir);
  const manager = new ProviderManager({ botId: "test", botDir, logger: { debug() {}, info() {}, warn() {}, error() {} } });
  await manager.init([provider("openai-completions", { baseUrl: `http://127.0.0.1:${address.port}` })]);
  await assert.rejects(manager.fetchProviderModels("provider"), /模型列表接口返回 401/u);
});
