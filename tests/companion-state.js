const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const Schema = require('../src/core/workshop/workshop-schema');
const Settings = require('../src/core/settings/settings-schema');
const store = require('../desktop/storage/workshop-store');

async function main() {
  assert.equal(typeof Schema.normalizeCompanionState, 'function');
  const legacy = Schema.createWorkshopSession({ id: 'old', messages: [{ id: 'm', role: 'assistant', content: '旧记录' }] });
  assert.equal(legacy.messages[0].content, '旧记录');
  assert.deepEqual(legacy.companion, { context: null, decisions: [], notices: [] });
  const source = { context: { kind: 'selection', sceneId: 'scene-1', title: '未保存选段', text: '文'.repeat(13000) },
    decisions: [{ id: 'd1', text: '采纳', reason: '因果合理', status: 'accepted', branchId: 'b1' }, { id: 'd2', text: '放弃', status: 'rejected' }],
    notices: [{ id: 'n1', text: '复核引文', kind: 'entry', sourceId: 'entry-1', quote: '原文', status: 'dismissed' }] };
  const normalized = Schema.normalizeCompanionState(source);
  assert.equal(normalized.context.text.length, 12000);
  assert.equal(normalized.context.truncated, true);
  assert.deepEqual(Schema.normalizeCompanionState(normalized), normalized);
  assert.equal(Schema.normalizeCompanionState({ decisions: Array.from({ length: 110 }, (_, i) => ({ id: String(i), text: '决定', status: 'accepted' })) }).decisions.length, 100);
  assert.deepEqual(Schema.normalizeCompanionState({ decisions: [{ text: '无标识', status: 'accepted' }] }), Schema.normalizeCompanionState({ decisions: [{ text: '无标识', status: 'accepted' }] }));
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'companion-state-'));
  try {
    await store.writeSessions(temp, [{ ...legacy, companion: normalized }], 'project');
    assert.deepEqual((await store.readSessions(temp, 'project'))[0].companion, normalized);
    await store.saveSession(temp, 'boundary-project', { id: 'retained', title: '原会话', companion: normalized });
    const legacySaved = await store.saveSession(temp, 'boundary-project', { id: 'retained', title: '旧客户端更新', messages: [{ id: 'legacy-message', content: '继续讨论' }] });
    assert.deepEqual(legacySaved.companion, normalized, 'legacy session writes preserve pinned context, author decisions, and notices');
    assert.deepEqual((await store.listSessions(temp, 'boundary-project'))[0].companion, normalized, 'preserved companion state survives the store round trip');
    const cleared = await store.saveSession(temp, 'boundary-project', { id: 'retained', companion: {} });
    assert.deepEqual(cleared.companion, { context: null, decisions: [], notices: [] }, 'an explicit empty companion intentionally clears its state');
    assert.deepEqual((await store.listSessions(temp, 'boundary-project'))[0].companion, cleared.companion);
    const service = require('../desktop/services/settings-service');
    await service.updateSettings(temp, { providerSettings: { model: 'writer', apiKey: 'private' }, workflowGeneration: { model: 'workflow' }, companionGeneration: { providerProfileId: 'profile', model: 'companion' } });
    const saved = await service.updateSettings(temp, { appearance: { theme: 'night-paper' } });
    assert.equal(saved.companionGeneration.model, 'companion');
    assert.equal(saved.providerSettings.model, 'writer');
    assert.equal(saved.workflowGeneration.model, 'workflow');
    assert.equal(Settings.publicSettings(saved).providerSettings.apiKey, '');
    const partial = await service.updateSettings(temp, { companionGeneration: { model: 'companion-updated' } });
    assert.deepEqual(partial.companionGeneration, { providerProfileId: 'profile', model: 'companion-updated' }, 'partial companion updates retain the selected connection');
    assert.deepEqual(partial.workflowGeneration, saved.workflowGeneration, 'companion updates preserve workflow configuration');
    assert.deepEqual(partial.providerSettings, saved.providerSettings, 'companion updates preserve writer configuration and stored credentials');
  } finally { await fs.rm(temp, { recursive: true, force: true }); }
  assert.deepEqual(Settings.normalizeDesktopSettings({}).companionGeneration, { providerProfileId: 'inherit', model: '' });
  const configured = Settings.normalizeDesktopSettings({ companionGeneration: { providerProfileId: 'p', model: 'override' }, providerProfiles: [{ id: 'p', model: 'profile', provider: 'openai' }] });
  assert.equal(Settings.providerRuntimeConfig(configured, { profileId: configured.companionGeneration.providerProfileId, model: configured.companionGeneration.model }).model, 'override');
  const code = await fs.readFile(path.join(__dirname, '../src/desktop/shell/companion-settings.js'), 'utf8');
  const state = { settings: Settings.normalizeDesktopSettings({ providerSettings: { model: 'writer' }, workflowGeneration: { model: 'workflow' } }) };
  let locked = false, mode = 'ok', request;
  const sandbox = { window: {}, settingsState: state, beginSettingsMutation() { if (locked) throw Error('busy'); locked = true; return () => { locked = false; }; }, fetch: async (url, options) => {
    request = JSON.parse(options.body);
    if (mode === 'failure') throw Error('offline');
    return { ok: true, json: async () => ({ ok: true, settings: mode === 'invalid' ? {} : { companionGeneration: request.settings.companionGeneration } }) };
  } };
  vm.runInNewContext(code, sandbox);
  assert.equal(sandbox.window.companionModelConfiguration().label.includes('writer'), true);
  await sandbox.window.saveCompanionModelSettings({ providerProfileId: 'inherit', model: 'new' });
  assert.deepEqual(request, { settings: { companionGeneration: { providerProfileId: 'inherit', model: 'new' } } });
  assert.equal(state.settings.workflowGeneration.model, 'workflow');
  assert.equal(state.settings.companionGeneration.model, 'new');
  locked = true;
  await assert.rejects(sandbox.window.saveCompanionModelSettings({ model: 'blocked' }), /busy/);
  locked = false;
  for (mode of ['failure', 'invalid']) {
    await assert.rejects(sandbox.window.saveCompanionModelSettings({ model: 'bad' }));
    assert.equal(locked, false);
    assert.equal(state.settings.companionGeneration.model, 'new');
  }
  console.log('companion-state: passed');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
