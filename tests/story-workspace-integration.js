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
  let contextAttempts = 0;
  context.window.StoryWorkspace.setContext = input => { calls.push(['context',input]); contextAttempts++; return contextAttempts > 1; };
  assert.strictEqual(await context.window.syncStoryWorkspaceContext(), false);
  assert.strictEqual(await context.window.syncStoryWorkspaceContext(), true);
  assert.strictEqual(contextAttempts,2,'failed context must retry the identical snapshot');
  assert.strictEqual(await context.window.syncStoryWorkspaceContext(), true);
  assert.strictEqual(contextAttempts,2,'successful unchanged context is cached');

  context.nativeEditorState.snapshot.writerRevision = 'writer-save-2';
  context.nativeEditorState.snapshot.sceneContents.one = '同一快照对象中新保存的正文';
  assert.strictEqual(await context.window.syncStoryWorkspaceContext(), true);
  assert.strictEqual(contextAttempts, 3, 'in-place writer save refreshes the story session instead of reusing an old revision');
  assert.strictEqual(calls[calls.length - 1][1].project.scenes[0].content, '同一快照对象中新保存的正文');

  assert.strictEqual(calls[0][1].project.scenes[0].content, '旧正文');
  let resolveOldContext;
  let rejectOldContext;
  context.nativeEditorState.snapshot = {...context.nativeEditorState.snapshot};
  context.window.StoryWorkspace.setContext = input => {
    contextAttempts++; calls.push(['context',input]);
    if(input.project.id==='a') return new Promise(resolve=>{resolveOldContext=resolve;});
    return true;
  };
  const oldContext = context.window.syncStoryWorkspaceContext();
  assert.strictEqual(context.window.syncStoryWorkspaceContext(),oldContext,'dedupe in-flight identical loads');
  const initialSnapshot=context.nativeEditorState.snapshot;
  const bSnapshot={project:{id:'b'},scenes:[],chapters:[],sceneContents:{}};
  context.nativeEditorState.snapshot=bSnapshot;
  assert.strictEqual(await context.window.syncStoryWorkspaceContext(),true);
  const attemptsAfterB=contextAttempts;
  resolveOldContext(true);
  assert.strictEqual(await oldContext,false,'late success must not mark old project synchronized');
  assert.strictEqual(await context.window.syncStoryWorkspaceContext(),true);
  assert.strictEqual(contextAttempts,attemptsAfterB,'late old completion cannot invalidate successful new context');
  context.nativeEditorState.snapshot=initialSnapshot;
  context.window.StoryWorkspace.setContext = ()=>Promise.reject(Error('temporary listing failure'));
  assert.strictEqual(await context.window.syncStoryWorkspaceContext(),false);
  context.window.StoryWorkspace.setContext = ()=>true;
  assert.strictEqual(await context.window.syncStoryWorkspaceContext(),true,'rejected loads must also retry');
  // A late rejection likewise cannot erase a newer successful synchronization.
  context.nativeEditorState.snapshot={...initialSnapshot};
  context.window.StoryWorkspace.setContext = input => input.project.id==='a' ? new Promise((_resolve,reject)=>{rejectOldContext=reject;}) : true;
  const rejectedOld=context.window.syncStoryWorkspaceContext();
  context.nativeEditorState.snapshot=bSnapshot;
  assert.strictEqual(await context.window.syncStoryWorkspaceContext(),true);
  rejectOldContext(Error('late failure'));
  assert.strictEqual(await rejectedOld,false);
  context.window.StoryWorkspace.setContext=()=>{throw Error('cached new context should not reload');};
  assert.strictEqual(await context.window.syncStoryWorkspaceContext(),true);
  context.nativeEditorState.snapshot=initialSnapshot;
  // Match loadContext: a same-project refresh ignores sceneId unless forceScene is true.
  context.nativeEditorState.snapshot = {...initialSnapshot};
  context.nativeEditorState.activeSceneId = 'one';
  let actualSession = null;
  let failSceneSwitch = true;
  const forcedAttempts = [];
  context.window.StoryWorkspace.setContext = input => {
    forcedAttempts.push(input);
    if (actualSession?.projectId === input.project.id && (!input.forceScene || input.sceneId === actualSession.sceneId)) return true;
    if (input.forceScene && failSceneSwitch) { failSceneSwitch = false; return false; }
    actualSession = { projectId: input.project.id, sceneId: input.sceneId };
    return true;
  };
  assert.strictEqual(await context.window.syncStoryWorkspaceContext(), true);
  assert.strictEqual(actualSession.sceneId, 'one');
  context.nativeEditorState.activeSceneId = 'two';
  assert.strictEqual(await context.window.syncStoryWorkspaceContext(), false);
  assert.strictEqual(actualSession.sceneId, 'one', 'failed flush retains old scene');
  assert.strictEqual(await context.window.syncStoryWorkspaceContext(), true);
  assert.strictEqual(actualSession.sceneId, 'two', 'retry must actually open requested scene instead of refreshing prior scene');
  assert.strictEqual(forcedAttempts[forcedAttempts.length - 1].forceScene, true);
  const successfulSwitchAttempts = forcedAttempts.length;
  assert.strictEqual(await context.window.syncStoryWorkspaceContext(), true);
  assert.strictEqual(forcedAttempts.length, successfulSwitchAttempts);
  context.nativeEditorState.activeSceneId = 'one';
  context.nativeEditorState.snapshot = initialSnapshot;
  context.nativeEditorState.generation = { pendingSceneId: 'one', text: '待采用内容' };
  await assert.rejects(context.window.prepareStoryWorkspaceMutation({ projectId: 'a', write: true }), /候选/);
  assert.strictEqual(await context.window.prepareStoryWorkspaceMutation({ projectId: 'a', write: false }), true);
  context.nativeEditorState.generation = {};
  const secondScene = { id: 'two', chapterId: 'other-chapter' };
  context.nativeEditorState.snapshot = { ...initialSnapshot, scenes: [...initialSnapshot.scenes, secondScene] };
  context.nativeEditorState.expandedChapterIds = new Set();
  let renderedScene = '';
  context.renderNativeEditor = () => { renderedScene = context.nativeEditorState.activeSceneId; };
  assert.strictEqual(typeof context.window.selectStoryWorkspaceScene, 'function', 'workflow scene choices share the writer current scene');
  context.ensureNativeProjectSaved = async () => false;
  await assert.rejects(context.window.selectStoryWorkspaceScene('a', 'two'), /保存/);
  assert.strictEqual(context.nativeEditorState.activeSceneId, 'one', 'failed writer save keeps its current scene');
  context.ensureNativeProjectSaved = async () => true;
  assert.strictEqual(await context.window.selectStoryWorkspaceScene('a', 'two'), true);
  assert.strictEqual(context.nativeEditorState.activeSceneId, 'two');
  assert.strictEqual(context.nativeEditorState.activeChapterId, 'other-chapter');
  assert.strictEqual(renderedScene, 'two', 'writer render uses the synchronized scene');
  assert.strictEqual(context.nativeEditorState.snapshot.currentSceneId, 'two');
  let finishSceneSave;
  context.ensureNativeProjectSaved = () => new Promise(resolve => { finishSceneSave = resolve; });
  const delayedSelection = context.window.selectStoryWorkspaceScene('a', 'one');
  await Promise.resolve();
  context.nativeEditorState.snapshot = bSnapshot;
  finishSceneSave(true);
  await assert.rejects(delayedSelection, /项目/);
  assert.strictEqual(context.nativeEditorState.activeSceneId, 'two', 'late scene selection does not overwrite newer project context');
  context.nativeEditorState.snapshot = initialSnapshot;
  context.nativeEditorState.activeSceneId = 'one';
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
  context.settingsState = { settings: { workflowGeneration: { providerProfileId: 'workflow-profile' }, providerProfiles: [{ id: 'workflow-profile', name: '工作流专用' }] } };
  context.normalizeDesktopSettings = value => value;
  let configOptions;
  context.runtimeProviderConfig = options => { configOptions = options; return { provider: 'test', model: 'story-model', apiKey: 'private-key' }; };
  assert(context.window.getStoryWorkspaceModelLabel().includes('story-model'));
  assert.strictEqual(configOptions.profileId, 'workflow-profile');
  assert(!context.window.getStoryWorkspaceModelLabel().includes('private-key'));
  const destinations = [];
  context.setView = view => destinations.push(view);
  context.setSettingsCategory = category => destinations.push(category);
  context.window.openStoryWorkspaceSettings();
  context.window.openStoryWorkspaceLibrary();
  context.window.openStoryWorkspaceWriter();
  assert.deepStrictEqual(destinations, ['settings', 'workflow', 'bookshelf', 'writer']);
  console.log('Story workspace integration guards passed (writer save, pending candidate and late project response).');
})().catch((error) => { console.error(error); process.exitCode = 1; });
