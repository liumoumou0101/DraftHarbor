(function () {
    let refreshSequence = 0;
    let lastSnapshot = null;
    let lastSceneId = '';
    let applyingProject = false;
    let contextSequence = 0;
    let pendingContext = null;
    // A failed flush leaves the previous story session in place; retry must still force the writer selection.
    let forcedSwitchProjectId = null;

    function syncContext() {
        if (!window.StoryWorkspace || applyingProject) return;
        const snapshot = nativeEditorState.snapshot;
        const sceneId = nativeEditorState.activeSceneId || '';
        if (pendingContext?.snapshot === snapshot && pendingContext.sceneId === sceneId) return pendingContext.promise;
        if (!pendingContext && snapshot === lastSnapshot && sceneId === lastSceneId) return Promise.resolve(true);
        const previousSnapshot = pendingContext?.snapshot || lastSnapshot;
        const previousSceneId = pendingContext?.sceneId ?? lastSceneId;
        const forceScene = (!!previousSnapshot && previousSnapshot.project?.id === snapshot?.project?.id && sceneId !== previousSceneId)
            || (!!sceneId && forcedSwitchProjectId === snapshot?.project?.id);
        if (forceScene) forcedSwitchProjectId = snapshot.project.id;
        const sequence = ++contextSequence;
        const project = snapshot && snapshot.project;
        const model = project ? {
            ...project,
            title: project.name || project.title || '',
            chapters: snapshot.chapters || [],
            scenes: (snapshot.scenes || []).map((scene) => ({
                ...scene,
                content: snapshot.sceneContents && snapshot.sceneContents[scene.id] !== undefined
                    ? snapshot.sceneContents[scene.id] : scene.content || ''
            }))
        } : null;
        let loading;
        try { loading = window.StoryWorkspace.setContext({ project: model, sceneId, forceScene }); }
        catch { loading = false; }
        const promise = Promise.resolve(loading).then(success => {
            if (sequence !== contextSequence) return false;
            if (success !== true || snapshot !== nativeEditorState.snapshot || sceneId !== (nativeEditorState.activeSceneId || '')) {
                lastSnapshot = null;
                lastSceneId = '';
                return false;
            }
            forcedSwitchProjectId = null;
            lastSnapshot = snapshot;
            lastSceneId = sceneId;
            return true;
        }, () => {
            if (sequence === contextSequence) {
                lastSnapshot = null;
                lastSceneId = '';
            }
            return false;
        }).finally(() => {
            if (pendingContext?.promise === promise) pendingContext = null;
        });
        pendingContext = { snapshot, sceneId, promise };
        return promise;
    }

    async function prepareMutation(options = {}) {
        const projectId = String(options.projectId || '');
        if (!projectId || projectId !== currentProjectId()) throw new Error('当前项目已切换，请重新打开要处理的场景。');
        const snapshot = nativeEditorState.snapshot;
        if (!await ensureNativeProjectSaved({ reason: 'story-workspace' })) {
            throw new Error('请先完成写作页的保存或停止生成，再继续创作。');
        }
        if (snapshot !== nativeEditorState.snapshot || projectId !== currentProjectId()) {
            throw new Error('当前项目已切换，请重试。');
        }
        const generation = nativeEditorState.generation || {};
        if (options.write && generation.pendingSceneId && generation.text) {
            throw new Error('写作页还有待处理的候选，请先采用或舍弃，再更新正式正文。');
        }
        return true;
    }

    async function applyProject(project, sceneId) {
        if (!project || project.id !== currentProjectId()) return false;
        const snapshotBefore = nativeEditorState.snapshot;
        const sequence = ++refreshSequence;
        const snapshot = await fetchProjectSnapshot({ id: project.id });
        if (sequence !== refreshSequence || snapshotBefore !== nativeEditorState.snapshot || project.id !== currentProjectId()) return false;
        const generation = nativeEditorState.generation || {};
        if (nativeEditorState.dirty || nativeEditorState.isSaving || generation.inProgress || (generation.pendingSceneId && generation.text)) {
            throw new Error('正文已更新，但写作页出现了新修改。请保留当前编辑，重新打开项目后查看最新正文。');
        }
        const scene = (snapshot.scenes || []).find((item) => item.id === sceneId);
        if (scene) {
            snapshot.currentSceneId = scene.id;
            snapshot.currentChapterId = scene.chapterId;
        }
        applyingProject = true;
        try { loadNativeProjectEditor(snapshot, { source: 'directory', id: project.id }); }
        finally { applyingProject = false; }
        renderContextStrip();
        await loadReaderFromProjectSnapshot(snapshot);
        return true;
    }

    window.syncStoryWorkspaceContext = syncContext;
    window.prepareStoryWorkspaceMutation = prepareMutation;
    window.applyStoryWorkspaceProject = applyProject;
})();
