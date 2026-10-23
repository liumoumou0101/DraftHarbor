'use strict';
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const { createBuffers } = require('../src/desktop/shell/story-workspace');

class Element {
    constructor() { this.dataset = {}; this.value = ''; this.children = []; this.listeners = {}; this.hidden = false; this.selectionStart = 0; this.selectionEnd = 0; }
    append(...nodes) { this.children.push(...nodes); }
    appendChild(node) { this.children.push(node); return node; }
    replaceChildren(...nodes) { this.children = nodes; }
    setAttribute(key, value) { this[key] = value; }
    addEventListener(key, listener) { this.listeners[key] = listener; }
    scrollIntoView() {}
    focus() {}
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
}
function harness(storage = new Map()) {
    const elements = new Map(), requests = [], timers = [], host = { addEventListener() {}, dispatchEvent() {}, localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) } };
    const element = key => { if (!elements.has(key)) elements.set(key, new Element()); return elements.get(key); };
    const fields = ['intent', 'seedText', 'outcome', 'boundaries', 'protectedText', 'styleExample', 'styleNotes', 'targetChars'].map(name => { const input = new Element(); input.dataset.storyField = name; return input; });
    const document = { activeElement: null, querySelector: selector => element(selector), querySelectorAll: selector => selector === '[data-story-field]' ? fields : [], createElement: () => new Element(), createTextNode: text => ({ textContent: text }) };
    let responder;
    const context = { window: host, document, globalThis: host, console, Map, Set, URLSearchParams, CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options?.detail; } }, setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {}, fetch: async (url, options) => { const request = { url, body: options ? JSON.parse(options.body) : null }; requests.push(request); return { ok: true, json: () => responder(request) }; } };
    host.document = document;
    vm.runInNewContext(fs.readFileSync(require.resolve('../src/desktop/shell/story-workspace'), 'utf8'), context);
    host.bindStoryWorkspace();
    return { host, document, fields, requests, timers, el: name => element(`[data-story-${name}]`), respond: fn => { responder = fn; } };
}
function session(projectId, revision = 1, text = '候选原文') { return { id: projectId + '-session', projectId, sceneId: 'scene', title: projectId, revision, brief: { intent: '已保存意图' }, source: { text: '<script>原稿</script>' }, candidates: [{ id: 'candidate', text, createdAt: '2026-10-24', review: { findings: [], knowledge: [] } }], activeCandidateId: 'candidate', adoptions: [] }; }
const project = id => ({ id, title: id, scenes: [{ id: 'scene', title: '第一幕' }] });
const tick = () => new Promise(resolve => setImmediate(resolve));
(async () => {
    const buffers = createBuffers(); buffers.set('intent', '初稿'); const sent = buffers.snapshot(); buffers.set('intent', '请求期间的新修改'); buffers.acknowledge(sent); assert.strictEqual(buffers.get('intent').value, '请求期间的新修改'); assert(buffers.dirty); buffers.acknowledge(buffers.snapshot()); assert(!buffers.dirty);
    const h = harness(); let stored = session('A'), releaseSave;
    h.respond(request => request.url.includes('?projectId=') && !request.url.includes('/session?') ? { ok: true, sessions: [] } : request.url.endsWith('/create') ? { ok: true, session: stored } : request.url.endsWith('/update') ? new Promise(resolve => { releaseSave = () => { stored = { ...stored, revision: stored.revision + 1, brief: request.body.brief }; resolve({ ok: true, session: stored }); }; }) : { ok: true, session: stored });
    await h.host.StoryWorkspace.setContext({ project: project('A') });
    assert.strictEqual(h.el('brief').open, false, 'saved candidate opens in prose-first mode'); h.el('brief').open = true; h.host.renderStoryWorkspace(); assert.strictEqual(h.el('brief').open, true, 'poll/render preserves author decision to edit requirements');
    assert.strictEqual(h.el('source').textContent, '<script>原稿</script>', 'source is rendered as literal text');
    const intent = h.fields[0]; intent.value = '第一次修改'; h.document.activeElement = intent; intent.listeners.input();
    const firstSave = h.host.StoryWorkspace.flush(); await tick();
    intent.value = '保存途中继续修改'; intent.listeners.input(); releaseSave(); await firstSave;
    assert(h.host.StoryWorkspace.hasUnsaved(), 'save acknowledgement must not erase newer input'); assert.strictEqual(intent.value, '保存途中继续修改', 'focused input remains intact');
    const secondSave = h.host.StoryWorkspace.flush(); await tick(); releaseSave(); await secondSave;
    assert.strictEqual(h.requests.filter(r => r.url.endsWith('/update'))[1].body.expectedRevision, 2, 'queued save uses returned revision');
    assert.strictEqual(stored.brief.intent, '保存途中继续修改'); assert(!h.host.StoryWorkspace.hasUnsaved());
    intent.value = '必须保留'; intent.listeners.input();
    h.respond(request => { if (request.url.endsWith('/update')) throw new Error('磁盘暂不可用'); return { ok: true, sessions: [] }; });
    assert.strictEqual(await h.host.StoryWorkspace.setContext({ project: project('B') }), false);
    assert.strictEqual(h.host.StoryWorkspace.getSession().projectId, 'A', 'failed save prevents leaving original context'); assert(h.host.StoryWorkspace.hasUnsaved()); assert.strictEqual(intent.value, '必须保留');
    const race = harness(); let releaseA;
    race.respond(request => request.url.endsWith('/create') ? request.body.projectId === 'A' ? new Promise(resolve => { releaseA = () => resolve({ ok: true, session: session('A') }); }) : { ok: true, session: session('B') } : { ok: true, sessions: [] });
    const openA = race.host.StoryWorkspace.setContext({ project: project('A') }); const duplicateA = race.host.StoryWorkspace.setContext({ project: project('A') }); assert.strictEqual(openA, duplicateA, 'duplicate concurrent context loads share one promise'); await tick(); assert.strictEqual(race.requests.filter(r => r.url.endsWith('/create')).length, 1);
    await race.host.StoryWorkspace.setContext({ project: project('B') }); releaseA(); await openA;
    assert.strictEqual(race.host.StoryWorkspace.getSession().projectId, 'B', 'late project response cannot replace active project');
    assert.strictEqual(race.el('title').textContent, 'B');
    for (const dirtyKind of ['brief', 'candidate']) {
        const history = harness(); let saved = session('history'); saved.candidates.unshift({ ...saved.candidates[0], id: 'older', text: '历史正文' });
        history.respond(request => {
            if (request.url.endsWith('/create')) return { ok: true, session: saved };
            if (request.url.endsWith('/update')) {
                saved = { ...saved, revision: saved.revision + 1 };
                if (request.body.brief) saved.brief = request.body.brief;
                if (request.body.candidateText !== undefined) { saved.candidates = [...saved.candidates, { ...saved.candidates[0], id: 'manual', text: request.body.candidateText }]; saved.activeCandidateId = 'manual'; }
                if (request.body.activeCandidateId) saved.activeCandidateId = request.body.activeCandidateId;
                return { ok: true, session: saved };
            }
            return { ok: true, sessions: [] };
        });
        await history.host.StoryWorkspace.setContext({ project: project('history') });
        if (dirtyKind === 'brief') { history.fields[0].value = '未保存要求'; history.fields[0].listeners.input(); }
        else { history.el('prose').value = '未保存候选编辑'; history.el('prose').listeners.input(); }
        history.el('history').value = 'older'; await history.el('history').onchange();
        assert.strictEqual(saved.activeCandidateId, 'older', dirtyKind + ' save cannot replace author history choice');
        if (dirtyKind === 'candidate') assert(saved.candidates.some(c => c.id === 'manual' && c.text === '未保存候选编辑'), 'candidate edits survive history switch as revision');
        const focusedRailButton = history.el('scenes').children[0]; history.document.activeElement = focusedRailButton; history.host.renderStoryWorkspace(); assert.strictEqual(history.el('scenes').children[0], focusedRailButton, 'unchanged poll render preserves rail button identity and focus');
    }
    for (const jobState of ['failed', 'interrupted']) {
        const jobs = harness(); let persisted = session('jobs'); persisted.job = { action: 'review', status: 'running', partialText: '{"findings":[' };
        jobs.respond(request => request.url.endsWith('/create') ? { ok: true, session: persisted } : request.url.includes('/session?') ? { ok: true, session: { ...persisted, revision: 2, job: { action: 'review', status: jobState, error: { message: '模型连接中断' } } } } : { ok: true, sessions: [] });
        await jobs.host.StoryWorkspace.setContext({ project: project('jobs') }); await tick();
        assert(jobs.el('status').textContent.includes('模型连接中断')); assert(!jobs.el('status').textContent.includes('[object Object]')); assert(jobs.el('status').textContent.includes('手动重试'));
    }
    for (const action of ['draft', 'repair', 'review', 'prepare', 'extract']) {
        const stream = harness(), streamed = session('stream'); streamed.job = { action, status: 'running', partialText: 'stream content' };
        stream.respond(request => request.url.endsWith('/create') || request.url.includes('/session?') ? { ok: true, session: streamed } : { ok: true, sessions: [] });
        await stream.host.StoryWorkspace.setContext({ project: project('stream') }); await tick();
        assert.strictEqual(stream.el('partial').hidden, !['draft', 'repair'].includes(action), action + ' stream visibility respects prose vs structured output');
    }
    const repair = harness(); let releaseRepair; const beforeRepair = session('repair'); beforeRepair.job = { action: 'repair', status: 'running' };
    repair.respond(request => request.url.endsWith('/create') ? { ok: true, session: beforeRepair } : request.url.includes('/session?') ? new Promise(resolve => { releaseRepair = () => resolve({ ok: true, session: { ...beforeRepair, revision: 2, activeCandidateId: 'repaired', candidates: [...beforeRepair.candidates, { ...beforeRepair.candidates[0], id: 'repaired', text: '修改后的正文' }], job: { action: 'repair', status: 'completed' } } }); }) : { ok: true, sessions: [] });
    await repair.host.StoryWorkspace.setContext({ project: project('repair') }); await tick(); repair.el('prose').selectionStart = 0; repair.el('prose').selectionEnd = 2; repair.el('prose').listeners.mouseup(); assert.strictEqual(repair.el('repair').hidden, false); releaseRepair(); await tick(); assert.strictEqual(repair.el('repair').hidden, true, 'successful repair clears range belonging to old candidate');
    for (const hasAdoption of [false, true]) {
        const revision = harness(); let persisted = session('revision');
        if (hasAdoption) { persisted.candidates[0].stale = true; persisted.adoptions = [{ id: 'adoption', candidateId: 'candidate', status: 'applied', undoneAt: null }]; }
        else { persisted.candidates = []; persisted.activeCandidateId = null; }
        revision.respond(request => {
            if (request.url.endsWith('/revise')) { persisted = { ...persisted, revision: persisted.revision + 1, activeCandidateId: 'source-copy', candidates: [...persisted.candidates, { id: 'source-copy', text: persisted.source.text, origin: 'source', createdAt: '2026-10-24', review: { findings: [], knowledge: [] } }] }; return { ok: true, session: persisted }; }
            return request.url.endsWith('/create') || request.url.includes('/session?') ? { ok: true, session: persisted } : { ok: true, sessions: [] };
        });
        await revision.host.StoryWorkspace.setContext({ project: project('revision') });
        assert.strictEqual(revision.el('revise').disabled, false, 'source revision available without generation and after adoption');
        if (hasAdoption) { assert.strictEqual(revision.el('version-label').textContent, '已采用的版本'); assert.strictEqual(revision.el('adopt-label').textContent, '已采用的版本'); assert(revision.el('adopt-note').textContent.includes('从原稿继续修订')); assert(!revision.el('adopt-note').textContent.includes('重新生成')); revision.el('prose').selectionStart = 0; revision.el('prose').selectionEnd = 2; revision.el('prose').listeners.mouseup(); }
        await revision.el('revise').onclick();
        const request = revision.requests.find(item => item.url.endsWith('/revise')); assert.strictEqual(request.body.projectId, 'revision'); assert.strictEqual(request.body.sessionId, 'revision-session'); assert.strictEqual(request.body.expectedRevision, 1);
        assert.strictEqual(revision.el('prose').value, persisted.source.text, 'source copy becomes separate editable candidate'); assert.strictEqual(revision.el('repair').hidden, true); assert(revision.el('history').children.some(option => option.textContent.includes('原稿修订'))); assert.strictEqual(persisted.candidates.length, hasAdoption ? 2 : 1, 'old candidate history remains');
    }
    const storage = new Map(); const theme = harness(storage); theme.el('theme').onclick(); assert.strictEqual(theme.el('root').dataset.palette, 'night'); const nightReload = harness(storage); assert.strictEqual(nightReload.el('root').dataset.palette, 'night', 'night preference survives reload'); nightReload.el('theme').onclick(); const dayReload = harness(storage); assert.strictEqual(dayReload.el('root').dataset.palette, 'day', 'day preference survives reload'); assert.strictEqual(dayReload.el('theme').textContent, '夜读');
    console.log('story workspace: input acknowledgement, sequential revisions, failed-save retention and project fencing passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
