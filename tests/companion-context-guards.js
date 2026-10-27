const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const code = fs.readFileSync(path.join(__dirname, '../src/desktop/shell/companion-integration.js'), 'utf8');
function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}
function session(projectId, id) {
    return { projectId, id, messages: [], companion: {
        context: { kind: 'scene', sceneId: 'original-' + id, title: id, text: 'Existing pinned text: ' + id },
        decisions: [], notices: []
    } };
}
function harness(selected = null) {
    const state = { projectId: 'A', snapshot: {}, selected, writes: [], create: async () => {} };
    const capture = () => ({ projectId: state.projectId, snapshot: state.snapshot, sessionId: state.selected?.id, session: state.selected });
    const ui = {
        capture, session: () => state.selected, native: () => ({ snapshot: state.snapshot }),
        state: () => ({ generating: false }),
        isCurrent: captured => captured.projectId === state.projectId && captured.snapshot === state.snapshot && captured.sessionId === state.selected?.id,
        persist: async (value, captured) => { state.writes.push({ projectId: captured.projectId, sessionId: value.id, context: JSON.stringify(value.companion.context) }); },
        create: () => state.create(), render() {}, status() {}
    };
    const sandbox = {
        window: { WorkshopUI: ui, CompanionShell: { open() {} } },
        document: { querySelector: selector => selector === '#desktop-root' ? { dataset: { view: 'writer' } } : null },
        currentProjectId: () => state.projectId,
        currentNativeScene: () => ({ id: 'scene-' + state.projectId, title: state.projectId }),
        nativeEditorElements: () => ({ editor: { value: 'Unsaved selection from ' + state.projectId, selectionStart: 0, selectionEnd: 0 } }),
        nativeSceneContent: () => 'Persisted text from ' + state.projectId,
        loadWorkshopSessions: async () => {}
    };
    vm.runInNewContext(code, sandbox, { filename: 'companion-integration.js' });
    return { state, companion: sandbox.window.Companion };
}

async function delayedCreationProjectSwitch() {
    const { state, companion } = harness();
    const started = deferred(), response = deferred();
    state.create = async () => {
        started.resolve();
        await response.promise;
        // Match WorkshopUI.create: an old project's response must not select its task.
        if (state.projectId === 'A') state.selected = session('A', 'created-A');
    };
    const task = companion.openFromSelection();
    await started.promise;
    const destination = session('B', 'existing-B');
    const before = JSON.stringify(destination);
    state.projectId = 'B'; state.snapshot = {}; state.selected = destination;
    response.resolve();
    await task;
    assert.equal(JSON.stringify(destination), before, 'a delayed A creation must not attach A selection to B');
    assert.equal(state.writes.some(write => write.projectId === 'B'), false, 'the cancelled reset must not save another project');
}

async function sameProjectSessionSwitch() {
    const original = session('A', 'first-task');
    const { state, companion } = harness(original);
    const destination = session('A', 'second-task');
    const before = JSON.stringify(destination);
    const task = companion.openFromSelection();
    // resetContext yields at ensureTask even when a selected task already exists.
    state.selected = destination;
    await task;
    assert.equal(JSON.stringify(destination), before, 'a reset begun in the first task must not replace the second task context');
    assert.equal(state.writes.some(write => write.sessionId === destination.id), false, 'the reset must not save the newly selected task');
}

(async () => {
    let failures = 0;
    for (const test of [delayedCreationProjectSwitch, sameProjectSessionSwitch]) {
        try { await test(); console.log('PASS ' + test.name); }
        catch (error) { failures++; console.error('FAIL ' + test.name + ': ' + error.message); }
    }
    if (failures) process.exitCode = 1;
})().catch(error => { console.error(error); process.exitCode = 1; });
