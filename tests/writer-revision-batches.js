const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Contract = require('../src/core/generation/ai-task-contract');
const History = require('../src/core/generation/ai-task-history');
const Runner = require('../src/core/generation/ai-task-runner');

class Element {
    constructor() {
        this.children = [];
        this.dataset = {};
        this.handlers = {};
        this.value = '';
        this.textContent = '';
        this.disabled = false;
        this.hidden = false;
        this.open = false;
    }
    addEventListener(type, handler) { (this.handlers[type] ||= []).push(handler); }
    fire(type) { return Promise.all((this.handlers[type] || []).map(handler => handler({ target: this, preventDefault() {} }))); }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    setAttribute(name, value) { this[name] = value; }
    focus() {}
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
    showModal() { this.open = true; }
    close() { this.open = false; }
}

function fixture(history = []) {
    const root = new Element();
    root.dataset.deskMode = 'revise';
    root.ownerDocument = { createElement: () => new Element(), activeElement: null };
    const controls = Object.fromEntries(['host', 'title', 'status', 'count', 'tabs', 'body', 'reasoning', 'reasoning-text',
        'previous', 'next', 'group-label', 'retry', 'regenerate', 'stop', 'accept', 'close', 'compare', 'compare-dialog',
        'compare-reference', 'compare-candidate', 'compare-left', 'compare-right', 'compare-title', 'compare-close'].map(key => [key, new Element()]));
    controls['compare-reference'].value = 'original';
    const main = new Element();
    root.querySelector = selector => selector === '[data-native-start-rewrite]' ? main
        : controls[selector.match(/^\[data-native-revision-batch-(.+)\]$/)?.[1]];
    const editor = new Element();
    editor.value = '甲段。乙段。丙段。';
    editor.setSelectionRange(3, 6);
    const elements = { editor, rewriteInstruction: { value: '压缩成一句话' }, rewritePreset: { value: 'custom' } };
    const scene = { id: 'scene-1' };
    const state = {
        snapshot: { project: { id: 'project-1' }, sceneContents: { 'scene-1': editor.value }, promptHistory: history },
        activeSceneId: scene.id,
        generation: { text: '', inProgress: false, task: 'fiction-prose' },
        rewrite: { instruction: '压缩成一句话', preset: 'custom' }
    };
    const generationBefore = JSON.stringify(state.generation);
    const requests = [];
    const messages = [];
    const storage = new Map();
    let model = 'model-one';
    let dirty = 0;
    let changed = 0;
    let shown = 0;
    let undo = null;
    const runner = Runner.createAITaskRunner({ streamGeneration(prompt, onToken, config) {
        return new Promise((resolve, reject) => requests.push({ prompt, onToken, config, resolve, reject }));
    } });
    const c = {
        window: { DraftHarborAITaskContract: Contract, DraftHarborAITaskHistory: History,
            localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) } },
        AbortController, structuredClone, console,
        nativeEditorState: state,
        nativeEditorElements: () => elements,
        currentNativeScene: () => state.activeSceneId ? { id: state.activeSceneId } : null,
        currentProjectId: () => state.snapshot.project.id,
        settingsState: { runtimeProvider: {} },
        nativeGenerationConfig: () => ({ mode: 'api', provider: 'mock', model, apiKey: 'never-persist-this', useProviderDefaults: true }),
        getNativeAITaskRunner: () => runner,
        writerEffectiveProfile: () => ({ provider: 'mock', model }),
        writerSelectedModelId: profile => profile.model,
        writerModelOverride: { profileId: 'inherit' },
        setNativeSaveStatus: message => messages.push(message),
        nativeSelectionTargetStable: target => !!target && target.snapshot === state.snapshot
            && target.projectId === state.snapshot.project.id && target.sceneId === state.activeSceneId
            && target.baseText === editor.value
            && [target.baseText, target.snapshotText].includes(state.snapshot.sceneContents[target.sceneId]),
        buildNativeRewritePrompt: () => {
            const rewrite = state.rewrite;
            const start = rewrite.selectionStart ?? editor.selectionStart;
            const end = rewrite.selectionEnd ?? editor.selectionEnd;
            if (start === end) return null;
            return { messages: [{ role: 'system', content: '只输出改写后的正文。' },
                { role: 'user', content: `${rewrite.instruction}\n${editor.value.slice(start, end)}` }],
            instruction: rewrite.instruction, selection: { start, end, selectedText: editor.value.slice(start, end) } };
        },
        rememberNativeGenerationAcceptance: (...values) => { undo = values; },
        flushNativeEditorFields: () => { state.snapshot.sceneContents[state.activeSceneId] = editor.value; },
        markNativeDirty: () => { dirty++; },
        renderNativeEditor() {},
        renderNativeGeneration() {}
    };
    const modulePath = path.join(__dirname, '../src/desktop/shell/writer-revision-batches.js');
    assert.ok(fs.existsSync(modulePath), 'revision batches have an independent controller');
    vm.runInNewContext(fs.readFileSync(modulePath, 'utf8'), c, { filename: modulePath });
    const api = c.window.bindNativeWriterRevisionBatches(root, { onChange: () => { changed++; }, showResults: () => { shown++; } });
    return { root, controls, main, editor, state, scene, elements, requests, messages, storage, api,
        context: c,
        generationBefore, dirty: () => dirty, changed: () => changed, shown: () => shown, undo: () => undo,
        setModel: value => { model = value; } };
}

async function tick() { for (let index = 0; index < 8; index++) await Promise.resolve(); }
async function finish(request, text, error = null) {
    request.onToken(text, { type: 'content' });
    if (error) request.reject(new Error(error));
    else { request.onToken('', { type: 'finish', finishReason: 'stop' }); request.resolve(); }
    await tick();
}

async function main() {
    const f = fixture();
    assert.equal(f.controls.count.value, '3');
    assert.equal((await f.api.start()).ok, true);
    assert.equal(f.requests.length, 2, 'only two independent candidate requests start concurrently');
    assert.equal(f.api.busy(), true);
    assert.equal(f.api.isEditorLocked(), true);
    assert.equal(f.shown(), 1);
    assert.equal(JSON.stringify(f.state.generation), f.generationBefore, 'revision never mutates continuation state');
    assert.notEqual(f.requests[0].config.aiTask.target.id, f.requests[1].config.aiTask.target.id);
    assert.equal(f.requests[0].config.aiTask.target.type, 'revision-candidate');
    assert.equal(f.requests[0].config.runId, undefined);
    f.setModel('model-two');
    await finish(f.requests[0], '新乙段 A。');
    assert.equal(f.requests.length, 3, 'finishing one candidate starts the queued third candidate');
    assert.equal(f.requests[2].config.model, 'model-one', 'the queued candidate keeps its batch model snapshot');
    assert.equal(f.state.snapshot.promptHistory.length, 1);
    assert.ok(!JSON.stringify(f.state.snapshot.promptHistory).includes('never-persist-this'));
    assert.equal(f.editor.value, '甲段。乙段。丙段。');
    assert.equal(f.controls.accept.disabled, false, 'a completed selected candidate may be adopted while siblings run');
    f.requests[1].onToken('未完成的 B', { type: 'content' });
    assert.equal(f.api.accept().ok, true);
    assert.equal(f.editor.value, '甲段。新乙段 A。丙段。');
    assert.equal(f.api.busy(), false);
    assert.equal(f.api.isEditorLocked(), false);
    assert.equal(f.requests[1].config.signal.aborted, true);
    assert.equal(f.state.snapshot.promptHistory.length, 3, 'stopped siblings retain cancelled history records');
    assert.equal(f.undo()[0], '甲段。乙段。丙段。');
    const accepted = f.editor.value;
    await finish(f.requests[1], '迟到的 B');
    await finish(f.requests[2], '迟到的 C');
    assert.equal(f.editor.value, accepted);
    assert.equal(f.state.snapshot.promptHistory.length, 3);
    assert.equal(f.api.accept().ok, false, 'adoption consumes the batch target exactly once');

    const g = fixture();
    g.controls.count.value = '2';
    await g.controls.count.fire('change');
    await g.api.start();
    await finish(g.requests[0], '候选 A');
    await finish(g.requests[1], '候选 B');
    await g.controls.tabs.children[1].fire('click');
    await g.api.retryCurrent();
    assert.match(g.controls.retry.textContent, /B/);
    await finish(g.requests[2], '不完整', '连接中断');
    assert.equal(g.api.state().active.candidates[1].text, '候选 B', 'retry failure retains the prior complete result');
    assert.equal(g.state.snapshot.promptHistory.length, 3);
    const frozen = JSON.stringify(g.requests[0].prompt.messages);
    g.elements.rewriteInstruction.value = '修改后的新要求';
    await g.api.regenerateAll();
    assert.equal(JSON.stringify(g.requests[3].prompt.messages), frozen, 'regenerate-all repeats the frozen request');
    assert.equal(g.api.state().groups.length, 2);
    g.api.stop();
    const beforeSync = g.changed();
    g.api.sync();
    g.api.sync();
    assert.equal(g.changed(), beforeSync, 'sync does not repeatedly report unchanged state');
    await g.controls.previous.fire('click');
    assert.equal(g.api.state().active.candidates[0].text, '候选 A', 'older groups remain available');
    g.controls['compare-reference'].value = 'A';
    await g.controls.compare.fire('click');
    assert.equal(g.controls['compare-left'].textContent, '候选 A');
    assert.equal(g.controls['compare-right'].textContent, '候选 B');

    const stale = fixture();
    await stale.api.start();
    stale.editor.value = '外部编辑后的原稿';
    await finish(stale.requests[0], '过期候选');
    stale.api.sync();
    assert.equal(stale.controls.accept.disabled, true, 'a UI refresh disables adoption after a manuscript edit');
    assert.equal(stale.api.accept().ok, false);
    assert.equal(stale.editor.value, '外部编辑后的原稿');
    stale.api.stop();
    const oldSnapshot = stale.state.snapshot;
    stale.state.snapshot = { project: { id: 'other' }, sceneContents: { 'scene-1': '新项目' }, promptHistory: [] };
    const dirtied = stale.dirty();
    stale.api.sync();
    await finish(stale.requests[1], '旧项目的迟到结果');
    assert.equal(stale.dirty(), dirtied, 'a late old-project response cannot dirty the replacement snapshot');
    assert.equal(stale.state.snapshot.promptHistory.length, 0);
    assert.ok(oldSnapshot.promptHistory.length);

    const original = fixture();
    original.controls.count.value = '1';
    await original.controls.count.fire('change');
    await original.api.start();
    await finish(original.requests[0], '历史修订稿');
    const restored = fixture(JSON.parse(JSON.stringify(original.state.snapshot.promptHistory)));
    assert.equal(restored.api.hasResults(), true);
    assert.equal(restored.api.state().active.candidates[0].text, '历史修订稿');
    assert.equal(restored.api.accept().ok, true, 'restored unchanged source can be adopted safely');

    const blocked = fixture();
    blocked.state.generation.text = '待采纳的续写';
    assert.equal((await blocked.api.start()).ok, false);
    assert.equal(blocked.requests.length, 0);
    assert.match(blocked.messages.join(''), /续写|候选/);

    const preparing = fixture();
    let settingsReady;
    preparing.context.settingsState.loading = true;
    preparing.context.settingsState.loadPromise = new Promise(resolve => { settingsReady = resolve; });
    const interruptedStart = preparing.api.start();
    assert.equal(preparing.api.busy(), true);
    preparing.state.snapshot = { project: { id: 'next-project' }, sceneContents: { 'scene-1': preparing.editor.value }, promptHistory: [] };
    preparing.api.sync();
    assert.equal(preparing.api.busy(), false, 'switching projects releases a pending settings preflight immediately');
    settingsReady();
    await interruptedStart;
    assert.equal(preparing.requests.length, 0);
    assert.equal(preparing.state.snapshot.promptHistory.length, 0);

    const missing = fixture();
    missing.context.getNativeAITaskRunner = () => null;
    await missing.api.start();
    assert.equal(missing.api.busy(), false, 'setup failure releases all queued work and the editor lock');
    assert.equal(missing.api.isEditorLocked(), false);
    assert.equal(missing.state.snapshot.promptHistory.length, 3, 'each failed setup remains inspectable in history');

    const sceneSwitch = fixture();
    await sceneSwitch.api.start();
    sceneSwitch.root.dataset.deskMode = 'write';
    sceneSwitch.api.sync();
    assert.equal(sceneSwitch.api.busy(), true, 'mode changes preserve the running revision group');
    sceneSwitch.state.activeSceneId = 'scene-2';
    sceneSwitch.api.sync();
    assert.equal(sceneSwitch.api.busy(), false, 'a scene switch stops the old selection batch');
    assert.equal(sceneSwitch.api.hasResults(), false);
    assert.equal(sceneSwitch.requests[0].config.signal.aborted, true);
    sceneSwitch.state.activeSceneId = 'scene-1';
    sceneSwitch.api.sync();
    assert.equal(sceneSwitch.api.hasResults(), true, 'returning to a scene makes its stopped group available again');

    const projectIdChange = fixture();
    await projectIdChange.api.start();
    projectIdChange.state.snapshot.project.id = 'replacement-project';
    const dirtyBeforeIdChange = projectIdChange.dirty();
    projectIdChange.api.sync();
    assert.equal(projectIdChange.api.busy(), false);
    assert.equal(projectIdChange.state.snapshot.promptHistory.length, 0, 'changing the project identity cannot attach old records to the replacement');
    assert.equal(projectIdChange.dirty(), dirtyBeforeIdChange);

    const older = fixture();
    older.controls.count.value = '1';
    await older.controls.count.fire('change');
    await older.api.start();
    await finish(older.requests[0], '上一组可用稿');
    await older.api.regenerateAll();
    await older.controls.previous.fire('click');
    assert.equal(older.api.accept().ok, true);
    assert.equal(older.requests[1].config.signal.aborted, true, 'adopting an older group stops work against the same source');
    assert.equal(older.api.busy(), false);

    const closed = fixture();
    await closed.api.start();
    closed.api.close();
    assert.equal(closed.api.retryCurrent().ok, false, 'a closed group cannot queue a hidden retry');
    assert.equal(closed.api.busy(), false);
    assert.equal((await closed.api.regenerateAll()).ok, false, 'regenerating all requires an active unconsumed source group');

    const history = fixture();
    history.controls.count.value = '1';
    await history.controls.count.fire('change');
    await history.api.start();
    await finish(history.requests[0], '第一次保存的修订稿');
    const firstAttempt = history.state.snapshot.promptHistory[0];
    const latestGroup = history.api.state().active;
    await history.api.retryCurrent();
    await finish(history.requests[1], '后来重试的修订稿');
    assert.equal(history.api.openHistory(firstAttempt).ok, true);
    assert.equal(history.api.state().active.candidates[0].text, '第一次保存的修订稿', 'opening an old attempt displays that exact saved text');
    assert.equal(latestGroup.candidates[0].text, '后来重试的修订稿', 'opening history preserves the newer candidate');
    assert.equal(history.api.target().start, 3);
    assert.equal(history.api.target().end, 6);
    assert.equal(history.requests.length, 2, 'opening a historical result never generates another draft');
    assert.equal(JSON.stringify(history.state.generation), history.generationBefore, 'historical revision never becomes a continuation candidate');
    await history.api.start();
    const oldView = history.api.state().groups.find(group => group.historicalRecordId === firstAttempt.id);
    assert.ok(oldView);
    history.api.openHistory(firstAttempt);
    assert.equal(history.api.retryCurrent().ok, false, 'history retry respects another group’s in-flight requests');
    assert.equal(history.requests.length, 3);
    history.state.activeSceneId = 'scene-2';
    history.api.sync();
    history.api.openHistory(firstAttempt);
    assert.equal(history.controls.body.textContent, '第一次保存的修订稿');
    assert.equal(history.api.retryCurrent().ok, false, 'foreign-scene history cannot start a replacement request');
    assert.equal(history.api.accept().ok, false);

    const failedAttempt = g.state.snapshot.promptHistory.find(record => record.revisionBatch?.status === 'failed');
    const latestBeforeHistory = g.api.state().active;
    const requestsBeforeHistory = g.requests.length;
    assert.equal(g.api.openHistory(failedAttempt).ok, true);
    assert.equal(g.api.state().active.candidates[1].text, '不完整', 'a failed saved attempt displays its own partial text');
    assert.equal(g.api.state().active.candidates[1].complete, false);
    assert.equal(latestBeforeHistory.candidates[1].text, '候选 B');
    assert.equal(g.requests.length, requestsBeforeHistory);

    const selection = fixture();
    await selection.api.start();
    await finish(selection.requests[0], '选择前的 A');
    await finish(selection.requests[1], '选择前的 B');
    await finish(selection.requests[2], '选择后的 C');
    await selection.controls.tabs.children[2].fire('click');
    assert.ok(selection.state.snapshot.promptHistory.every(record => record.revisionBatch.selectedIndex === 2));
    const savedSelection = JSON.parse(JSON.stringify(selection.state.snapshot.promptHistory));
    savedSelection[0].revisionBatch.selectedIndex = 0;
    savedSelection[1].revisionBatch.selectedIndex = 1;
    const restoredSelection = fixture(savedSelection);
    assert.equal(restoredSelection.api.state().active.selectedIndex, 2, 'saved candidate selection survives a renderer reload');
    assert.equal(restoredSelection.controls.body.textContent, '选择后的 C');
    assert.match(restoredSelection.controls.tabs.children[2].textContent, /修订稿 C\n完成/);
    assert.match(restoredSelection.controls.tabs.children[2]['aria-label'], /修订稿 C.*完成/);
    restoredSelection.controls['compare-reference'].value = 'A';
    await restoredSelection.controls.compare.fire('click');
    restoredSelection.controls['compare-candidate'].value = 'B';
    await restoredSelection.controls['compare-candidate'].fire('change');
    assert.equal(restoredSelection.controls['compare-left'].textContent, '选择前的 A', 'the left comparison stays pinned');
    assert.equal(restoredSelection.controls['compare-right'].textContent, '选择前的 B', 'the modal selector changes the right candidate');
    assert.ok(restoredSelection.controls['compare-left'].children.some(node => node.className === 'writer-diff-del' && node.textContent === 'A'), 'compare dialog highlights deleted tokens on the left');
    assert.ok(restoredSelection.controls['compare-right'].children.some(node => node.className === 'writer-diff-add' && node.textContent === 'B'), 'compare dialog highlights added tokens on the right');
    assert.equal(restoredSelection.api.state().active.selectedIndex, 1);
    assert.ok(restoredSelection.state.snapshot.promptHistory.every(record => record.revisionBatch.selectedIndex === 1));
    const stableDirty = restoredSelection.dirty();
    restoredSelection.api.sync();
    restoredSelection.api.sync();
    assert.equal(restoredSelection.dirty(), stableDirty, 'rendering restored selection does not schedule another save');
    console.log('Revision batch tests passed without model requests.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
