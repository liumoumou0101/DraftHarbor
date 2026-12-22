const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const resolver = require('../src/core/context/context-resolver');

class Element {
  constructor(tag = 'div') { this.tag = tag; this.children = []; this._value = ''; this.dataset = {}; }
  setAttribute(name, value) { this[name] = String(value); }
  set value(value) { this._value = this.tag === 'select' && !this.children.some(option => option.value === value) ? '' : value; }
  get value() { return this._value; }
  appendChild(child) { this.children.push(child); if (this.tag === 'select' && this.children.length === 1) this._value = child.value; }
  append(...children) { children.forEach(child => this.appendChild(child)); }
  replaceChildren() { this.children = []; }
  addEventListener() {}
}
const source = name => fs.readFileSync(path.join(__dirname, '../src/desktop/shell', name), 'utf8');
function fixture() {
  const entry = { id: 'person', type: 'character', title: '林舟', content: '地图修复师', alwaysInContext: true };
  const scene = { id: 's', chapterId: 'ch', title: '来信', summary: '旧场景摘要' };
  const snapshot = { project: { id: 'p' }, chapters: [{ id: 'ch', title: '第一章', summary: '旧章节摘要' }], scenes: [scene], sceneContents: { s: '原句' }, compendium: [entry] };
  const state = { snapshot, activeSceneId: 's', generation: {}, context: { compendiumIds: [], compendiumTags: [], chapterModes: { ch: 'full' }, sceneModes: { s: 'summary' } }, searchQuery: '原句', searchMatchPositions: [{ start: 0, end: 2 }], searchMatchIndex: 0 };
  const elements = { contextCompendium: new Element(), contextCompendiumTags: new Element(), contextChapters: new Element(), contextScenes: new Element(), contextSummary: new Element(), replace: { value: '新句' }, editor: { value: '原句' } };
  const context = vm.createContext({ nativeEditorState: state, nativeEditorElements: () => elements, compendiumState: { entries: [entry] }, document: { createElement: tag => new Element(tag) }, window: { DraftHarborContextResolver: resolver } });
  ['writer-core.js', 'writer-prompts.js'].forEach(name => vm.runInContext(source(name), context));
  context.flushNativeEditorFields = () => {};
  context.renderNativeEditor = () => {};
  context.markNativeDirty = () => {};
  return { context, snapshot, elements };
}
const failures = [];
function test(name, fn) {
  try { fn(); console.log('PASS ' + name); }
  catch (error) { failures.push(name); console.error('FAIL ' + name + ': ' + error.message); }
}
test('context redraw preserves selected chapter and scene reference modes', () => {
  const e = fixture();
  e.context.renderNativeContext();
  e.context.renderNativeContext();
  assert.strictEqual(e.elements.contextChapters.children[0].children[0].value, 'full');
  assert.strictEqual(e.elements.contextScenes.children[0].children[0].value, 'summary');
});
test('context summary explains automatically included references', () => {
  const e = fixture();
  e.context.renderNativeContext();
  assert.ok(e.elements.contextSummary.textContent.includes('林舟'));
  assert.ok(e.elements.contextSummary.textContent.includes('自动') || e.elements.contextSummary.textContent.includes('常驻'));
});
test('typing a beat immediately updates automatic references in the context preview', () => {
  const e = fixture();
  e.snapshot.compendium[0].alwaysInContext = false;
  e.snapshot.compendium[0].contextPolicy = { mode: 'mention' };
  const beatInput = new EventTarget();
  beatInput.value = '';
  Object.assign(e.elements, { beatInput, specialButtons: [], panelTabs: [], assistantGroupTabs: [] });
  delete e.elements.editor;
  Object.assign(e.context.document, { querySelector: () => null, addEventListener() {} });
  e.context.window.addEventListener = () => {};
  e.context.renderNativeGeneration = () => {};
  vm.runInContext(source('writer-bindings.js'), e.context);
  e.context.bindNativeEditor();
  e.context.renderNativeContextSummary();
  assert.ok(!e.elements.contextSummary.textContent.includes('林舟'));

  beatInput.value = '林舟收到一封来信。';
  beatInput.dispatchEvent(new Event('input'));
  assert.strictEqual(e.context.nativeEditorState.generation.beat, beatInput.value);
  assert.ok(e.elements.contextSummary.textContent.includes('林舟'), 'mentioning a card must update the preview on the input event');

  beatInput.value = '描述港口天气。';
  beatInput.dispatchEvent(new Event('input'));
  assert.ok(!e.elements.contextSummary.textContent.includes('林舟'), 'removing the mention must remove the stale automatic reference');
});
for (const scope of ['all', 'current']) test(scope + ' replace invalidates both levels of summary', () => {
  const e = fixture();
  e.context.replaceNativeText(scope);
  assert.strictEqual(e.snapshot.sceneContents.s, '新句');
  assert.strictEqual(e.snapshot.scenes[0].summaryStale, true);
  assert.strictEqual(e.snapshot.chapters[0].summaryStale, true);
  const resolved = resolver.resolveContext({ project: { ...e.snapshot, scenes: [...e.snapshot.scenes, { id: 'next', chapterId: 'ch' }] }, selection: { currentSceneId: 'next' } });
  assert.strictEqual(resolved.sceneSummaries.length, 0, 'old summaries must not reenter automatic context');
});

test('buildNativeRewritePrompt injects scene metadata, compendium references, and prior scene summaries', () => {
  const CompendiumSchema = require('../src/core/knowledge/compendium-schema');
  const alwaysEntry = {
    id: 'person-lin',
    type: 'character',
    title: '林舟',
    content: '地图修复师，说话克制。',
    alwaysInContext: true,
    characterProfile: { voice: '简短冷静，少用感叹号' }
  };
  const mentionedEntry = {
    id: 'place-harbor',
    type: 'location',
    title: '旧灯塔',
    content: '潮湿的石阶与锈蚀铁门。',
    contextPolicy: { mode: 'mention' }
  };
  const manualEntry = {
    id: 'lore-seal',
    type: 'lore',
    title: '蜡封密信',
    content: '只有港务局密使才使用的深蓝火漆。',
    contextPolicy: { mode: 'manual' }
  };
  const prevScene = { id: 's-prev', chapterId: 'ch', title: '港口夜雨', summary: '林舟在码头接到神秘包裹。', order: 0 };
  const currentScene = { id: 's-cur', chapterId: 'ch', title: '来信', summary: '林舟在桌前拆信。', povCharacter: '林舟', tense: 'past', order: 1 };
  const body = '林舟推开窗，望向远处的旧灯塔。他拆开信封，手指微微发抖。';
  const snapshot = {
    project: { id: 'p' },
    chapters: [{ id: 'ch', title: '第一章', summary: '风波初起。' }],
    scenes: [prevScene, currentScene],
    sceneContents: { 's-prev': '码头下雨了。', 's-cur': body },
    compendium: [alwaysEntry, mentionedEntry, manualEntry]
  };
  const state = {
    snapshot,
    activeSceneId: 's-cur',
    generation: {},
    rewrite: {
      instruction: '让动作更克制',
      preset: 'custom',
      rewriteContextChars: 1200,
      regenerateUseContext: true,
      regenerateContextChars: 8000,
      selectionStart: 0,
      selectionEnd: 15,
      originalText: body.slice(0, 15)
    },
    context: { compendiumIds: ['lore-seal'], compendiumTags: [], chapterModes: {}, sceneModes: {} }
  };
  const editor = { value: body, selectionStart: 0, selectionEnd: 15, setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; } };
  const context = vm.createContext({
    nativeEditorState: state,
    nativeEditorElements: () => ({ editor }),
    currentProjectId: () => 'p',
    rewritePromptState: { prompts: [] },
    compendiumState: { entries: snapshot.compendium },
    document: { createElement: tag => new Element(tag) },
    window: { DraftHarborContextResolver: resolver, DraftHarborCompendiumSchema: CompendiumSchema }
  });
  ['writer-core.js', 'writer-prompts.js'].forEach(name => vm.runInContext(source(name), context));
  context.nativeAvoidanceInstruction = () => '';
  const prompt = context.buildNativeRewritePrompt();
  assert.ok(prompt && Array.isArray(prompt.messages));
  const userContent = prompt.messages[1].content;
  assert.ok(userContent.includes('视角人物：林舟'), 'rewrite prompt must include scene POV');
  assert.ok(userContent.includes('叙事时态：过去时'), 'rewrite prompt must include scene tense');
  assert.ok(userContent.includes('地图修复师'), 'rewrite prompt must include always-in-context compendium');
  assert.ok(userContent.includes('简短冷静，少用感叹号'), 'rewrite prompt must include character structured constraints');
  assert.ok(userContent.includes('旧灯塔'), 'rewrite prompt must include mention-triggered compendium from selection');
  assert.ok(userContent.includes('深蓝火漆'), 'rewrite prompt must include manually selected compendium');
  assert.ok(userContent.includes('林舟在码头接到神秘包裹'), 'rewrite prompt must include previous scene summary');

  const regenWithContext = context.buildNativeRegenerateSelectionPrompt();
  assert.ok(regenWithContext.messages[1].content.includes('地图修复师'), 'regenerate prompt with context must include compendium');
  assert.ok(regenWithContext.messages[1].content.includes('林舟在码头接到神秘包裹'), 'regenerate prompt with context must include prior scene summary');

  state.rewrite.regenerateUseContext = false;
  const regenWithoutContext = context.buildNativeRegenerateSelectionPrompt();
  assert.ok(!regenWithoutContext.messages[1].content.includes('参考资料'), 'regenerate prompt without context must respect unchecked toggle');
  assert.ok(!regenWithoutContext.messages[1].content.includes('前情与引用场景'), 'regenerate prompt without context must omit prior scenes');
});

assert.deepStrictEqual(failures, [], failures.join(', '));
