/* global setSettingsCategory, beginSettingsMutation */
(function () {
    let refreshSequence = 0;
    let lastSnapshot = null;
    let lastSceneId = '';
    let lastSavedRevision = '';
    let applyingProject = false;
    let contextSequence = 0;
    let pendingContext = null;
    // A failed flush leaves the previous story session in place; retry must still force the writer selection.
    let forcedSwitchProjectId = null;
    const savedRevision = snapshot => JSON.stringify([snapshot?.writerRevision, snapshot?.filesystemSavedAt, snapshot?.project?.updatedAt]);

    function syncContext() {
        if (!window.StoryWorkspace || applyingProject) return;
        const snapshot = nativeEditorState.snapshot;
        const sceneId = nativeEditorState.activeSceneId || '';
        const revision = savedRevision(snapshot);
        if (pendingContext?.snapshot === snapshot && pendingContext.sceneId === sceneId && pendingContext.revision === revision) return pendingContext.promise;
        if (!pendingContext && snapshot === lastSnapshot && sceneId === lastSceneId && revision === lastSavedRevision) return Promise.resolve(true);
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
            if (success !== true || snapshot !== nativeEditorState.snapshot || sceneId !== (nativeEditorState.activeSceneId || '') || revision !== savedRevision(nativeEditorState.snapshot)) {
                lastSnapshot = null;
                lastSceneId = '';
                return false;
            }
            forcedSwitchProjectId = null;
            lastSnapshot = snapshot;
            lastSceneId = sceneId;
            lastSavedRevision = revision;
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
        pendingContext = { snapshot, sceneId, revision, promise };
        return promise;
    }

    async function prepareMutation(options = {}) {
        const projectId = String(options.projectId || '');
        if (!projectId || projectId !== currentProjectId()) throw new Error('当前项目已切换，请重新打开要处理的场景。');
        if (window.NativeRevisionBatches?.busy()) throw new Error('请先停止本组修订，再更新正式正文。');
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
        if (nativeEditorState.dirty || nativeEditorState.isSaving || generation.inProgress || window.NativeRevisionBatches?.busy() || (generation.pendingSceneId && generation.text)) {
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

    function captureSceneSelection() { return { snapshot: nativeEditorState.snapshot, sceneId: nativeEditorState.activeSceneId || '' }; }
    function ownsSceneSelection(selection) { return selection.snapshot === nativeEditorState.snapshot && selection.sceneId === (nativeEditorState.activeSceneId || ''); }

    async function selectScene(projectId, sceneId, selection = captureSceneSelection()) {
        if (!ownsSceneSelection(selection)) return false;
        await prepareMutation({ projectId, write: false });
        if (!ownsSceneSelection(selection)) return false;
        const snapshot = nativeEditorState.snapshot;
        const scene = (snapshot?.scenes || []).find(item => item.id === sceneId);
        if (!scene || projectId !== currentProjectId()) return false;
        if (nativeEditorState.dirty || nativeEditorState.isSaving || nativeEditorState.generation?.inProgress) throw new Error('写作页有新修改，请先保存后再切换场景。');
        applyingProject = true;
        try {
            nativeEditorState.activeSceneId = scene.id;
            nativeEditorState.activeChapterId = scene.chapterId;
            nativeEditorState.expandedChapterIds?.add(scene.chapterId);
            snapshot.currentSceneId = scene.id;
            snapshot.currentChapterId = scene.chapterId;
            renderNativeEditor();
            renderContextStrip();
        } finally { applyingProject = false; }
        lastSnapshot = snapshot;
        lastSceneId = sceneId;
        lastSavedRevision = savedRevision(snapshot);
        forcedSwitchProjectId = null;
        return true;
    }

    function modelLabel() {
        if (typeof runtimeProviderConfig !== 'function' || typeof settingsState === 'undefined') return '';
        const settings = normalizeDesktopSettings(settingsState.settings || {});
        const profileId = settings.workflowGeneration?.providerProfileId || 'inherit';
        const config = runtimeProviderConfig({ ...(profileId === 'inherit' ? {} : { profileId }), ...(settings.workflowGeneration?.model ? { model: settings.workflowGeneration.model } : {}) });
        const profile = (settings.providerProfiles || []).find(item => item.id === profileId);
        return `${profile?.name || (profileId === 'inherit' ? '默认写作连接' : config.provider || '工作流连接')} · ${config.model || '尚未选择模型'}`;
    }

    window.syncStoryWorkspaceContext = syncContext;
    window.prepareStoryWorkspaceMutation = prepareMutation;
    window.applyStoryWorkspaceProject = applyProject;
    window.selectStoryWorkspaceScene = selectScene;
    window.captureStoryWorkspaceSceneSelection = captureSceneSelection;
    window.getStoryWorkspaceModelLabel = modelLabel;
    window.applyStoryWorkspaceModelSettings = selection => {
        // Keep unrelated settings form drafts (including unsaved credentials) untouched.
        settingsState.settings = { ...settingsState.settings, workflowGeneration: { ...selection } };
        const profile = document.querySelector('[data-settings-workflow-profile]');
        if (profile) profile.value = selection.providerProfileId || 'inherit';
        window.renderStoryWorkspace?.();
    };
    window.saveStoryWorkspaceModelSettings = async selection => {
        const release = beginSettingsMutation();
        try {
            const workflowGeneration = {
                providerProfileId: selection.providerProfileId || 'inherit',
                model: String(selection.model || '').trim()
            };
            const response = await fetch('/api/settings', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ settings: { workflowGeneration } })
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok || !result.ok) throw new Error(result.error || `HTTP ${response.status}`);
            if (!result.settings?.workflowGeneration) throw new Error('未收到保存结果，请重新打开模型选择确认。');
            const confirmed = normalizeDesktopSettings(result.settings || {}).workflowGeneration;
            window.applyStoryWorkspaceModelSettings(confirmed);
            return confirmed;
        } finally { release(); }
    };
    window.openStoryWorkspaceSettings = () => { setView('settings'); setSettingsCategory('workflow'); };
    window.openStoryWorkspaceLibrary = () => setView('bookshelf');
    window.openStoryWorkspaceWriter = () => setView('writer');
})();
