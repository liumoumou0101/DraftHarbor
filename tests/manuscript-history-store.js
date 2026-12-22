const assert = require('assert/strict');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync, spawn } = require('child_process');
const projects = require('../desktop/storage/project-file-store');
const paths = require('../desktop/storage/library-paths');
const historyPath = path.join(__dirname, '../desktop/storage/manuscript-history-store');

const sample = (content = '初稿。') => ({ title: '测试小说', chapters: [{ id: 'chapter-a', title: '第一章', order: 0, sceneIds: ['scene-a'] }], scenes: [{ id: 'scene-a', chapterId: 'chapter-a', title: '第一幕', order: 0, content }] });
async function fixture(fn) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'manuscript-history-'));
  try { await fn(root, require(historyPath)); }
  finally { assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir())); await fs.rm(root, { recursive: true, force: true }); }
}
async function save(store, projectPath, before, after, extra = {}) {
  const mutation = await store.prepareMutation(projectPath, { before, after, source: 'manual', ...extra });
  if (mutation.transactionId && mutation.status !== 'committed') await store.commitMutation(projectPath, mutation.transactionId);
  return mutation;
}
const tests = [
  ['central saves retain an immutable baseline and every changed manuscript', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'manuscript-history-'));
    try {
      const made = await projects.createProject(root, { id: 'history-test', ...sample() });
      const names = await fs.readdir(made.projectPath);
      assert.ok(names.includes('.manuscript-history'), 'successful manuscript writes must create durable version storage');
      const store = require(historyPath);
      const first = await store.listVersions(made.projectPath, {});
      assert.equal(first.versions.length, 1);
      made.project.scenes[0].content = '手写修改。';
      const changed = await projects.saveProject(root, made.project);
      const timeline = await store.listVersions(made.projectPath, {});
      assert.equal(timeline.versions.length, 2);
      assert.equal((await store.readVersion(made.projectPath, first.versions[0].id)).snapshot.scenes[0].content, '初稿。');
      changed.project.updatedAt = '2099-01-01T00:00:00.000Z';
      changed.project.promptHistory = [{ promptText: 'private prompt' }];
      await projects.saveProject(root, changed.project);
      assert.equal((await store.listVersions(made.projectPath, {})).versions.length, 2);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }],
  ['chunks deduplicate unchanged text and snapshots exclude unrelated private state', () => fixture(async (root, store) => {
    const first = sample('第一段。\n\n第二段。\n\n第三段。');
    first.promptHistory = [{ apiKey: 'private-test-key', promptText: 'private prompt' }];
    first.workshopSessions = [{ messages: ['private discussion'] }];
    await save(store, root, null, first);
    const before = await store.getStorageStats(root);
    const second = sample('第一段。\n\n第二段修改。\n\n第三段。');
    await save(store, root, first, second);
    const after = await store.getStorageStats(root);
    assert.equal(before.chunkCount, 3);
    assert.equal(after.chunkCount, 4);
    const list = await store.listVersions(root, {});
    const restored = await store.readVersion(root, list.versions[1].id);
    assert.equal(restored.snapshot.scenes[0].content, first.scenes[0].content);
    assert.equal(restored.snapshot.promptHistory, undefined);
    assert.equal(restored.snapshot.workshopSessions, undefined);
    assert.ok(!JSON.stringify(restored).includes('private-test-key'));
  })],
  ['pending changes protect snapshots and operation retry never duplicates a commit', () => fixture(async (root, store) => {
    await save(store, root, null, sample());
    const mutation = await store.prepareMutation(root, { before: sample(), after: sample('第二稿。'), operationId: 'operation-one', source: 'manual' });
    assert.equal((await store.listVersions(root, {})).versions.length, 1);
    assert.equal((await store.listPendingMutations(root))[0].after.scenes[0].content, '第二稿。');
    await assert.rejects(store.prepareMutation(root, { before: sample(), after: sample('另一稿。') }), { code: 'history_busy' });
    await store.collectGarbage(root);
    assert.equal((await store.listPendingMutations(root))[0].after.scenes[0].content, '第二稿。');
    await store.commitMutation(root, mutation.transactionId);
    const repeated = await store.prepareMutation(root, { before: sample(), after: sample('第二稿。'), operationId: 'operation-one' });
    assert.equal(repeated.status, 'committed');
    assert.equal(repeated.versionId, mutation.versionId);
    assert.equal((await store.listVersions(root, {})).versions.length, 2);
    assert.equal((await store.readMutation(root, mutation.transactionId)).status, 'committed');
  })],
  ['retention prunes oldest eligible versions while pins and latest restore-before survive', () => fixture(async (root, store) => {
    await store.configureStorage(root, { maxVersions: 3 });
    await save(store, root, null, sample('一'));
    let list = await store.listVersions(root, {});
    const pinned = list.versions[0].id;
    await store.setVersionMetadata(root, pinned, { pinned: true, name: '起点' });
    await save(store, root, sample('一'), sample('二'));
    const second = (await store.listVersions(root, {})).headVersionId;
    await save(store, root, sample('二'), sample('三'));
    const third = (await store.listVersions(root, {})).headVersionId;
    await save(store, root, sample('三'), sample('一'), { source: 'restore-project', restoreFrom: pinned });
    list = await store.listVersions(root, {});
    assert.equal(list.versions.length, 3);
    assert.equal(list.protectedRestoreVersionId, third);
    assert.ok(list.versions.some(v => v.id === pinned && v.pinned && v.name === '起点'));
    assert.ok(!list.versions.some(v => v.id === second));
    assert.equal((await store.readVersion(root, third)).snapshot.scenes[0].content, '三');
    await store.setVersionMetadata(root, list.headVersionId, { pinned: true });
    await assert.rejects(save(store, root, sample('一'), sample('四')), { code: 'history_quota_blocked' });
    assert.equal((await store.listVersions(root, {})).headVersionId, list.headVersionId);
  })],
  ['an old head can be pruned only when a replacement version successfully commits', () => fixture(async (root, store) => {
    await store.configureStorage(root, { maxVersions: 2 });
    await save(store, root, null, sample('保留起点'));
    const initial = (await store.listVersions(root, {})).headVersionId;
    await store.setVersionMetadata(root, initial, { pinned: true });
    await save(store, root, sample('保留起点'), sample('上次当前稿'));
    await save(store, root, sample('上次当前稿'), sample('新的当前稿'));
    const list = await store.listVersions(root, {});
    assert.equal(list.versions.length, 2);
    assert.ok(list.versions.some(v => v.id === initial));
    assert.equal((await store.readVersion(root, list.headVersionId)).snapshot.scenes[0].content, '新的当前稿');
  })],
  ['oversized incompressible changes fail before pruning old versions or leaving pending state', () => fixture(async (root, store) => {
    await store.configureStorage(root, { quotaBytes: 1024 * 1024, maxVersions: 10 });
    await save(store, root, null, sample());
    const before = await store.listVersions(root, {});
    const noisy = crypto.randomBytes(900000).toString('base64');
    await assert.rejects(save(store, root, sample(), sample(noisy)), { code: 'history_quota_blocked' });
    const after = await store.listVersions(root, {});
    assert.deepEqual(after.versions.map(v => v.id), before.versions.map(v => v.id));
    assert.equal((await store.listPendingMutations(root)).length, 0);
    assert.ok((await store.getStorageStats(root)).usedBytes <= 1024 * 1024);
  })],
  ['a bounded database repeatedly prunes old unpinned text while keeping the newest full state', () => fixture(async (root, store) => {
    await store.configureStorage(root, { quotaBytes: 1024 * 1024, maxVersions: 1000 });
    let current = sample('起点。');
    await save(store, root, null, current);
    for (let index = 0; index < 30; index++) {
      const next = sample(crypto.randomBytes(24000).toString('base64'));
      await save(store, root, current, next);
      current = next;
      assert.ok((await store.getStorageStats(root)).usedBytes <= 1024 * 1024);
    }
    await store.collectGarbage(root);
    const list = await store.listVersions(root, {});
    assert.ok(list.stats.versionCount < 31, 'space policy must reclaim the oldest eligible history');
    assert.equal((await store.readVersion(root, list.headVersionId)).snapshot.scenes[0].content, current.scenes[0].content);
    assert.ok(list.stats.usedBytes <= 1024 * 1024);
  })],
  ['timeline metadata stays readable without decoding bodies while corrupt blocks fail closed on preview', () => fixture(async (root, store) => {
    await save(store, root, null, sample('校验正文。'));
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(store.dbPath(root));
    try { db.prepare('UPDATE chunks SET data=?').run(Buffer.from('corrupt compressed block')); }
    finally { db.close(); }
    const list = await store.listVersions(root, {});
    assert.equal(list.versions.length, 1);
    assert.equal(list.versions[0].charCount, 5);
    await assert.rejects(store.readVersion(root, list.headVersionId), { code: 'history_corrupt' });
  })],
  ['timeline can jump to the nearest retained version at an ISO time and reject invalid time', () => fixture(async (root, store) => {
    await save(store, root, null, sample('一'));
    await save(store, root, sample('一'), sample('二'));
    await save(store, root, sample('二'), sample('三'));
    const before = await store.listVersions(root, {});
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(store.dbPath(root));
    try {
      for (const [index, version] of [...before.versions].reverse().entries()) db.prepare('UPDATE versions SET created_at=? WHERE id=?').run(`2026-11-06T0${index + 1}:00:00.000Z`, version.id);
    } finally { db.close(); }
    const found = await store.listVersions(root, { at: '2026-11-06T02:30:00.000Z', limit: 1 });
    assert.equal(found.versions[0].id, before.versions[1].id);
    const next = await store.listVersions(root, { at: '2026-11-06T02:30:00.000Z', cursor: found.nextCursor, limit: 1 });
    assert.equal(next.versions[0].id, before.versions[2].id);
    await assert.rejects(store.listVersions(root, { at: 'yesterday' }), { code: 'history_invalid_time' });
  })],
  ['dead process pending operations recover before another save and live owners are never stolen', () => fixture(async (root, store) => {
    await save(store, root, null, sample());
    const current = await store.prepareMutation(root, { before: sample(), after: sample('活进程写入。') });
    await assert.rejects(store.recoverPendingMutations(root, { applySnapshot: async () => {}, verifySnapshot: async () => true }), { code: 'history_busy' });
    await store.rollbackMutation(root, current.transactionId);
    assert.equal((await store.readMutation(root, current.transactionId))?.status, 'rolled-back');
    const script = `const h=require(${JSON.stringify(historyPath)});h.prepareMutation(${JSON.stringify(root)},{before:${JSON.stringify(sample())},after:${JSON.stringify(sample('崩溃后候选。'))}}).catch(e=>{console.error(e);process.exitCode=1});`;
    const child = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    let recovered;
    await store.recoverPendingMutations(root, { applySnapshot: async snapshot => { recovered = snapshot; }, verifySnapshot: async snapshot => snapshot.scenes[0].content === '初稿。' });
    assert.equal(recovered.scenes[0].content, '初稿。');
    assert.equal((await store.listPendingMutations(root)).length, 0);
  })],
  ['a rejected quota-maintenance operation cannot delete previously retained versions', () => fixture(async (root, store) => {
    await save(store, root, null, sample('一'));
    await save(store, root, sample('一'), sample('二'));
    await save(store, root, sample('二'), sample('三'));
    const before = await store.listVersions(root, {});
    const { DatabaseSync } = require('node:sqlite');
    const exec = DatabaseSync.prototype.exec;
    DatabaseSync.prototype.exec = function (sql) {
      if (sql === 'PRAGMA incremental_vacuum') throw Object.assign(Error('injected maintenance failure'), { code: 'EIO' });
      return exec.call(this, sql);
    };
    try { await assert.rejects(store.configureStorage(root, { maxVersions: 2 }), /injected maintenance failure/); }
    finally { DatabaseSync.prototype.exec = exec; }
    const after = await store.listVersions(root, {});
    assert.deepEqual(after.versions.map(v => v.id), before.versions.map(v => v.id));
    assert.equal(after.stats.maxVersions, before.stats.maxVersions);
  })],
  ['central failures restore previous manuscript and missing bodies never become empty snapshots', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'manuscript-history-'));
    const rename = fs.rename;
    try {
      const made = await projects.createProject(root, { id: 'failed-save', ...sample() });
      const store = require(historyPath);
      const old = (await store.listVersions(made.projectPath, {})).headVersionId;
      const file = paths.sceneMarkdownPath(made.projectPath, 'scene-a');
      let injected = false;
      fs.rename = async (from, to) => {
        if (!injected && to === file) { injected = true; throw Object.assign(Error('disk write failure'), { code: 'EIO' }); }
        return rename(from, to);
      };
      await assert.rejects(projects.saveProject(root, { ...made.project, scenes: [{ ...made.project.scenes[0], content: '写入失败。' }] }), /disk write failure/);
      fs.rename = rename;
      assert.equal((await projects.openProject(root, 'failed-save')).scenes[0].content, '初稿。');
      assert.equal((await store.listVersions(made.projectPath, {})).headVersionId, old);
      await fs.rm(file);
      await assert.rejects(projects.openProject(root, 'failed-save'), /missing|ENOENT|正文|缺失/i);
      assert.equal((await store.listVersions(made.projectPath, {})).headVersionId, old);
    } finally { fs.rename = rename; await fs.rm(root, { recursive: true, force: true }); }
  }],
  ['malformed dedicated stores fail before a save can overwrite their original bytes', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'manuscript-history-'));
    try {
      const made = await projects.createProject(root, { id: 'corrupt-store', ...sample() });
      const cardPath = path.join(made.projectPath, 'compendium', 'entries.json');
      await fs.writeFile(cardPath, '{bad json');
      await assert.rejects(projects.saveProject(root, { ...made.project, scenes: [{ ...made.project.scenes[0], content: '不能覆盖。' }] }));
      assert.equal(await fs.readFile(cardPath, 'utf8'), '{bad json');
      assert.equal(await fs.readFile(paths.sceneMarkdownPath(made.projectPath, 'scene-a'), 'utf8'), '初稿。');
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }],
  ['a separate process cannot pass writer CAS while another process is preparing a manuscript save', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'manuscript-history-'));
    let child;
    try {
      const made = await projects.createProject(root, { id: 'cross-process', ...sample() });
      const paused = path.join(root, 'paused'), release = path.join(root, 'release');
      const script = `const fs=require('fs/promises');const h=require(${JSON.stringify(historyPath)});const p=require(${JSON.stringify(path.join(__dirname, '../desktop/storage/project-file-store'))});const old=h.prepareMutation;h.prepareMutation=async(...args)=>{await fs.writeFile(${JSON.stringify(paused)},'ready');while(true){try{await fs.access(${JSON.stringify(release)});break}catch{}await new Promise(r=>setTimeout(r,10))}return old(...args)};p.saveProject(${JSON.stringify(root)},${JSON.stringify({ ...made.project, scenes: [{ ...made.project.scenes[0], content: '子进程稿件。' }] })}).catch(e=>{console.error(e);process.exitCode=1});`;
      child = spawn(process.execPath, ['-e', script], { stdio: 'ignore' });
      const exited = new Promise(resolve => child.once('exit', resolve));
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) { try { await fs.access(paused); break; } catch {} await new Promise(r => setTimeout(r, 10)); }
      await fs.access(paused);
      await assert.rejects(projects.saveProject(root, { ...made.project, scenes: [{ ...made.project.scenes[0], content: '并发旧稿。' }] }), { code: 'history_busy' });
      await fs.writeFile(release, 'continue');
      assert.equal(await exited, 0);
      child = null;
      assert.equal((await projects.openProject(root, 'cross-process')).scenes[0].content, '子进程稿件。');
    } finally { if (child) { child.kill(); await new Promise(resolve => child.once('exit', resolve)); } await fs.rm(root, { recursive: true, force: true }); }
  }],
  ['manuscript ancestor junctions cannot redirect strict reads or saves outside the project', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'manuscript-history-'));
    try {
      const made = await projects.createProject(root, { id: 'linked-project', ...sample() });
      const target = path.join(root, 'outside-scenes');
      await fs.rename(paths.scenesDir(made.projectPath), target);
      await fs.symlink(target, paths.scenesDir(made.projectPath), 'junction');
      await assert.rejects(projects.openProject(root, 'linked-project'), /链接|link/i);
      await assert.rejects(projects.saveProject(root, { ...made.project, scenes: [{ ...made.project.scenes[0], content: '不能写到外面。' }] }), /链接|link/i);
      assert.equal(await fs.readFile(path.join(target, 'scene-a.md'), 'utf8'), '初稿。');
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }],
  ['an existing-only writer gate never creates a missing project during a failed read', () => fixture(async (root, store) => {
    const missing = path.join(root, 'missing-book');
    await assert.rejects(store.withWriterGate(missing, async () => {}, { existingOnly: true }), { code: 'history_not_found' });
    await assert.rejects(fs.access(missing), { code: 'ENOENT' });
  })],
  ['restart recovery invalidates summaries and provenance from a partially written replacement', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'manuscript-history-'));
    try {
      const initial = sample('原先正文。');
      initial.scenes[0].summary = '原先摘要';
      initial.chapters[0].summary = '章节旧摘要';
      const made = await projects.createProject(root, { id: 'crash-metadata', ...initial });
      const next = JSON.parse(JSON.stringify(made.project));
      Object.assign(next.scenes[0], { content: '新的正文。', summary: '新摘要不应描述旧文', summaryStale: false, sourceRunId: 'new-run', sourceArtifactId: 'new-artifact', sourceRevisionId: 'new-revision' });
      next.chapters[0].summary = '章节新摘要';
      const atomicPath = path.join(__dirname, '../desktop/storage/atomic-write');
      const projectStorePath = path.join(__dirname, '../desktop/storage/project-file-store');
      const script = `const a=require(${JSON.stringify(atomicPath)});const w=a.writeJsonAtomic;a.writeJsonAtomic=async(f,v)=>{await w(f,v);if(f.endsWith('scene-a.meta.json'))process.exit(44)};require(${JSON.stringify(projectStorePath)}).saveProject(${JSON.stringify(root)},${JSON.stringify(next)}).catch(e=>{console.error(e);process.exitCode=1});`;
      const child = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
      assert.equal(child.status, 44, child.stderr);
      const recovered = await projects.openProject(root, 'crash-metadata');
      assert.equal(recovered.scenes[0].content, '原先正文。');
      assert.equal(recovered.scenes[0].summaryStale, true);
      assert.equal(recovered.chapters[0].summaryStale, true);
      assert.equal(recovered.scenes[0].sourceRunId, '');
      assert.ok(Date.parse(recovered.scenes[0].updatedAt) > Date.parse(made.project.scenes[0].updatedAt));
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }],
  ['restart recovery refuses to erase an external manuscript edit made after the interrupted save', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'manuscript-history-'));
    try {
      const made = await projects.createProject(root, { id: 'external-after-crash', ...sample() });
      const next = { ...made.project, scenes: [{ ...made.project.scenes[0], content: '中断的新稿。' }] };
      const script = `const a=require(${JSON.stringify(path.join(__dirname, '../desktop/storage/atomic-write'))});const w=a.writeFileAtomic;a.writeFileAtomic=async(f,v,e)=>{await w(f,v,e);if(f.endsWith('scene-a.md'))process.exit(43)};require(${JSON.stringify(path.join(__dirname, '../desktop/storage/project-file-store'))}).saveProject(${JSON.stringify(root)},${JSON.stringify(next)}).catch(e=>{console.error(e);process.exitCode=1});`;
      const child = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
      assert.equal(child.status, 43, child.stderr);
      const target = paths.sceneMarkdownPath(made.projectPath, 'scene-a');
      await fs.writeFile(target, '外部编辑器写的新内容。');
      await assert.rejects(projects.openProject(root, 'external-after-crash'), { code: 'history_recovery_required' });
      assert.equal(await fs.readFile(target, 'utf8'), '外部编辑器写的新内容。');
      assert.equal((await require(historyPath).listPendingMutations(made.projectPath)).length, 1);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  }],
];
async function run() {
  let failures = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`PASS ${name}`); }
    catch (error) { failures++; console.error(`FAIL ${name}\n${error.stack}`); }
  }
  if (failures) throw Error(`${failures} manuscript history groups failed`);
}
module.exports = { run };
if (require.main === module) run().catch(error => { console.error(error.message); process.exitCode = 1; });
