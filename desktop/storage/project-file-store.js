const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

const { normalizeProject } = require('../../src/core/project/project-normalize');
const { projectStats } = require('../../src/core/project/project-stats');
const { writeFileAtomic, writeJsonAtomic } = require('./atomic-write');
const paths = require('./library-paths');
const { withProjectWriteLock } = require('./project-write-lock');
const manuscriptHistory = require('./manuscript-history-store');

class ProjectConflictError extends Error {
  constructor(message = 'Project has changed; reload it before saving') {
    super(message);
    this.name = 'ProjectConflictError';
    this.statusCode = 409;
  }
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().filter((key) => value[key] !== undefined)
      .map((key) => [key, stableValue(value[key])]));
  }
  return value;
}

function revisionForWriter(project) {
  return crypto.createHash('sha256').update(JSON.stringify(stableValue({
    ...manifestFromProject(project), chapters: project.chapters, scenes: project.scenes
  }))).digest('hex');
}

async function pathExists(target) {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

async function readJson(filePath) {
  return JSON.parse(await fs.readFile(filePath, 'utf8'));
}

async function readOptionalJson(filePath, fallback) {
  try { return await readJson(filePath); } catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

async function assertProjectPath(projectPath, target) {
  const relative = path.relative(projectPath, target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('作品文件路径无效');
  let cursor = projectPath;
  for (const part of ['', ...relative.split(path.sep).filter(Boolean)]) {
    if (part) cursor = path.join(cursor, part);
    try { if ((await fs.lstat(cursor)).isSymbolicLink()) throw new Error('作品文件及目录不能使用链接'); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
  }
}

async function assertProjectionPaths(projectPath, project) {
  const targets = [paths.manifestPath(projectPath), paths.chaptersDir(projectPath), paths.scenesDir(projectPath), ...['compendium/entries.json', 'prompts/prompts.json', 'workshop/sessions.json', 'workflows/runs.json'].map(relative => path.join(projectPath, relative))];
  for (const chapter of project?.chapters || []) targets.push(paths.chapterPath(projectPath, chapter.id));
  for (const scene of project?.scenes || []) targets.push(paths.sceneMetaPath(projectPath, scene.id), paths.sceneMarkdownPath(projectPath, scene.id));
  for (const target of targets) await assertProjectPath(projectPath, target);
}

function manifestFromProject(project) {
  const manifest = { ...project };
  delete manifest.chapters;
  delete manifest.scenes;
  delete manifest.compendium;
  delete manifest.prompts;
  delete manifest.workshopSessions;
  delete manifest.workflowRuns;
  delete manifest.writerRevision;
  return {
    ...manifest,
    chapterOrder: project.chapterOrder || (project.chapters || []).map((chapter) => chapter.id),
    sceneOrder: project.sceneOrder || (project.scenes || []).map((scene) => scene.id)
  };
}

async function ensureProjectDirs(projectPath) {
  await fs.mkdir(paths.chaptersDir(projectPath), { recursive: true });
  await fs.mkdir(paths.scenesDir(projectPath), { recursive: true });
  await fs.mkdir(path.join(projectPath, 'compendium'), { recursive: true });
  await fs.mkdir(path.join(projectPath, 'prompts'), { recursive: true });
  await fs.mkdir(path.join(projectPath, 'workshop'), { recursive: true });
  await fs.mkdir(path.join(projectPath, 'workflows', 'runs'), { recursive: true });
  await fs.mkdir(path.join(projectPath, 'backups'), { recursive: true });
}

async function pruneOwnedProjectFiles(directory, allowedNames) {
  let entries = [];
  try { entries = await fs.readdir(directory, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (entry.isFile() && !allowedNames.has(entry.name)) await fs.rm(path.join(directory, entry.name), { force: true });
  }
}

async function writeProjectionUnlocked(projectPath, projectInput, options) {
  const project = normalizeProject(projectInput);
  await assertProjectionPaths(projectPath, project);
  if (options.expectedWriterRevision !== undefined) {
    let current;
    try { current = await readProjectUnlocked(projectPath); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (options.expectedWriterRevision !== (current ? current.writerRevision : '')) throw new ProjectConflictError();
  }
  const dedicated = [
    ['compendium', path.join(projectPath, 'compendium', 'entries.json')],
    ['prompts', path.join(projectPath, 'prompts', 'prompts.json')],
    ['workshopSessions', path.join(projectPath, 'workshop', 'sessions.json')]
  ];
  const dedicatedWrites = [];
  for (const [field, target] of dedicated) {
    if (options.replaceDedicatedStores === true) dedicatedWrites.push([target, project[field] || []]);
    else {
      try { project[field] = await readJson(target); } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        dedicatedWrites.push([target, project[field] || []]);
      }
    }
  }
  await ensureProjectDirs(projectPath);
  await writeJsonAtomic(paths.manifestPath(projectPath), manifestFromProject(project));

  for (const chapter of project.chapters) {
    await writeJsonAtomic(paths.chapterPath(projectPath, chapter.id), chapter);
  }

  for (const scene of project.scenes) {
    const { content, ...meta } = scene;
    await writeJsonAtomic(paths.sceneMetaPath(projectPath, scene.id), meta);
    await writeFileAtomic(paths.sceneMarkdownPath(projectPath, scene.id), content || '', 'utf8');
  }

  await pruneOwnedProjectFiles(paths.chaptersDir(projectPath), new Set(project.chapters.map((chapter) => path.basename(paths.chapterPath(projectPath, chapter.id)))));
  await pruneOwnedProjectFiles(paths.scenesDir(projectPath), new Set(project.scenes.flatMap((scene) => [
    path.basename(paths.sceneMetaPath(projectPath, scene.id)),
    path.basename(paths.sceneMarkdownPath(projectPath, scene.id))
  ])));

  for (const [target, value] of dedicatedWrites) await writeJsonAtomic(target, value);
  // Workflow files are owned by their dedicated Store. A project-wide save may
  // carry an old in-memory workflowRuns snapshot, but must never overwrite it.

  project.writerRevision = revisionForWriter(project);
  return {
    project,
    writerRevision: project.writerRevision,
    projectPath
  };
}

async function removeProjection(projectPath) {
  // Failed creation may leave owned projection files; history is separate and
  // remains intact until its durable pending transaction has been resolved.
  await fs.rm(paths.manifestPath(projectPath), { force: true });
  for (const dir of [paths.chaptersDir(projectPath), paths.scenesDir(projectPath)]) await pruneOwnedProjectFiles(dir, new Set());
}

async function assertRecoverableProjection(projectPath, mutation) {
  const before = mutation.before, after = mutation.after;
  const changedExternally = () => Object.assign(new Error('中断保存后作品又发生变化，已保留现有文件与待恢复版本；请核对后重试。'), { code: 'history_recovery_required', statusCode: 409 });
  const optionalText = async target => {
    await assertProjectPath(projectPath, target);
    try { return await fs.readFile(target, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  };
  const rawManifest = await optionalText(paths.manifestPath(projectPath));
  if (rawManifest !== null) {
    const manifest = JSON.parse(rawManifest);
    if (![before?.title, after?.title].includes(manifest.title)) throw changedExternally();
    for (const key of ['chapterOrder', 'sceneOrder']) if (![before?.[key], after?.[key]].some(value => JSON.stringify(value) === JSON.stringify(manifest[key]))) throw changedExternally();
  } else if (before) throw changedExternally();
  const sceneIds = new Set([...(before?.scenes || []).map(s => s.id), ...(after?.scenes || []).map(s => s.id)]);
  const chapterIds = new Set([...(before?.chapters || []).map(c => c.id), ...(after?.chapters || []).map(c => c.id)]);
  for (const id of sceneIds) {
    const prior = before?.scenes.find(s => s.id === id), next = after?.scenes.find(s => s.id === id);
    const content = await optionalText(paths.sceneMarkdownPath(projectPath, id));
    if (![prior?.content ?? null, next?.content ?? null].includes(content)) throw changedExternally();
    const raw = await optionalText(paths.sceneMetaPath(projectPath, id));
    if (raw !== null) {
      const meta = JSON.parse(raw);
      if (meta.id !== id || ![prior?.title, next?.title].includes(meta.title) || ![prior?.chapterId, next?.chapterId].includes(meta.chapterId)) throw changedExternally();
    } else if (prior && next) throw changedExternally();
  }
  for (const id of chapterIds) {
    const raw = await optionalText(paths.chapterPath(projectPath, id));
    const prior = before?.chapters.find(c => c.id === id), next = after?.chapters.find(c => c.id === id);
    if (raw !== null) {
      const meta = JSON.parse(raw);
      if (meta.id !== id || ![prior?.title, next?.title].includes(meta.title)) throw changedExternally();
    } else if (prior && next) throw changedExternally();
  }
  for (const [dir, expected] of [
    [paths.chaptersDir(projectPath), new Set([...chapterIds].map(id => path.basename(paths.chapterPath(projectPath, id))))],
    [paths.scenesDir(projectPath), new Set([...sceneIds].flatMap(id => [path.basename(paths.sceneMetaPath(projectPath, id)), path.basename(paths.sceneMarkdownPath(projectPath, id))]))]
  ]) {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (entries.some(entry => entry.isFile() && !expected.has(entry.name))) throw changedExternally();
  }
}

async function recoverProjectHistory(projectPath) {
  const recoveredByParticipant = new Set();
  return manuscriptHistory.recoverPendingMutations(projectPath, {
    async applySnapshot(snapshot, mutation) {
      await assertProjectionPaths(projectPath);
      if (['workshop-agent-apply', 'workshop-agent-undo'].includes(mutation.source)) {
        const participant = require('../services/workshop-edit-service');
        if (typeof participant.recoverHistoryMutation === 'function' && await participant.recoverHistoryMutation(projectPath, mutation)) {
          recoveredByParticipant.add(mutation.transactionId);
          return;
        }
      }
      await assertRecoverableProjection(projectPath, mutation);
      if (!snapshot) { await removeProjection(projectPath); return; }
      // Atomic projection writes leave valid individual JSON files. Recover the
      // manuscript from immutable blocks while retaining unrelated live stores.
      const manifest = await readJson(paths.manifestPath(projectPath));
      const optionalMeta = async target => {
        await assertProjectPath(projectPath, target);
        try { return await readJson(target); } catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
      };
      const chapters = [];
      const refreshedAt = previous => new Date(Math.max(Date.now(), (Date.parse(previous) || 0) + 1)).toISOString();
      for (const item of snapshot.chapters) {
        const meta = await optionalMeta(paths.chapterPath(projectPath, item.id));
        chapters.push({ ...meta, ...item, summaryStale: true, updatedAt: refreshedAt(meta.updatedAt) });
      }
      const scenes = [];
      for (const item of snapshot.scenes) {
        const meta = await optionalMeta(paths.sceneMetaPath(projectPath, item.id));
        scenes.push({ ...meta, ...item, summaryStale: true, updatedAt: refreshedAt(meta.updatedAt), sourceRunId: '', sourceArtifactId: '', sourceRevisionId: '', sourceReferences: [] });
      }
      await writeProjectionUnlocked(projectPath, { ...manifest, ...snapshot, chapters, scenes, updatedAt: refreshedAt(manifest.updatedAt) }, {});
    },
    async verifySnapshot(snapshot, mutation) {
      if (recoveredByParticipant.has(mutation.transactionId)) return true;
      if (!snapshot) return !await pathExists(paths.manifestPath(projectPath));
      return JSON.stringify(manuscriptHistory.snapshot(await readProjectUnlocked(projectPath))) === JSON.stringify(snapshot);
    }
  });
}

async function writeProjectUnlocked(projectPath, projectInput, options) {
  await recoverProjectHistory(projectPath);
  const project = normalizeProject(projectInput);
  const before = await pathExists(paths.manifestPath(projectPath)) ? await readProjectUnlocked(projectPath) : null;
  if (options.expectedWriterRevision !== undefined && options.expectedWriterRevision !== (before?.writerRevision || '')) throw new ProjectConflictError();
  const mutation = await manuscriptHistory.prepareMutation(projectPath, { before, after: project, ...options.history });
  try {
    const result = await writeProjectionUnlocked(projectPath, project, { ...options, expectedWriterRevision: undefined });
    const verified = await readProjectUnlocked(projectPath);
    if (JSON.stringify(manuscriptHistory.snapshot(verified)) !== JSON.stringify(manuscriptHistory.snapshot(project))) {
      throw Object.assign(new Error('保存后的正文校验失败，已停止提交版本。'), { code: 'history_corrupt' });
    }
    await manuscriptHistory.commitMutation(projectPath, mutation.transactionId);
    return result;
  } catch (error) {
    // Once the version commit is durable, a later reporting error must never
    // undo the manuscript behind that immutable successful record.
    const status = mutation.transactionId && await manuscriptHistory.readMutation(projectPath, mutation.transactionId);
    if (status?.status === 'committed') throw error;
    try {
      if (before) await writeProjectionUnlocked(projectPath, before, { replaceDedicatedStores: true });
      else await removeProjection(projectPath);
      const restored = before ? await readProjectUnlocked(projectPath) : null;
      if (JSON.stringify(manuscriptHistory.snapshot(restored)) !== JSON.stringify(manuscriptHistory.snapshot(before))) throw new Error('原稿恢复校验失败');
      await manuscriptHistory.rollbackMutation(projectPath, mutation.transactionId);
    } catch (recoveryError) {
      throw Object.assign(new Error('保存失败，恢复操作尚未完成；请保留作品和历史文件并重启后重试。'), { code: 'history_recovery_required', statusCode: 500, cause: recoveryError });
    }
    throw error;
  }
}

async function writeProject(projectPath, projectInput, options = {}) {
  const effectiveOptions = { ...options };
  if (effectiveOptions.expectedWriterRevision === undefined && options.replaceDedicatedStores !== true && projectInput.writerRevision !== undefined) {
    effectiveOptions.expectedWriterRevision = projectInput.writerRevision;
  }
  return withProjectWriteLock(projectPath, () => manuscriptHistory.withWriterGate(projectPath, () => writeProjectUnlocked(projectPath, projectInput, effectiveOptions)));
}

async function readDirJsonFiles(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const files = entries.filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.json'));
    const result = [];
    for (const file of files) {
      await assertProjectPath(path.dirname(dir), path.join(dir, file.name));
      const chapter = await readJson(path.join(dir, file.name));
      if (path.basename(paths.chapterPath(path.dirname(dir), chapter.id)) !== file.name) throw new Error('章节文件与标识不一致');
      result.push(chapter);
    }
    return result;
}

async function readScenes(projectPath) {
  let metas = [];
    const entries = await fs.readdir(paths.scenesDir(projectPath), { withFileTypes: true });
    const metaFiles = entries.filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.meta.json'));
    for (const file of metaFiles) {
      const target = path.join(paths.scenesDir(projectPath), file.name);
      await assertProjectPath(projectPath, target);
      const meta = await readJson(target);
      if (path.basename(paths.sceneMetaPath(projectPath, meta.id)) !== file.name) throw new Error('场景文件与标识不一致');
      metas.push(meta);
    }

  const scenes = [];
  for (const meta of metas) {
    const target = paths.sceneMarkdownPath(projectPath, meta.id);
    const stat = await fs.lstat(target);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('场景正文必须为普通文件');
    const content = await fs.readFile(target, 'utf8');
    scenes.push({ ...meta, content });
  }
  return scenes;
}

async function readProjectUnlocked(projectPath) {
  await assertProjectionPaths(projectPath);
  const manifest = await readJson(paths.manifestPath(projectPath));
  const chapters = await readDirJsonFiles(paths.chaptersDir(projectPath));
  const scenes = await readScenes(projectPath);
  for (const [order, items] of [[manifest.chapterOrder, chapters], [manifest.sceneOrder, scenes]]) {
    if (Array.isArray(order) && (order.length !== items.length || order.some(id => !items.some(item => item.id === id)))) throw new Error('作品章节或场景文件缺失，已停止读取');
  }
  manuscriptHistory.snapshot({ ...manifest, chapters, scenes });
  let compendium = [];
  let prompts = [];
  let workshopSessions = [];
  let workflowRuns = [];

  compendium = await readOptionalJson(path.join(projectPath, 'compendium', 'entries.json'), []);
  prompts = await readOptionalJson(path.join(projectPath, 'prompts', 'prompts.json'), []);
  workshopSessions = await readOptionalJson(path.join(projectPath, 'workshop', 'sessions.json'), []);
  workflowRuns = await readOptionalJson(path.join(projectPath, 'workflows', 'runs.json'), []);

  const project = normalizeProject({
    ...manifest,
    chapters,
    scenes,
    compendium,
    prompts,
    workshopSessions,
    workflowRuns
  });
  project.writerRevision = revisionForWriter(project);
  return project;
}

async function readProject(projectPath) {
  return withProjectWriteLock(projectPath, async () => {
    if (!await pathExists(projectPath)) return readProjectUnlocked(projectPath);
    return manuscriptHistory.withWriterGate(projectPath, async () => { await recoverProjectHistory(projectPath); return readProjectUnlocked(projectPath); });
  });
}

async function createProject(dataRoot, projectInput) {
  const project = normalizeProject(projectInput);
  const projectPath = paths.projectDir(dataRoot, project.id);
  return withProjectWriteLock(projectPath, async () => {
    if (await pathExists(projectPath)) throw new Error(`Project already exists: ${project.id}`);
    return manuscriptHistory.withWriterGate(projectPath, async () => {
      if (await pathExists(paths.manifestPath(projectPath))) throw new Error(`Project already exists: ${project.id}`);
      return writeProjectUnlocked(projectPath, project, {});
    });
  });
}

async function saveProject(dataRoot, projectInput, options = {}) {
  const project = normalizeProject(projectInput);
  return writeProject(paths.projectDir(dataRoot, project.id), { ...project, writerRevision: projectInput.writerRevision }, options);
}

async function openProject(dataRoot, projectId) {
  return readProject(paths.projectDir(dataRoot, projectId));
}

function isReservedProjectDirectory(name) {
  return name === 'backups' || name === '.removed-projects' || name.startsWith('.');
}

async function listProjects(dataRoot) {
  const root = paths.projectsRoot(dataRoot);
  try {
    const entries = await fs.readdir(root, { withFileTypes: true });
    const summaries = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || isReservedProjectDirectory(entry.name)) continue;
      const projectPath = path.join(root, entry.name);
      const manifestFile = paths.manifestPath(projectPath);
      const stats = await fs.stat(projectPath);
      try {
        const project = await readProject(projectPath);
        summaries.push({
          id: project.id,
          title: project.title,
          description: project.description,
          status: project.status,
          tags: project.tags,
          updatedAt: project.updatedAt,
          projectPath,
          health: 'ok',
          ...projectStats(project)
        });
      } catch (error) {
        summaries.push({
          id: entry.name,
          title: entry.name,
          description: '',
          status: '',
          tags: [],
          updatedAt: stats.mtime.toISOString(),
          projectPath,
          health: await pathExists(manifestFile) ? 'invalid' : 'missing-manifest',
          healthMessage: error.message || String(error),
          chapterCount: 0,
          sceneCount: 0,
          wordCount: 0
        });
      }
    }
    return summaries.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  } catch {
    return [];
  }
}

module.exports = {
  ProjectConflictError,
  revisionForWriter,
  createProject,
  saveProject,
  openProject,
  listProjects,
  readProject,
  writeProject,
  recoverProjectHistory
};
