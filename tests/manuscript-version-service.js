const assert = require('node:assert/strict');
const { createManuscriptVersionService } = require('../desktop/services/manuscript-version-service');

function fixture() {
    let project = {
        id: 'book', title: '现在的书名', writerRevision: 'revision-current', updatedAt: 'now',
        chapters: [{ id: 'chapter', title: '现在的章名', order: 0 }],
        scenes: [{ id: 'one', chapterId: 'chapter', title: '新场景名', content: '新版正文', summary: '新版摘要', order: 0 }, { id: 'two', chapterId: 'chapter', title: '第二场', content: '另一场的新修改', order: 1 }],
        prompts: [{ id: 'prompt-now' }], compendium: [{ id: 'card-now' }], workshopSessions: [{ id: 'chat-now' }], promptHistory: [{ id: 'generation-now' }]
    };
    const old = { title: '旧书名', chapterOrder: ['chapter-old'], sceneOrder: ['one', 'removed'], chapters: [{ id: 'chapter-old', title: '旧章名', order: 0, sceneIds: ['one', 'removed'] }], scenes: [{ id: 'one', chapterId: 'chapter-old', title: '旧场景名', content: '旧版正文', order: 0 }, { id: 'removed', chapterId: 'chapter-old', title: '曾删除的场景', content: '可找回的正文', order: 1 }] };
    const calls = [];
    let gateHeld = false;
    const version = { id: 'version-old', createdAt: '2026-11-05T16:00:00Z', source: 'manual', name: '保留这一稿', pinned: true, sceneCount: 2, charCount: 11, changedSceneIds: ['one'] };
    const stats = { usedBytes: 12345, quotaBytes: 268435456, maxVersions: 1000, versionCount: 3, earliestRetainedAt: '2026-11-05T16:00:00Z' };
    const service = createManuscriptVersionService({
        projectService: {
            openProject: async () => { assert.equal(gateHeld, true, 'read and restore must hold the process-safe gate'); return { project: structuredClone(project) }; },
            saveProject: async (_root, next, options) => { calls.push({ kind: 'save', next: structuredClone(next), options }); project = { ...structuredClone(next), writerRevision: 'revision-after-restore' }; return { project: structuredClone(project), writerRevision: project.writerRevision }; }
        },
        historyStore: {
            withWriterGate: async (_path, run) => { gateHeld = true; try { return await run(); } finally { gateHeld = false; } },
            prepareMutation: async (_path, options) => { calls.push({ kind: 'baseline', options }); return { changed: false, transactionId: null, versionId: 'head' }; },
            listVersions: async (_path, options) => { calls.push({ kind: 'list', options }); return { versions: [version], nextCursor: 'older', headVersionId: 'head', protectedRestoreVersionId: 'pre-restore', stats }; },
            readVersion: async (_path, id, options) => { calls.push({ kind: 'read', id, options }); return { version: { ...version, id }, snapshot: structuredClone(old) }; },
            getStorageStats: async () => ({ ...stats, currentVersionId: 'head', protectedVersionId: 'pre-restore' }),
            setVersionMetadata: async (_path, id, patch) => { calls.push({ kind: 'metadata', id, patch }); return { ...version, id, ...patch }; },
            configureStorage: async (_path, patch) => { calls.push({ kind: 'settings', patch }); return { ...stats, ...patch }; }
        },
        withProjectWriteLock: async (_path, run) => run(),
        projectDir: (_root, id) => '/fixture/' + id
    });
    return { service, calls, current: () => structuredClone(project), original: structuredClone(project), old };
}

(async () => {
    let f = fixture();
    const listed = await f.service.list({ dataRoot: '/fixture', projectId: 'book', sceneId: 'one', limit: 25 });
    assert.equal(listed.currentRevision, 'revision-current');
    assert.equal(listed.versions[0].reason, 'manual');
    assert.equal(listed.storage.protectedVersionId, 'pre-restore');
    assert.equal(f.calls.find(c => c.kind === 'list').options.sceneId, 'one');
    assert.equal(f.calls.filter(c => c.kind === 'save').length, 0, 'listing never rewrites manuscript');
    await f.service.list({ dataRoot: '/fixture', projectId: 'book', at: '2026-11-06T18:30:00+08:00', limit: 25 });
    assert.equal(f.calls.filter(c => c.kind === 'list').at(-1).options.at, '2026-11-06T10:30:00.000Z');
    await assert.rejects(f.service.list({ dataRoot: '/fixture', projectId: 'book', at: 'not-a-date' }), e => e.code === 'history_invalid_time');
    await assert.rejects(f.service.list({ dataRoot: '/fixture', projectId: 'book', limit: 1.5 }), e => e.code === 'history_invalid_limit');

    const preview = await f.service.preview({ dataRoot: '/fixture', projectId: 'book', versionId: 'version-old', scope: 'project', sceneId: 'removed' });
    assert.equal(preview.selected.oldText, '可找回的正文');
    assert.equal(preview.selected.currentText, '');
    assert.equal(preview.selected.currentExists, false);
    assert.equal(preview.scenes.find(s => s.id === 'one').change, 'modified');
    assert.equal(preview.scenes.find(s => s.id === 'removed').change, 'deleted');
    assert.equal(preview.scenes.find(s => s.id === 'two').change, 'added');
    assert.ok(!JSON.stringify(preview).includes('prompt-now'), 'only manuscript data enters previews');

    f = fixture();
    const scene = await f.service.restore({ dataRoot: '/fixture', projectId: 'book', versionId: 'version-old', scope: 'scene', sceneId: 'one', expectedWriterRevision: 'revision-current' });
    assert.equal(scene.project.scenes[0].content, '旧版正文');
    assert.equal(scene.project.scenes[0].title, '旧场景名');
    assert.equal(scene.project.scenes[0].chapterId, 'chapter', 'scene rollback preserves current chapter position');
    assert.equal(scene.project.scenes[1].content, '另一场的新修改');
    assert.equal(scene.project.title, '现在的书名');
    for (const key of ['prompts', 'compendium', 'workshopSessions', 'promptHistory']) assert.deepEqual(scene.project[key], f.original[key]);
    assert.equal(f.calls.find(c => c.kind === 'save').options.history.restoreFrom, 'version-old');
    assert.equal(scene.protectedVersionId, 'pre-restore');

    f = fixture();
    const novel = await f.service.restore({ dataRoot: '/fixture', projectId: 'book', versionId: 'version-old', scope: 'project', expectedWriterRevision: 'revision-current' });
    assert.equal(novel.project.id, 'book');
    assert.equal(novel.project.title, '旧书名');
    assert.deepEqual(novel.project.scenes.map(s => s.id), ['one', 'removed']);
    assert.deepEqual(novel.project.chapters.map(c => c.id), ['chapter-old']);
    assert.deepEqual(novel.project.prompts, f.original.prompts);
    assert.ok(novel.project.scenes.every(s => s.updatedAt), 'restoration has fresh invalidation timestamps');

    f = fixture();
    await assert.rejects(f.service.restore({ dataRoot: '/fixture', projectId: 'book', versionId: 'version-old', scope: 'project', expectedWriterRevision: 'stale' }), e => e.status === 409 && e.code === 'history_revision_conflict');
    assert.equal(f.calls.filter(c => c.kind === 'save').length, 0);
    await assert.rejects(f.service.restore({ dataRoot: '/fixture', projectId: 'book', versionId: 'version-old', scope: 'scene', sceneId: 'one' }), /版本|revision/i);
    for (const input of [{ projectId: '../book' }, { versionId: '../version' }, { scope: 'everything' }]) await assert.rejects(f.service.preview({ dataRoot: '/fixture', projectId: 'book', versionId: 'version-old', scope: 'project', ...input }));
    await f.service.metadata({ dataRoot: '/fixture', projectId: 'book', versionId: 'version-old', name: '关键转折前', pinned: false });
    assert.deepEqual(f.calls.find(c => c.kind === 'metadata').patch, { name: '关键转折前', pinned: false });
    await assert.rejects(f.service.settings({ dataRoot: '/fixture', projectId: 'book', quotaBytes: -1, maxVersions: 1000 }));
    console.log('Manuscript version service passed: scoped previews/restores, revision fencing, independent stores, pins and limits.');
})().catch(error => { console.error(error); process.exitCode = 1; });
