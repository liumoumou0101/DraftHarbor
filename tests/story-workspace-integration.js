const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

(async () => {
  const calls = [];
  let resolveFetch;
  let fetched = { project: { id: 'a', name: '潮汐城' }, scenes: [{ id: 'one', chapterId: 'chapter' }], chapters: [], sceneContents: { one: '新版正文' } };
  const context = {
    window: { StoryWorkspace: { setContext: (input) => calls.push(['context', input]) } },
    nativeEditorState: { snapshot: { project: { id: 'a', name: '潮汐城' }, scenes: [{ id: 'one', chapterId: 'chapter' }], chapters: [], sceneContents: { one: '旧正文' } }, activeSceneId: 'one', generation: {}, dirty: false },
    currentProjectId: () => context.nativeEditorState.snapshot.project.id,
    ensureNativeProjectSaved: async () => true,
    fetchProjectSnapshot: async () => fetched,
    loadNativeProjectEditor: (snapshot) => { calls.push(['load', snapshot]); context.nativeEditorState.snapshot = snapshot; },
    renderContextStrip: () => {},
    loadReaderFromProjectSnapshot: async () => {},
    setNativeSaveStatus: () => {},
    console
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/desktop/shell/story-workspace-integration.js'), 'utf8'), context);
  context.window.syncStoryWorkspaceContext();
  assert.strictEqual(calls[0][1].project.scenes[0].content, '旧正文');
  context.nativeEditorState.generation = { pendingSceneId: 'one', text: '待采用内容' };
  await assert.rejects(context.window.prepareStoryWorkspaceMutation({ projectId: 'a', write: true }), /候选/);
  assert.strictEqual(await context.window.prepareStoryWorkspaceMutation({ projectId: 'a', write: false }), true);
  context.nativeEditorState.generation = {};
  context.ensureNativeProjectSaved = async () => false;
  await assert.rejects(context.window.prepareStoryWorkspaceMutation({ projectId: 'a' }), /保存/);
  context.ensureNativeProjectSaved = async () => true;
  await assert.rejects(context.window.prepareStoryWorkspaceMutation({ projectId: 'b' }), /项目/);
  await context.window.applyStoryWorkspaceProject({ id: 'a' }, 'one');
  assert.strictEqual(context.nativeEditorState.snapshot.sceneContents.one, '新版正文');
  assert.strictEqual(context.nativeEditorState.snapshot.currentSceneId, 'one');
  const loadCount = calls.filter(([name]) => name === 'load').length;
  context.fetchProjectSnapshot = () => new Promise((resolve) => { resolveFetch = resolve; });
  const pending = context.window.applyStoryWorkspaceProject({ id: 'a' }, 'one');
  await Promise.resolve();
  context.nativeEditorState.snapshot = { project: { id: 'b' }, scenes: [], chapters: [], sceneContents: {} };
  resolveFetch(fetched);
  assert.strictEqual(await pending, false);
  assert.strictEqual(calls.filter(([name]) => name === 'load').length, loadCount);
  context.nativeEditorState.snapshot = fetched;
  context.fetchProjectSnapshot = async () => { context.nativeEditorState.dirty = true; return fetched; };
  await assert.rejects(context.window.applyStoryWorkspaceProject({ id: 'a' }, 'one'), /新修改/);
  console.log('Story workspace integration guards passed (writer save, pending candidate and late project response).');
})().catch((error) => { console.error(error); process.exitCode = 1; });
