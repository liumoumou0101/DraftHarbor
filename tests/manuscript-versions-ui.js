/* global nativeEditorState */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');

async function setup(page) {
    const root = path.resolve(__dirname, '..');
    const fragment = await fs.readFile(path.join(root, 'desktop/fragments/manuscript-versions.html'), 'utf8').catch(() => '');
    const source = await fs.readFile(path.join(root, 'src/desktop/shell/manuscript-versions.js'), 'utf8').catch(() => '');
    const style = await fs.readFile(path.join(root, 'src/styles/desktop/manuscript-versions.css'), 'utf8').catch(() => '');
    await page.setContent(`<!doctype html><html><head><style>[hidden]{display:none!important}${style}</style></head><body><button data-open-manuscript-versions>版本历史</button><textarea data-native-scene-editor></textarea>${fragment}</body></html>`);
    await page.evaluate(() => {
        const snapshot = { project: { id: 'p', name: '雾港' }, chapters: [{ id: 'c', title: '第一章' }], scenes: [{ id: 's1', chapterId: 'c', title: '雨夜' }, { id: 's2', chapterId: 'c', title: '天明' }], sceneContents: { s1: '当前第一场', s2: '当前第二场' }, writerRevision: 'r3', promptHistory: [{ id: 'call-kept' }], workshopSessions: [{ id: 'discussion-kept' }] };
        window.nativeEditorState = { snapshot, activeSceneId: 's1', activeChapterId: 'c', generation: {}, dirty: false, isSaving: false };
        window.compendiumState = { dirty: false };
        const editor = document.querySelector('[data-native-scene-editor]'); editor.value = snapshot.sceneContents.s1;
        window.nativeEditorElements = () => ({ editor });
        window.currentNativeScene = () => nativeEditorState.snapshot.scenes.find(item => item.id === nativeEditorState.activeSceneId);
        window.events = []; window.requests = []; window.holds = {}; window.errors = {};
        window.StoryWorkspace = { flush: async () => { window.events.push('story-flush'); if (window.storySaveFails) throw new Error('草稿保存失败'); window.storyDirty = false; }, hasUnsaved: () => !!window.storyDirty, getSession: () => ({ job: { status: window.storyRunning ? 'running' : 'completed' } }), invalidate: () => window.events.push('story-invalidate') };
        window.ensureNativeProjectSaved = async () => {
            window.events.push('writer-save');
            if (window.saveFails) return false;
            if (window.holdSave) await new Promise(resolve => { window.releaseSave = resolve; });
            const s = nativeEditorState.snapshot;
            s.sceneContents.s1 = editor.value; s.writerRevision = 'r4'; nativeEditorState.dirty = false;
            return true;
        };
        window.renderNativeEditor = () => { editor.value = nativeEditorState.snapshot.sceneContents[nativeEditorState.activeSceneId] || ''; window.events.push('render-writer'); };
        window.loadReaderFromProjectSnapshot = async () => {};
        window.loadProjectLibrary = async () => {};
        window.syncStoryWorkspaceContext = async () => window.events.push('story-sync');
        window.WorkshopAgent = { isBusy: () => !!window.agentApplying, canLeave: () => !window.agentApplying };
        window.confirm = () => true;
        window.storage = { usedBytes: 1048576, quotaBytes: 268435456, maxVersions: 1000, versionCount: 3, earliestRetainedAt: '2026-11-01T00:00:00Z', protectedVersionId: 'protected-old' };
        window.versions = [{ id: 'v2', createdAt: '2026-11-06T02:00:00Z', reason: 'save', name: '第二稿', pinned: false, changedSceneIds: ['s1'] }, { id: 'v1', createdAt: '2026-11-05T02:00:00Z', reason: 'baseline', name: '初稿', pinned: true, changedSceneIds: ['s1', 's2'] }];
        window.oldText = '旧稿完整内容。\n'.repeat(700);
        window.fetch = async (url, options = {}) => {
            const parsed = new URL(url, 'http://versions.test');
            const body = options.body ? JSON.parse(options.body) : null;
            const action = parsed.pathname.split('/').pop() === 'manuscript-versions' ? 'list' : parsed.pathname.split('/').pop();
            const record = { action, body, query: Object.fromEntries(parsed.searchParams) }; window.requests.push(record);
            const respond = (value, status = 200) => ({ ok: status < 400, status, json: async () => value });
            if (window.holds[action]) await new Promise(resolve => { record.release = resolve; });
            if (window.errors[action]) return respond({ ok: false, error: window.errors[action] }, 409);
            if (action === 'list') {
                const at = parsed.searchParams.get('at');
                const versions = at ? window.versions.filter(version => Date.parse(version.createdAt) <= Date.parse(at)) : window.versions;
                return respond({ ok: true, versions: parsed.searchParams.has('cursor') ? [{ id: 'v0', name: '更早稿', createdAt: '2026-11-01T00:00:00Z' }] : versions, nextCursor: at || parsed.searchParams.has('cursor') ? null : 'page-2', storage: window.storage, currentRevision: nativeEditorState.snapshot.writerRevision });
            }
            if (action === 'preview') {
                const id = parsed.searchParams.get('sceneId') || 's1';
                const versionId = parsed.searchParams.get('versionId');
                return respond({ ok: true, version: window.versions.find(v => v.id === versionId) || { id: versionId }, storage: window.storage, currentRevision: nativeEditorState.snapshot.writerRevision,
                    scenes: [{ id: 's1', title: '雨夜', previousTitle: '旧雨夜', change: 'modified', oldChars: window.oldText.length, currentChars: 6 }, { id: 's2', title: '天明', change: 'added', oldChars: 0, currentChars: 6 }],
                    selected: { sceneId: id, oldTitle: '旧' + id, currentTitle: '当前' + id, oldText: id === 's1' ? window.oldText : '旧第二场', currentText: nativeEditorState.snapshot.sceneContents[id] }, structuralChanges: { addedScenes: 1, removedScenes: 0, changedScenes: 1, chaptersChanged: true } });
            }
            if (action === 'metadata') { const version = window.versions.find(v => v.id === body.versionId); Object.assign(version, body); return respond({ ok: true, version, storage: window.storage }); }
            if (action === 'settings') { Object.assign(window.storage, body); return respond({ ok: true, storage: window.storage }); }
            if (action === 'restore') {
                window.events.push('restore');
                const project = structuredClone(nativeEditorState.snapshot); project.writerRevision = 'restored-r';
                project.sceneContents.s1 = body.versionId === 'protect-now' ? '恢复前正文' : '恢复后的第一场';
                if (body.scope === 'project') project.sceneContents.s2 = '恢复后的第二场';
                window.storage.protectedVersionId = 'protect-now';
                return respond({ ok: true, project, version: { id: 'restored-v' }, protectedVersionId: 'protect-now', writerRevision: 'restored-r', storage: { ...window.storage, protectedVersionId: 'protect-now' } });
            }
            throw new Error('Unexpected route: ' + url);
        };
    });
    if (source) await page.addScriptTag({ content: source });
    await page.evaluate(() => window.ManuscriptVersions?.bind());
}

async function open(page, options = {}) {
    assert.equal(await page.evaluate(() => typeof window.ManuscriptVersions?.open), 'function', 'manuscript version-history entry must be implemented');
    await page.evaluate(options => window.ManuscriptVersions.open(options), options);
    await page.locator('[data-mv-list] [data-mv-version]').first().waitFor();
    await page.waitForFunction(() => !!document.querySelector('[data-mv-old-text]')?.textContent);
}

const cases = [
    ['local-time navigation reaches an old checkpoint directly and clearing returns to the latest', async page => {
        await open(page);
        await page.locator('[data-mv-at]').fill('2026-11-05T18:30'); await page.locator('[data-mv-locate]').click();
        await page.waitForFunction(() => window.requests.some(request => request.action === 'list' && request.query.at === '2026-11-05T10:30:00.000Z'));
        assert.equal(await page.locator('[data-mv-version="v2"]').count(), 0);
        assert.equal(await page.locator('[data-mv-version="v1"]').getAttribute('aria-pressed'), 'true');
        assert.ok((await page.locator('[data-mv-at-label]').textContent()).includes('本地时间'));
        await page.locator('[data-mv-clear-at]').click();
        await page.waitForFunction(() => document.querySelector('[data-mv-version="v2"]')?.getAttribute('aria-pressed') === 'true');
        assert.equal(await page.locator('[data-mv-at]').inputValue(), '');
        assert.equal(await page.evaluate(() => window.requests.filter(request => request.action === 'list').at(-1).query.at), undefined);
    }],
    ['a time before the recovery window clears the previous text instead of showing a stale version', async page => {
        await open(page);
        await page.locator('[data-mv-at]').fill('2000-01-01T00:00'); await page.locator('[data-mv-locate]').click();
        await page.waitForFunction(() => document.querySelector('[data-mv-status]').textContent.includes('此时间之前没有'));
        assert.equal(await page.locator('[data-mv-old-text]').textContent(), '');
        assert.equal(await page.locator('[data-mv-current-text]').textContent(), '');
        assert.equal(await page.locator('[data-mv-restore]').isDisabled(), true);
    }],
    ['history opens without saving or changing the manuscript and renders full text comparison', async page => {
        await open(page);
        assert.equal(await page.locator('[data-mv-dialog]').evaluate(node => node.open), true);
        assert.equal(await page.locator('[data-mv-old-text]').textContent(), await page.evaluate(() => window.oldText));
        assert.equal(await page.locator('[data-mv-current-text]').textContent(), '当前第一场');
        assert.equal(await page.locator('[data-native-scene-editor]').inputValue(), '当前第一场');
        assert.deepEqual(await page.evaluate(() => window.events), []);
        assert.ok((await page.locator('[data-mv-storage]').textContent()).includes('256'));
        await page.locator('[data-mv-more]').click();
        assert.equal(await page.locator('[data-mv-version]').count(), 3);
        assert.ok(await page.locator('[data-mv-more]').isHidden());
    }],
    ['whole-novel preview selects every scene and uses an explicit restore scope', async page => {
        await open(page);
        await page.locator('[data-mv-scope="project"]').click();
        await page.locator('[data-mv-scene]').selectOption('s2');
        await page.waitForFunction(() => document.querySelector('[data-mv-old-text]').textContent === '旧第二场');
        assert.ok((await page.locator('[data-mv-restore]').textContent()).includes('整部'));
        assert.ok((await page.locator('[data-mv-structure]').textContent()).includes('1'));
        const query = await page.evaluate(() => window.requests.filter(item => item.action === 'preview').at(-1).query);
        assert.equal(query.scope, 'project'); assert.equal(query.sceneId, 's2');
    }],
    ['restoring drains both buffers, uses the saved revision and preserves other scenes and independent stores', async page => {
        await open(page);
        await page.evaluate(() => { document.querySelector('[data-native-scene-editor]').value = '恢复前正文'; nativeEditorState.dirty = true; window.storyDirty = true; });
        await page.locator('[data-mv-restore]').click();
        await page.waitForFunction(() => window.events.includes('restore') && document.querySelector('[data-native-scene-editor]').value === '恢复后的第一场');
        const request = await page.evaluate(() => window.requests.find(item => item.action === 'restore').body);
        assert.equal(request.expectedWriterRevision, 'r4'); assert.equal(request.scope, 'scene'); assert.equal(request.sceneId, 's1');
        const events = await page.evaluate(() => window.events);
        assert.ok(events.indexOf('story-flush') < events.indexOf('writer-save') && events.indexOf('writer-save') < events.indexOf('restore'));
        const snapshot = await page.evaluate(() => nativeEditorState.snapshot);
        assert.equal(snapshot.sceneContents.s2, '当前第二场');
        assert.equal(snapshot.promptHistory[0].id, 'call-kept'); assert.equal(snapshot.workshopSessions[0].id, 'discussion-kept');
        assert.equal(await page.locator('[data-mv-return]').isVisible(), true);
        await page.locator('[data-mv-return]').click();
        await page.waitForFunction(() => window.requests.filter(item => item.action === 'restore').length === 2);
        assert.equal(await page.evaluate(() => window.requests.filter(item => item.action === 'restore').at(-1).body.versionId), 'protect-now');
    }],
    ['failed saves and stale restore requests preserve local input', async page => {
        await open(page); await page.evaluate(() => { window.saveFails = true; document.querySelector('[data-native-scene-editor]').value = '未保存作者稿'; nativeEditorState.dirty = true; });
        await page.locator('[data-mv-restore]').click();
        await page.waitForFunction(() => document.querySelector('[data-mv-status]').textContent.includes('保存'));
        assert.equal(await page.evaluate(() => window.requests.filter(item => item.action === 'restore').length), 0);
        assert.equal(await page.locator('[data-native-scene-editor]').inputValue(), '未保存作者稿');
        await page.evaluate(() => { window.saveFails = false; window.errors.restore = '稿件已有新修改，请重新预览'; });
        await page.locator('[data-mv-restore]').click();
        await page.waitForFunction(() => document.querySelector('[data-mv-status]').textContent.includes('新修改'));
        assert.equal(await page.locator('[data-native-scene-editor]').inputValue(), '未保存作者稿');
    }],
    ['pending candidates and writing jobs block restore without consuming the candidate', async page => {
        await open(page); await page.evaluate(() => { nativeEditorState.generation = { text: '尚未采用的候选', task: 'rewrite' }; });
        await page.locator('[data-mv-restore]').click();
        assert.equal(await page.evaluate(() => window.requests.filter(item => item.action === 'restore').length), 0);
        assert.ok((await page.locator('[data-mv-status]').textContent()).includes('候选'));
        assert.equal(await page.evaluate(() => nativeEditorState.generation.text), '尚未采用的候选');
    }],
    ['late restore replies never replace input typed after submission', async page => {
        await open(page); await page.evaluate(() => { window.holds.restore = true; });
        await page.locator('[data-mv-restore]').click();
        await page.waitForFunction(() => window.requests.some(item => item.action === 'restore' && item.release));
        await page.evaluate(() => { document.querySelector('[data-native-scene-editor]').value = '请求后新增作者稿'; nativeEditorState.dirty = true; window.requests.find(item => item.action === 'restore').release(); });
        await page.waitForFunction(() => document.querySelector('[data-mv-status]').textContent.includes('新'));
        assert.equal(await page.locator('[data-native-scene-editor]').inputValue(), '请求后新增作者稿');
        assert.equal(await page.evaluate(() => nativeEditorState.dirty), true);
    }],
    ['whole-novel structural counts derive from the scene union when the API provides chapter snapshots', async page => {
        await open(page, { scope: 'project' });
        await page.evaluate(() => {
            window.ManuscriptVersions.open({ scope: 'project' });
            const original = window.fetch;
            window.fetch = async (url, options) => {
                const response = await original(url, options); const json = await response.json();
                if (url.includes('/preview?')) json.structuralChanges = { oldChapters: [{ id: 'c', title: '初稿章名', order: 0 }], currentChapters: [{ id: 'c', title: '修改后章名', order: 0 }] };
                return { ...response, json: async () => json };
            };
        });
        await page.locator('[data-mv-version="v1"]').click();
        await page.waitForFunction(() => document.querySelector('[data-mv-title]').textContent === '初稿');
        const summary = await page.locator('[data-mv-structure]').textContent();
        assert.ok(summary.includes('新增 1 场') && summary.includes('修改 1 场'));
        assert.ok(summary.includes('章节结构有变化'));
    }],
    ['pinning, naming and capacity settings stay separate from manuscript contents', async page => {
        await open(page);
        await page.locator('[data-mv-name]').fill('保留的结尾'); await page.locator('[data-mv-save-name]').click();
        await page.waitForFunction(() => window.requests.some(item => item.action === 'metadata' && item.body.name === '保留的结尾'));
        await page.locator('[data-mv-pin]').click();
        await page.waitForFunction(() => window.requests.some(item => item.action === 'metadata' && item.body.pinned === true));
        await page.locator('[data-mv-limits] > summary').click();
        await page.locator('[data-mv-quota]').fill('128'); await page.locator('[data-mv-max-versions]').fill('300');
        await page.locator('[data-mv-save-limits]').click();
        await page.waitForFunction(() => window.requests.some(item => item.action === 'settings'));
        const body = await page.evaluate(() => window.requests.find(item => item.action === 'settings').body);
        assert.equal(body.quotaBytes, 134217728); assert.equal(body.maxVersions, 300);
        assert.equal(await page.locator('[data-native-scene-editor]').inputValue(), '当前第一场');
    }],
    ['a delayed rename updates its own version without replacing a newer selection', async page => {
        await open(page); await page.evaluate(() => { window.holds.metadata = true; });
        await page.locator('[data-mv-name]').fill('迟到的第二稿名称'); await page.locator('[data-mv-save-name]').click();
        await page.waitForFunction(() => window.requests.some(r => r.action === 'metadata' && r.release));
        await page.locator('[data-mv-version="v1"]').click();
        await page.waitForFunction(() => document.querySelector('[data-mv-title]').textContent === '初稿');
        await page.evaluate(() => window.requests.find(r => r.action === 'metadata').release());
        await page.waitForFunction(() => document.querySelector('[data-mv-version="v2"]').textContent.includes('迟到的第二稿名称'));
        assert.equal(await page.locator('[data-mv-title]').textContent(), '初稿');
        assert.equal(await page.locator('[data-mv-name]').inputValue(), '初稿');
    }]
];

(async () => {
    const browser = await chromium.launch({ headless: true }); let failed = 0;
    try {
        for (const [name, run] of cases) {
            const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, timezoneId: 'Asia/Shanghai' }); page.setDefaultTimeout(6000);
            const errors = []; page.on('pageerror', error => errors.push(error.message));
            try { await setup(page); await run(page); assert.deepEqual(errors, []); console.log('PASS ' + name); }
            catch (error) { failed++; console.error('FAIL ' + name + ': ' + error.stack); }
            finally { await page.close(); }
        }
    } finally { await browser.close(); }
    assert.equal(failed, 0, `${failed} manuscript version UI cases failed`);
})().catch(error => { console.error(error); process.exitCode = 1; });
