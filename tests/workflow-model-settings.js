const assert = require('assert/strict');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const vm = require('vm');
const settings = require('../desktop/services/settings-service');
const schema = require('../src/core/settings/settings-schema');
const projects = require('../desktop/services/project-service');
const { createStorySessionService } = require('../desktop/services/story-session-service');

const initialSettings = {
  providerSettings: { mode: 'api', provider: 'openai-compatible', endpoint: 'https://writer.invalid/v1/chat/completions', apiKey: 'writer-secret', model: 'writer-default' },
  providerProfiles: [
    { id: 'a', name: '连接甲', provider: 'openai-compatible', endpoint: 'https://a.invalid/v1/chat/completions', apiKey: 'a-secret', model: 'a-default' },
    { id: 'b', name: '连接乙', provider: 'openai-compatible', endpoint: 'https://b.invalid/v1/chat/completions', apiKey: 'b-secret', model: 'b-default' },
  ],
  workflowGeneration: { providerProfileId: 'a', model: 'vendor/unknown-custom-model' },
  globalPrompt: { enabled: true, content: '作者的独立要求' },
};

async function fixture(test) {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'draftharbor-workflow-model-'));
  try { await settings.writeSettings(dataRoot, initialSettings); await test(dataRoot); }
  finally {
    const target = path.resolve(dataRoot);
    assert.equal(path.dirname(target), path.resolve(os.tmpdir()));
    assert.ok(path.basename(target).startsWith('draftharbor-workflow-model-'));
    await fs.rm(target, { recursive: true, force: true });
  }
}

async function settingsHarness() {
  const pending = [];
  const fields = {
    '[data-settings-workflow-profile]': { value: 'a' },
    '[data-settings-api-key]': { value: 'unsaved-api-key' },
    '[data-settings-model]': { value: 'unsaved-writer-model' },
  };
  const counters = { render: 0 };
  const context = {
    settingsState: { settings: schema.normalizeDesktopSettings(initialSettings), loading: false, saving: false },
    nativeEditorState: { snapshot: null },
    profileEditState: { editingId: 'a' },
    window: { DraftHarborSettingsSchema: schema },
    document: { querySelector: selector => fields[selector] || null, querySelectorAll: () => [] },
    normalizeDesktopTheme: value => value,
    renderWriterModelControl() {}, renderNativeGeneration() {}, applyDesktopTheme() {}, setNativeSaveStatus() {},
    fetch: (url, options) => new Promise((resolve, reject) => pending.push({ url, options, resolve, reject })),
    console: { warn() {} },
  };
  vm.createContext(context);
  for (const file of ['settings-mutations.js', 'settings.js', 'story-workspace-integration.js', 'writer-global-prompt.js', 'style-guard.js']) {
    vm.runInContext(await fs.readFile(path.join(__dirname, '../src/desktop/shell', file), 'utf8'), context);
  }
  context.renderSettingsForm = () => { counters.render++; };
  context.renderSettingsProfiles = () => {};
  context.fillSettingsProfileSelects = () => {};
  context.refreshStaleModelCatalogs = () => {};
  context.setSettingsStatus = () => {};
  const respond = (request, workflow = initialSettings.workflowGeneration) => request.resolve({
    ok: true, status: 200,
    json: async () => ({ ok: true, settings: schema.publicSettings({ ...initialSettings, workflowGeneration: workflow }) }),
  });
  return { context, pending, fields, counters, respond };
}

const tests = [
  ['workflow model override survives storage, public settings, and a partial update', () => fixture(async dataRoot => {
    const before = await settings.readSettings(dataRoot);
    assert.equal(before.workflowGeneration.model, 'vendor/unknown-custom-model', 'a custom model need not exist in a built-in catalog');
    assert.equal(settings.publicSettings(before).workflowGeneration.model, 'vendor/unknown-custom-model');
    const saved = await settings.updateSettings(dataRoot, { workflowGeneration: { model: 'another/model' } });
    assert.deepEqual(saved.workflowGeneration, { providerProfileId: 'a', model: 'another/model' });
    assert.deepEqual(saved.providerSettings, before.providerSettings, 'quick workflow selection cannot alter writer defaults or its key');
    assert.deepEqual(saved.providerProfiles, before.providerProfiles, 'quick selection cannot edit shared connection models or keys');
    assert.deepEqual(saved.globalPrompt, before.globalPrompt);
    const inherited = await settings.updateSettings(dataRoot, { workflowGeneration: { model: '' } });
    assert.equal(inherited.workflowGeneration.model, '', 'empty override must remain empty, not a literal model ID');
    assert.equal(schema.normalizeDesktopSettings({}).workflowGeneration.model, '', 'older settings safely inherit the connection model');
  })],
  ['next generation uses the chosen model while default connections remain unchanged', () => fixture(async dataRoot => {
    const created = await projects.createProject(dataRoot, { id: 'workflow-model', title: '切换模型回归' });
    const service = createStorySessionService();
    const base = { dataRoot, projectId: created.project.id };
    let result = await service.createSession({ ...base, sceneId: created.project.scenes[0].id, brief: { intent: '写一段新的场景' } });
    let session = result.session;
    const calls = [];
    const previous = globalThis.__draftHarborGenerationStub;
    globalThis.__draftHarborGenerationStub = async (_prompt, onToken, config) => {
      calls.push(config);
      onToken('使用选定模型生成的文字。', { type: 'content' });
    };
    async function draft() {
      const args = extra => ({ ...base, sessionId: session.id, expectedRevision: session.revision, ...extra });
      result = await service.startJob(args({ action: 'draft' }));
      session = result.session;
      const deadline = Date.now() + 5000;
      while (session.job.status === 'running' && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 5));
        result = await service.getSession(args()); session = result.session;
      }
      assert.equal(session.job.status, 'completed', JSON.stringify(session.job.error));
      assert.equal(JSON.stringify(result).includes('-secret'), false, 'no credentials in public session responses');
      return calls[calls.length - 1];
    }
    try {
      let config = await draft();
      assert.equal(config.model, 'vendor/unknown-custom-model');
      assert.equal(config.profileId, 'a');
      assert.equal(config.apiKey, 'a-secret');
      assert.equal(result.generation.model, config.model);
      await settings.updateSettings(dataRoot, { workflowGeneration: { model: '' } });
      config = await draft();
      assert.equal(config.model, 'a-default', 'clearing the override restores the selected connection default');
      await settings.updateSettings(dataRoot, { workflowGeneration: { providerProfileId: 'b', model: '' } });
      config = await draft();
      assert.equal(config.model, 'b-default');
      assert.equal(config.apiKey, 'b-secret');
      await settings.updateSettings(dataRoot, { workflowGeneration: { providerProfileId: 'inherit', model: 'writer-connection-alternate' } });
      config = await draft();
      assert.equal(config.model, 'writer-connection-alternate');
      assert.equal(config.apiKey, 'writer-secret');
      assert.equal((await settings.readSettings(dataRoot)).providerSettings.model, 'writer-default');
      await settings.updateSettings(dataRoot, { workflowGeneration: { providerProfileId: 'inherit', model: '' } });
      config = await draft();
      assert.equal(config.model, 'writer-default', 'both inheritance controls restore the global default');
    } finally { globalThis.__draftHarborGenerationStub = previous; }
  })],
  ['saving the main settings form preserves same-connection override and resets on connection change', async () => {
    const workflowProfile = { value: 'a' };
    const elements = { '[data-settings-workflow-profile]': workflowProfile };
    const context = {
      settingsState: { settings: schema.normalizeDesktopSettings(initialSettings) },
      window: { DraftHarborSettingsSchema: schema },
      document: { querySelector: selector => elements[selector] || null },
      normalizeDesktopTheme: value => value,
    };
    vm.createContext(context);
    for (const file of ['settings-mutations.js', 'settings.js']) vm.runInContext(await fs.readFile(path.join(__dirname, '../src/desktop/shell', file), 'utf8'), context);
    assert.equal(context.collectSettingsForm().workflowGeneration.model, 'vendor/unknown-custom-model');
    workflowProfile.value = 'b';
    const changed = context.collectSettingsForm().workflowGeneration;
    assert.equal(changed.providerProfileId, 'b');
    assert.equal(changed.model, '', 'a model override for a different API connection must not follow it');
    delete elements['[data-settings-workflow-profile]'];
    assert.equal(context.collectSettingsForm().workflowGeneration.model, 'vendor/unknown-custom-model', 'missing optional control retains the stored override');
  }],
  ['quick selection and delayed settings saves cannot overwrite each other', async () => {
    const { context: c, pending, fields, counters, respond } = await settingsHarness();
    const selection = { providerProfileId: 'b', model: 'b-alternate' };
    const mainSave = c.saveSettings();
    assert.equal(pending.length, 1);
    await assert.rejects(async () => c.window.saveStoryWorkspaceModelSettings(selection), /读取|保存|稍后/);
    assert.equal(pending.length, 1, 'busy quick selection sends no competing settings request');
    respond(pending.shift()); await mainSave;
    const beforeRender = counters.render;
    const quickSave = c.window.saveStoryWorkspaceModelSettings(selection);
    assert.deepEqual(JSON.parse(pending[0].options.body), { settings: { workflowGeneration: selection } });
    assert.equal(await c.saveSettings(), false, 'main save is explicitly gated while quick selection is pending');
    await c.loadSettings();
    assert.equal(pending.length, 1, 'refresh cannot load an older full settings snapshot over the pending selection');
    await assert.rejects(async () => c.window.saveStoryWorkspaceModelSettings({ providerProfileId: 'a', model: '' }), /读取|保存|稍后/);
    respond(pending.shift(), selection); await quickSave;
    assert.equal(c.settingsState.settings.workflowGeneration.model, selection.model);
    assert.equal(fields['[data-settings-workflow-profile]'].value, 'b');
    assert.equal(fields['[data-settings-api-key]'].value, 'unsaved-api-key');
    assert.equal(fields['[data-settings-model]'].value, 'unsaved-writer-model');
    assert.equal(counters.render, beforeRender, 'quick selection must not rerender or erase unrelated settings form drafts');
    assert.equal(c.collectSettingsForm().workflowGeneration.model, selection.model, 'later form submission keeps the newly confirmed model');
  }],
  ['an in-flight settings load blocks quick save and a failed quick save releases the shared gate', async () => {
    const { context: c, pending, respond } = await settingsHarness();
    const selection = { providerProfileId: 'b', model: 'new-model' };
    const loading = c.loadSettings();
    await assert.rejects(async () => c.window.saveStoryWorkspaceModelSettings(selection), /读取|保存|稍后/);
    assert.equal(pending.length, 1);
    respond(pending.shift()); await loading;
    const failed = c.window.saveStoryWorkspaceModelSettings(selection);
    pending.shift().reject(new Error('planned local failure'));
    await assert.rejects(failed, /planned local failure/);
    assert.equal(c.settingsState.settings.workflowGeneration.providerProfileId, 'a', 'failed quick save retains previous persisted choice');
    const retry = c.window.saveStoryWorkspaceModelSettings(selection);
    respond(pending.shift(), selection); await retry;
    assert.equal(c.settingsState.settings.workflowGeneration.model, 'new-model');
  }],
  ['profile and writer global-prompt saves participate in the same settings gate', async () => {
    const { context: c, pending, respond } = await settingsHarness();
    const selection = { providerProfileId: 'b', model: 'another-model' };
    const profileSave = c.saveProviderProfile();
    await assert.rejects(async () => c.window.saveStoryWorkspaceModelSettings(selection), /读取|保存|稍后/);
    assert.equal(pending.length, 1);
    respond(pending.shift()); await profileSave;
    const promptSave = c.saveNativeGlobalPrompt();
    await assert.rejects(async () => c.window.saveStoryWorkspaceModelSettings(selection), /读取|保存|稍后/);
    assert.equal(pending.length, 1);
    respond(pending.shift()); await promptSave;
    const quick = c.window.saveStoryWorkspaceModelSettings(selection);
    await assert.rejects(c.saveProviderProfile(), /读取|保存|稍后/);
    await c.saveNativeGlobalPrompt();
    assert.equal(pending.length, 1, 'global prompt cannot start a concurrent write while quick selection owns the gate');
    respond(pending.shift(), selection); await quick;
  }],
  ['global avoidance rules share the settings gate while project-only rules remain independent', async () => {
    const { context: c, pending, respond } = await settingsHarness();
    c.nativeEditorState.snapshot = { styleGuardRules: [] };
    const messages = [];
    c.styleGuardElements = () => ({ modal: { querySelectorAll: () => [] }, rules: { value: '' }, scope: { value: 'global' } });
    c.styleGuardNormalized = rules => rules;
    c.setStyleGuardStatus = message => messages.push(message);
    c.markNativeDirty = () => {};
    c.renderStyleGuardCount = () => {};
    c.closeStyleGuard = () => {};
    vm.runInContext("styleGuardDraft = { snapshot: nativeEditorState.snapshot, global: [{ text: '全局规则', enabled: true }], project: [], bulk: { project: '', global: '' } }", c);
    const globalSave = c.saveStyleGuard({ preventDefault() {} });
    assert.ok(c.settingsState.mutationPending, 'a global rules write must own the shared gate before its first await');
    await assert.rejects(async () => c.window.saveStoryWorkspaceModelSettings({ providerProfileId: 'b', model: '' }), /读取|保存|稍后/);
    assert.deepEqual(Object.keys(JSON.parse(pending[0].options.body).settings), ['globalStyleGuardRules'], 'global rules use a scoped patch instead of a full cached settings snapshot');
    respond(pending.shift()); await globalSave;
    const quick = c.window.saveStoryWorkspaceModelSettings({ providerProfileId: 'b', model: '' });
    await c.saveStyleGuard({ preventDefault() {} });
    assert.equal(pending.length, 1);
    assert.match(messages.at(-1), /读取|保存|稍后/);
    vm.runInContext("styleGuardDraft.global = settingsState.settings.globalStyleGuardRules || []; styleGuardDraft.project = [{ text: '项目规则', enabled: true }]", c);
    await c.saveStyleGuard({ preventDefault() {} });
    assert.equal(c.nativeEditorState.snapshot.styleGuardRules[0].text, '项目规则');
    assert.equal(pending.length, 1, 'project-only rules never send a settings request or contend with model selection');
    respond(pending.shift(), { providerProfileId: 'b', model: '' }); await quick;
  }],
];

(async () => {
  let failures = 0;
  for (const [name, test] of tests) {
    try { await test(); console.log(`PASS ${name}`); }
    catch (error) { failures++; console.error(`FAIL ${name}\n${error.stack}`); }
  }
  if (failures) process.exitCode = 1;
})();
