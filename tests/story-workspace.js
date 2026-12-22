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
function harness(storage = new Map(), options = {}) {
    const elements = new Map(), requests = [], timers = [], host = { addEventListener() {}, dispatchEvent() {}, localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) } };
    const element = key => { if (!elements.has(key)) elements.set(key, new Element()); return elements.get(key); };
    const fields = ['intent', 'seedText', 'outcome', 'boundaries', 'protectedText', 'styleExample', 'styleNotes', 'targetChars'].map(name => { const input = new Element(); input.dataset.storyField = name; return input; });
    const group = (key, names) => names.map(name => { const node = new Element(); node.dataset['story' + key[0].toUpperCase() + key.slice(1)] = name; return node; });
    const groups = { field: fields, phase: group('phase', ['prepare', 'write', 'finish']), go: group('go', ['prepare', 'write', 'finish']), stage: group('stage', ['prepare', 'write finish', 'finish']), tab: group('tab', ['candidate', 'source']), action: group('action', ['prepare', 'draft', 'repair', 'review', 'extract']) };
    const absent = new Set((options.omit || []).map(name => `[data-story-${name}]`));
    const document = { activeElement: null, querySelector: selector => absent.has(selector) ? null : element(selector), querySelectorAll: selector => groups[selector.slice(12, -1)] || [], createElement: () => new Element(), createTextNode: text => ({ textContent: text }) };
    let responder;
    const context = { window: host, document, globalThis: host, console, Map, Set, URLSearchParams, CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options?.detail; } }, setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout() {}, fetch: async (url, options) => { const request = { url, body: options ? JSON.parse(options.body) : null }; requests.push(request); return { ok: true, json: () => responder(request) }; } };
    host.document = document;
    vm.runInNewContext(fs.readFileSync(require.resolve('../src/desktop/shell/story-workspace'), 'utf8'), context);
    host.bindStoryWorkspace();
    return { host, document, context, fields, groups, requests, timers, el: name => element(`[data-story-${name}]`), respond: fn => { responder = fn; } };
}
function session(projectId, revision = 1, text = '候选原文') { return { id: projectId + '-session', projectId, sceneId: 'scene', title: projectId, revision, brief: { intent: '已保存意图' }, source: { text: '<script>原稿</script>' }, candidates: [{ id: 'candidate', text, createdAt: '2026-10-24', review: { findings: [], knowledge: [] } }], activeCandidateId: 'candidate', adoptions: [] }; }
const project = id => ({ id, title: id, scenes: [{ id: 'scene', title: '第一幕' }] });
const tick = () => new Promise(resolve => setImmediate(resolve));
(async () => {
    for (const field of ['candidateText', 'intent', 'seedText', 'outcome', 'boundaries', 'protectedText', 'styleExample', 'styleNotes', 'targetChars']) {
        const manual = harness(); let saved = session('manual-save');
        manual.respond(request => {
            if (request.url.endsWith('/update')) saved = { ...saved, revision: saved.revision + 1, brief: request.body.brief || saved.brief, candidates: saved.candidates.map(candidate => ({ ...candidate, text: request.body.candidateText ?? candidate.text })) };
            return request.url.endsWith('/create') || request.body ? { ok: true, session: saved } : { ok: true, sessions: [] };
        });
        await manual.host.StoryWorkspace.setContext({ project: project('manual-save') });
        const input = field === 'candidateText' ? manual.el('prose') : manual.fields.find(node => node.dataset.storyField === field);
        assert.strictEqual(manual.el('save').disabled, true, 'clean buffers do not need manual save');
        input.value = '刚输入的修改'; manual.document.activeElement = input; input.setSelectionRange(2, 4);
        input.listeners.input();
        assert.strictEqual(manual.el('save').disabled, false, field + ' immediately enables manual save before autosave fires');
        assert.strictEqual(manual.el('adopt').disabled, true, 'unsaved changes immediately disable adopting an earlier saved version');
        assert.strictEqual(manual.document.activeElement, input); assert.strictEqual(input.selectionStart, 2); assert.strictEqual(input.selectionEnd, 4);
        assert.strictEqual(input.value, '刚输入的修改', 'dirty-control refresh preserves current input');
        await manual.el('save').onclick();
        assert.strictEqual(manual.el('save').disabled, true, field + ' manual save acknowledges the submitted edit');
        const request = manual.requests.find(item => item.url.endsWith('/update'));
        assert.strictEqual(field === 'candidateText' ? request.body.candidateText : request.body.brief[field], '刚输入的修改');
    }
    const unified = harness(); let unifiedSession = session('unified');
    unified.respond(request => request.url.endsWith('/create') || request.url.includes('/session?') ? { ok: true, session: unifiedSession } : { ok: true, sessions: [] });
    await unified.host.StoryWorkspace.setContext({ project: project('unified') });
    assert.strictEqual(unified.el('root').dataset.phase, 'write', 'existing candidate resumes writing');
    unified.groups.tab[1].onclick();
    assert.strictEqual(unified.el('prose').hidden, false, 'saved-prose comparison must keep the action target visible');
    assert.strictEqual(unified.el('source').hidden, false);
    assert(!unified.el('version-label').textContent.includes('只读'), 'candidate heading must describe the visible working candidate');
    unified.el('prose').value = '在切换步骤时仍保留'; unified.el('prose').listeners.input();
    unified.groups.phase[0].onclick();
    assert.strictEqual(unified.el('root').dataset.phase, 'prepare');
    assert.strictEqual(unified.el('brief').open, true, 'returning to preparation exposes editable requirements');
    assert.strictEqual(unified.groups.stage[0].hidden, false);
    assert.strictEqual(unified.groups.stage[1].hidden, true);
    unified.groups.go[2].onclick();
    assert.strictEqual(unified.el('prose').value, '在切换步骤时仍保留');
    assert(unified.host.StoryWorkspace.hasUnsaved(), 'phase navigation does not acknowledge or discard buffers');
    assert.strictEqual(unified.groups.stage[1].hidden, false, 'space-separated stages share the same working candidate');
    assert.strictEqual(unified.groups.stage[2].hidden, false);
    const directions = harness(); let directionSession = { ...session('directions'), selectedDecisionId: 'direction', decisions: [{ id: 'direction', title: '把秘密说出口' }] };
    directions.respond(request => {
        if (request.url.endsWith('/update')) directionSession = { ...directionSession, revision: directionSession.revision + 1, brief: request.body.brief || directionSession.brief, selectedDecisionId: request.body.selectedDecisionId };
        return request.url.endsWith('/create') || request.body ? { ok: true, session: directionSession } : { ok: true, sessions: [] };
    });
    await directions.host.StoryWorkspace.setContext({ project: project('directions') });
    const draftAction = directions.groups.action.find(node => node.dataset.storyAction === 'draft');
    assert.strictEqual(draftAction.textContent, '按选定方向写一稿');
    directions.fields[0].value = '另一种想法'; directions.fields[0].listeners.input();
    assert.strictEqual(draftAction.textContent, '按这个想法写一稿', 'edited intention stops presenting an old direction as selected');
    await directions.host.StoryWorkspace.flush();
    assert.strictEqual(directionSession.selectedDecisionId, null);
    await directions.el('directions').children[0].children[0].onclick();
    assert.strictEqual(directionSession.selectedDecisionId, 'direction', 'author can explicitly select the earlier direction again');
    for (const action of ['draft', 'repair', 'review', 'extract', 'prepare']) {
        for (const jobStatus of ['completed', 'failed', 'cancelled']) {
            const steps = harness(); let complete;
            const current = session('steps'); current.job = { id: 'job', action, status: 'running' };
            steps.respond(request => request.url.endsWith('/create') ? { ok: true, session: current } : request.url.includes('/session?') ? new Promise(resolve => { complete = () => resolve({ ok: true, session: { ...current, revision: 2, job: { ...current.job, status: jobStatus } } }); }) : { ok: true, sessions: [] });
            await steps.host.StoryWorkspace.setContext({ project: project('steps') }); await tick();
            steps.groups.phase[0].onclick(); complete(); await tick();
            assert.strictEqual(steps.el('root').dataset.phase, jobStatus === 'completed' ? ({ draft: 'write', repair: 'write', review: 'finish', extract: 'finish', prepare: 'prepare' })[action] : 'prepare', `${action}/${jobStatus} changes stage only for a completed result`);
        }
    }
    for (const resultStatus of ['completed', 'failed', 'cancelled', 'interrupted']) {
        const drafting = harness(); let finishDraft;
        const pendingDraft = { ...session('first-draft'), candidates: [], activeCandidateId: '', job: { id: 'first', action: 'draft', status: 'running', partialText: '第一段正在写出来' } };
        drafting.respond(request => request.url.endsWith('/create') ? { ok: true, session: pendingDraft } : request.url.includes('/session?') ? new Promise(resolve => { finishDraft = () => resolve({ ok: true, session: { ...pendingDraft, revision: 2, candidates: resultStatus === 'completed' ? session('first-draft').candidates : [], activeCandidateId: resultStatus === 'completed' ? 'candidate' : '', job: { ...pendingDraft.job, status: resultStatus } } }); }) : { ok: true, sessions: [] });
        await drafting.host.StoryWorkspace.setContext({ project: project('first-draft') }); await tick();
        assert.strictEqual(drafting.el('root').dataset.phase, 'write', 'first draft opens the writing stage while text streams');
        assert.strictEqual(drafting.groups.stage[1].hidden, false, 'stream is inside a visible writing panel');
        assert.strictEqual(drafting.el('partial').hidden, false);
        assert.strictEqual(drafting.el('empty').hidden, true, 'a running first draft does not show an empty-manuscript invitation');
        assert.strictEqual(drafting.groups.phase[2].disabled, true, 'partial output cannot be treated as a completed candidate');
        finishDraft(); await tick();
        assert.strictEqual(drafting.el('root').dataset.phase, resultStatus === 'completed' ? 'write' : 'prepare', resultStatus + ' gives first-draft recovery without inventing a candidate');
        assert.strictEqual(drafting.groups.phase[2].disabled, resultStatus !== 'completed');
    }
    const selected = harness(); let selectedSession = session('selection');
    selected.respond(request => {
        if (request.url.endsWith('/update')) selectedSession = { ...selectedSession, revision: selectedSession.revision + 1, activeCandidateId: 'saved-copy', candidates: [...selectedSession.candidates, { ...selectedSession.candidates[0], id: 'saved-copy', text: request.body.candidateText }] };
        return request.url.endsWith('/create') || request.body ? { ok: true, session: selectedSession } : { ok: true, sessions: [] };
    });
    await selected.host.StoryWorkspace.setContext({ project: project('selection') });
    selected.el('prose').value = '选中的新文字'; selected.el('prose').listeners.input();
    selected.el('prose').setSelectionRange(0, 3); selected.el('prose').listeners.mouseup(); selected.el('instruction').value = '写得更克制';
    await selected.host.StoryWorkspace.flush();
    assert.strictEqual(selected.el('repair').hidden, false, 'same-text save migrates exact selection to saved candidate');
    assert.strictEqual(selected.el('instruction').value, '写得更克制');
    await selected.groups.action.find(node => node.dataset.storyAction === 'repair').onclick();
    const selectedRequest = selected.requests.find(request => request.url.endsWith('/start'));
    assert(selectedRequest, 'valid selection remains usable after autosave changes candidate identity');
    assert.deepStrictEqual(selectedRequest.body.range, { start: 0, end: 3 });
    assert.strictEqual(selectedRequest.body.instruction, '写得更克制');
    const historySelection = harness(); let historySession = session('history-selection');
    historySession.candidates.push({ ...historySession.candidates[0], id: 'identical-history' });
    historySelection.respond(request => {
        if (request.url.endsWith('/update')) historySession = { ...historySession, revision: historySession.revision + 1, activeCandidateId: request.body.activeCandidateId };
        return request.url.endsWith('/create') || request.body ? { ok: true, session: historySession } : { ok: true, sessions: [] };
    });
    await historySelection.host.StoryWorkspace.setContext({ project: project('history-selection') });
    historySelection.el('prose').setSelectionRange(0, 2); historySelection.el('prose').listeners.mouseup(); historySelection.el('instruction').value = '上一稿的要求';
    historySelection.el('history').value = 'identical-history'; await historySelection.el('history').onchange();
    assert.strictEqual(historySelection.el('repair').hidden, true, 'explicit version switch clears selection even when prose is identical');
    assert.strictEqual(historySelection.el('instruction').value, '', 'revision instruction belongs to the chosen version');
    const sceneSelection = harness(); const sceneCalls = []; let maySelect = false;
    sceneSelection.host.selectStoryWorkspaceScene = async (projectId, sceneId) => { sceneCalls.push({ projectId, sceneId }); return maySelect || sceneId === 'scene'; };
    sceneSelection.respond(request => request.url.endsWith('/create') ? { ok: true, session: { ...session('scene-selection'), id: request.body.sceneId + '-session', sceneId: request.body.sceneId } } : { ok: true, sessions: [] });
    await sceneSelection.host.StoryWorkspace.setContext({ project: { ...project('scene-selection'), scenes: [{ id: 'scene' }, { id: 'other' }] } });
    await sceneSelection.el('scenes').children[1].onclick();
    assert.strictEqual(sceneSelection.host.StoryWorkspace.getSession().sceneId, 'scene', 'writer precondition failure retains the old workflow scene');
    maySelect = true; await sceneSelection.el('scenes').children[1].onclick();
    assert.strictEqual(sceneSelection.host.StoryWorkspace.getSession().sceneId, 'other');
    assert.deepStrictEqual(sceneCalls[sceneCalls.length - 1], { projectId: 'scene-selection', sceneId: 'other' });
    for (const pauseAt of ['response', 'writer-save']) {
        const sceneRace = harness(); let release, holdWriterSave = false;
        const native = { snapshot: { project: { id: 'writer-race' }, scenes: [{ id: 'scene' }, { id: 'two' }, { id: 'three' }], sceneContents: {} }, activeSceneId: 'scene', generation: {}, dirty: false, expandedChapterIds: new Set() };
        Object.assign(sceneRace.context, { nativeEditorState: native, currentProjectId: () => native.snapshot.project.id, ensureNativeProjectSaved: async () => {
            if (holdWriterSave) { holdWriterSave = false; return new Promise(resolve => { release = () => resolve(true); }); }
            return true;
        }, renderNativeEditor() {}, renderContextStrip() {} });
        vm.runInNewContext(fs.readFileSync(require.resolve('../src/desktop/shell/story-workspace-integration'), 'utf8'), sceneRace.context);
        sceneRace.respond(request => {
            if (request.url.endsWith('/create')) {
                const opened = { ...session('writer-race'), id: 'writer-race-' + request.body.sceneId, sceneId: request.body.sceneId };
                if (request.body.sceneId === 'two') {
                    if (pauseAt === 'response') return new Promise(resolve => { release = () => resolve({ ok: true, session: opened }); });
                    holdWriterSave = true;
                }
                return { ok: true, session: opened };
            }
            return { ok: true, sessions: [] };
        });
        await sceneRace.host.syncStoryWorkspaceContext();
        const switching = sceneRace.el('scenes').children[1].onclick(); await tick();
        assert.strictEqual(typeof release, 'function', pauseAt + ' request reaches its held boundary');
        native.activeSceneId = 'three'; release(); await switching; await tick();
        assert.strictEqual(native.activeSceneId, 'three', pauseAt + ' late scene response must not overwrite a newer writer scene choice');
        assert.strictEqual(sceneRace.host.StoryWorkspace.getSession().sceneId, 'three', pauseAt + ' workflow follows the newer writer choice after rejecting obsolete load');
    }
    const writerSave = harness(); let writerSession = session('writer-save');
    writerSave.respond(request => {
        if (request.url.endsWith('/revise')) assert.strictEqual(request.body.expectedRevision, 2, 'revision is refreshed after a writer save reconciles the source');
        return request.url.endsWith('/create') || request.url.includes('/session?') || request.body ? { ok: true, session: writerSession } : { ok: true, sessions: [] };
    });
    await writerSave.host.StoryWorkspace.setContext({ project: project('writer-save') });
    writerSave.host.prepareStoryWorkspaceMutation = async () => { writerSession = { ...writerSession, revision: 2, source: { text: '刚在写作页保存的正文' } }; return true; };
    await writerSave.el('revise').onclick();
    assert(writerSave.requests.some(request => request.url.endsWith('/revise')));
    assert(!writerSave.el('status').textContent.includes('revision is refreshed'), 'revise must not submit the pre-save session revision');
    const sourceOnly = harness(new Map(), { omit: ['advanced', 'advanced-panel', 'model', 'settings', 'open-library', 'open-writer', 'comparison', 'empty-project', 'session-content'] });
    const sourceSession = { ...session('source'), candidates: [], activeCandidateId: null, sourceReview: { findings: [{ quote: '原稿', message: '旧来源检查' }], knowledge: [] } };
    sourceOnly.respond(request => request.url.endsWith('/create') ? { ok: true, session: sourceSession } : { ok: true, sessions: [] });
    await sourceOnly.host.StoryWorkspace.setContext({ project: project('source') });
    assert.strictEqual(sourceOnly.el('root').dataset.phase, 'prepare');
    assert.strictEqual(sourceOnly.groups.phase[1].disabled, true, 'writing requires a candidate');
    assert.strictEqual(sourceOnly.groups.phase[2].disabled, true, 'confirmation requires a candidate');
    for (const action of ['review', 'extract']) assert.strictEqual(sourceOnly.groups.action.find(node => node.dataset.storyAction === action).disabled, true, action + ' needs a visible candidate');
    assert(!sourceOnly.el('findings').children.some(node => node.children?.some(child => child.textContent === '旧来源检查')), 'source-only results do not masquerade as candidate review');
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
    await repair.host.StoryWorkspace.setContext({ project: project('repair') }); await tick(); repair.el('prose').selectionStart = 0; repair.el('prose').selectionEnd = 2; repair.el('prose').listeners.mouseup(); repair.el('instruction').value = '让冲突更清楚'; repair.document.activeElement = repair.el('prose'); assert.strictEqual(repair.el('repair').hidden, false); releaseRepair(); await tick(); assert.strictEqual(repair.el('repair').hidden, true, 'successful repair clears range belonging to old candidate');
    assert.strictEqual(repair.el('instruction').value, '', 'a new revision clears instructions for the old selection');
    assert.strictEqual(repair.el('prose').value, '修改后的正文', 'completed candidate replaces the displayed version even when its editor retained focus');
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
        if (hasAdoption) assert.strictEqual(revision.el('continue').hidden, false, 'adoption keeps an explicit continue-revising action');
        await revision.el(hasAdoption ? 'continue' : 'revise').onclick();
        const request = revision.requests.find(item => item.url.endsWith('/revise')); assert.strictEqual(request.body.projectId, 'revision'); assert.strictEqual(request.body.sessionId, 'revision-session'); assert.strictEqual(request.body.expectedRevision, 1);
        assert.strictEqual(revision.el('prose').value, persisted.source.text, 'source copy becomes separate editable candidate'); assert.strictEqual(revision.el('repair').hidden, true); assert(revision.el('history').children.some(option => option.textContent.includes('原稿修订'))); assert.strictEqual(persisted.candidates.length, hasAdoption ? 2 : 1, 'old candidate history remains');
        assert.strictEqual(revision.el('root').dataset.phase, 'write', 'continue revising returns to the visible working manuscript');
    }
    // Destructive transitions must drain newer stamped input belonging to the old session.
    for (const route of ['rail', 'rail-candidate', 'context', 'precondition', 'new-scene']) {
        const move = harness(), old = session('owner'); old.sceneId = 'one'; old.id = 'owner-one'; let savedIntent = old.brief.intent; let releaseSave, releaseGate; let held = false;
        const twoSceneProject = { ...project('owner'), scenes: [{ id: 'one', title: '一' }, { id: 'two', title: '二' }] };
        move.respond(request => {
            if (request.url.endsWith('/create')) { if (request.body.projectId === 'owner' && request.body.sceneId === 'one') return { ok: true, session: old }; return { ok: true, session: { ...session(request.body.projectId), id: request.body.projectId + '-' + request.body.sceneId, sceneId: request.body.sceneId } }; }
            if (request.url.endsWith('/update')) { const finish = () => { savedIntent = request.body.candidateText ?? request.body.brief?.intent ?? savedIntent; old.brief = request.body.brief || old.brief; old.revision++; return { ok: true, session: { ...old } }; }; if (['rail', 'rail-candidate', 'context'].includes(route) && !held) { held = true; return new Promise(resolve => { releaseSave = () => resolve(finish()); }); } return finish(); }
            if (request.url.endsWith('/new-scene')) return new Promise(resolve => { releaseGate = () => resolve({ ok: true, session: { ...session('owner'), id: 'owner-new', sceneId: 'new' }, project: { ...twoSceneProject, scenes: [...twoSceneProject.scenes, { id: 'new' }] } }); });
            return { ok: true, sessions: [] };
        });
        await move.host.StoryWorkspace.setContext({ project: twoSceneProject, sceneId: 'one' });
        if (route === 'precondition') move.host.prepareStoryWorkspaceMutation = () => new Promise(resolve => { releaseGate = resolve; });
        const edit = text => { const input = route === 'rail-candidate' ? move.el('prose') : move.fields[0]; input.value = text; input.listeners.input(); };
        edit('first edit');
        const switching = route === 'context' ? move.host.StoryWorkspace.setContext({ project: project('other') }) : route === 'new-scene' ? move.el('next').onclick() : move.el('scenes').children[1].onclick();
        await tick(); assert.strictEqual(move.fields[0].disabled, true, route + ' locks editing throughout transition'); edit('newer edit during ' + route); if (releaseSave) releaseSave(); if (releaseGate) releaseGate(); await switching;
        assert.strictEqual(savedIntent, 'newer edit during ' + route, route + ' transition persists newer old-session edit before replacing buffers');
        assert(!move.host.StoryWorkspace.hasUnsaved()); assert(move.requests.filter(request => request.url.endsWith('/update')).every(request => request.body.projectId === 'owner' && request.body.sessionId === 'owner-one'), 'newer edits are saved to owning old session');
    }
    for (const phase of ['precondition', 'response']) {
        const race = harness(); let release;
        race.respond(request => {
            if (request.url.endsWith('/create')) return { ok: true, session: session(request.body.projectId) };
            if (request.url.endsWith('/new-scene')) return new Promise(resolve => { release = () => resolve({ ok: true, session: { ...session('old-project'), id: 'created-old', sceneId: 'new' }, project: project('old-project') }); });
            return { ok: true, sessions: [] };
        });
        await race.host.StoryWorkspace.setContext({ project: project('old-project') });
        if (phase === 'precondition') race.host.prepareStoryWorkspaceMutation = options => options.projectId === 'old-project' ? new Promise(resolve => { release = resolve; }) : Promise.resolve(true);
        const next = race.el('next').onclick(); await tick(); await race.host.StoryWorkspace.setContext({ project: project('new-project') }); release(); await next;
        assert.strictEqual(race.host.StoryWorkspace.getSession().projectId, 'new-project', phase + ' completion cannot replace newer project');
        if (phase === 'precondition') assert(!race.requests.some(request => request.url.endsWith('/new-scene')), 'stale precondition must not send next-scene request to another project');
    }
    const failedMove = harness(); let rejectSave; const failedOwner = session('failed-owner');
    failedMove.respond(request => request.url.endsWith('/create') ? { ok: true, session: failedOwner } : request.url.endsWith('/update') ? new Promise((_resolve, reject) => { rejectSave = reject; }) : { ok: true, sessions: [] });
    await failedMove.host.StoryWorkspace.setContext({ project: { ...project('failed-owner'), scenes: [{ id: 'scene' }, { id: 'two' }] } });
    failedMove.fields[0].value = 'first'; failedMove.fields[0].listeners.input(); const failedSwitch = failedMove.el('scenes').children[1].onclick(); await tick(); failedMove.fields[0].value = 'newer retained after failed save'; failedMove.fields[0].listeners.input(); rejectSave(Error('disk unavailable')); await failedSwitch;
    assert.strictEqual(failedMove.host.StoryWorkspace.getSession().sceneId, 'scene'); assert(failedMove.host.StoryWorkspace.hasUnsaved()); assert.strictEqual(failedMove.fields[0].value, 'newer retained after failed save');
    for (const change of ['manual', 'review']) {
        const knowledge = harness(); let stored = session('knowledge'); stored.job = { action: 'draft', status: 'cancelled' }; const proposal = id => ({ id, kind: 'world', certainty: 'explicit', text: id, quote: '候选', start: 0, end: 2 }); stored.candidates[0].review.knowledge = [proposal('old-knowledge')]; let adoptedIds;
        knowledge.respond(request => {
            if (request.url.endsWith('/update')) { stored = { ...stored, revision: stored.revision + 1, activeCandidateId: 'manual', candidates: [...stored.candidates, { ...stored.candidates[0], id: 'manual', text: request.body.candidateText, review: { findings: [], knowledge: [] } }] }; }
            if (request.url.endsWith('/adopt')) adoptedIds = request.body.acceptedKnowledgeIds;
            return request.url.endsWith('/create') || request.url.includes('/session?') || request.body ? { ok: true, session: stored } : { ok: true, sessions: [] };
        });
        await knowledge.host.StoryWorkspace.setContext({ project: project('knowledge') }); const check = knowledge.el('knowledge').children[0].children[1].children[0]; check.checked = true; check.onchange();
        if (change === 'manual') { knowledge.el('prose').value = '手动修改后的正文'; knowledge.el('prose').listeners.input(); await knowledge.host.StoryWorkspace.flush(); }
        else { stored = { ...stored, revision: 2, candidates: [{ ...stored.candidates[0], review: { findings: [], knowledge: [proposal('new-knowledge')] } }] }; await knowledge.host.StoryWorkspace.setContext({ project: project('knowledge') }); const freshCheck = knowledge.el('knowledge').children[0].children[1].children[0]; freshCheck.checked = true; freshCheck.onchange(); }
        await knowledge.el('adopt').onclick(); assert.deepStrictEqual(Array.from(adoptedIds), change === 'manual' ? [] : ['new-knowledge'], change + ' adopts only selected valid current proposals'); assert(knowledge.el('status').textContent.includes('已采用'), 'successful adoption status is not overridden by historical cancelled generation');
    }
    const storage = new Map(); const theme = harness(storage); theme.el('theme').onclick(); assert.strictEqual(theme.el('root').dataset.palette, 'night'); const nightReload = harness(storage); assert.strictEqual(nightReload.el('root').dataset.palette, 'night', 'night preference survives reload'); nightReload.el('theme').onclick(); const dayReload = harness(storage); assert.strictEqual(dayReload.el('root').dataset.palette, 'day', 'day preference survives reload'); assert.strictEqual(dayReload.el('theme').textContent, '夜读');
    const thoughts = harness();
    let storedThoughts = {
        ...session('thoughts'),
        job: { id: 'live', action: 'draft', status: 'running', reasoning: '先检查人物的动机。<script>literal</script>', model: 'gemini-4-argon', createdAt: '2026-11-05T14:00:00Z' },
        reasoningHistory: [{ id: 'older', action: 'prepare', status: 'completed', reasoning: '旧方向：让冲突来自人物的选择。', model: 'another-model', createdAt: '2026-11-05T13:00:00Z' }]
    };
    thoughts.respond(request => request.url.endsWith('/create') || request.url.includes('/session?') ? { ok: true, session: storedThoughts } : { ok: true, sessions: [] });
    let copiedThoughts;
    thoughts.host.navigator = { clipboard: { writeText: async text => { copiedThoughts = text; } } };
    await thoughts.host.StoryWorkspace.setContext({ project: project('thoughts') });
    assert.strictEqual(thoughts.el('reasoning').hidden, false, 'summary entry is visible during scene creation');
    assert.strictEqual(thoughts.el('reasoning').open, true, 'a new running generation exposes its summary');
    assert.strictEqual(thoughts.el('reasoning-text').textContent, storedThoughts.job.reasoning, 'model text is rendered literally and separately from candidate prose');
    assert.strictEqual(thoughts.el('prose').value, '候选原文');
    assert.match(thoughts.el('reasoning-meta').textContent, /gemini-4-argon/);
    thoughts.el('reasoning').open = false;
    storedThoughts = { ...storedThoughts, job: { ...storedThoughts.job, reasoning: storedThoughts.job.reasoning + '再核对叙事距离。' } };
    await thoughts.host.StoryWorkspace.setContext({ project: project('thoughts') });
    assert.strictEqual(thoughts.el('reasoning').open, false, 'polling must respect an explicit collapse');
    assert.match(thoughts.el('reasoning-text').textContent, /再核对叙事距离/);
    thoughts.el('reasoning-history').value = 'older';
    thoughts.el('reasoning-history').onchange();
    assert.strictEqual(thoughts.el('reasoning-text').textContent, '旧方向：让冲突来自人物的选择。');
    await thoughts.el('reasoning-copy').onclick();
    assert.strictEqual(copiedThoughts, '旧方向：让冲突来自人物的选择。', 'copy follows selected generation, never the latest prose');
    await thoughts.host.StoryWorkspace.setContext({ project: project('thoughts') });
    assert.strictEqual(thoughts.el('reasoning-history').value, 'older', 'live updates do not steal history selection');
    storedThoughts = { ...storedThoughts, job: { id: 'no-summary', action: 'review', status: 'completed', reasoning: '', createdAt: '2026-11-05T15:00:00Z' } };
    await thoughts.host.StoryWorkspace.setContext({ project: project('thoughts') });
    assert.match(thoughts.el('reasoning-status').textContent, /未返回/);
    assert.strictEqual(thoughts.el('reasoning-copy').disabled, true);
    assert.strictEqual(thoughts.el('reasoning-text').hidden, true);
    storedThoughts = session('fresh-thoughts');
    await thoughts.host.StoryWorkspace.setContext({ project: project('fresh-thoughts') });
    assert.strictEqual(thoughts.el('reasoning-text').textContent, '', 'switching scenes cannot leak another scene summary');
    assert.match(thoughts.el('reasoning-status').textContent, /尚无|尚未|生成后/);
    console.log('story workspace: input safety, generation summary history/copy and project fencing passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
