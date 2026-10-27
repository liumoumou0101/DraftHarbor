const assert = require('assert');
const { createWorkshopAgentService } = require('../desktop/services/workshop-agent-service');
const base = { projectId: 'p', sessionId: 'w', message: '分析人物目标' };
const call = (tool, args) => ({ tool, args });
const final = (artifacts) => call('final', { answer: '建议保持人物目标。', ...(artifacts ? { artifacts } : {}) });
const evidence = { kind: 'scene', id: 's', quote: '她拒绝离开港口。' };
const branch = { title: '留下', action: '守住港口', cost: '错过船期', consequence: '必须独自求证', beats: ['拒绝登船', '发现线索'] };
async function run(sequence, context, decisions = [], settingsOverride) {
  const prompts = [];
  const configs = [];
  const service = createWorkshopAgentService({
    settingsService: { readSettings: async () => settingsOverride || ({ providerSettings: { mode: 'local', model: 'fake', endpoint: 'http://invalid' } }) },
    readProjectContext: async () => ({ project: { id: 'p', scenes: [{ id: 's', title: '港口', content: '她拒绝离开港口。', summary: '' }] }, entries: [{ id: 'e', projectId: 'p', title: '人物', body: '她想找到妹妹。' }, { id: 'foreign', projectId: 'other', body: '秘密' }], session: { id: 'w', projectId: 'p', companion: { decisions }, messages: [] } }),
    streamGeneration: async (prompt, emit, config) => { prompts.push(prompt.messages); configs.push(config); assert.ok(sequence.length); emit(JSON.stringify(sequence.shift()), { type: 'content' }); }
  });
  const started = await service.start('fixture', { ...base, ...(context ? { context } : {}) });
  let result;
  for (let i = 0; i < 1000; i++) { result = service.getRun('fixture', started.run.id).run; if (result.status !== 'running') break; await new Promise((r) => setTimeout(r, 2)); }
  return { run: result, service, prompts, configs };
}
(async () => {
  const good = await run([call('read_scene', { sceneId: 's' }), final({ evidence: [evidence], branches: [branch], reminders: [{ ...evidence, text: '复核离开动机' }], handoff: { intent: '续写求证', notes: '保留代价' } })]);
  assert.strictEqual(good.run.status, 'completed');
  assert.deepStrictEqual(good.run.artifacts.evidence[0].quote, evidence.quote);
  assert.ok(good.run.artifacts.branches[0].id);
  assert.strictEqual(good.service.getRun('fixture', good.run.id).run.artifacts.branches[0].id, good.run.artifacts.branches[0].id);
  for (const seq of [[final({ evidence: [evidence] })], [call('read_scene', { sceneId: 's' }), final({ evidence: [{ ...evidence, quote: '她已经登船。' }] })], [final({ branches: [branch, branch, branch, branch] })], [call('read_entry', { entryId: 'foreign' }), final()]]) {
    assert.strictEqual((await run(seq)).run.status, 'failed');
  }
  await assert.rejects(run([final()], { kind: 'entry', entryId: 'foreign', title: '', text: '' }), /本项目|当前项目/);
  const unsaved = await run([final({ evidence: [{ ...evidence, quote: '未保存的秘密' }] })], { kind: 'selection', sceneId: 's', title: '选段', text: '未保存的秘密' });
  assert.strictEqual(unsaved.run.status, 'failed');
  assert.match(unsaved.run.error, /完整读取/);
  const unreadEdit = await run([call('stage_scene', { sceneId: 's', patch: { summary: '覆盖' }, reason: '来自选段' })], { kind: 'selection', sceneId: 's', title: '选段', text: evidence.quote });
  assert.strictEqual(unreadEdit.run.status, 'failed'); assert.match(unreadEdit.run.error, /完整阅读/);
  const searched = await run([call('search_scenes', { query: '港口' }), final({ reminders: [{ ...evidence, text: '检查港口' }] })]);
  assert.strictEqual(searched.run.status, 'failed'); assert.match(searched.run.error, /完整读取/);
  const entry = await run([call('read_entry', { entryId: 'e' }), final({ evidence: [{ kind: 'entry', id: 'e', quote: '找到妹妹', note: '人物目标' }] })]);
  assert.strictEqual(entry.run.status, 'completed');
  const selected = await run([final()], undefined, [], {
    providerSettings: { mode: 'local', model: 'default', endpoint: 'http://default.invalid' },
    providerProfiles: [{ id: 'companion-profile', name: '搭档连接', provider: 'openai', model: 'profile-model', endpoint: 'https://companion.invalid/v1/chat/completions', apiKey: 'fake-key' }],
    companionGeneration: { providerProfileId: 'companion-profile', model: 'companion-model' }
  });
  assert.strictEqual(selected.run.status, 'completed');
  assert.strictEqual(selected.configs[0].model, 'companion-model');
  assert.strictEqual(selected.configs[0].profileId, 'companion-profile');
  assert.strictEqual(selected.configs[0].endpoint, 'https://companion.invalid/v1/chat/completions');
  const memory = await run([final()], { kind: 'selection', sceneId: 's', title: '选段', text: '未保存的秘密' }, [{ status: 'rejected', text: '不让妹妹死亡', reason: '保持希望' }]);
  const text = JSON.stringify(memory.prompts[0]);
  assert.match(text, /简体中文/); assert.match(text, /明确.*其他语言|明确.*其它语言/);
  assert.match(text, /作者规划记忆/); assert.match(text, /不让妹妹死亡/); assert.match(text, /保持希望/);
  assert.match(text, /未保存的秘密/); assert.match(text, /不是.*正文事实|不.*正文正史/);
  const accumulated = Array.from({ length: 100 }, (_, index) => ({ status: index % 2 ? 'rejected' : 'accepted', text: `${index}:` + '决定'.repeat(2000), reason: '理由'.repeat(1000) }));
  const longMemory = await run([final()], undefined, accumulated);
  assert.strictEqual(longMemory.run.status, 'completed', 'accumulated decisions must not exhaust the prompt budget');
  const memoryMessage = longMemory.prompts[0].find((item) => item.content.startsWith('作者规划记忆'));
  assert.ok(memoryMessage.content.length < 25000);
  const injected = JSON.parse(memoryMessage.content.split('\n')[1]);
  assert.ok(injected.length > 0);
  assert.ok(injected[0].text.startsWith('99:'));
  assert.strictEqual(injected[0].status, 'rejected');
  assert.strictEqual(accumulated.length, 100, 'stored decisions remain intact');
  assert.strictEqual((await run([final()])).run.status, 'completed');
  console.log('PASS companion grounded artifacts, project scope, unsaved reference, editorial prompt and durable memory');
})().catch((error) => { console.error(error); process.exitCode = 1; });
