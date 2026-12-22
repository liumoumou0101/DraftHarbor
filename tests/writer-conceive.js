const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

class Element {
    constructor() {
        this.children = [];
        this.dataset = {};
        this.handlers = {};
        this.attributes = {};
        this.value = '';
        this.textContent = '';
        this.hidden = false;
        this.disabled = false;
    }

    addEventListener(type, handler) { this.handlers[type] = handler; }
    fire(type) { return this.handlers[type]?.({ target: this }); }
    setAttribute(name, value) { this.attributes[name] = value; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
}

const prompts = [
    {
        title: '楼梯间的暗号',
        focus: '动作试探',
        prompt: '让她先关掉台灯，贴近门缝辨认三下叩响的节奏；以轻微金属摩擦声制造停顿，最后在她反手握住门闩时收笔。'
    },
    {
        title: '被调包的钥匙',
        focus: '心理博弈',
        prompt: '让她透过猫眼认出对方指间刻字的铜钥匙，强压惊慌，隔门试探对方是否知道昨晚的约定，最后以对方一句反问收尾。'
    },
    {
        title: '门外的误会',
        focus: '氛围细节',
        prompt: '放大走廊潮湿的脚步回声和门缝漏进的冷风，让门外两人误以为屋内无人而低声交谈，漏出关键证词后戛然而止。'
    }
];

function fixture() {
    const root = new Element();
    root.dataset.deskMode = 'conceive';
    root.ownerDocument = { createElement: () => new Element() };
    const controls = Object.fromEntries([
        'input', 'generate', 'status', 'results', 'editor-wrap', 'editor', 'focus', 'apply', 'refresh', 'cancel'
    ].map(name => [name, new Element()]));
    const manuscript = new Element();
    manuscript.value = '她关上房门，听见外面有人走动。';
    root.querySelector = selector => selector === '[data-native-scene-editor]'
        ? manuscript : controls[selector.match(/^\[data-native-conceive-([\w-]+)\]$/)?.[1]];
    const scene = { id: 'scene-1', title: '门外' };
    const other = { id: 'scene-2', title: '下楼' };
    const nativeEditorState = {
        snapshot: { project: { id: 'project-1' }, scenes: [scene, other] },
        activeSceneId: scene.id,
        generation: { inProgress: false }
    };
    const originalSnapshot = JSON.stringify(nativeEditorState.snapshot);
    const requests = [];
    const generated = [];
    let showCount = 0;
    const storage = new Map();
    const context = {
        AbortController,
        window: {
            localStorage: {
                getItem: key => (storage.has(key) ? storage.get(key) : null),
                setItem: (key, value) => storage.set(key, String(value))
            }
        },
        nativeEditorState,
        currentNativeScene: () => nativeEditorState.snapshot.scenes.find(item => item.id === nativeEditorState.activeSceneId),
        currentNativeChapter: () => null,
        nativeSceneContent: () => '磁盘上的旧稿。',
        buildNativeRevisionContextSections: () => ['参考资料（人物/世界观/设定，改写时请严格保持一致）：\n\n-- 林舟 --\n地图修复师，说话克制。'],
        settingsState: { runtimeProvider: {} },
        nativeGenerationConfig: signal => ({ signal, model: 'selected-writer-model' }),
        streamDesktopGeneration: (prompt, onToken, config) => new Promise((resolve, reject) => {
            requests.push({ prompt, onToken, config, resolve, reject });
        })
    };
    const source = path.join(__dirname, '../src/desktop/shell/writer-conceive.js');
    assert.ok(fs.existsSync(source), 'the writer desk has an independent ideation module');
    vm.runInNewContext(fs.readFileSync(source, 'utf8'), context, { filename: source });
    const controller = context.window.bindNativeWriterConceive(root, {
        generateProse: value => generated.push(value),
        showResults: () => { showCount++; }
    });
    return { root, controls, nativeEditorState, originalSnapshot, manuscript, scene, other, requests, generated, controller, showCount: () => showCount };
}

function finish(request, text = JSON.stringify({ prompts })) {
    request.onToken('此处是思考过程', { type: 'reasoning' });
    request.onToken(text.slice(0, 23), { type: 'content' });
    request.onToken(text.slice(23), { type: 'content' });
    request.resolve();
}

async function main() {
    const blank = fixture();
    blank.manuscript.value = '';
    blank.controller.sync();
    assert.equal(blank.controls.generate.disabled, true, 'a blank scene needs an author idea');
    assert.match(blank.controls.status.textContent, /写下|输入/);
    blank.scene.summary = '门外传来脚步声。';
    blank.controller.sync();
    assert.equal(blank.controls.generate.disabled, false, 'a scene summary supports prompt expansion without an author idea');
    assert.match(blank.controls.status.textContent, /当前场景/);
    const summaryOnly = blank.controls.generate.fire('click');
    assert.match(blank.requests[0].prompt.messages[1].content, /地图修复师/, 'conceive injects compendium context when available');
    finish(blank.requests[0]);
    await summaryOnly;

    const f = fixture();
    const { controls, requests, nativeEditorState, controller } = f;
    controller.sync();
    assert.equal(controls.generate.disabled, false, 'a scene with prose supports prompt expansion without an author idea');
    assert.equal(controls['editor-wrap'].hidden, true);
    controls.input.value = '希望用悬疑方式揭开来客的身份。';
    controls.input.fire('input');
    const first = controls.generate.fire('click');
    controls.generate.fire('click');
    assert.equal(requests.length, 1, 'in-flight duplicate click sends only one request');
    assert.equal(f.showCount(), 1);
    assert.equal(requests[0].config.model, 'selected-writer-model');
    assert.equal(requests[0].config.taskKind, 'workflow-json');
    assert.match(requests[0].prompt.messages[1].content, /她关上房门/);
    assert.match(requests[0].prompt.messages[1].content, /悬疑方式/);
    finish(requests[0], `以下是扩写结果：\n\`\`\`json\n${JSON.stringify({ prompts })}\n\`\`\`\n希望有帮助。`);
    await first;
    assert.equal(controls.results.children.length, 3);
    assert.equal(controls['editor-wrap'].hidden, false);
    assert.equal(controls.apply.disabled, false, 'first prompt option is auto-selected and ready');
    assert.equal(controls.focus.textContent, '动作试探');
    assert.match(controls.editor.value, /三下叩响/);

    // Switch to option B, edit it, switch away and back to ensure edits persist
    const tabB = controls.results.children[1];
    tabB.fire('click');
    assert.equal(controls.focus.textContent, '心理博弈');
    assert.match(controls.editor.value, /铜钥匙/);
    controls.editor.value = `${controls.editor.value} 补充：窗外开始落雨。`;
    controls.editor.fire('input');
    controls.results.children[0].fire('click');
    assert.match(controls.editor.value, /三下叩响/);
    tabB.fire('click');
    assert.match(controls.editor.value, /窗外开始落雨/, 'edits to a prompt option persist across tab switches');

    // Trigger in-place prose generation
    controls.apply.fire('click');
    assert.equal(f.generated.length, 1);
    assert.match(f.generated[0], /铜钥匙/);
    assert.match(f.generated[0], /窗外开始落雨/);
    assert.equal(controls.input.value, '希望用悬疑方式揭开来客的身份。');
    assert.equal(f.manuscript.value, '她关上房门，听见外面有人走动。');
    assert.equal(JSON.stringify(nativeEditorState.snapshot), f.originalSnapshot, 'conceive leaves the project snapshot untouched');

    // Recoverable invalid output preserves previous prompt options
    const invalid = controls.refresh.fire('click');
    finish(requests[1], JSON.stringify({ prompts: [prompts[0], prompts[0], prompts[0]] }));
    await invalid;
    assert.match(controls.status.textContent, /重试|再试/);
    assert.equal(controls.generate.disabled, false);
    assert.equal(controls.results.children.length, 3, 'a recoverable error preserves prior candidates');
    assert.equal(controls.apply.disabled, false);

    // Cancel aborts request
    const cancelled = controls.generate.fire('click');
    controls.cancel.fire('click');
    assert.equal(requests[2].config.signal.aborted, true);
    finish(requests[2], JSON.stringify({ prompts: prompts.map(item => ({ ...item, title: `已取消 ${item.title}` })) }));
    await cancelled;
    assert.match(controls.status.textContent, /取消/);
    assert.equal(controls.generate.disabled, false);

    // Scene switch aborts stale request and clears options
    const stale = controls.generate.fire('click');
    nativeEditorState.activeSceneId = f.other.id;
    controller.sync();
    assert.equal(requests[3].config.signal.aborted, true, 'switching scenes aborts the old request');
    assert.equal(controls.results.children.length, 0);
    assert.equal(controls.apply.disabled, true);
    const newer = controls.generate.fire('click');
    finish(requests[4], JSON.stringify(prompts));
    await newer;
    const newResults = controls.results.children;
    finish(requests[3], JSON.stringify({ prompts: prompts.map(item => ({ ...item, title: `旧请求 ${item.title}` })) }));
    await stale;
    assert.strictEqual(controls.results.children, newResults, 'late responses cannot overwrite a newer scene’s results');

    // Switching back to scene-1 restores its cached prompt options and edits
    nativeEditorState.activeSceneId = f.scene.id;
    controller.sync();
    assert.equal(controls.results.children.length, 3, 'returning to a scene restores its cached prompt options');
    assert.match(controls.editor.value, /窗外开始落雨/, 'restored prompt options preserve prior user edits');

    // Project switch clears options
    nativeEditorState.snapshot = { ...nativeEditorState.snapshot, project: { id: 'project-2' } };
    controller.sync();
    assert.equal(controls.results.children.length, 0, 'a new project clears even an identically named scene’s results');
    assert.equal(controls.apply.disabled, true);

    // Leaving conceive cancels in-flight request
    const leave = controls.generate.fire('click');
    f.root.dataset.deskMode = 'write';
    controller.sync();
    assert.equal(requests[5].config.signal.aborted, true, 'leaving ideation cancels an in-flight request');
    requests[5].reject(new Error('连接中断'));
    await leave;
    assert.equal(controls.generate.disabled, true);
    f.root.dataset.deskMode = 'conceive';
    controller.sync();
    assert.equal(controls.generate.disabled, false);
    assert.equal(controls.results.children.length, 0);
    assert.equal(controls.input.value, '希望用悬疑方式揭开来客的身份。');
    console.log('Writer conceive prompt-expander tests passed without provider requests.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
