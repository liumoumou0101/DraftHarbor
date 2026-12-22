const assert = require('assert');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { startDesktopServers } = require('../desktop/local-server');
const settingsService = require('../desktop/services/settings-service');
const catalogService = require('../desktop/services/model-catalog-service');
const ModelCatalog = require('../src/core/settings/model-catalog');

const GO_ENDPOINT = 'https://opencode.ai/inference/go/google/v1beta/models/gemini-4-argon:streamGenerateContent?alt=sse';
const MODEL = 'gemini-4-argon';
const DISK_KEY = 'sk-go-google-fixture-only';
const PROFILE_KEY = 'sk-go-profile-fixture-only';
const OTHER_KEY = 'sk-deepseek-fixture-only';
const CLIENT_KEY = 'sk-renderer-forged-fixture';
const cases = [];

function test(name, run) { cases.push({ name, run }); }

function event(payload) { return `data: ${JSON.stringify(payload)}\n\n`; }

async function readSse(response) {
  assert.strictEqual(response.status, 200, 'generation errors and tokens should use the SSE response');
  assert.ok(response.headers.get('content-type').includes('text/event-stream'));
  const wire = await response.text();
  for (const key of [DISK_KEY, PROFILE_KEY, OTHER_KEY, CLIENT_KEY]) {
    assert.ok(!wire.includes(key), 'SSE must not expose configured or client-supplied keys');
  }
  return wire.split(/\r?\n/).filter((line) => line.startsWith('data:'))
    .map((line) => JSON.parse(line.slice(5).trim()));
}

function assertCompleted(events) {
  const failure = events.find((item) => item.type === 'error');
  assert.ok(!failure, `online Go Google model should generate, received ${failure && failure.error && failure.error.code}`);
  assert.strictEqual(events.filter((item) => item.type === 'content').map((item) => item.token).join(''), '谷歌模型已通过 Go 生成。');
  assert.ok(events.some((item) => item.type === 'finish' && item.meta.finishReason === 'stop'), 'finish reason must cross the local SSE bridge');
  const usage = events.find((item) => item.type === 'usage').meta.usage;
  assert.strictEqual(usage.prompt_tokens, 7);
  assert.strictEqual(usage.completion_tokens, 9);
  assert.strictEqual(usage.total_tokens, 16);
  assert.strictEqual(usage.completion_tokens_details.reasoning_tokens, 3);
  assert.strictEqual(events.filter((item) => item.type === 'reasoning').map((item) => item.token).join(''), '思考摘要。');
  assert.strictEqual(events.at(-1).type, 'done');
}

(async () => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'draftharbor-go-google-'));
  const originalFetch = globalThis.fetch;
  const originalStub = globalThis.__draftHarborGenerationStub;
  const requests = [];
  let servers;

  // Exercise the real bridge and provider parser; only replace the external provider boundary.
  delete globalThis.__draftHarborGenerationStub;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]') {
      return originalFetch(input, options);
    }
    assert.strictEqual(url.href, GO_ENDPOINT, 'generation must use the official Go native Gemini gateway');
    const headers = new Headers(options.headers);
    const body = JSON.parse(options.body);
    requests.push({ url: url.href, headers, body });
    assert.strictEqual(options.method, 'POST');
    assert.ok(url.pathname.includes('/' + MODEL + ':'), 'the gateway path must preserve the selected Google model');
    assert.strictEqual(body.model, undefined);
    assert.strictEqual(body.stream, undefined);
    assert.deepStrictEqual(body.generationConfig.thinkingConfig, { includeThoughts: true });
    if (body.contents.some((message) => message.parts.some((part) => part.text === 'reject authentication'))) {
      return Response.json({ error: { type: 'authentication_error', message: `Invalid credential ${DISK_KEY}` } }, { status: 401 });
    }
    return new Response(
      event({ candidates: [{ index: 0, content: { role: 'model', parts: [{ thought: true, text: '思考摘要。' }] } }] })
      + event({ candidates: [{ index: 0, content: { role: 'model', parts: [{ text: '谷歌模型已通过 ' }] } }] })
      + event({ candidates: [{ index: 0, content: { role: 'model', parts: [{ text: 'Go 生成。' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 6, thoughtsTokenCount: 3, totalTokenCount: 16 } }),
      { headers: { 'content-type': 'text/event-stream' } }
    );
  };

  const goSettings = () => ({
    providerSettings: { mode: 'api', provider: 'opencode-go', apiKey: DISK_KEY, model: MODEL }
  });
  const profileSettings = () => ({
    providerSettings: { mode: 'api', provider: 'deepseek', apiKey: OTHER_KEY, model: 'deepseek-chat' },
    providerProfiles: [{ id: 'google-go-profile', name: 'Go Google fixture', provider: 'opencode-go', apiKey: PROFILE_KEY, model: MODEL }]
  });
  async function generate(payload = {}) {
    return readSse(await fetch(servers.appUrl + '/api/generation/stream', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ includeUsage: true, prompt: { messages: [{ role: 'user', content: 'ping Google through Go' }] }, ...payload })
    }));
  }

  try {
    // Distinct disk caches catch accidentally loading the active provider's catalog for a Go profile.
    await catalogService.refreshRemoteCatalog(dataRoot, 'opencode-go', { payload: { data: [{ id: MODEL }] } });
    await catalogService.refreshRemoteCatalog(dataRoot, 'opencode-zen', { payload: { data: [{ id: 'glm-5.2' }] } });
    await settingsService.writeSettings(dataRoot, goSettings());
    servers = await startDesktopServers({ appRoot: path.resolve(__dirname, '..'), dataRoot });

    test('online Go Google model reaches native Gemini and returns summaries, content, finish, usage', async () => {
      await settingsService.writeSettings(dataRoot, goSettings());
      const before = requests.length;
      const events = await generate({ model: MODEL, apiKey: CLIENT_KEY, snapshot: { provider: 'google', endpoint: 'https://evil.example/v1', apiKey: CLIENT_KEY } });
      assertCompleted(events);
      assert.strictEqual(requests.length, before + 1);
      assert.strictEqual(requests.at(-1).headers.get('authorization'), `Bearer ${DISK_KEY}`, 'Go must use the saved key');
      assert.strictEqual(requests.at(-1).headers.get('x-goog-api-key'), null, 'Go handles native Google authentication upstream');
    });

    test('online cached Go Google entry is selectable in the public catalog', async () => {
      const response = await fetch(servers.appUrl + '/api/settings/model-catalog?provider=opencode-go');
      const payload = await response.json();
      const model = payload.catalog.models.find((item) => item.id === MODEL);
      assert.ok(model, 'the remote Google model must survive cache presentation');
      assert.strictEqual(model.availability, 'online');
      assert.strictEqual(model.transport, 'google-generative');
      assert.strictEqual(model.compatibility, 'supported');
      assert.ok(ModelCatalog.isModelSelectable(model), 'the settings model picker must allow the online Go model');
    });

    test('Go Google profile uses its own saved provider key and inherited model', async () => {
      await settingsService.writeSettings(dataRoot, profileSettings());
      const before = requests.length;
      assertCompleted(await generate({ profileId: 'google-go-profile', apiKey: CLIENT_KEY, snapshot: { provider: 'deepseek', apiKey: OTHER_KEY } }));
      assert.strictEqual(requests.length, before + 1);
      assert.strictEqual(requests.at(-1).headers.get('authorization'), `Bearer ${PROFILE_KEY}`, 'a selected Go profile must not reuse the active DeepSeek key');
      const publicSettings = await (await fetch(servers.appUrl + '/api/settings')).text();
      for (const key of [DISK_KEY, PROFILE_KEY, OTHER_KEY, CLIENT_KEY]) assert.ok(!publicSettings.includes(key), 'public settings must not expose fixture keys');
    });

    test('Go Google provider errors cross SSE without leaking credentials', async () => {
      await settingsService.writeSettings(dataRoot, goSettings());
      const before = requests.length;
      const events = await generate({ prompt: { messages: [{ role: 'user', content: 'reject authentication' }] } });
      assert.strictEqual(requests.length, before + 1, 'a supported online model should reach the provider before receiving its auth error');
      const failure = events.find((item) => item.type === 'error');
      assert.ok(failure, 'provider rejection must be returned as an SSE error');
      assert.strictEqual(failure.error.status, 401);
      assert.ok(['provider_http_401', 'provider_auth'].includes(failure.error.code));
      assert.ok(!events.some((item) => item.type === 'content' || item.type === 'done'));
    });

    test('Go profile rejects a model missing from its own remote cache before using any key', async () => {
      await settingsService.writeSettings(dataRoot, profileSettings());
      const before = requests.length;
      const events = await generate({ profileId: 'google-go-profile', model: 'glm-5.2', catalog: { models: [{ id: 'glm-5.2', availability: 'online', compatibility: 'supported' }] } });
      assert.ok(events.some((item) => item.type === 'error' && item.error.code === 'model_offline'), 'the controller must load the Go profile catalog and ignore a forged renderer catalog');
      assert.strictEqual(requests.length, before, 'offline protection must stop the request before contacting a provider');
    });

    let failures = 0;
    for (const item of cases) {
      try { await item.run(); console.log(`PASS ${item.name}`); }
      catch (error) { failures++; console.error(`FAIL ${item.name}: ${error.message}`); }
    }
    assert.strictEqual(failures, 0, `${failures}/${cases.length} Go Google generation regressions failed`);
    console.log(`OpenCode Go Google generation: ${cases.length} passed.`);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.__draftHarborGenerationStub = originalStub;
    if (servers && typeof servers.close === 'function') servers.close();
    assert.strictEqual(path.dirname(path.resolve(dataRoot)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(dataRoot).startsWith('draftharbor-go-google-'));
    await fs.rm(dataRoot, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error.message); process.exitCode = 1; });
