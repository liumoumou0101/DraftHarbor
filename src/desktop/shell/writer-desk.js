(function () {
    'use strict';

    const STORAGE_KEY = 'draftharbor:writerDesk:v1';
    const TOOL_PANELS = ['characters', 'context', 'metadata', 'structure', 'search', 'history'];
    const state = { theme: 'day', reduceMotion: false, mode: 'write', tool: 'overview', lastPanel: null, candidateSelected: true, hadResult: false, wasGenerating: false };
    let root = null;
    let bound = false;
    let referenceSignature = '';

    function find(selector) { return root && root.querySelector(selector); }
    function all(selector) { return root ? Array.from(root.querySelectorAll(selector)) : []; }
    function setText(selector, value) {
        const node = find(selector);
        if (node && node.textContent !== value) node.textContent = value;
    }
    function loadPreferences() {
        try {
            const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}') || {};
            // Older layout preferences cannot restore the retired interface.
            state.theme = ['day', 'night', 'global'].includes(saved.theme) ? saved.theme : saved.night === true ? 'night' : 'day';
            state.reduceMotion = typeof saved.reduceMotion === 'boolean' ? saved.reduceMotion
                : !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
        } catch (_error) { /* Defaults remain usable if storage is unavailable. */ }
    }
    function savePreferences() {
        try {
            window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ theme: state.theme, reduceMotion: state.reduceMotion }));
        } catch (_error) { /* Appearance is still applied for this session. */ }
    }

    function applyAppearance() {
        const globalNight = document.documentElement.dataset.desktopThemeScheme === 'dark';
        root.dataset.deskTheme = state.theme;
        root.classList.toggle('is-desk-night', state.theme === 'night' || state.theme === 'global' && globalNight);
        root.classList.toggle('is-desk-reduced-motion', state.reduceMotion);
    }

    function syncAcceptanceUndo() {
        const button = find('[data-native-desk-undo-acceptance]');
        if (!button) return;
        const undo = typeof window.getNativeGenerationAcceptanceUndo === 'function'
            ? window.getNativeGenerationAcceptanceUndo() : { available: false, reason: '采纳候选后，可以撤销这次修改' };
        button.disabled = !undo.available;
        button.title = undo.reason || '恢复本次采纳前的正文';
    }

    function syncPresentation() {
        if (!bound || !root) return;
        const panel = nativeEditorState.assistantPanel;
        const writingPanel = ['generate', 'rewrite'].includes(panel) ? panel
            : (nativeEditorState.assistantPanelByGroup || {}).writing || 'generate';
        state.mode = writingPanel === 'rewrite' ? 'revise' : nativeEditorState.generation.genTask === 'beat' ? 'conceive' : 'write';
        if (panel !== state.lastPanel) {
            if (TOOL_PANELS.includes(panel)) {
                state.tool = panel;
                state.candidateSelected = false;
            }
            state.lastPanel = panel;
        }
        const composerPanel = state.mode === 'revise' ? 'rewrite' : 'generate';
        const output = find('[data-native-generation-output]');
        const hasResult = !!output && !output.hidden;
        const generating = nativeEditorState.generation.inProgress;
        if (hasResult && (!state.hadResult || generating && !state.wasGenerating)) state.candidateSelected = true;
        state.hadResult = hasResult;
        state.wasGenerating = generating;
        const showCandidate = hasResult && state.candidateSelected;
        root.classList.add('is-literary-desk');
        root.classList.toggle('has-desk-result', hasResult);
        root.classList.toggle('is-desk-candidate-visible', showCandidate);
        const resultHost = find('[data-native-desk-result-host]');
        if (resultHost) resultHost.hidden = !showCandidate;
        const overview = find('[data-native-desk-overview]');
        if (overview) overview.hidden = showCandidate || state.tool !== 'overview';
        const showCandidateButton = find('[data-native-desk-show-candidate]');
        if (showCandidateButton) showCandidateButton.hidden = !hasResult || showCandidate;
        all('[data-native-panel]').forEach(node => {
            const name = node.dataset.nativePanel;
            const visible = name === composerPanel || !showCandidate && name === state.tool;
            node.hidden = !visible;
            node.classList.toggle('is-active', visible);
        });
        all('[data-native-desk-mode]').forEach(button => {
            const active = button.dataset.nativeDeskMode === state.mode;
            button.classList.toggle('is-active', active);
            button.setAttribute('aria-pressed', String(active));
        });
        const picker = find('[data-native-desk-tool]');
        if (picker) {
            const candidateOption = picker.querySelector('[value="candidate"]');
            if (candidateOption) { candidateOption.hidden = !hasResult; candidateOption.disabled = !hasResult; }
            picker.value = showCandidate ? 'candidate' : state.tool;
        }
        const exit = find('[data-native-desk-focus-exit]');
        if (exit) exit.hidden = !nativeEditorState.focusMode;
        root.dataset.deskMode = state.mode;
        const titles = { write: ['接着写', '先看候选，再决定。'], conceive: ['这一场，接下来发生什么', '写下剧情方向，生成这一拍。'], revise: ['改这段', '选中的原文会一直保留到采纳。'] };
        setText('[data-native-desk-dock-title]', titles[state.mode][0]);
        setText('[data-native-desk-dock-hint]', titles[state.mode][1]);
        const generation = nativeEditorState.generation;
        setText('[data-native-start-rewrite]', hasResult && generation.task === 'rewrite' ? '按新要求生成' : '生成候选');
        setText('[data-native-generate]', generation.genTask === 'summary' ? '生成摘要' : hasResult && generation.task === 'fiction-prose' ? '按新要求生成' : '生成候选');
        setText('[data-native-regenerate-selection]', hasResult && generation.task === 'regenerate-selection' ? '按新要求重写' : '开始重生成');
        syncAcceptanceUndo();
    }

    function syncOverview() {
        if (!bound) return;
        const snapshot = nativeEditorState.snapshot;
        const scene = currentNativeScene();
        const chapter = scene && snapshot && (snapshot.chapters || []).find(item => item.id === scene.chapterId);
        setText('[data-native-desk-scene-title]', scene ? (scene.title || '未命名场景') : '选择一个场景');
        const pov = scene && (scene.povCharacter || scene.pov);
        const meta = [chapter && chapter.title, pov ? `视角 · ${pov}` : '', scene && scene.tense ? (scene.tense === 'past' ? '过去时' : '现在时') : ''].filter(Boolean).join(' / ');
        setText('[data-native-desk-scene-meta]', meta);
        setText('[data-native-desk-scene-summary]', scene ? (scene.summary || '还没有场景摘要。记下这一场发生的事，让下一场有迹可循。') : '打开场景后，在这里查看摘要和叙事视角。');
        const entries = snapshot ? (compendiumState.entries || snapshot.compendium || []) : [];
        const ids = new Set((nativeEditorState.context && nativeEditorState.context.compendiumIds) || []);
        const selected = entries.filter(entry => ids.has(entry.id) || entry.alwaysInContext || entry.contextPolicy && entry.contextPolicy.mode === 'always');
        const displayed = (selected.length ? selected : entries).slice(0, 3);
        setText('[data-native-desk-reference-note]', selected.length ? `已选与常驻资料 ${selected.length} 项 · 完整引用见「管理引用」` : entries.length ? '项目资料速览 · 引用状态见「管理引用」' : '人物、地点和设定，都可以放在手边。');
        const signature = JSON.stringify([snapshot && snapshot.project && snapshot.project.id, selected.length, displayed.map(entry => [entry.id, entry.title, entry.type, entry.summary, entry.body, entry.content])]);
        if (signature === referenceSignature) return;
        referenceSignature = signature;
        const host = find('[data-native-desk-references]');
        if (!host) return;
        host.replaceChildren();
        displayed.forEach(entry => {
            const card = document.createElement('button');
            card.type = 'button';
            card.className = 'writer-desk-reference-card';
            card.dataset.nativeDeskReference = entry.id;
            const title = document.createElement('strong');
            title.textContent = entry.title || '未命名资料';
            const excerpt = document.createElement('span');
            excerpt.textContent = String(entry.summary || entry.body || entry.content || '').replace(/\s+/g, ' ').slice(0, 110) || '打开资料卡查看内容';
            card.append(title, excerpt);
            card.addEventListener('click', () => {
                if (snapshot !== nativeEditorState.snapshot) return;
                if (typeof window.openCompendiumPeek === 'function') window.openCompendiumPeek(entry.id, { trigger: card, source: 'writer' });
                else openTool('context');
            });
            host.appendChild(card);
        });
    }

    function openTool(tool) {
        if (tool === 'candidate') {
            state.candidateSelected = true;
            syncPresentation();
            return;
        }
        if (tool !== 'overview' && !TOOL_PANELS.includes(tool)) return;
        state.tool = tool;
        state.candidateSelected = false;
        nativeEditorState.assistantCollapsed = false;
        root.classList.remove('is-assistant-collapsed');
        if (tool !== 'overview') {
            nativeEditorState.assistantPanel = tool;
            if (tool === 'metadata' && typeof loadSummaryPrompts === 'function') loadSummaryPrompts();
        } else {
            // Keep the native route aligned with the visible composer. A later
            // native "edit summary" route can then reopen the metadata drawer.
            nativeEditorState.assistantPanel = state.mode === 'revise' ? 'rewrite' : 'generate';
        }
        state.lastPanel = nativeEditorState.assistantPanel;
        applyNativeWriterChrome();
        syncPresentation();
        syncOverview();
    }
    // Explicit routes must reveal their tool even when it was the last active
    // native panel before generation temporarily displayed the candidate.
    window.openNativeWriterDeskTool = tool => { if (bound) openTool(tool); };
    function selectMode(mode) {
        if (!['write', 'conceive', 'revise'].includes(mode)) return;
        state.mode = mode;
        nativeEditorState.assistantPanel = mode === 'revise' ? 'rewrite' : 'generate';
        nativeEditorState.assistantPanelByGroup = nativeEditorState.assistantPanelByGroup || {};
        nativeEditorState.assistantPanelByGroup.writing = nativeEditorState.assistantPanel;
        state.lastPanel = nativeEditorState.assistantPanel;
        if (mode === 'revise') {
            // The native capture retains the original scene/snapshot guards.
            if (typeof rememberNativeRewriteSelection === 'function') rememberNativeRewriteSelection();
            renderNativeRewrite();
        } else {
            const task = find(`[data-native-gen-task="${mode === 'conceive' ? 'beat' : 'continue'}"]`);
            if (task) task.click();
        }
        applyNativeWriterChrome();
        syncPresentation();
        if (typeof window.syncNativeWriterRevisionRange === 'function') window.syncNativeWriterRevisionRange();
    }

    function syncAppearanceControls() {
        const prefs = nativeEditorState.editorPrefs;
        const size = find('[data-native-desk-font-size]');
        if (size) {
            // Older explicit sizes stay intact until the author changes them.
            size.min = String(Math.min(18, prefs.fontSize));
            size.value = String(prefs.fontSize);
        }
        setText('[data-native-desk-font-size-value]', `${prefs.fontSize} px`);
        const family = find('[data-native-desk-font-family]');
        if (family) family.value = prefs.fontFamily;
        const theme = find('[data-native-desk-theme]');
        if (theme) theme.value = state.theme;
        const motion = find('[data-native-desk-reduce-motion]');
        if (motion) motion.checked = state.reduceMotion;
    }

    window.bindNativeWriterDesk = function bindNativeWriterDesk() {
        if (bound) return;
        root = document.querySelector('[data-native-writer]');
        if (!root) return;
        bound = true;
        loadPreferences();
        savePreferences();
        root.classList.add('is-literary-desk');
        applyAppearance();
        // Keep native programmatic routes (context menu, transfers, history)
        // visible without rerendering or replacing the manuscript input.
        const originalChrome = applyNativeWriterChrome;
        applyNativeWriterChrome = function applyNativeWriterChromeWithDesk() {
            const result = originalChrome();
            syncPresentation();
            return result;
        };
        const originalRender = renderNativeEditor;
        renderNativeEditor = function renderNativeEditorWithDesk() {
            const result = originalRender();
            syncPresentation();
            syncOverview();
            return result;
        };
        const originalContext = renderNativeContext;
        renderNativeContext = function renderNativeContextWithDesk() {
            const result = originalContext();
            syncOverview();
            return result;
        };
        const originalGeneration = renderNativeGeneration;
        renderNativeGeneration = function renderNativeGenerationWithDesk() {
            const result = originalGeneration.apply(this, arguments);
            syncPresentation();
            return result;
        };
        all('[data-native-desk-mode]').forEach(button => button.addEventListener('click', () => selectMode(button.dataset.nativeDeskMode)));
        all('[data-native-desk-open-tool]').forEach(button => button.addEventListener('click', () => openTool(button.dataset.nativeDeskOpenTool)));
        find('[data-native-desk-tool]').addEventListener('change', event => openTool(event.target.value));
        find('[data-native-desk-show-candidate]').addEventListener('click', () => openTool('candidate'));
        find('[data-native-desk-undo-acceptance]').addEventListener('click', () => {
            if (typeof window.undoNativeGenerationAcceptance === 'function') window.undoNativeGenerationAcceptance();
            syncAcceptanceUndo();
        });
        find('[data-native-desk-focus-exit]').addEventListener('click', () => {
            const nativeButton = find('[data-native-focus-mode]');
            if (nativeEditorState.focusMode && nativeButton) nativeButton.click();
        });
        const appearance = find('[data-native-desk-appearance]');
        find('[data-native-desk-appearance-toggle]').addEventListener('click', () => {
            syncAppearanceControls();
            if (!appearance.open) appearance.showModal();
        });
        find('[data-native-desk-appearance-close]').addEventListener('click', () => appearance.close());
        appearance.addEventListener('close', () => find('[data-native-desk-appearance-toggle]').focus({ preventScroll: true }));
        find('[data-native-desk-font-size]').addEventListener('input', event => {
            nativeEditorState.editorPrefs.fontSize = clampNumber(event.target.value, 18, 32, 24);
            saveNativeEditorPrefs();
            applyNativeEditorPrefs();
            syncAppearanceControls();
            if (typeof window.syncNativeWriterRevisionRange === 'function') window.syncNativeWriterRevisionRange();
        });
        find('[data-native-desk-font-family]').addEventListener('change', event => {
            nativeEditorState.editorPrefs.fontFamily = event.target.value;
            saveNativeEditorPrefs();
            applyNativeEditorPrefs();
            if (typeof window.syncNativeWriterRevisionRange === 'function') window.syncNativeWriterRevisionRange();
        });
        find('[data-native-desk-theme]').addEventListener('change', event => {
            state.theme = ['day', 'night', 'global'].includes(event.target.value) ? event.target.value : 'day';
            savePreferences();
            applyAppearance();
        });
        find('[data-native-desk-reduce-motion]').addEventListener('change', event => {
            state.reduceMotion = event.target.checked;
            savePreferences();
            applyAppearance();
        });
        // Theme settings elsewhere in the app update the same explicit scheme.
        new MutationObserver(() => {
            if (state.theme === 'global') applyAppearance();
        }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-desktop-theme-scheme'] });
        root.addEventListener('click', event => {
            if (event.target.closest('[data-native-gen-task]')) {
                state.mode = nativeEditorState.generation.genTask === 'beat' ? 'conceive' : 'write';
                syncPresentation();
            }
            if (!event.target.closest('.writer-desk-advanced')) {
                all('.writer-desk-advanced[open]').forEach(details => { details.open = false; });
            }
        });
        root.addEventListener('input', event => {
            if (event.target.matches('[data-native-scene-summary], [data-native-scene-pov], [data-native-scene-tags]')) syncOverview();
            if (event.target.matches('[data-native-scene-editor]')) syncAcceptanceUndo();
        });
        root.addEventListener('change', event => {
            if (event.target.matches('[data-native-scene-tense], [data-native-compendium-reference]')) syncOverview();
        });
        root.addEventListener('keydown', event => {
            if (event.key !== 'Escape') return;
            if (event.target.closest('dialog[open]')) return;
            const open = all('.writer-desk-advanced[open]');
            if (open.length) {
                event.preventDefault();
                open.forEach(details => { details.open = false; });
                const summary = open[0].querySelector('summary');
                if (summary) summary.focus();
            }
        });
        syncPresentation();
        syncAppearanceControls();
        syncOverview();
    };
})();
