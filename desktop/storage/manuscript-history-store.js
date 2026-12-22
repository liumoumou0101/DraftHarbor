const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { DatabaseSync } = require('node:sqlite');
const { AsyncLocalStorage } = require('async_hooks');
const { sanitizePathSegment } = require('./library-paths');

const DEFAULT_QUOTA = 256 * 1024 * 1024;
const DEFAULT_MAX_VERSIONS = 1000;
const CHUNK_BYTES = 16384;
const active = new Set();
const ownerToken = crypto.randomUUID();
const gateOwners = new AsyncLocalStorage();
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
function failure(code, message, statusCode = 500) {
  return Object.assign(new Error(message), { code, statusCode });
}
const quotaError = () => failure('history_quota_blocked', '版本历史空间不足：请取消固定旧版本或提高历史容量，当前稿件尚未保存。', 507);
const busyError = () => failure('history_busy', '此作品有尚未结束的保存操作，请稍后重试。', 409);
function identifier(value) {
  if (typeof value !== 'string' || !value || value.length > 160 || value !== sanitizePathSegment(value) || value.startsWith('.')) {
    throw failure('history_corrupt', '版本中的场景或章节标识无效。');
  }
  return value;
}
function snapshot(input) {
  if (input === null || input === undefined) return null;
  if (!Array.isArray(input.chapters) || !Array.isArray(input.scenes)) throw failure('history_corrupt', '版本需要完整的章节和场景。');
  const chapters = input.chapters.map((item, index) => ({ id: identifier(item.id), title: String(item.title || ''), order: Number.isFinite(item.order) ? item.order : index, sceneIds: [...(item.sceneIds || [])].map(identifier) }));
  const scenes = input.scenes.map((item, index) => {
    if (typeof item.content !== 'string') throw failure('history_corrupt', '版本缺少完整场景正文。');
    return { id: identifier(item.id), chapterId: identifier(item.chapterId), title: String(item.title || ''), order: Number.isFinite(item.order) ? item.order : index, content: item.content };
  });
  if (new Set(chapters.map(c => c.id)).size !== chapters.length || new Set(scenes.map(s => s.id)).size !== scenes.length || scenes.some(s => !chapters.some(c => c.id === s.chapterId))) throw failure('history_corrupt', '版本中的章节和场景关系无效。');
  const chapterOrder = [...(input.chapterOrder || chapters.map(c => c.id))];
  const sceneOrder = [...(input.sceneOrder || scenes.map(s => s.id))];
  return { title: String(input.title || ''), chapterOrder, sceneOrder, chapters, scenes };
}
function splitText(text) {
  const lines = text.match(/[^\n]*(?:\n+|$)/g) || [];
  const chunks = [];
  for (const line of lines) {
    if (!line) continue;
    if (Buffer.byteLength(line) <= CHUNK_BYTES) { chunks.push(line); continue; }
    let chunk = '', length = 0;
    for (const char of line) {
      const bytes = Buffer.byteLength(char);
      if (length + bytes > CHUNK_BYTES) { chunks.push(chunk); chunk = ''; length = 0; }
      chunk += char; length += bytes;
    }
    if (chunk) chunks.push(chunk);
  }
  return chunks;
}
function pack(input, quota) {
  const value = snapshot(input);
  if (!value) return null;
  const chunks = new Map();
  let rawBytes = 0;
  const manifest = { ...value, scenes: value.scenes.map(scene => {
    rawBytes += Buffer.byteLength(scene.content);
    if (rawBytes > Math.min(512 * 1024 * 1024, quota * 8)) throw quotaError();
    const refs = splitText(scene.content).map(text => {
      const bytes = Buffer.from(text);
      const hash = digest(bytes);
      if (!chunks.has(hash)) chunks.set(hash, { data: zlib.deflateSync(bytes), rawBytes: bytes.length });
      return hash;
    });
    const { content, ...meta } = scene;
    return { ...meta, chunks: refs, contentHash: digest(content), charCount: content.length };
  }) };
  const json = JSON.stringify(manifest);
  return { hash: digest(json), json, chunks, value };
}
function dbPath(projectPath) { return path.join(projectPath, '.manuscript-history', 'history.sqlite'); }
async function safeDirectory(projectPath, create) {
  const target = path.join(projectPath, '.manuscript-history');
  for (const item of [projectPath, target, dbPath(projectPath)]) {
    try { if ((await fs.lstat(item)).isSymbolicLink()) throw failure('history_corrupt', '版本历史不能使用链接目录或文件。'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  if (create) await fs.mkdir(target, { recursive: true });
  return target;
}
function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = fn(); db.exec('COMMIT'); return result; }
  catch (error) { if (db.isTransaction) db.exec('ROLLBACK'); throw error; }
}
async function withDb(projectPath, fn, create = true) {
  await safeDirectory(projectPath, create);
  if (!create) { try { await fs.access(dbPath(projectPath)); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } }
  const db = new DatabaseSync(dbPath(projectPath), { timeout: 100 });
  try {
    db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA temp_store=MEMORY; PRAGMA foreign_keys=ON; PRAGMA secure_delete=OFF; PRAGMA auto_vacuum=INCREMENTAL;');
    db.exec(`CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id=1), quota_bytes INTEGER NOT NULL, max_versions INTEGER NOT NULL, head_id TEXT, restore_before_id TEXT);
      INSERT OR IGNORE INTO settings VALUES(1,${DEFAULT_QUOTA},${DEFAULT_MAX_VERSIONS},NULL,NULL);
      CREATE TABLE IF NOT EXISTS chunks (hash TEXT PRIMARY KEY, data BLOB NOT NULL, raw_bytes INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS snapshots (hash TEXT PRIMARY KEY, manifest TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS versions (id TEXT PRIMARY KEY, seq INTEGER NOT NULL UNIQUE, snapshot_hash TEXT NOT NULL, parent_id TEXT, created_at TEXT NOT NULL, source TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', pinned INTEGER NOT NULL DEFAULT 0, restore_from TEXT, changed_scenes TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS mutations (id TEXT PRIMARY KEY, version_id TEXT NOT NULL, operation_id TEXT UNIQUE, before_hash TEXT, after_hash TEXT NOT NULL, before_version_id TEXT, source TEXT NOT NULL, restore_from TEXT, owner_pid INTEGER NOT NULL, owner_token TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS writer_gate (id INTEGER PRIMARY KEY CHECK(id=1), owner_pid INTEGER NOT NULL, owner_token TEXT NOT NULL, nonce TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS versions_sequence ON versions(seq DESC);`);
    const config = settings(db);
    // The main file uses at most one third of the total budget, leaving bounded
    // room for SQLite's rollback journal and commit/recovery maintenance.
    db.exec(`PRAGMA max_page_count=${Math.max(16, Math.floor(config.quota_bytes / 3 / 4096))}`);
    return await fn(db);
  } catch (error) {
    if (error.errcode === 13 || /database or disk is full/i.test(error.message)) throw quotaError();
    if (error.errcode === 5 || error.errcode === 6) throw busyError();
    throw error;
  } finally { db.close(); }
}
function settings(db) { return db.prepare('SELECT * FROM settings WHERE id=1').get(); }
function head(db) { const id = settings(db).head_id; return id ? db.prepare('SELECT * FROM versions WHERE id=?').get(id) : null; }
function insertPack(db, packed) {
  if (!packed) return;
  const insert = db.prepare('INSERT OR IGNORE INTO chunks VALUES(?,?,?)');
  for (const [hash, chunk] of packed.chunks) insert.run(hash, chunk.data, chunk.rawBytes);
  db.prepare('INSERT OR IGNORE INTO snapshots VALUES(?,?)').run(packed.hash, packed.json);
}
function readManifest(db, hash) {
  const stored = db.prepare('SELECT manifest FROM snapshots WHERE hash=?').get(hash);
  if (!stored || digest(stored.manifest) !== hash) throw failure('history_corrupt', '版本清单校验失败，请保留历史文件并检查磁盘。');
  let manifest;
  try { manifest = JSON.parse(stored.manifest); } catch { throw failure('history_corrupt', '版本清单损坏。'); }
  return manifest;
}
function unpack(db, hash) {
  if (!hash) return null;
  const manifest = readManifest(db, hash);
  const scenes = manifest.scenes.map(scene => {
    const content = scene.chunks.map(ref => {
      const chunk = db.prepare('SELECT data,raw_bytes FROM chunks WHERE hash=?').get(ref);
      if (!chunk || chunk.raw_bytes > CHUNK_BYTES) throw failure('history_corrupt', '版本正文块缺失或超长。');
      let bytes;
      try { bytes = zlib.inflateSync(chunk.data, { maxOutputLength: CHUNK_BYTES }); } catch { throw failure('history_corrupt', '版本正文块无法读取。'); }
      if (bytes.length !== chunk.raw_bytes || digest(bytes) !== ref) throw failure('history_corrupt', '版本正文块校验失败。');
      return bytes.toString('utf8');
    }).join('');
    if (digest(content) !== scene.contentHash || content.length !== scene.charCount) throw failure('history_corrupt', '版本正文校验失败。');
    const meta = { ...scene };
    delete meta.chunks; delete meta.contentHash; delete meta.charCount;
    return { ...meta, content };
  });
  return snapshot({ ...manifest, scenes });
}
function changedScenes(before, after) {
  return [...new Set([...(before?.scenes || []).map(s => s.id), ...after.scenes.map(s => s.id)])].filter(id => JSON.stringify(before?.scenes.find(s => s.id === id)) !== JSON.stringify(after.scenes.find(s => s.id === id)));
}
function addVersion(db, packed, source, parentId, restoreFrom, before, id = crypto.randomUUID()) {
  insertPack(db, packed);
  const sequence = Number(db.prepare('SELECT COALESCE(MAX(seq),0)+1 n FROM versions').get().n);
  db.prepare('INSERT INTO versions(id,seq,snapshot_hash,parent_id,created_at,source,restore_from,changed_scenes) VALUES(?,?,?,?,?,?,?,?)').run(id, sequence, packed.hash, parentId || null, new Date().toISOString(), String(source || 'manual').slice(0, 100), restoreFrom || null, JSON.stringify(changedScenes(before, packed.value)));
  db.prepare('UPDATE settings SET head_id=? WHERE id=1').run(id);
  return id;
}
function publicVersion(db, row) {
  const config = settings(db);
  const value = readManifest(db, row.snapshot_hash);
  return { id: row.id, createdAt: row.created_at, source: row.source, name: row.name, pinned: !!row.pinned, isCurrent: row.id === config.head_id, protected: row.id === config.head_id || row.id === config.restore_before_id || !!row.pinned, restoreFrom: row.restore_from || '', sceneCount: value.scenes.length, charCount: value.scenes.reduce((sum, s) => sum + s.charCount, 0), changedSceneIds: JSON.parse(row.changed_scenes), parentId: row.parent_id || '' };
}
function livePid(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; } }
async function withWriterGate(projectPath, callback, options = {}) {
  if (options.existingOnly) {
    try { if (!(await fs.lstat(projectPath)).isDirectory()) throw failure('history_not_found', '作品不存在。', 404); }
    catch (error) { if (error.code === 'ENOENT') throw failure('history_not_found', '作品不存在。', 404); throw error; }
  }
  const key = process.platform === 'win32' ? path.resolve(projectPath).toLowerCase() : path.resolve(projectPath);
  const inherited = gateOwners.getStore();
  if (inherited?.has(key)) return callback();
  const nonce = crypto.randomUUID();
  await withDb(projectPath, db => transaction(db, () => {
    const prior = db.prepare('SELECT * FROM writer_gate WHERE id=1').get();
    if (prior && livePid(prior.owner_pid)) throw busyError();
    db.prepare('DELETE FROM writer_gate WHERE id=1').run();
    db.prepare('INSERT INTO writer_gate VALUES(1,?,?,?)').run(process.pid, ownerToken, nonce);
  }));
  const owners = new Map(inherited || []); owners.set(key, nonce);
  try { return await gateOwners.run(owners, callback); }
  finally {
    await withDb(projectPath, db => { db.prepare('DELETE FROM writer_gate WHERE id=1 AND nonce=? AND owner_token=?').run(nonce, ownerToken); });
  }
}
function publicMutation(db, row, content = false) {
  return { transactionId: row.id, versionId: row.version_id, operationId: row.operation_id || '', source: row.source, status: row.status, ownerPid: row.owner_pid, ownerToken: row.owner_token, restoreFrom: row.restore_from || '', ...(content ? { before: unpack(db, row.before_hash), after: unpack(db, row.after_hash) } : {}) };
}
function pendingRows(db) { return db.prepare("SELECT * FROM mutations WHERE status='pending'").all(); }
function gc(db) {
  const roots = new Set(db.prepare('SELECT snapshot_hash FROM versions').all().map(v => v.snapshot_hash));
  for (const pending of pendingRows(db)) { if (pending.before_hash) roots.add(pending.before_hash); roots.add(pending.after_hash); }
  for (const row of db.prepare('SELECT hash FROM snapshots').all()) if (!roots.has(row.hash)) db.prepare('DELETE FROM snapshots WHERE hash=?').run(row.hash);
  const blocks = new Set();
  for (const row of db.prepare('SELECT manifest FROM snapshots').all()) for (const scene of JSON.parse(row.manifest).scenes) for (const ref of scene.chunks) blocks.add(ref);
  for (const row of db.prepare('SELECT hash FROM chunks').all()) if (!blocks.has(row.hash)) db.prepare('DELETE FROM chunks WHERE hash=?').run(row.hash);
  db.prepare("DELETE FROM mutations WHERE status='committed' AND version_id NOT IN (SELECT id FROM versions)").run();
  db.prepare("DELETE FROM mutations WHERE status='rolled-back' AND id NOT IN (SELECT id FROM mutations WHERE status='rolled-back' ORDER BY created_at DESC LIMIT ?)").run(settings(db).max_versions);
}
function logicalBytes(db) {
  return Number(db.prepare('SELECT COALESCE(SUM(length(data)+length(hash)+64),0) n FROM chunks').get().n) + Number(db.prepare('SELECT COALESCE(SUM(length(manifest)+128),0) n FROM snapshots').get().n) + Number(db.prepare('SELECT COUNT(*) n FROM versions').get().n) * 512 + 65536;
}
function enforceRetention(db, config = settings(db), reservePending = false) {
  const protectedIds = new Set([config.head_id, config.restore_before_id]);
  if (!reservePending) for (const p of pendingRows(db)) if (p.before_version_id) protectedIds.add(p.before_version_id);
  const allowedBytes = Math.floor(config.quota_bytes / 3 * 0.75);
  while (true) {
    const rows = db.prepare('SELECT * FROM versions ORDER BY seq').all();
    if (rows.length + (reservePending ? 1 : 0) <= config.max_versions && logicalBytes(db) <= allowedBytes) break;
    const victim = rows.find(v => !v.pinned && !protectedIds.has(v.id));
    if (!victim) throw quotaError();
    db.prepare('DELETE FROM versions WHERE id=?').run(victim.id);
    gc(db);
  }
}
async function prepareMutation(projectPath, input) {
  let preparedId;
  const result = await withDb(projectPath, db => transaction(db, () => {
    const existing = input.operationId && db.prepare('SELECT * FROM mutations WHERE operation_id=?').get(input.operationId);
    if (existing && existing.status !== 'rolled-back') return { ...publicMutation(db, existing), changed: true };
    if (pendingRows(db).length) throw busyError();
    if (existing) db.prepare('DELETE FROM mutations WHERE id=?').run(existing.id);
    const config = settings(db);
    const before = pack(input.before, config.quota_bytes);
    const after = pack(input.after, config.quota_bytes);
    if (!after) throw failure('history_corrupt', '保存后的版本不能为空。');
    let current = head(db);
    if (before && (!current || current.snapshot_hash !== before.hash)) {
      const id = addVersion(db, before, current ? 'external-observed' : 'baseline', current?.id, null, current ? unpack(db, current.snapshot_hash) : null);
      current = db.prepare('SELECT * FROM versions WHERE id=?').get(id);
    }
    if (current?.snapshot_hash === after.hash) { enforceRetention(db); return { transactionId: null, versionId: current.id, changed: false, status: 'unchanged' }; }
    insertPack(db, before); insertPack(db, after);
    const id = crypto.randomUUID(), versionId = crypto.randomUUID();
    db.prepare('INSERT INTO mutations VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(id, versionId, input.operationId || null, before?.hash || null, after.hash, current?.id || null, String(input.source || 'manual').slice(0, 100), input.restoreFrom || null, process.pid, ownerToken, 'pending', new Date().toISOString());
    // Trial pruning is rolled back: a failed manuscript save cannot delete old
    // versions simply to make room. The preparation reserve holds both states.
    db.exec('SAVEPOINT capacity_trial');
    try { enforceRetention(db, { ...settings(db), head_id: versionId, restore_before_id: input.restoreFrom ? current?.id : config.restore_before_id }, true); }
    finally { db.exec('ROLLBACK TO capacity_trial; RELEASE capacity_trial'); }
    if (logicalBytes(db) > config.quota_bytes / 3 * 0.9) throw quotaError();
    preparedId = id;
    return { transactionId: id, versionId, changed: true, status: 'pending' };
  }));
  if (preparedId) active.add(preparedId);
  return result;
}
async function commitMutation(projectPath, transactionId) {
  if (!transactionId) return null;
  const result = await withDb(projectPath, db => transaction(db, () => {
    const row = db.prepare('SELECT * FROM mutations WHERE id=?').get(transactionId);
    if (!row) throw failure('history_not_found', '保存事务不存在。', 404);
    if (row.status === 'committed') return publicMutation(db, row);
    if (row.status !== 'pending' || row.owner_pid !== process.pid || row.owner_token !== ownerToken) throw busyError();
    const after = unpack(db, row.after_hash);
    const packed = { hash: row.after_hash, json: '', chunks: new Map(), value: after };
    // The immutable snapshot already exists; only publish its reference now.
    const seq = Number(db.prepare('SELECT COALESCE(MAX(seq),0)+1 n FROM versions').get().n);
    db.prepare('INSERT INTO versions(id,seq,snapshot_hash,parent_id,created_at,source,restore_from,changed_scenes) VALUES(?,?,?,?,?,?,?,?)').run(row.version_id, seq, packed.hash, row.before_version_id, new Date().toISOString(), row.source, row.restore_from, JSON.stringify(changedScenes(unpack(db, row.before_hash), after)));
    db.prepare('UPDATE settings SET head_id=?,restore_before_id=CASE WHEN ? IS NOT NULL THEN ? ELSE restore_before_id END WHERE id=1').run(row.version_id, row.restore_from, row.before_version_id);
    db.prepare("UPDATE mutations SET status='committed' WHERE id=?").run(transactionId);
    enforceRetention(db);
    gc(db);
    return publicMutation(db, { ...row, status: 'committed' });
  }));
  active.delete(transactionId);
  return result;
}
async function rollbackMutation(projectPath, transactionId) {
  if (!transactionId) return null;
  const result = await withDb(projectPath, db => transaction(db, () => {
    const row = db.prepare('SELECT * FROM mutations WHERE id=?').get(transactionId);
    if (!row) return null;
    if (row.status === 'committed') throw failure('history_committed', '版本已经提交，不能回滚已保存的版本。', 409);
    db.prepare("UPDATE mutations SET status='rolled-back' WHERE id=?").run(transactionId);
    gc(db);
    return publicMutation(db, { ...row, status: 'rolled-back' });
  }));
  active.delete(transactionId);
  return result;
}
async function readMutation(projectPath, id) { return withDb(projectPath, db => { const row = db.prepare('SELECT * FROM mutations WHERE id=?').get(id); return row ? publicMutation(db, row) : null; }, false); }
async function listPendingMutations(projectPath) { return (await withDb(projectPath, db => pendingRows(db).map(row => publicMutation(db, row, true)), false)) || []; }
async function recoverPendingMutations(projectPath, { applySnapshot, verifySnapshot }) {
  const pending = await listPendingMutations(projectPath);
  for (const item of pending) {
    if (active.has(item.transactionId) || livePid(item.ownerPid)) throw busyError();
    await applySnapshot(item.before, item);
    if (!await verifySnapshot(item.before, item)) throw failure('history_recovery_required', '上次保存尚未恢复完整，请保留版本历史并重试。');
    await rollbackMutation(projectPath, item.transactionId);
  }
  return pending.length;
}
async function stats(db, projectPath) {
  const config = settings(db);
  let usedBytes = 0;
  for (const entry of await fs.readdir(path.dirname(dbPath(projectPath)), { withFileTypes: true })) if (entry.isFile()) usedBytes += (await fs.stat(path.join(path.dirname(dbPath(projectPath)), entry.name))).size;
  return { usedBytes, quotaBytes: config.quota_bytes, maxVersions: config.max_versions, versionCount: Number(db.prepare('SELECT COUNT(*) n FROM versions').get().n), earliestRetainedAt: db.prepare('SELECT MIN(created_at) t FROM versions').get().t || null, protectedVersionId: config.restore_before_id || null, headVersionId: config.head_id || null, chunkCount: Number(db.prepare('SELECT COUNT(*) n FROM chunks').get().n), compressedBytes: Number(db.prepare('SELECT COALESCE(SUM(length(data)),0) n FROM chunks').get().n), pageCount: db.prepare('PRAGMA page_count').get().page_count, freePageCount: db.prepare('PRAGMA freelist_count').get().freelist_count };
}
async function getStorageStats(projectPath) { return withDb(projectPath, db => stats(db, projectPath)); }
async function listVersions(projectPath, options = {}) {
  let at = null;
  if (options.at !== undefined) {
    if (typeof options.at !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(options.at) || !Number.isFinite(Date.parse(options.at))) throw failure('history_invalid_time', '请选择有效的版本日期时间。', 400);
    at = new Date(options.at).toISOString();
  }
  return withDb(projectPath, async db => {
    const config = settings(db);
    const limit = Math.max(1, Math.min(100, Number(options.limit) || 30));
    const cursor = options.cursor ? Number(options.cursor) : Number.MAX_SAFE_INTEGER;
    const all = at ? db.prepare('SELECT * FROM versions WHERE seq<? AND created_at<=? ORDER BY seq DESC').all(cursor, at) : db.prepare('SELECT * FROM versions WHERE seq<? ORDER BY seq DESC').all(cursor);
    const eligible = options.sceneId ? all.filter(row => readManifest(db, row.snapshot_hash).scenes.some(s => s.id === options.sceneId)) : all;
    const page = eligible.slice(0, limit);
    return { versions: page.map(row => publicVersion(db, row)), nextCursor: eligible.length > limit ? String(page.at(-1).seq) : null, headVersionId: config.head_id || null, protectedRestoreVersionId: config.restore_before_id || null, stats: await stats(db, projectPath) };
  });
}
async function readVersion(projectPath, id, options = {}) {
  return withDb(projectPath, db => {
    const row = db.prepare('SELECT * FROM versions WHERE id=?').get(id);
    if (!row) throw failure('history_not_found', '这个版本已清理或不存在。', 404);
    const value = unpack(db, row.snapshot_hash);
    if (options.sceneId) value.scenes = value.scenes.filter(s => s.id === options.sceneId);
    return { version: publicVersion(db, row), snapshot: value };
  });
}
async function setVersionMetadata(projectPath, id, input) {
  return withDb(projectPath, db => transaction(db, () => {
    const row = db.prepare('SELECT * FROM versions WHERE id=?').get(id);
    if (!row) throw failure('history_not_found', '这个版本不存在。', 404);
    db.prepare('UPDATE versions SET name=?,pinned=? WHERE id=?').run(input.name === undefined ? row.name : String(input.name).slice(0, 200), input.pinned === undefined ? row.pinned : Number(!!input.pinned), id);
    return publicVersion(db, db.prepare('SELECT * FROM versions WHERE id=?').get(id));
  }));
}
async function collectGarbage(projectPath) {
  return withDb(projectPath, async db => { transaction(db, () => { gc(db); enforceRetention(db); }); db.exec('PRAGMA incremental_vacuum(64)'); return stats(db, projectPath); });
}
async function configureStorage(projectPath, input) {
  return withDb(projectPath, async db => {
    transaction(db, () => {
      const old = settings(db);
      const quota = input.quotaBytes === undefined ? old.quota_bytes : Number(input.quotaBytes);
      const count = input.maxVersions === undefined ? old.max_versions : Number(input.maxVersions);
      if (!Number.isSafeInteger(quota) || quota < 1024 * 1024 || quota > 16 * 1024 * 1024 * 1024 || !Number.isSafeInteger(count) || count < 2 || count > 100000) throw failure('history_invalid_limits', '历史容量至少为 1 MiB，保留版本至少为 2 个。', 400);
      db.prepare('UPDATE settings SET quota_bytes=?,max_versions=? WHERE id=1').run(quota, count);
      enforceRetention(db); gc(db);
      db.exec('PRAGMA incremental_vacuum');
      const pages = Number(db.prepare('PRAGMA page_count').get().page_count);
      if (pages * 4096 > quota / 3) throw quotaError();
    });
    const result = await stats(db, projectPath);
    return result;
  });
}
module.exports = { prepareMutation, commitMutation, rollbackMutation, readMutation, listPendingMutations, recoverPendingMutations, withWriterGate, listVersions, readVersion, setVersionMetadata, getStorageStats, configureStorage, collectGarbage, snapshot, dbPath };
