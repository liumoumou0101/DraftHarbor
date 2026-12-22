const assert = require('node:assert/strict');
const { createController } = require('../desktop/controllers/manuscript-version-controller');

(async () => {
    const calls = [];
    const service = Object.fromEntries(['list', 'preview', 'restore', 'metadata', 'settings'].map(method => [method, async options => {
        calls.push({ method, options });
        return method === 'restore' ? { ok: true, project: { id: options.projectId }, writerRevision: 'new' } : { ok: true };
    }]));
    let output;
    const controller = createController({ service, readJsonPayload: async request => request.body, jsonResponse: (_response, status, body) => { output = { status, body }; }, projectToLegacySnapshot: project => ({ project, sceneContents: {} }) });
    const request = async (method, route, body) => { output = null; const handled = await controller({ method, body }, {}, '/trusted-data', new URL('http://localhost' + route)); return { handled, ...output }; };
    assert.equal((await request('GET', '/api/other')).handled, false);
    assert.equal((await request('GET', '/api/manuscript-versions?projectId=book&sceneId=one&limit=25')).status, 200);
    assert.deepEqual(calls.at(-1), { method: 'list', options: { dataRoot: '/trusted-data', projectId: 'book', sceneId: 'one', cursor: '', limit: '25' } });
    await request('GET', '/api/manuscript-versions?projectId=book&at=2026-11-06T10%3A30%3A00.000Z');
    assert.equal(calls.at(-1).options.at, '2026-11-06T10:30:00.000Z');
    await request('GET', '/api/manuscript-versions/preview?projectId=book&versionId=v1&scope=project&sceneId=one');
    assert.equal(calls.at(-1).method, 'preview');
    const restored = await request('POST', '/api/manuscript-versions/restore', { projectId: 'book', versionId: 'v1', sceneId: 'one', scope: 'scene', expectedWriterRevision: 'old', dataRoot: '/forged', project: { id: 'forged' }, history: { restoreFrom: 'forged' } });
    assert.equal(restored.status, 200);
    assert.deepEqual(restored.body.project, { project: { id: 'book' }, sceneContents: {} });
    assert.deepEqual(calls.at(-1).options, { dataRoot: '/trusted-data', projectId: 'book', versionId: 'v1', scope: 'scene', sceneId: 'one', expectedWriterRevision: 'old' });
    await request('POST', '/api/manuscript-versions/metadata', { projectId: 'book', versionId: 'v1', pinned: true, name: '保留' });
    assert.equal(calls.at(-1).method, 'metadata');
    await request('POST', '/api/manuscript-versions/settings', { projectId: 'book', quotaBytes: 268435456, maxVersions: 1000 });
    assert.equal(calls.at(-1).method, 'settings');
    assert.equal((await request('POST', '/api/manuscript-versions/restore', [])).status, 400);
    assert.equal((await request('POST', '/api/manuscript-versions/missing', {})).status, 404);
    assert.equal((await request('DELETE', '/api/manuscript-versions')).status, 405);
    service.restore = async () => { throw Object.assign(new Error('稿件已有新修改'), { code: 'history_revision_conflict', status: 409 }); };
    const conflict = await request('POST', '/api/manuscript-versions/restore', { projectId: 'book', versionId: 'v1', scope: 'project', expectedWriterRevision: 'old' });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.code, 'history_revision_conflict');
    service.settings = async () => { throw Object.assign(new Error('重要版本已占满历史空间'), { code: 'history_quota_blocked', statusCode: 507 }); };
    assert.equal((await request('POST', '/api/manuscript-versions/settings', {})).status, 507);
    console.log('Manuscript version controller passed: route scope, trusted root, allowlisted fields and conflict/quota responses.');
})().catch(error => { console.error(error); process.exitCode = 1; });
