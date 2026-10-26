const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function fixture(base, mode = 'append', start = base.length, end = start) {
    const editor = { value: base, selectionStart: start, selectionEnd: end, focus() {} };
    const scene = { id: 'scene-1' };
    const generation = { text: '', beat: '原指令', genTask: 'beat', reasoning: '' };
    const state = { activeSceneId: scene.id, generation, snapshot: { project: {}, scenes: [scene] }, context: { compendiumIds: [], compendiumTags: [] } };
    const requests = [];
    let saved = base;
    const context = vm.createContext({
        console: { error() {} }, AbortController, window: { DraftHarborPromptBuilder: {
            buildFictionPrompt(input) { return { messages: [{ role: 'user', content: input.sceneContext }], asString: () => input.sceneContext }; }
        } }, nativeEditorState: state,
        nativeEditorElements: () => ({ editor, insertMode: { value: mode }, beatInput: { value: generation.beat } }),
        currentNativeScene: () => scene, currentNativeChapter: () => null,
        nativeSceneContent: () => saved,
        flushNativeEditorFields: () => { saved = editor.value; },
        selectedPromptTemplate: () => ({}), nativeAvoidanceInstruction: () => '',
        settingsState: { runtimeProvider: {} },
        resetNativeGenerationStreamFlags: () => { generation.reasoning = ''; },
        renderNativeGeneration() {}, renderNativeEditor() {}, setNativeSaveStatus() {}, markNativeDirty() {}, updateNativeStats() {},
        desktopGenerationAvailable: () => true,
        streamDesktopGeneration: async (prompt, receive) => {
            requests.push(prompt.messages[0].content);
            receive(`结果${requests.length}`, { type: 'content' });
        }
    });
    for (const name of ['writer-generation.js', 'writer-generation-acceptance.js']) {
        vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/desktop/shell', name), 'utf8'), context);
    }
    context.nativeGenerationConfig = () => ({});
    return { context, editor, generation, requests };
}

(async () => {
    for (const [base, mode, start, end] of [
        ['原正文', 'append', 3, 3], ['', 'append', 0, 0],
        ['前文后文', 'cursor', 2, 2], ['前文旧段后文', 'replace', 2, 4]
    ]) {
        const f = fixture(base, mode, start, end);
        assert.strictEqual((await f.context.startNativeGeneration()).ok, true);
        const first = f.editor.value;
        assert.strictEqual((await f.context.startNativeGeneration()).ok, true);
        assert.deepStrictEqual(f.requests, [base, base], 'retry must exclude the previous output from provider context');
        assert.strictEqual(first, base, 'the first candidate must not enter the manuscript');
        assert.strictEqual(f.editor.value, base, 'replacement candidates must leave the manuscript unchanged');
        assert.strictEqual(f.generation.text, '结果2');
        f.context.acceptNativeGeneration();
        const accepted = { append: base ? `${base}\n\n结果2` : '结果2', cursor: '前文\n\n结果2\n\n后文', replace: '前文\n\n结果2\n\n后文' };
        assert.strictEqual(f.editor.value, accepted[mode], 'acceptance applies the original insertion range');
        assert.strictEqual(f.context.window.undoNativeGenerationAcceptance().ok, true);
        f.context.discardNativeGeneration();
        assert.strictEqual(f.editor.value, base, 'discard must also restore an empty scene');
    }
    const edited = fixture('原文');
    await edited.context.startNativeGeneration();
    edited.editor.value += '人工修改';
    const retained = edited.editor.value;
    assert.strictEqual((await edited.context.startNativeGeneration()).reason, 'editor-changed');
    assert.strictEqual(edited.editor.value, retained);
    assert.strictEqual(edited.requests.length, 1, 'retry must not silently overwrite manual edits');

    const history = fixture('前文旧段后文', 'replace', 2, 4);
    await history.context.startNativeGeneration();
    await history.context.retryNativeHistoryRecord({ beat: '新的指令' });
    assert.deepStrictEqual(history.requests, ['前文旧段后文', '前文旧段后文']);
    assert.strictEqual(history.editor.value, '前文旧段后文');
    history.context.acceptNativeGeneration();
    assert.strictEqual(history.editor.value, '前文\n\n结果2\n\n后文');

    for (const partial of ['', '部分结果']) {
        const failed = fixture('前文旧段后文', 'replace', 2, 4);
        const stream = failed.context.streamDesktopGeneration;
        failed.context.streamDesktopGeneration = async (_prompt, receive) => {
            if (partial) receive(partial, { type: 'content' });
            const error = new Error('cancelled');
            error.name = 'AbortError';
            throw error;
        };
        await failed.context.startNativeGeneration();
        failed.context.streamDesktopGeneration = stream;
        assert.strictEqual((await failed.context.startNativeGeneration()).ok, true);
        assert.deepStrictEqual(failed.requests, ['前文旧段后文'], 'retry after interruption must retain the original context');
    }

    const accepted = fixture('原文');
    await accepted.context.startNativeGeneration();
    accepted.context.acceptNativeGeneration();
    const acceptedText = accepted.editor.value;
    assert.strictEqual((await accepted.context.startNativeGeneration()).reason, 'empty-beat', 'a new directed generation requires a fresh instruction after adoption');
    accepted.generation.beat = '接下来让来客敲门。';
    assert.strictEqual((await accepted.context.startNativeGeneration()).ok, true);
    assert.strictEqual(accepted.requests[1], acceptedText, 'generation after acceptance should continue from accepted prose');

    for (const outcome of ['empty', 'failure', 'cancelled', 'truncated']) {
        const retained = fixture('原文');
        await retained.context.startNativeGeneration();
        retained.context.streamDesktopGeneration = async (_prompt, receive) => {
            if (outcome === 'empty') return;
            receive('失败的部分候选', { type: 'content' });
            if (outcome === 'truncated') { receive('', { type: 'finish', finishReason: 'length' }); return; }
            throw Object.assign(new Error('local fixture failure'), { name: outcome === 'cancelled' ? 'AbortError' : 'Error' });
        };
        assert.strictEqual((await retained.context.startNativeGeneration()).ok, false);
        assert.strictEqual(retained.generation.text, '结果1', `${outcome} must keep the previous candidate`);
        assert.strictEqual(retained.editor.value, '原文');
    }

    const frozen = fixture('原文');
    frozen.context.buildNativePrompt = () => ({ messages: [{ role: 'user', content: frozen.generation.beat }] });
    await frozen.context.startNativeGeneration();
    frozen.generation.beat = '改过的要求';
    await frozen.context.startNativeGeneration({ retry: true });
    await frozen.context.startNativeGeneration();
    assert.deepStrictEqual(frozen.requests, ['原指令', '原指令', '改过的要求'], 'same-condition retries freeze their request, new requests read edited requirements');
    frozen.generation.beat = '';
    assert.strictEqual((await frozen.context.startNativeGeneration({ retry: true })).ok, true, 'clearing draft requirements does not invalidate a frozen retry');
    assert.strictEqual(frozen.requests[3], '改过的要求');

    const historical = fixture('前文后文', 'cursor', 2, 2);
    await historical.context.startNativeGeneration();
    historical.editor.selectionStart = 0;
    historical.editor.selectionEnd = 0;
    historical.context.insertNativeHistoryRecord({ resultText: '历史候选' });
    assert.strictEqual(historical.editor.value, '前文后文');
    historical.context.acceptNativeGeneration();
    assert.strictEqual(historical.editor.value, '前文\n\n历史候选\n\n后文', 'a history replacement must keep the active candidate insertion target');
    console.log('Writer retry regression tests passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
