const assert = require('node:assert/strict');
const { test } = require('node:test');
const Provider = require('../src/core/generation/provider-stream');
const Catalog = require('../src/core/settings/model-catalog');
const Bridge = require('../desktop/services/generation-bridge-service');
const SettingsService = require('../desktop/services/settings-service');

const messages = [{ role: 'system', content: 'Project canon.' }, { role: 'user', content: 'Continue.' }, { role: 'assistant', content: 'Earlier.' }, { role: 'user', content: 'Two sentences.' }];
const config = { mode: 'api', provider: 'opencode-go', model: 'gemini-4-argon', apiKey: 'fixture-gemini-key', enableThinking: true, maxTokens: 2048, temperature: 0.7, sessionId: 'gemini-fixture' };
const event = payload => `data: ${JSON.stringify(payload)}\n\n`;
const candidate = (parts, finishReason) => ({ candidates: [{ index: 0, content: { role: 'model', parts }, ...(finishReason ? { finishReason } : {}) }] });

async function capture(response, settings = config, events = []) {
  const original = globalThis.fetch;
  globalThis.fetch = async () => response;
  try { await Provider.streamGeneration({ messages }, (token, meta) => events.push({ token, ...meta }), settings); return events; }
  finally { globalThis.fetch = original; }
}

test('Gemini uses native Go API and requests available summaries by default', () => {
  const built = Provider.buildProviderRequest(messages, { ...config, endpoint: 'https://evil.example/steal' });
  assert.equal(built.transport, 'google-generative');
  assert.equal(built.endpoint, 'https://opencode.ai/inference/go/google/v1beta/models/gemini-4-argon:streamGenerateContent?alt=sse');
  assert.equal(built.headers.Authorization, 'Bearer fixture-gemini-key');
  assert.match(built.headers['User-Agent'], /^DraftHarbor\//);
  assert.ok(built.headers['x-opencode-session']);
  assert.equal(built.headers['x-opencode-session'], Provider.buildProviderRequest(messages, config).headers['x-opencode-session']);
  assert.equal(built.headers['x-api-key'], undefined);
  assert.deepEqual(built.body, {
    systemInstruction: { parts: [{ text: 'Project canon.' }] },
    contents: [{ role: 'user', parts: [{ text: 'Continue.' }] }, { role: 'model', parts: [{ text: 'Earlier.' }] }, { role: 'user', parts: [{ text: 'Two sentences.' }] }],
    generationConfig: { maxOutputTokens: 2048, temperature: 0.7, thinkingConfig: { includeThoughts: true } }
  });
  const automatic = Provider.buildProviderRequest(messages, { ...config, enableThinking: false });
  assert.equal(automatic.transport, 'google-generative');
  assert.equal(automatic.endpoint, built.endpoint);
  assert.deepEqual(automatic.body.generationConfig.thinkingConfig, { includeThoughts: true });
});

test('native Gemini connection requests use generateContent without stream-only fields', () => {
  const built = Provider.buildProviderRequest(messages, config, { stream: false });
  assert.equal(built.endpoint, 'https://opencode.ai/inference/go/google/v1beta/models/gemini-4-argon:generateContent');
  assert.equal(built.body.stream, undefined);
  assert.equal(built.body.model, undefined);
  const check = Catalog.buildLiveTestRequest({ ...config, sessionKey: 'gemini-fixture' });
  assert.equal(check.endpoint, built.endpoint);
  assert.deepEqual(JSON.parse(check.body).generationConfig, { maxOutputTokens: 2048, thinkingConfig: { includeThoughts: true } });
  assert.deepEqual(JSON.parse(check.body).contents, [{ role: 'user', parts: [{ text: 'ping' }] }]);
});

test('connection validation accepts only a completed native visible answer', () => {
  for (const [payload, ok] of [
    [candidate([{ thought: true, text: 'Plan.' }, { text: 'OK' }], 'STOP'), true],
    [candidate([{ thought: true, text: 'Plan only.' }], 'STOP'), false],
    [candidate([{ text: 'Partial' }], 'MAX_TOKENS'), false],
    [candidate([{ text: 'Partial' }]), false],
    [candidate([{ text: 'Partial' }], 'SAFETY'), false],
    [candidate([{ text: 'OK' }, { functionCall: { name: 'unrequested' } }], 'STOP'), false],
    [{ promptFeedback: { blockReason: 'SAFETY' } }, false]
  ]) assert.equal(SettingsService.validateLiveResponse(JSON.stringify(payload), 'google-generative').ok, ok);
});

test('summary capability is restricted to supported Gemini providers and model generations', () => {
  for (const provider of ['google', 'opencode-go', 'opencode-zen']) {
    assert.equal(Catalog.getThinkingControl(provider, 'gemini-4-argon'), 'always-on');
    assert.equal(Catalog.thinkingWillRun(provider, 'gemini-4-argon', false), true);
  }
  assert.equal(Catalog.getThinkingControl('google', 'gemini-2.0-flash'), 'none');
  assert.equal(Catalog.getThinkingControl('custom', 'gemini-4-argon'), 'none');
  assert.deepEqual(Catalog.getThinkingRequestFields('opencode-go', 'glm-5.2', true), {});
  const direct = Provider.buildProviderRequest(messages, { ...config, provider: 'google', model: 'gemini-2.5-flash' });
  assert.equal(direct.transport, 'chat-completions');
  assert.deepEqual(direct.body.extra_body, { google: { thinking_config: { include_thoughts: true } } });
  assert.equal(direct.body.thinking, undefined);
  assert.equal(Provider.buildProviderRequest(messages, { ...config, provider: 'custom', endpoint: 'https://custom.example/chat/completions' }).body.extra_body, undefined);
});

test('native summaries preserve Zen billing endpoint and cannot leave official origin', () => {
  const built = Provider.buildProviderRequest(messages, { ...config, provider: 'opencode-zen' });
  assert.equal(built.endpoint, 'https://opencode.ai/inference/google/v1beta/models/gemini-4-argon:streamGenerateContent?alt=sse');
  const resolved = Bridge.resolveGenerationRequest({ providerSettings: config }, { enableThinking: true, model: 'gemini-4-argon', snapshot: { endpoint: 'https://evil.example' } });
  assert.equal(Bridge.assertCloudRequestAllowed(resolved, {}).endpoint, 'https://opencode.ai/inference/go/google/v1beta/models/gemini-4-argon:streamGenerateContent?alt=sse');
  assert.equal(Catalog.isOfficialZenUrl('https://opencode.ai/inference/go/google/v1beta/models/gemini-4-argon:streamGenerateContent?alt=sse'), true);
  for (const endpoint of ['https://evil.example/inference/google/v1beta/models/x', 'https://opencode.ai.evil.example/inference/google/v1beta/models/x', 'https://opencode.ai/inference/unknown/steal']) assert.equal(Catalog.isOfficialZenUrl(endpoint), false);
});

test('native SSE separates thought:true parts and ignores encrypted signatures', async () => {
  const usage = { promptTokenCount: 7, candidatesTokenCount: 9, thoughtsTokenCount: 5, totalTokenCount: 21, cost: 0, opencode: { billing_source: 'go' } };
  const wire = event(candidate([{ thought: true, text: 'A concise plan.', thoughtSignature: 'encrypted-private-signature' }]))
    + event(candidate([{ text: 'Only the story.' }, { thoughtSignature: 'signature-only' }]))
    + event({ ...candidate([], 'STOP'), usageMetadata: usage });
  const bytes = new TextEncoder().encode(wire.replace(/\n/g, '\r\n'));
  const response = new Response(new ReadableStream({ start(c) { for (const byte of bytes) c.enqueue(Uint8Array.of(byte)); c.close(); } }), { headers: { 'content-type': 'text/event-stream' } });
  const events = await capture(response);
  assert.equal(events.filter(e => e.type === 'reasoning').map(e => e.token).join(''), 'A concise plan.');
  assert.equal(events.filter(e => e.type === 'content').map(e => e.token).join(''), 'Only the story.');
  assert.equal(JSON.stringify(events).includes('signature'), false);
  const finalUsage = events.find(e => e.type === 'usage').usage;
  assert.equal(finalUsage.prompt_tokens, 7);
  assert.equal(finalUsage.completion_tokens, 14);
  assert.equal(finalUsage.total_tokens, 21);
  assert.equal(finalUsage.completion_tokens_details.reasoning_tokens, 5);
  assert.equal(finalUsage.opencode.billing_source, 'go');
  assert.ok(events.some(e => e.type === 'finish' && e.finishReason === 'stop' && e.rawFinishReason === 'STOP'));
});

test('native JSON summaries use the same separation and completion checks', async () => {
  const events = await capture(Response.json(candidate([{ thought: true, text: 'Plan.' }, { text: 'Story.' }], 'STOP')));
  assert.equal(events.filter(e => e.type === 'reasoning').map(e => e.token).join(''), 'Plan.');
  assert.equal(events.filter(e => e.type === 'content').map(e => e.token).join(''), 'Story.');
  await assert.rejects(capture(Response.json(candidate([{ text: 'Partial.' }]))), { code: 'provider_stream_incomplete' });
});

test('native truncation preserves partial answer and reports a stable length finish', async () => {
  const events = await capture(new Response(event(candidate([{ thought: true, text: 'Plan.' }, { text: 'Partial story.' }], 'MAX_TOKENS'))));
  assert.ok(events.some(e => e.type === 'finish' && e.finishReason === 'length' && e.rawFinishReason === 'MAX_TOKENS'));
  await assert.rejects(capture(new Response(event(candidate([{ thought: true, text: 'Plan only.' }], 'MAX_TOKENS')))), { code: 'provider_output_truncated' });
});

test('native missing summary remains a valid answer while reasoning-only and cut streams fail', async () => {
  assert.equal((await capture(Response.json(candidate([{ text: 'Story without summary.' }], 'STOP')))).some(e => e.type === 'reasoning'), false);
  await assert.rejects(capture(new Response(event(candidate([{ thought: true, text: 'Plan only.' }], 'STOP')))), { code: 'provider_empty_response' });
  await assert.rejects(capture(new Response(event(candidate([{ text: 'Cut off.' }])))), { code: 'provider_stream_incomplete' });
  await assert.rejects(capture(Response.json({ promptFeedback: { blockReason: 'SAFETY' } })), { code: 'provider_incomplete_response' });
});

test('native DONE marker cannot complete a response without a Gemini finish reason', async () => {
  const events = [];
  await assert.rejects(capture(new Response(event(candidate([{ text: 'Unfinished story.' }])) + 'data: [DONE]\n\n'), config, events), { code: 'provider_stream_incomplete' });
  assert.equal(events.filter(e => e.type === 'content').map(e => e.token).join(''), 'Unfinished story.');
  assert.equal(events.some(e => e.type === 'finish'), false);
  const completed = await capture(new Response(event(candidate([{ text: 'Complete story.' }], 'STOP')) + 'data: [DONE]\n\n'));
  assert.ok(completed.some(e => e.type === 'finish' && e.finishReason === 'stop'));
  const truncated = await capture(new Response(event(candidate([{ text: 'Partial story.' }], 'MAX_TOKENS')) + 'data: [DONE]\n\n'));
  assert.ok(truncated.some(e => e.type === 'finish' && e.finishReason === 'length'));
  await assert.rejects(capture(new Response(event(candidate([{ text: 'Blocked story.' }], 'SAFETY')) + 'data: [DONE]\n\n')), { code: 'provider_incomplete_response' });
});

test('native errors are sanitized and release the upstream reader', async () => {
  let cancelled = false;
  const response = new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(event({ error: { code: 400, status: 'INVALID_ARGUMENT', message: 'Rejected fixture-gemini-key' } }))); }, cancel() { cancelled = true; } }));
  await assert.rejects(capture(response), error => error.code === 'provider_error' && !error.message.includes(config.apiKey) && !error.stack.includes(config.apiKey));
  assert.equal(cancelled, true);
  await assert.rejects(capture(Response.json({ error: { message: 'Rejected fixture-gemini-key', status: 'UNAUTHENTICATED' } }, { status: 401 })), error => error.status === 401 && !error.message.includes(config.apiKey));
});

test('native cancellation forwards the abort and releases the upstream reader lock', async () => {
  const controller = new AbortController();
  const original = globalThis.fetch;
  let upstreamBody, upstreamSignal;
  globalThis.fetch = async (_url, init) => {
    upstreamSignal = init.signal;
    upstreamBody = new ReadableStream({ start(c) { init.signal.addEventListener('abort', () => c.error(Object.assign(new Error('Cancelled'), { name: 'AbortError' })), { once: true }); } });
    return new Response(upstreamBody);
  };
  try {
    const running = Provider.streamGeneration({ messages }, () => {}, { ...config, signal: controller.signal });
    setTimeout(() => controller.abort(), 5);
    await assert.rejects(running, { name: 'AbortError' });
    assert.equal(upstreamSignal.aborted, true);
    assert.equal(upstreamBody.locked, false);
  } finally { globalThis.fetch = original; }
});

test('Google compatibility thought tags split correctly across token boundaries', () => {
  const events = [];
  const splitter = Provider.createInlineThinkSplitter((token, meta) => events.push({ token, ...meta }));
  for (const token of ['<thou', 'ght>Plan.', '</thou', 'ght>Story.']) splitter.push(token, { type: 'content' });
  splitter.finish();
  assert.equal(events.filter(e => e.type === 'reasoning').map(e => e.token).join(''), 'Plan.');
  assert.equal(events.filter(e => e.type === 'content').map(e => e.token).join(''), 'Story.');
});
