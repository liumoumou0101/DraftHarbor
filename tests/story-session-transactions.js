const assert = require('assert/strict');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const projects = require('../desktop/services/project-service');
const store = require('../desktop/storage/story-session-store');
const settings = require('../desktop/services/settings-service');
const { createStorySessionService } = require('../desktop/services/story-session-service');

async function fixture(test, options = {}) {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'story-transactions-'));
  const created = await projects.createProject(dataRoot, { id: 'transactions', title: '隔离回归' });
  const base = { dataRoot, projectId: created.project.id };
  const f = { ...base, projectPath: created.projectPath, reply: '第一稿。', context: null };
  f.service = createStorySessionService({ generate: async ({ context }) => { f.context = context; return f.reply; }, ...options });
  f.session = (await f.service.createSession({ ...base, sceneId: created.project.scenes[0].id, brief: { intent: '发现秘密' } })).session;
  f.args = (extra = {}) => ({ ...base, sessionId: f.session.id, expectedRevision: f.session.revision, ...extra });
  f.call = async (method, extra = {}) => {
    const result = await f.service[method](f.args(extra));
    if (result.session) f.session = result.session;
    return result;
  };
  f.active = () => f.session.candidates.find(c => c.id === f.session.activeCandidateId);
  f.job = async (action, reply, extra = {}) => {
    f.reply = reply;
    await f.call('startJob', { action, ...extra });
    const deadline = Date.now() + 5000;
    while (f.session.job.status === 'running' && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 5));
      await f.call('getSession');
    }
    assert.equal(f.session.job.status, 'completed', JSON.stringify(f.session.job.error));
  };
  f.adopt = async (acceptedKnowledgeIds = []) => f.call('adoptCandidate', { candidateId: f.session.activeCandidateId, acceptedKnowledgeIds });
  try { await test(f); }
  finally {
    const target = path.resolve(dataRoot);
    assert.equal(path.dirname(target), path.resolve(os.tmpdir()));
    assert.ok(path.basename(target).startsWith('story-transactions-'));
    await fs.rm(target, { recursive: true, force: true });
  }
}

const evidence = (text, message = '人物观察') => ({
  findings: [{ kind: 'craft', message, quote: text }],
  knowledge: [{ kind: 'reader', certainty: 'explicit', text: message, quote: text }],
});

const tests = [
  ['adoption refreshes current source while candidate creation basis remains immutable', () => fixture(async f => {
    await f.job('draft', '第一稿。');
    const original = { ...f.active() };
    await f.job('review', evidence('第一稿。'));
    await f.adopt([f.active().review.knowledge[0].id]);
    assert.equal(f.session.source.text, '第一稿。');
    assert.equal(f.active().sourceDigest, original.sourceDigest);
    assert.equal(f.active().sourceUpdatedAt, original.sourceUpdatedAt);
    assert.equal(f.active().stale, false, 'the exact adopted candidate remains usable');
    await f.job('review', evidence('第一稿。', '再次检查'));
    await f.call('updateSession', { candidateText: '第一稿。继续修改。' });
    assert.equal(f.active().stale, false, 'editing the adopted version uses the current saved source');
    await f.job('repair', '改写', { range: { start: 0, end: 2, quote: '第一' } });
    assert.equal(f.active().text, '改写稿。继续修改。');
    await f.adopt();
    await f.job('draft', '全新草稿。');
    assert.equal(f.context.source, '改写稿。继续修改。');
    assert.equal(f.active().stale, false);
  })],
  ['two-step undo restores earlier accepted memory and survives interrupted undo finalization', () => fixture(async f => {
    await f.job('draft', '第一稿。');
    await f.job('review', evidence('第一稿。'));
    const knowledgeId = f.active().review.knowledge[0].id;
    await f.adopt([knowledgeId]);
    const first = f.session.adoptions[0];
    await f.call('reviseSource');
    await f.call('updateSession', { candidateText: '第二稿。' });
    await f.adopt();
    const second = f.session.adoptions[1];
    const write = store.write;
    let injected = false;
    store.write = async (p, s) => {
      if (!injected && s.adoptions.find(a => a.id === second.id)?.undoneAt) {
        injected = true;
        throw new Error('interrupted undo finalization');
      }
      return write(p, s);
    };
    try { await assert.rejects(() => f.call('undoAdoption', { adoptionId: second.id }), /interrupted/); }
    finally { store.write = write; }
    const recovered = await f.call('getSession');
    assert.equal(recovered.knowledge.find(k => k.id === knowledgeId)?.status, 'accepted');
    assert.equal(f.session.source.text, '第一稿。');
    await f.call('undoAdoption', { adoptionId: second.id, expectedRevision: 0 });
    const undone = await f.call('undoAdoption', { adoptionId: first.id });
    assert.equal(undone.project.scenes[0].content, '');
    assert.equal(f.session.source.text, '');
    assert.deepEqual(undone.knowledge, []);
    await f.call('undoAdoption', { adoptionId: first.id, expectedRevision: 0 });
  })],
  ['existing stale session source reconciles without rebasing independent candidates or permitting external edits', () => fixture(async f => {
    await f.job('draft', '未采纳旧稿。');
    const independentId = f.active().id;
    await f.job('draft', '第一稿。');
    const basis = { sourceDigest: f.active().sourceDigest, sourceUpdatedAt: f.active().sourceUpdatedAt };
    const originalSource = { ...f.session.source };
    await f.adopt();
    let stored = await store.read(f.projectPath, f.session.id);
    stored.source = originalSource;
    await store.write(f.projectPath, stored);
    await f.call('getSession');
    assert.equal(f.session.source.text, '第一稿。');
    assert.equal(f.active().sourceDigest, basis.sourceDigest);
    assert.equal(f.active().sourceUpdatedAt, basis.sourceUpdatedAt);
    assert.equal(f.session.candidates.find(c => c.id === independentId).stale, true);
    await f.call('updateSession', { candidateText: '继续修改。' });
    const project = (await projects.openProject(f.dataRoot, f.projectId)).project;
    project.scenes[0].updatedAt = '2099-01-01T00:00:00.000Z';
    await projects.saveProject(f.dataRoot, project);
    await f.call('getSession');
    assert.equal(f.active().stale, true, 'even an external same-text write invalidates candidate provenance');
    await assert.rejects(() => f.adopt(), /变化|过期/);
    await assert.rejects(() => f.call('undoAdoption', { adoptionId: f.session.adoptions[0].id }), /修改|变化/);
    assert.equal((await projects.openProject(f.dataRoot, f.projectId)).project.scenes[0].content, '第一稿。');
  })],
  ['the first explicit revise after a writer save starts from the latest manuscript', () => fixture(async f => {
    const project = (await projects.openProject(f.dataRoot, f.projectId)).project;
    project.scenes[0].content = '作者刚刚保存的正文。';
    project.scenes[0].updatedAt = '2099-01-01T00:00:00.000Z';
    await projects.saveProject(f.dataRoot, project);
    await f.call('reviseSource');
    assert.equal(f.session.source.text, '作者刚刚保存的正文。');
    assert.equal(f.active().text, '作者刚刚保存的正文。');
    assert.equal(f.active().stale, false);
  })],
  ['extract replaces only knowledge proposals and preserves findings on the exact candidate', () => fixture(async f => {
    await f.job('draft', '第一稿。');
    await f.job('review', evidence('第一稿。'));
    const findings = f.active().review.findings;
    await f.job('extract', { findings: [], knowledge: evidence('第一稿。', '新的知识').knowledge });
    assert.deepEqual(f.active().review.findings, findings);
    assert.equal(f.active().review.knowledge[0].text, '新的知识');
    assert.equal(f.active().review.knowledge[0].source.candidateId, f.active().id);
    const extracted = f.active().review.knowledge;
    await f.job('review', { findings: evidence('第一稿。', '新检查').findings, knowledge: [] });
    assert.deepEqual(f.active().review.knowledge, extracted, 'later checks do not clear extracted knowledge or its selection identity');
    assert.equal(f.active().review.findings[0].message, '新检查');
  })],
  ['recovery never blesses an external same-text write after an interrupted adoption', () => fixture(async f => {
    await f.job('draft', '第一稿。');
    const write = store.write;
    store.write = async (p, s) => {
      if (s.adoptions.some(a => a.status === 'applied')) throw new Error('interrupted adoption finalization');
      return write(p, s);
    };
    try { await assert.rejects(() => f.adopt(), /interrupted/); }
    finally { store.write = write; }
    const project = (await projects.openProject(f.dataRoot, f.projectId)).project;
    project.scenes[0].updatedAt = '2099-01-01T00:00:00.000Z';
    await projects.saveProject(f.dataRoot, project);
    await f.call('getSession');
    assert.equal(f.session.adoptions[0].status, 'conflict');
    assert.equal(f.active().stale, true);
    await assert.rejects(() => f.call('undoAdoption', { adoptionId: f.session.adoptions[0].id }), /修改/);
    assert.equal((await projects.openProject(f.dataRoot, f.projectId)).project.scenes[0].content, '第一稿。');
  })],
  ['changing intention invalidates a selected direction until explicitly selected again', () => fixture(async f => {
    await f.job('prepare', { decisions: [1, 2, 3].map(i => ({ title: `方向${i}`, action: '行动', cost: '代价', consequence: '后果' })) });
    const selected = f.session.decisions[0].id;
    await f.call('updateSession', { selectedDecisionId: selected });
    await f.call('updateSession', { brief: { intent: '完全不同的意图' } });
    assert.equal(f.session.selectedDecisionId, '');
    await f.job('draft', '新意图稿。');
    assert.equal(f.context.selectedDirection, null);
    await f.call('updateSession', { brief: { intent: '明确沿用方向' }, selectedDecisionId: selected });
    await f.job('draft', '重新选择稿。');
    assert.equal(f.context.selectedDirection.id, selected);
  })],
  ['an in-flight review invalidated by author edits reports a content conflict', async () => {
    let release;
    let calls = 0;
    const held = new Promise(resolve => { release = resolve; });
    await fixture(async f => {
      await f.job('draft');
      await f.call('startJob', { action: 'review' });
      await f.call('updateSession', { brief: { intent: '作者修改了意图' } });
      release(evidence('第一稿。'));
      const deadline = Date.now() + 5000;
      while (f.session.job.status === 'running' && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 5));
        await f.call('getSession');
      }
      assert.equal(f.session.job.status, 'failed');
      assert.equal(f.session.job.error.code, 'story_conflict');
      assert.match(f.session.job.error.message, /输入已变化/);
      assert.equal(f.active().text, '第一稿。');
    }, { generate: async () => ++calls === 1 ? '第一稿。' : held });
  }],
  ['default generation honors the configured workflow profile and exposes no credentials', () => fixture(async f => {
    await settings.writeSettings(f.dataRoot, {
      providerSettings: { mode: 'api', provider: 'openai-compatible', endpoint: 'https://writer.invalid/v1/chat/completions', apiKey: 'writer-secret', model: 'writer-model' },
      providerProfiles: [{ id: 'workflow-profile', name: '工作流连接', provider: 'openai-compatible', endpoint: 'https://workflow.invalid/v1/chat/completions', apiKey: 'workflow-secret', model: 'workflow-model' }],
      workflowGeneration: { providerProfileId: 'workflow-profile' },
    });
    const previous = globalThis.__draftHarborGenerationStub;
    let actual;
    globalThis.__draftHarborGenerationStub = async (_prompt, onToken, config) => { actual = config; onToken('配置正确的候选', { type: 'content' }); };
    try {
      await f.job('draft');
      assert.equal(actual.profileId, 'workflow-profile');
      assert.equal(actual.model, 'workflow-model');
      assert.equal(actual.apiKey, 'workflow-secret');
      assert.equal(actual.enableThinking, true);
      const result = await f.call('getSession');
      assert.deepEqual(result.generation, { providerId: 'openai-compatible', profileId: 'workflow-profile', model: 'workflow-model', enableThinking: true });
      assert.equal(JSON.stringify(result).includes('workflow-secret'), false);
      assert.equal(JSON.stringify(await store.read(f.projectPath, f.session.id)).includes('workflow-secret'), false);
    } finally { globalThis.__draftHarborGenerationStub = previous; }
  }, { generate: undefined })],
];

async function run() {
  let failures = 0;
  for (const [name, test] of tests) {
    try { await test(); console.log(`PASS ${name}`); }
    catch (error) { failures++; console.error(`FAIL ${name}\n${error.stack}`); }
  }
  if (failures) throw new Error(`${failures} story transaction regressions failed`);
}

module.exports = { run };
if (require.main === module) run().catch(error => { console.error(error.message); process.exitCode = 1; });
