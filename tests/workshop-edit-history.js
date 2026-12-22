const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const projectStore = require('../desktop/storage/project-file-store');
const compendiumStore = require('../desktop/storage/compendium-store');
const workshopStore = require('../desktop/storage/workshop-store');
const paths = require('../desktop/storage/library-paths');
const { createWorkshopEditService, revisionForScene, revisionForEntry, recoverHistoryMutation } = require('../desktop/services/workshop-edit-service');

async function fixture(run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'workshop-history-'));
  try {
    const project = (await projectStore.createProject(root, {
      id: 'book', title: 'History fixture',
      chapters: [{ id: 'chapter', title: 'Chapter' }],
      scenes: [{ id: 'a', chapterId: 'chapter', title: 'A', content: 'Original A' },
        { id: 'b', chapterId: 'chapter', title: 'B', content: 'Untouched B' }]
    })).project;
    const entry = await compendiumStore.saveEntry(root, project.id, { id: 'card', title: 'Card', body: 'Original card' });
    await workshopStore.saveSession(root, project.id, { id: 'chat', title: 'Chat' });
    const f = {
      root, project, entry, projectPath: paths.projectDir(root, project.id),
      args: extra => ({ projectId: 'book', sessionId: 'chat', ...extra }),
      changes: [{ kind: 'scene.update', sceneId: 'a', expectedRevision: revisionForScene(project.scenes[0]), patch: { content: 'Applied A' } },
        { kind: 'compendium.update', entryId: 'card', expectedRevision: revisionForEntry(entry), patch: { body: 'Applied card' } }]
    };
    f.body = () => fs.readFile(paths.sceneMarkdownPath(f.projectPath, 'a'), 'utf8');
    f.receiptPath = proposal => path.join(f.projectPath, 'workshop', 'edits', 'receipts', `receipt-${proposal.proposalId.slice('proposal-'.length)}.json`);
    await run(f);
  } finally {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('workshop-history-'));
    await fs.rm(root, { recursive: true, force: true });
  }
}

// The storage owner implements SQLite in parallel. This narrow double provides
// its transaction contract while all manuscript/card/receipt writes stay real.
function ledger(options = {}) {
  const mutations = new Map();
  return {
    mutations,
    async prepareMutation(_projectPath, value) {
      if (options.prepareError) throw options.prepareError;
      let item = [...mutations.values()].find(tx => tx.operationId === value.operationId && tx.status !== 'rolled-back');
      if (!item) {
        item = { ...value, transactionId: `tx-${mutations.size + 1}`, versionId: `v-${mutations.size + 1}`, changed: true, status: 'pending' };
        mutations.set(item.transactionId, item);
      }
      return { transactionId: item.transactionId, versionId: item.versionId, changed: item.changed, status: item.status };
    },
    async commitMutation(projectPath, id) {
      if (options.onCommit) await options.onCommit(projectPath, mutations.get(id));
      if (options.commitError) throw options.commitError;
      mutations.get(id).status = 'committed';
    },
    async rollbackMutation(_projectPath, id) { mutations.get(id).status = 'rolled-back'; },
    async readMutation(_projectPath, id) {
      if (options.readError) throw options.readError;
      return mutations.get(id) || null;
    },
    async listPendingMutations() { return [...mutations.values()].filter(tx => tx.status === 'pending'); }
  };
}

test('protected history quota rejects a companion batch before any manuscript or card write', () => fixture(async f => {
  const quota = Object.assign(new Error('Protected history does not fit'), { code: 'history_quota_exceeded' });
  const service = createWorkshopEditService({ historyStore: ledger({ prepareError: quota }) });
  const proposal = await service.preview(f.root, f.args({ changes: f.changes }));
  await assert.rejects(service.apply(f.root, f.args({ proposal })), { code: 'history_quota_exceeded' });
  assert.equal(await f.body(), 'Original A');
  assert.equal((await compendiumStore.listEntries(f.root, 'book'))[0].body, 'Original card');
  await assert.rejects(fs.access(f.receiptPath(proposal)), { code: 'ENOENT' });
}));

test('companion apply holds a process-safe gate throughout capture, validation and commit', () => fixture(async f => {
  const history = ledger();
  const prepare = history.prepareMutation;
  history.prepareMutation = async (...args) => {
    const child = spawnSync(process.execPath, ['-e', `
      const store = require(${JSON.stringify(require.resolve('../desktop/storage/project-file-store'))});
      store.readProject(${JSON.stringify(f.projectPath)}).then(() => process.exit(81)).catch(error => {
        if (error.code === 'history_busy') process.exit(0);
        console.error(error); process.exit(82);
      });
    `], { encoding: 'utf8', timeout: 15000 });
    assert.equal(child.status, 0, child.stderr || 'another process read through a live companion operation');
    return prepare(...args);
  };
  const service = createWorkshopEditService({ historyStore: history });
  const proposal = await service.preview(f.root, f.args({ changes: f.changes }));
  await service.apply(f.root, f.args({ proposal }));
  assert.equal(await f.body(), 'Applied A');
}));

test('apply and undo commit complete snapshots only after their planned bytes are durable', () => fixture(async f => {
  const history = ledger({ onCommit: async (_projectPath, tx) => {
    assert.equal(await f.body(), tx.after.scenes.find(scene => scene.id === 'a').content);
    assert.equal(tx.before.scenes.find(scene => scene.id === 'b').content, 'Untouched B');
    assert.equal(tx.after.scenes.find(scene => scene.id === 'b').content, 'Untouched B');
  } });
  const service = createWorkshopEditService({ historyStore: history });
  const proposal = await service.preview(f.root, f.args({ changes: f.changes }));
  const receipt = await service.apply(f.root, f.args({ proposal }));
  assert.equal(await f.body(), 'Applied A');
  assert.equal([...history.mutations.values()].filter(tx => tx.status === 'committed').length, 1);
  await service.undo(f.root, f.args({ receipt }));
  assert.equal(await f.body(), 'Original A');
  assert.deepEqual([...history.mutations.values()].map(tx => [tx.before.scenes[0].content, tx.after.scenes[0].content, tx.status]),
    [['Original A', 'Applied A', 'committed'], ['Applied A', 'Original A', 'committed']]);
}));

test('mid-batch failure rolls files and pending history back before a successful retry', () => fixture(async f => {
  const history = ledger();
  const service = createWorkshopEditService({ historyStore: history });
  const proposal = await service.preview(f.root, f.args({ changes: f.changes }));
  const rename = fs.rename;
  let failed = false;
  fs.rename = async (from, to) => {
    if (!failed && to === compendiumStore.entriesPath(f.projectPath)) { failed = true; throw Error('Card write failed'); }
    return rename(from, to);
  };
  try { await assert.rejects(service.apply(f.root, f.args({ proposal })), /rolled back/); }
  finally { fs.rename = rename; }
  assert.equal(await f.body(), 'Original A');
  assert.equal([...history.mutations.values()][0]?.status, 'rolled-back');
  assert.equal((await history.listPendingMutations()).length, 0);
  await service.apply(f.root, f.args({ proposal }));
  assert.equal(await f.body(), 'Applied A');
  assert.equal([...history.mutations.values()].filter(tx => tx.status === 'committed').length, 1);
}));

test('history commit failure restores the complete batch and leaves no successful version', () => fixture(async f => {
  const history = ledger({ commitError: Error('History commit failed') });
  const service = createWorkshopEditService({ historyStore: history });
  const proposal = await service.preview(f.root, f.args({ changes: f.changes }));
  await assert.rejects(service.apply(f.root, f.args({ proposal })), /rolled back/);
  assert.equal(await f.body(), 'Original A');
  assert.equal((await compendiumStore.listEntries(f.root, 'book'))[0].body, 'Original card');
  assert.equal([...history.mutations.values()][0]?.status, 'rolled-back');
}));

test('a final receipt failure retains committed content and retry finishes the same operation', () => fixture(async f => {
  const history = ledger();
  const service = createWorkshopEditService({ historyStore: history });
  const proposal = await service.preview(f.root, f.args({ changes: f.changes }));
  const rename = fs.rename;
  let receiptWrites = 0;
  fs.rename = async (from, to) => {
    if (to === f.receiptPath(proposal) && ++receiptWrites > 1) throw Error('Receipt finalization failed');
    return rename(from, to);
  };
  try { await assert.rejects(service.apply(f.root, f.args({ proposal })), /receipt|journal|finaliz/i); }
  finally { fs.rename = rename; }
  assert.equal(await f.body(), 'Applied A');
  assert.equal([...history.mutations.values()][0]?.status, 'committed');
  const receipt = await createWorkshopEditService({ historyStore: history }).apply(f.root, f.args({ proposal }));
  assert.equal(receipt.status, 'applied');
  assert.equal(history.mutations.size, 1);
  assert.equal((await compendiumStore.listEntries(f.root, 'book'))[0].body, 'Applied card');
}));

test('a silently incomplete body write is verified and never committed as a good version', () => fixture(async f => {
  const history = ledger();
  const service = createWorkshopEditService({ historyStore: history });
  const proposal = await service.preview(f.root, f.args({ changes: f.changes }));
  const rename = fs.rename;
  let altered = false;
  fs.rename = async (from, to) => {
    await rename(from, to);
    if (!altered && to === paths.sceneMarkdownPath(f.projectPath, 'a')) {
      altered = true;
      await fs.writeFile(to, 'Partial');
    }
  };
  try { await assert.rejects(service.apply(f.root, f.args({ proposal })), /rolled back/); }
  finally { fs.rename = rename; }
  assert.equal(await f.body(), 'Original A');
  assert.equal([...history.mutations.values()][0]?.status, 'rolled-back');
}));

test('compendium-only apply and undo do not consume manuscript history capacity', () => fixture(async f => {
  const history = ledger({ prepareError: Error('History must not be used for cards') });
  const service = createWorkshopEditService({ historyStore: history });
  const proposal = await service.preview(f.root, f.args({ changes: f.changes.slice(1) }));
  const receipt = await service.apply(f.root, f.args({ proposal }));
  await service.undo(f.root, f.args({ receipt }));
  assert.equal(await f.body(), 'Original A');
  assert.equal((await compendiumStore.listEntries(f.root, 'book'))[0].body, 'Original card');
  assert.equal(history.mutations.size, 0);
}));

test('dead-owner recovery restores the mixed raw-byte journal before history can roll back', () => fixture(async f => {
  const history = ledger();
  const service = createWorkshopEditService({ historyStore: history });
  const proposal = await service.preview(f.root, f.args({ changes: f.changes }));
  const rename = fs.rename;
  let bodyWrites = 0;
  fs.rename = async (from, to) => {
    if (to === compendiumStore.entriesPath(f.projectPath)) throw Error('Card unavailable');
    if (to === paths.sceneMarkdownPath(f.projectPath, 'a') && ++bodyWrites > 1) throw Error('Body rollback unavailable');
    return rename(from, to);
  };
  try { await assert.rejects(service.apply(f.root, f.args({ proposal })), /recovery is required/); }
  finally { fs.rename = rename; }
  assert.equal(await f.body(), 'Applied A');
  const pending = [...history.mutations.values()][0];
  assert.equal(pending?.status, 'pending', 'history stays gated until every original byte is restored');
  assert.equal(typeof recoverHistoryMutation, 'function', 'the central crash recovery needs the direct transaction journal');
  assert.equal(await recoverHistoryMutation(f.projectPath, pending), true);
  assert.equal(await f.body(), 'Original A');
  assert.equal((await compendiumStore.listEntries(f.root, 'book'))[0].body, 'Original card');
  assert.equal(JSON.parse(await fs.readFile(f.receiptPath(proposal), 'utf8')).status, 'rolled-back');
}));

test('an external edit during backup is preserved instead of being overwritten by the companion', () => fixture(async f => {
  const history = ledger();
  const service = createWorkshopEditService({ historyStore: history, createBackup: async () => {
    await fs.writeFile(paths.sceneMarkdownPath(f.projectPath, 'a'), 'External author edit');
    return { backupId: 'external-race' };
  } });
  const proposal = await service.preview(f.root, f.args({ changes: f.changes }));
  await assert.rejects(service.apply(f.root, f.args({ proposal })), /changed|match|conflict/i);
  assert.equal(await f.body(), 'External author edit');
  assert.equal(history.mutations.size, 0);
}));

test('an uncertain history commit does not roll durable manuscript content back', () => fixture(async f => {
  const history = ledger({
    onCommit: async (_projectPath, tx) => { tx.status = 'committed'; },
    commitError: Error('Commit acknowledgement unavailable'), readError: Error('History temporarily unreadable')
  });
  const service = createWorkshopEditService({ historyStore: history });
  const proposal = await service.preview(f.root, f.args({ changes: f.changes }));
  await assert.rejects(service.apply(f.root, f.args({ proposal })), /recovery|receipt|confirm/i);
  assert.equal(await f.body(), 'Applied A');
  assert.equal([...history.mutations.values()][0].status, 'committed');
  assert.equal(JSON.parse(await fs.readFile(f.receiptPath(proposal), 'utf8')).status, 'applying');
}));

test('crash recovery refuses to overwrite an external file state outside its transaction', () => fixture(async f => {
  const history = ledger();
  const service = createWorkshopEditService({ historyStore: history });
  const proposal = await service.preview(f.root, f.args({ changes: f.changes }));
  const rename = fs.rename;
  let bodyWrites = 0;
  fs.rename = async (from, to) => {
    if (to === compendiumStore.entriesPath(f.projectPath)) throw Error('Card unavailable');
    if (to === paths.sceneMarkdownPath(f.projectPath, 'a') && ++bodyWrites > 1) throw Error('Body rollback unavailable');
    return rename(from, to);
  };
  try { await assert.rejects(service.apply(f.root, f.args({ proposal })), /recovery is required/); }
  finally { fs.rename = rename; }
  await fs.writeFile(paths.sceneMarkdownPath(f.projectPath, 'a'), 'External rescue edit');
  const pending = [...history.mutations.values()][0];
  await assert.rejects(recoverHistoryMutation(f.projectPath, pending), /changed|external|conflict/i);
  assert.equal(await f.body(), 'External rescue edit');
  assert.equal(pending.status, 'pending');
}));

test('real SQLite history retains apply and undo once, preserving an unrelated scene', () => fixture(async f => {
  const history = require('../desktop/storage/manuscript-history-store');
  const service = createWorkshopEditService();
  const proposal = await service.preview(f.root, f.args({ changes: f.changes }));
  const receipt = await service.apply(f.root, f.args({ proposal }));
  await createWorkshopEditService().apply(f.root, f.args({ proposal }));
  await service.undo(f.root, f.args({ receipt }));
  await createWorkshopEditService().undo(f.root, f.args({ receipt }));
  const { versions } = await history.listVersions(f.projectPath);
  assert.equal(versions.length, 3);
  const retained = [];
  for (const version of versions) {
    const { snapshot } = await history.readVersion(f.projectPath, version.id);
    retained.push(snapshot.scenes.find(scene => scene.id === 'a').content);
    assert.equal(snapshot.scenes.find(scene => scene.id === 'b').content, 'Untouched B');
  }
  assert.deepEqual(retained, ['Original A', 'Applied A', 'Original A']);
  assert.equal((await history.listPendingMutations(f.projectPath)).length, 0);
}));

test('real protected version limits reject undo without losing the applied manuscript', () => fixture(async f => {
  const history = require('../desktop/storage/manuscript-history-store');
  const service = createWorkshopEditService();
  const proposal = await service.preview(f.root, f.args({ changes: f.changes }));
  const receipt = await service.apply(f.root, f.args({ proposal }));
  const before = await history.listVersions(f.projectPath);
  for (const version of before.versions) await history.setVersionMetadata(f.projectPath, version.id, { pinned: true });
  await history.configureStorage(f.projectPath, { maxVersions: 2 });
  await assert.rejects(service.undo(f.root, f.args({ receipt })), error => /quota|capacity|limit/.test(error.code || ''));
  assert.equal(await f.body(), 'Applied A');
  assert.equal((await compendiumStore.listEntries(f.root, 'book'))[0].body, 'Applied card');
  assert.deepEqual((await history.listVersions(f.projectPath)).versions.map(version => version.id), before.versions.map(version => version.id));
  assert.equal((await history.listPendingMutations(f.projectPath)).length, 0);
}));

test('a real process crash recovers the companion journal before project reads and allows one retry', () => fixture(async f => {
  const history = require('../desktop/storage/manuscript-history-store');
  const child = spawnSync(process.execPath, ['-e', `
    const fs=require('node:fs/promises');const path=require('node:path');
    const projectStore=require('./desktop/storage/project-file-store');
    const compendium=require('./desktop/storage/compendium-store');
    const paths=require('./desktop/storage/library-paths');
    const {createWorkshopEditService,revisionForScene,revisionForEntry}=require('./desktop/services/workshop-edit-service');
    (async()=>{const root=process.argv[1];const project=await projectStore.openProject(root,'book');
    const entry=(await compendium.listEntries(root,'book'))[0];const service=createWorkshopEditService();
    const args={projectId:'book',sessionId:'chat'};const proposal=await service.preview(root,{...args,changes:[
      {kind:'scene.update',sceneId:'a',expectedRevision:revisionForScene(project.scenes[0]),patch:{content:'Applied A'}},
      {kind:'compendium.update',entryId:'card',expectedRevision:revisionForEntry(entry),patch:{body:'Applied card'}}]});
    process.stdout.write(JSON.stringify(proposal)+'\\n');const rename=fs.rename;
    fs.rename=async(from,to)=>{if(to===compendium.entriesPath(paths.projectDir(root,'book')))process.exit(70);return rename(from,to);};
    await service.apply(root,{...args,proposal});})().catch(e=>{console.error(e);process.exitCode=1;});
  `, f.root], { cwd: path.resolve(__dirname, '..'), encoding: 'utf8' });
  assert.equal(child.status, 70, child.stderr);
  const proposal = JSON.parse(child.stdout.trim());
  assert.equal(await f.body(), 'Applied A');
  assert.equal((await history.listPendingMutations(f.projectPath)).length, 1);
  const recovered = await projectStore.openProject(f.root, 'book');
  assert.equal(recovered.scenes[0].content, 'Original A');
  assert.equal((await compendiumStore.listEntries(f.root, 'book'))[0].body, 'Original card');
  assert.equal((await history.listPendingMutations(f.projectPath)).length, 0);
  await createWorkshopEditService().apply(f.root, f.args({ proposal }));
  assert.equal(await f.body(), 'Applied A');
  assert.equal((await history.listVersions(f.projectPath)).versions.filter(version => version.source === 'workshop-agent-apply').length, 1);
}));

for (const failure of ['initial-receipt', 'card-write', 'partial-body', 'history-commit']) {
  test(`real SQLite ${failure} failure leaves the complete original batch and permits one retry`, () => fixture(async f => {
    const history = require('../desktop/storage/manuscript-history-store');
    const service = createWorkshopEditService({ historyStore: failure === 'history-commit'
      ? { ...history, commitMutation: async () => { throw Error('Injected history commit failure'); } } : history });
    const proposal = await service.preview(f.root, f.args({ changes: f.changes }));
    const before = await history.listVersions(f.projectPath);
    const rename = fs.rename;
    let injected = false;
    fs.rename = async (from, to) => {
      const target = failure === 'initial-receipt' ? f.receiptPath(proposal) : compendiumStore.entriesPath(f.projectPath);
      if (!injected && failure !== 'partial-body' && failure !== 'history-commit' && to === target) {
        injected = true; throw Error('Injected file failure');
      }
      await rename(from, to);
      if (!injected && failure === 'partial-body' && to === paths.sceneMarkdownPath(f.projectPath, 'a')) {
        injected = true; await fs.writeFile(to, 'Partial');
      }
    };
    try { await assert.rejects(service.apply(f.root, f.args({ proposal })), /rolled back/); }
    finally { fs.rename = rename; }
    assert.equal(await f.body(), 'Original A');
    assert.equal((await compendiumStore.listEntries(f.root, 'book'))[0].body, 'Original card');
    assert.deepEqual((await history.listVersions(f.projectPath)).versions.map(version => version.id), before.versions.map(version => version.id));
    assert.equal((await history.listPendingMutations(f.projectPath)).length, 0);
    await createWorkshopEditService().apply(f.root, f.args({ proposal }));
    assert.equal(await f.body(), 'Applied A');
    assert.equal((await history.listVersions(f.projectPath)).versions.filter(version => version.source === 'workshop-agent-apply').length, 1);
  }));
}

test('real committed history survives final receipt failure and idempotent retry before undo', () => fixture(async f => {
  const history = require('../desktop/storage/manuscript-history-store');
  const service = createWorkshopEditService();
  const proposal = await service.preview(f.root, f.args({ changes: f.changes }));
  const rename = fs.rename;
  let receiptWrites = 0;
  fs.rename = async (from, to) => {
    if (to === f.receiptPath(proposal) && ++receiptWrites > 1) throw Error('Final receipt unavailable');
    return rename(from, to);
  };
  try { await assert.rejects(service.apply(f.root, f.args({ proposal })), /receipt journal/); }
  finally { fs.rename = rename; }
  assert.equal(await f.body(), 'Applied A');
  assert.equal((await history.listPendingMutations(f.projectPath)).length, 0);
  const receipt = await createWorkshopEditService().apply(f.root, f.args({ proposal }));
  assert.equal(receipt.status, 'applied');
  assert.equal((await history.listVersions(f.projectPath)).versions.filter(version => version.source === 'workshop-agent-apply').length, 1);
  await service.undo(f.root, f.args({ receipt }));
  assert.equal(await f.body(), 'Original A');
}));
