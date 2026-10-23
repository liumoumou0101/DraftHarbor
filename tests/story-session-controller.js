const assert = require('assert');
const { createController } = require('../desktop/controllers/story-session-controller');

(async () => {
  const calls = [];
  const service = {};
  ['listSessions', 'getSession', 'createSession', 'newScene', 'updateSession', 'startJob', 'cancelJob', 'refreshSource', 'reviseSource', 'adoptCandidate', 'undoAdoption'].forEach((name) => {
    service[name] = async (options) => { calls.push({ name, options }); return { ok: true, session: { id: 'session-a' } }; };
  });
  const handler = createController({
    storySessionService: service,
    readJsonPayload: async (request) => request.payload,
    jsonResponse: (response, status, body) => { Object.assign(response, { status, body }); }
  });
  async function request(method, route, payload = {}) {
    const response = {};
    const handled = await handler({ method, payload, headers: {} }, response, '/trusted-data', new URL(route, 'http://localhost'));
    return { ...response, handled };
  }
  assert.strictEqual((await request('GET', '/api/unrelated')).handled, false);
  assert.strictEqual((await request('GET', '/api/story-sessions?projectId=p')).status, 200);
  assert.strictEqual(calls.at(-1).name, 'listSessions');
  const create = await request('POST', '/api/story-sessions/create', {
    projectId: 'p', sceneId: 's', brief: { intent: '取回钥匙' }, dataRoot: '/attacker', apiKey: 'secret', endpoint: 'https://invalid.example'
  });
  assert.strictEqual(create.status, 200);
  assert.strictEqual(calls.at(-1).options.dataRoot, '/trusted-data');
  assert.strictEqual(calls.at(-1).options.apiKey, undefined);
  assert.strictEqual(calls.at(-1).options.endpoint, undefined);
  const beforeBad = calls.length;
  assert.strictEqual((await request('POST', '/api/story-sessions/update', { projectId: 'p', sessionId: 's' })).status, 400);
  assert.strictEqual(calls.length, beforeBad);
  assert.strictEqual((await request('POST', '/api/story-sessions/update', [])).status, 400);
  assert.strictEqual((await request('POST', '/api/story-sessions/unknown', { projectId: 'p' })).status, 404);
  assert.strictEqual((await request('DELETE', '/api/story-sessions')).status, 405);
  assert.strictEqual((await request('POST', '/api/story-sessions/revise', { projectId: 'p', sessionId: 's', expectedRevision: 3, candidateText: 'untrusted override' })).status, 200);
  assert.strictEqual(calls.at(-1).name, 'reviseSource');
  assert.strictEqual(calls.at(-1).options.candidateText, undefined);
  service.updateSession = async () => { const error = new Error('正文已更改，请刷新后再继续。'); error.code = 'story_conflict'; throw error; };
  const conflict = await request('POST', '/api/story-sessions/update', { projectId: 'p', sessionId: 's', expectedRevision: 2 });
  assert.strictEqual(conflict.status, 409);
  assert.strictEqual(conflict.body.ok, false);
  service.startJob = async () => { throw new Error('Authorization: Bearer secretvalue12345'); };
  const failure = await request('POST', '/api/story-sessions/start', { projectId: 'p', sessionId: 's', expectedRevision: 2, action: 'draft' });
  assert.strictEqual(failure.body.error.includes('secretvalue'), false);
  console.log('Story session controller tests passed (routing, trusted root, input checks, conflicts and sanitized errors).');
})().catch((error) => { console.error(error); process.exitCode = 1; });
