const crypto = require('node:crypto');

function problem(code, message, status = 400) {
    return Object.assign(new Error(message), { code, status, statusCode: status });
}
function identifier(value, label) {
    const id = String(value || '');
    if (!/^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,159}$/u.test(id) || id === '.' || id === '..') throw problem('history_invalid_id', `${label}无效。`);
    return id;
}
const digest = text => crypto.createHash('sha256').update(String(text || '')).digest('hex');
const clone = value => JSON.parse(JSON.stringify(value));

function createManuscriptVersionService(dependencies = {}) {
    const projects = dependencies.projectService || require('./project-service');
    const history = dependencies.historyStore || require('../storage/manuscript-history-store');
    const withLock = dependencies.withProjectWriteLock || require('../storage/project-write-lock').withProjectWriteLock;
    const projectDir = dependencies.projectDir || require('../storage/library-paths').projectDir;

    async function context(options, run) {
        const projectId = identifier(options.projectId, '作品标识');
        const projectPath = projectDir(options.dataRoot, projectId);
        return withLock(projectPath, () => history.withWriterGate(projectPath, async () => {
            const { project } = await projects.openProject(options.dataRoot, projectId);
            await history.prepareMutation(projectPath, { before: project, after: project, source: 'baseline' });
            return run({ project, projectPath, projectId });
        }, { existingOnly: true }));
    }
    function scopeOf(options) {
        const scope = options.scope || 'scene';
        if (!['scene', 'project'].includes(scope)) throw problem('history_invalid_scope', '请选择当前场景或整部小说。');
        if (scope === 'scene') identifier(options.sceneId, '场景标识');
        return scope;
    }
    const publicVersion = version => ({ ...version, reason: version.source || version.reason || 'edit' });
    function publicStorage(listing) {
        const stats = listing.stats || listing;
        return {
            ...stats,
            earliestRetainedAt: stats.earliestRetainedAt || stats.earliestAt || '',
            protectedVersionId: listing.protectedRestoreVersionId || stats.protectedVersionId || stats.protectedRestoreVersionId || '',
            currentVersionId: listing.headVersionId || stats.currentVersionId || stats.headVersionId || ''
        };
    }
    async function listing(projectPath, options = {}) {
        const limit = options.limit === undefined || options.limit === '' ? 40 : Number(options.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw problem('history_invalid_limit', '每页版本数量必须为 1 到 100 的整数。');
        let at;
        if (options.at) {
            if (typeof options.at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(options.at) || !Number.isFinite(Date.parse(options.at))) throw problem('history_invalid_time', '定位时间无效，请重新选择。');
            at = new Date(options.at).toISOString();
        }
        return history.listVersions(projectPath, {
            ...(options.sceneId ? { sceneId: identifier(options.sceneId, '场景标识') } : {}),
            ...(options.cursor ? { cursor: String(options.cursor) } : {}),
            ...(at ? { at } : {}),
            limit
        });
    }
    async function list(options) {
        return context(options, async ({ project, projectPath }) => {
            const result = await listing(projectPath, options);
            return { ok: true, versions: result.versions.map(publicVersion), nextCursor: result.nextCursor, currentRevision: project.writerRevision, storage: publicStorage(result) };
        });
    }
    async function preview(options) {
        const scope = scopeOf(options);
        const versionId = identifier(options.versionId, '版本标识');
        return context(options, async ({ project, projectPath }) => {
            const { version, snapshot } = await history.readVersion(projectPath, versionId);
            const previous = new Map(snapshot.scenes.map(scene => [scene.id, scene]));
            const current = new Map(project.scenes.map(scene => [scene.id, scene]));
            const ids = Array.from(new Set([...snapshot.scenes.map(s => s.id), ...project.scenes.map(s => s.id)]));
            const scenes = ids.map(id => {
                const old = previous.get(id), now = current.get(id);
                const modified = old && now && (old.title !== now.title || old.chapterId !== now.chapterId || old.order !== now.order || digest(old.content) !== digest(now.content));
                return { id, title: now?.title || old?.title || id, previousTitle: old?.title || '', oldChars: old?.content?.length || 0, currentChars: now?.content?.length || 0, change: !old ? 'added' : !now ? 'deleted' : modified ? 'modified' : 'unchanged' };
            });
            const selectedId = options.sceneId ? identifier(options.sceneId, '场景标识') : scenes[0]?.id || '';
            if (scope === 'scene' && !previous.has(selectedId) && !current.has(selectedId)) throw problem('history_scene_missing', '该版本与当前作品中都没有这个场景。');
            const old = previous.get(selectedId), now = current.get(selectedId);
            const summary = await listing(projectPath, { limit: 1 });
            return {
                ok: true, version: publicVersion(version), currentRevision: project.writerRevision, scenes,
                selected: { sceneId: selectedId, oldTitle: old?.title || '', currentTitle: now?.title || '', oldText: old?.content || '', currentText: now?.content || '', oldExists: !!old, currentExists: !!now },
                structuralChanges: { titleChanged: snapshot.title !== project.title, oldTitle: snapshot.title, currentTitle: project.title, oldChapters: snapshot.chapters, currentChapters: project.chapters.map(c => ({ id: c.id, title: c.title, order: c.order })) },
                storage: publicStorage(summary)
            };
        });
    }
    function restoredScene(old, current, timestamp, preservePosition) {
        const scene = {
            ...(current || {}), ...old,
            ...(preservePosition && current ? { chapterId: current.chapterId, order: current.order } : {}),
            content: old.content, createdAt: current?.createdAt || timestamp, updatedAt: timestamp,
            sourceRunId: '', sourceArtifactId: '', sourceRevisionId: '', sourceReferences: []
        };
        if (!current || current.content !== old.content) scene.summaryStale = true;
        return scene;
    }
    async function restore(options) {
        const scope = scopeOf(options), versionId = identifier(options.versionId, '版本标识');
        if (!options.expectedWriterRevision || typeof options.expectedWriterRevision !== 'string') throw problem('history_revision_required', '缺少当前稿件版本，请重新预览后恢复。');
        return context(options, async ({ project, projectPath, projectId }) => {
            if (project.writerRevision !== options.expectedWriterRevision) throw problem('history_revision_conflict', '稿件已有新的修改，请重新预览后恢复。', 409);
            const { snapshot } = await history.readVersion(projectPath, versionId);
            const timestamp = new Date().toISOString();
            const next = clone(project), currentScenes = new Map(project.scenes.map(scene => [scene.id, scene]));
            if (scope === 'scene') {
                const old = snapshot.scenes.find(scene => scene.id === options.sceneId);
                const current = currentScenes.get(options.sceneId);
                if (!old || !current) throw problem('history_scene_missing', '当前场景在所选版本或当前作品中不存在；请使用整部小说范围预览结构。');
                next.scenes = next.scenes.map(scene => scene.id === old.id ? restoredScene(old, scene, timestamp, true) : scene);
                next.chapters = next.chapters.map(chapter => chapter.id === current.chapterId ? { ...chapter, summaryStale: true, updatedAt: timestamp } : chapter);
            } else {
                next.title = snapshot.title;
                const currentChapters = new Map(project.chapters.map(chapter => [chapter.id, chapter]));
                next.chapters = snapshot.chapters.map(chapter => ({ ...(currentChapters.get(chapter.id) || {}), ...chapter, createdAt: currentChapters.get(chapter.id)?.createdAt || timestamp, updatedAt: timestamp, summaryStale: true }));
                next.scenes = snapshot.scenes.map(scene => restoredScene(scene, currentScenes.get(scene.id), timestamp, false));
                next.chapterOrder = snapshot.chapterOrder || next.chapters.map(c => c.id);
                next.sceneOrder = snapshot.sceneOrder || next.scenes.map(s => s.id);
                if (!next.scenes.some(scene => scene.id === next.currentSceneId)) next.currentSceneId = next.scenes[0]?.id || '';
            }
            next.id = projectId;
            next.updatedAt = timestamp;
            const saved = await projects.saveProject(options.dataRoot, next, { expectedWriterRevision: options.expectedWriterRevision, history: { source: scope === 'scene' ? 'restore-scene' : 'restore-project', restoreFrom: versionId } });
            const current = await listing(projectPath, { limit: 1 });
            return { ok: true, project: saved.project, writerRevision: saved.writerRevision || saved.project.writerRevision, version: current.versions[0] && publicVersion(current.versions[0]), protectedVersionId: current.protectedRestoreVersionId || '', storage: publicStorage(current) };
        });
    }
    async function metadata(options) {
        const versionId = identifier(options.versionId, '版本标识');
        const patch = {};
        if (options.name !== undefined) {
            if (typeof options.name !== 'string' || options.name.length > 200) throw problem('history_invalid_name', '版本名称最多 200 个字符。');
            patch.name = options.name.trim();
        }
        if (options.pinned !== undefined) {
            if (typeof options.pinned !== 'boolean') throw problem('history_invalid_pin', '固定状态无效。');
            patch.pinned = options.pinned;
        }
        return context(options, async ({ projectPath }) => ({ ok: true, version: publicVersion(await history.setVersionMetadata(projectPath, versionId, patch)), storage: publicStorage(await listing(projectPath, { limit: 1 })) }));
    }
    async function settings(options) {
        const patch = {};
        if (options.quotaBytes !== undefined) {
            if (!Number.isSafeInteger(options.quotaBytes) || options.quotaBytes < 1024 * 1024 || options.quotaBytes > 4 * 1024 ** 3) throw problem('history_invalid_limit', '历史容量请选择 1 MB 到 4096 MB。');
            patch.quotaBytes = options.quotaBytes;
        }
        if (options.maxVersions !== undefined) {
            if (!Number.isInteger(options.maxVersions) || options.maxVersions < 10 || options.maxVersions > 10000) throw problem('history_invalid_limit', '保留数量请选择 10 到 10000 个版本。');
            patch.maxVersions = options.maxVersions;
        }
        return context(options, async ({ projectPath }) => { await history.configureStorage(projectPath, patch); return { ok: true, storage: publicStorage(await listing(projectPath, { limit: 1 })) }; });
    }
    return { list, preview, restore, metadata, settings };
}

module.exports = { createManuscriptVersionService };
