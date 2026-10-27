    function init() {
        applyDesktopThemeFromStorage();
        nativeEditorState.assistantPlacement = 'right';
        loadWriterModelOverride();
        loadNativeEditorPrefs();
        loadExportOptions();
        bindNavigation();
        bindWindowControls();
        bindProjectLibrary();
        bindProjectCreator();
        bindProjectEditor();
        bindContextStrip();
        bindNativeEditor();
        if (typeof window.bindNativeWriterDesk === 'function') window.bindNativeWriterDesk();
        if (typeof window.bindNativeWriterRevisionRange === 'function') window.bindNativeWriterRevisionRange();
        bindNativeCompendiumExtraction();
        bindRecovery();
        bindReader();
        if (window.initializeReaderIllustrations) window.initializeReaderIllustrations();
        bindSettings();
         bindCompendium();
         if (typeof bindCompendiumAgent === 'function') bindCompendiumAgent();
         if (typeof bindCompendiumAgentQa === 'function') bindCompendiumAgentQa();
        bindCompendiumRewrite();
        bindCompendiumDraw();
        bindStyleGuard();
        if (window.CompanionShell) window.CompanionShell.bind();
        if (window.Companion) window.Companion.bind();
        bindWorkshop();
        if (typeof window.bindStoryWorkspace === 'function') window.bindStoryWorkspace();
        if (typeof window.bindStoryModelPicker === 'function') window.bindStoryModelPicker();
        if (typeof bindReaderTransferConsumers === 'function') bindReaderTransferConsumers();
        if (typeof bindReaderWriterTransfer === 'function') bindReaderWriterTransfer();
        if (typeof bindReaderCompendiumTransfer === 'function') bindReaderCompendiumTransfer();
    }

    async function restoreDesktopSession() {
        const state = getState();
        const savedView = state ? state.loadInitialView() : 'bookshelf';
        const lastView = savedView === 'workshop' ? 'writer' : savedView;
        const needsProject = state && typeof state.viewNeedsProject === 'function'
            ? state.viewNeedsProject(lastView)
            : (lastView === 'writer' || lastView === 'compendium' || lastView === 'workshop' || lastView === 'workflow');
        await loadProjectLibrary();
        loadRecoveryList();
        loadSettings();
        if (needsProject) {
            const lastId = typeof loadLastOpenedProjectId === 'function' ? loadLastOpenedProjectId() : '';
            const project = (projectLibraryState.projects || []).find((item) => item && item.id === lastId);
            if (project && project.health !== 'invalid' && typeof openDesktopProject === 'function') {
                try {
                    await openDesktopProject(project, { view: lastView });
                    if (savedView === 'workshop') window.CompanionShell?.open();
                    renderContextStrip();
                    return;
                } catch (error) {
                    console.warn('Failed to restore last project:', error);
                }
            }
            setView('bookshelf');
        } else {
            setView(lastView);
        }
        renderCompendium();
        renderWorkshop();
        if (typeof window.renderStoryWorkspace === 'function') window.renderStoryWorkspace();
        renderContextStrip();
    }

    async function startDesktopShell() {
        if (window.DraftHarborFragmentsReady) await window.DraftHarborFragmentsReady;
        init();
        await restoreDesktopSession();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', startDesktopShell, { once: true });
    } else {
        startDesktopShell();
    }

    window.DraftHarborDesktopShell = {
        loadProjectLibrary,
        setView,
        toggleFullscreen,
        startNativeGeneration,
        loadSettings
    };
