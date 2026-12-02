import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as tick } from "node:timers/promises";

const home = await mkdtemp(join(tmpdir(), "rurout-v2-image-test-"));
const previousHome = process.env.HOME;
const previousTmp = process.env.TMPDIR;
process.env.HOME = home;
process.env.TMPDIR = home;
const { default: plugin } = await import("../dist/index.js");
const { imageModelIDs, runImageTool } = await import("../dist/image-tool.js");
const realFetch = globalThis.fetch;
let cleanup;

afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  globalThis.fetch = realFetch;
});

after(async () => {
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  if (previousTmp === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = previousTmp;
  await rm(home, { recursive: true, force: true });
});

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const JPEG = Buffer.from("ffd8ffe000104a464946", "hex");

async function project() {
  return mkdtemp(join(home, "project-"));
}

function deps(directory, models = ["gpt-image-2", "grok-imagine-image"]) {
  return {
    directory,
    getKey: async () => "image-test-key",
    getBaseURL: () => "https://images.invalid/v1/",
    getModels: () => models,
    now: () => 1700000000000,
  };
}

function imageResponse(bytes) {
  return new Response(JSON.stringify({ data: [{ b64_json: bytes.toString("base64") }] }));
}

test("generation sends only the given options and saves the image in the project", async () => {
  const dir = await project();
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return imageResponse(PNG);
  };
  const result = await runImageTool(deps(dir), { prompt: "a lighthouse", model: "grok-imagine-image" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://images.invalid/v1/images/generations");
  assert.equal(calls[0].init.headers.Authorization, "Bearer image-test-key");
  // Regression: size=1024x1024 and quality=auto were always sent, which
  // models with other accepted values rejected.
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    model: "grok-imagine-image",
    prompt: "a lighthouse",
    response_format: "b64_json",
  });
  assert.equal(result.metadata.error, undefined);
  assert.equal(result.metadata.path, "rurout-image-1700000000000.png");
  assert.deepEqual(await readFile(join(dir, "rurout-image-1700000000000.png")), PNG);
  const file = result.content.find((part) => part.type === "file");
  assert.equal(file.mime, "image/png");
  assert.equal(file.uri, `data:image/png;base64,${PNG.toString("base64")}`);
});

test("size and quality are forwarded when the agent sets them", async () => {
  const dir = await project();
  let body;
  globalThis.fetch = async (_url, init) => {
    body = JSON.parse(init.body);
    return imageResponse(PNG);
  };
  await runImageTool(deps(dir), { prompt: "x", model: "gpt-image-2", size: "1536x1024", quality: "high", output_path: "art/hero.png" });
  assert.equal(body.size, "1536x1024");
  assert.equal(body.quality, "high");
  assert.deepEqual(await readFile(join(dir, "art", "hero.png")), PNG);
});

test("edits upload the project images as image[] parts", async () => {
  const dir = await project();
  await mkdir(join(dir, "assets"));
  await writeFile(join(dir, "assets", "logo.png"), PNG);
  await writeFile(join(dir, "photo.jpg"), JPEG);
  let request;
  globalThis.fetch = async (url, init) => {
    request = { url, form: init.body, headers: init.headers };
    return imageResponse(PNG);
  };
  const result = await runImageTool(deps(dir), {
    prompt: "put the logo on the photo",
    model: "gpt-image-2",
    images: ["assets/logo.png", "photo.jpg"],
    output_path: "out.png",
  });
  assert.equal(result.metadata.error, undefined);
  assert.equal(request.url, "https://images.invalid/v1/images/edits");
  assert.equal(request.headers["Content-Type"], undefined);
  assert.equal(request.form.get("model"), "gpt-image-2");
  assert.equal(request.form.get("prompt"), "put the logo on the photo");
  assert.equal(request.form.get("response_format"), "b64_json");
  assert.equal(request.form.get("size"), null);
  const parts = request.form.getAll("image[]");
  assert.deepEqual(parts.map((p) => [p.name, p.type]), [["logo.png", "image/png"], ["photo.jpg", "image/jpeg"]]);
  assert.deepEqual(Buffer.from(await parts[1].arrayBuffer()), JPEG);
  assert.match(result.content[0].text, /edited image to out\.png/);
});

test("unknown or missing models fail before any request and list the choices", async () => {
  const dir = await project();
  let calls = 0;
  globalThis.fetch = async () => { calls++; return imageResponse(PNG); };
  const unknown = await runImageTool(deps(dir), { prompt: "x", model: "dall-e-3" });
  assert.equal(unknown.metadata.error, true);
  assert.match(unknown.content[0].text, /Use one of: gpt-image-2, grok-imagine-image/);
  const none = await runImageTool(deps(dir, []), { prompt: "x", model: "gpt-image-2" });
  assert.equal(none.metadata.error, true);
  assert.match(none.content[0].text, /No image models/);
  assert.equal(calls, 0);
});

test("paths outside the project are refused for sources and results", async () => {
  const dir = await project();
  const outside = await project();
  await writeFile(join(outside, "secret.png"), PNG);
  await symlink(outside, join(dir, "link"));
  let calls = 0;
  globalThis.fetch = async () => { calls++; return imageResponse(PNG); };
  for (const input of [
    { images: ["../secret.png"] },
    { images: [join(outside, "secret.png")] },
    { images: ["link/secret.png"] },
    { output_path: "../escape.png" },
    { output_path: "link/escape.png" },
    { images: ["notes.txt"] },
  ]) {
    const result = await runImageTool(deps(dir), { prompt: "x", model: "gpt-image-2", ...input });
    assert.equal(result.metadata.error, true, JSON.stringify(input));
  }
  assert.equal(calls, 0);
});

test("the file extension follows the format the model returned", async () => {
  const dir = await project();
  globalThis.fetch = async () => imageResponse(JPEG);
  const result = await runImageTool(deps(dir), { prompt: "x", model: "gpt-image-2", output_path: "cover.png" });
  assert.equal(result.metadata.path, "cover.jpg");
  assert.equal(result.metadata.mime, "image/jpeg");
  assert.deepEqual(await readFile(join(dir, "cover.jpg")), JPEG);
});

test("gateway errors are reported with their message", async () => {
  const dir = await project();
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: "insufficient balance" } }), { status: 402 });
  const result = await runImageTool(deps(dir), { prompt: "x", model: "gpt-image-2" });
  assert.equal(result.metadata.error, true);
  assert.equal(result.content[0].text, "RuRout rejected the image request (HTTP 402): insufficient balance");
});

test("image model IDs come from the image output modality only", () => {
  assert.deepEqual(imageModelIDs([
    { id: "gpt-image-2", capabilities: { output: ["image"] } },
    { id: "grok-imagine-video", capabilities: { output: ["video"] } },
    { id: "claude-sonnet-5-5", capabilities: { output: ["text"] } },
    { id: "grok-imagine-image", capabilities: { output: ["image"] } },
  ]), ["gpt-image-2", "grok-imagine-image"]);
});

test("the plugin registers the tool with the key's image models and refreshes it", async () => {
  const dir = await project();
  let entries = [
    { id: "claude-sonnet-5-5", output_modalities: ["text"] },
    { id: "gpt-image-2", output_modalities: ["image"] },
    { id: "grok-imagine-video", output_modalities: ["video"] },
  ];
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/models")) return new Response(JSON.stringify({ data: entries }));
    return imageResponse(PNG);
  };
  let provider;
  let providerTransform;
  let toolTransform;
  let tool;
  let toolReloads = 0;
  const providerEditor = {
    get: () => provider,
    remove: () => { provider = undefined; },
    add: (entry) => { provider = { provider: entry.info, sourceConnection: entry.sourceConnection, models: entry.models }; },
    update: (_id, update) => update(provider.provider),
    models: { set: (_id, models) => { provider.models = models; } },
  };
  const toolEditor = { add: (entry) => { tool = entry; } };
  let pending;
  const ctx = {
    options: { baseURL: "https://images.invalid/v1" },
    location: { directory: dir },
    integration: {
      transform: async () => {},
      connection: {
        active: async () => ({ type: "key", id: "plugin-image-key" }),
        resolve: async (connection) => ({ type: "key", key: connection.id }),
      },
    },
    provider: {
      transform: async (callback) => { providerTransform = callback; callback(providerEditor); },
      reload: async () => { providerTransform(providerEditor); },
    },
    tool: {
      transform: async (callback) => { toolTransform = callback; callback(toolEditor); },
      reload: async () => { toolReloads++; toolTransform(toolEditor); },
    },
    aisdk: { hook: async () => {} },
    event: {
      subscribe: ({ signal }) => {
        signal.addEventListener("abort", () => pending?.({ done: true }), { once: true });
        return {
          [Symbol.asyncIterator]() { return this; },
          next() { return new Promise((resolve) => { pending = resolve; }); },
        };
      },
    },
  };
  cleanup = await plugin.setup(ctx);
  for (let i = 0; i < 10000 && !tool?.input.properties.model.enum; i++) await tick();
  assert.equal(tool.name, "generate_image");
  assert.deepEqual(tool.options, { permission: "edit" });
  assert.deepEqual(tool.input.properties.model.enum, ["gpt-image-2"]);
  assert.match(tool.description, /available to the active RuRout key: gpt-image-2\./);
  const reloads = toolReloads;

  const result = await tool.execute({ prompt: "x", model: "gpt-image-2", output_path: "out.png" }, { signal: new AbortController().signal });
  assert.equal(result.metadata.path, "out.png");
  assert.deepEqual(await readFile(join(dir, "out.png")), PNG);

  entries = [...entries, { id: "grok-imagine-image", output_modalities: ["image"] }];
  pending?.({ done: false, value: { type: "integration.connection.updated", data: { integrationID: "rurout" } } });
  for (let i = 0; i < 10000 && toolReloads === reloads; i++) await tick();
  assert.deepEqual(tool.input.properties.model.enum, ["gpt-image-2", "grok-imagine-image"]);
});
