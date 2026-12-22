(function () {
    'use strict';

    const STORAGE_KEY = 'draftharbor:writerDesk:v1';
    const TOOL_PANELS = ['characters', 'context', 'metadata', 'structure', 'search', 'history'];
    const COMPOSER_PANELS = { write: 'generate', conceive: 'conceive', revise: 'rewrite' };
    const PROMPT_FIELDS = { write: '[data-native-beat-input]', conceive: '[data-native-conceive-input]', revise: '[data-native-rewrite-instruction]' };
    const VALID_THEMES = ['day', 'warm', 'sage', 'night', 'global'];
    const VALID_WHEEL_MODES = ['normal', 'half', 'page'];
    const DENSITY_PRESETS = Object.freeze({
        compact: { fontSize: 17, lineHeight: 1.6, letterSpacing: 0.015, textWidth: 960 },
        comfort: { fontSize: 20, lineHeight: 1.75, letterSpacing: 0.02, textWidth: 860 },
        reading: { fontSize: 24, lineHeight: 1.95, letterSpacing: 0.025, textWidth: 760 }
    });
    const state = { theme: 'day', wheelMode: 'normal', reduceMotion: false, typewriter: false, dockCollapsed: false, mode: 'write', tool: 'overview', lastPanel: null, candidateSelected: true, hadResult: false, wasGenerating: false };
    let root = null;
    let bound = false;
    let referenceSignature = '';
    let conceive = null;
    let conceiveSnapshot = null;
    let expandedPrompt = null;
    let revisionBatches = null;
    let revisionRenderQueued = false;
    let typewriterMirror = null;
    let typewriterComposing = false;
    let lastWheelPageAt = 0;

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
            state.theme = VALID_THEMES.includes(saved.theme) ? saved.theme : saved.night === true ? 'night' : 'day';
            state.wheelMode = VALID_WHEEL_MODES.includes(saved.wheelMode) ? saved.wheelMode : 'normal';
            state.typewriter = saved.typewriter === true;
            state.dockCollapsed = saved.dockCollapsed === true;
            state.reduceMotion = typeof saved.reduceMotion === 'boolean' ? saved.reduceMotion
                : !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
        } catch (_error) { /* Defaults remain usable if storage is unavailable. */ }
    }
    function savePreferences() {
        try {
            window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ theme: state.theme, wheelMode: state.wheelMode, typewriter: state.typewriter, dockCollapsed: state.dockCollapsed, reduceMotion: state.reduceMotion }));
        } catch (_error) { /* Appearance is still applied for this session. */ }
    }

    function applyAppearance() {
        const globalNight = document.documentElement.dataset.desktopThemeScheme === 'dark';
        root.dataset.deskTheme = state.theme;
        root.classList.toggle('is-desk-warm', state.theme === 'warm');
        root.classList.toggle('is-desk-sage', state.theme === 'sage');
        root.classList.toggle('is-desk-night', state.theme === 'night' || state.theme === 'global' && globalNight);
        root.classList.toggle('is-desk-typewriter', state.typewriter);
        root.classList.toggle('is-dock-collapsed', state.dockCollapsed);
        root.classList.toggle('is-desk-reduced-motion', state.reduceMotion);
        const dockToggle = find('[data-native-desk-dock-toggle]');
        if (dockToggle) {
            dockToggle.textContent = state.dockCollapsed ? '展开写作栏' : '收起写作栏';
            dockToggle.setAttribute('aria-expanded', String(!state.dockCollapsed));
        }
    }

    function pageStepFor(editor) {
        return Math.max(120, Math.round((editor?.clientHeight || 400) * 0.88));
    }

    function syncPageControls(editor) {
        if (!root || !editor) return;
        const maxScroll = Math.max(0, editor.scrollHeight - editor.clientHeight);
        const step = pageStepFor(editor);
        const totalPages = maxScroll <= 4 ? 1 : 1 + Math.ceil(maxScroll / step);
        const currentPage = maxScroll <= 4
            ? 1
            : editor.scrollTop >= maxScroll - 4
                ? totalPages
                : Math.min(totalPages, 1 + Math.round(editor.scrollTop / step));
        const slider = find('[data-native-desk-scroll-slider]');
        if (slider) {
            slider.disabled = maxScroll <= 4;
            const ratio = maxScroll > 4 ? Math.round((editor.scrollTop / maxScroll) * 1000) : 0;
            if (slider.value !== String(ratio)) slider.value = String(ratio);
        }
        setText('[data-native-desk-page-indicator]', `${currentPage} / ${totalPages} 屏`);
        const prev = find('[data-native-desk-page-prev]');
        if (prev) prev.disabled = editor.scrollTop <= 2;
        const next = find('[data-native-desk-page-next]');
        if (next) next.disabled = maxScroll <= 2 || editor.scrollTop >= maxScroll - 2;
    }

    function turnEditorPage(editor, direction, factor = 1) {
        if (!editor) return;
        const maxScroll = Math.max(0, editor.scrollHeight - editor.clientHeight);
        if (maxScroll <= 0) return;
        const step = Math.max(80, Math.round(pageStepFor(editor) * factor));
        const nextTop = Math.max(0, Math.min(maxScroll, editor.scrollTop + direction * step));
        if (nextTop === editor.scrollTop) return;
        editor.scrollTop = nextTop;
        syncEditorScrollChrome(editor);
        syncPageControls(editor);
        if (typeof window.syncNativeWriterRevisionRange === 'function') window.syncNativeWriterRevisionRange();
    }

    function syncEditorScrollChrome(editor) {
        if (!root || !editor) return;
        const wasScrolled = root.classList.contains('is-editor-scrolled');
        const nextScrolled = wasScrolled ? editor.scrollTop > 6 : editor.scrollTop > 40;
        if (nextScrolled !== wasScrolled) {
            root.classList.toggle('is-editor-scrolled', nextScrolled);
            if (typeof window.syncNativeWriterRevisionRange === 'function') window.syncNativeWriterRevisionRange();
        }
        syncPageControls(editor);
    }

    function centerCaretInEditor(editor) {
        if (!state.typewriter || typewriterComposing || !editor || editor.readOnly) return;
        const caret = editor.selectionEnd;
        if (!Number.isInteger(caret)) return;
        const computed = window.getComputedStyle(editor);
        if (!typewriterMirror) {
            typewriterMirror = document.createElement('div');
            Object.assign(typewriterMirror.style, {
                position: 'fixed', top: '-99999px', left: '-99999px', visibility: 'hidden',
                pointerEvents: 'none', whiteSpace: 'pre-wrap', wordWrap: 'break-word', overflowWrap: 'break-word'
            });
            document.body.appendChild(typewriterMirror);
        }
        Object.assign(typewriterMirror.style, {
            width: `${editor.clientWidth}px`,
            boxSizing: 'border-box',
            font: computed.font,
            fontFamily: computed.fontFamily,
            fontSize: computed.fontSize,
            fontWeight: computed.fontWeight,
            lineHeight: computed.lineHeight,
            letterSpacing: computed.letterSpacing,
            paddingTop: computed.paddingTop,
            paddingRight: computed.paddingRight,
            paddingBottom: '0px',
            paddingLeft: computed.paddingLeft
        });
        typewriterMirror.textContent = `${editor.value.slice(0, caret)}\u200b`;
        const caretY = typewriterMirror.scrollHeight;
        const targetTop = Math.max(0, Math.round(caretY - editor.clientHeight * 0.45));
        if (Math.abs(editor.scrollTop - targetTop) > 12) {
            editor.scrollTop = targetTop;
            if (typeof window.syncNativeWriterRevisionRange === 'function') window.syncNativeWriterRevisionRange();
        }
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
        const writingPanel = Object.values(COMPOSER_PANELS).includes(panel) ? panel
            : (nativeEditorState.assistantPanelByGroup || {}).writing || 'generate';
        state.mode = writingPanel === 'rewrite' ? 'revise' : writingPanel === 'conceive' ? 'conceive' : 'write';
        if (state.mode !== 'conceive' && state.tool === 'directions') state.tool = 'overview';
        if (state.mode !== 'revise' && state.tool === 'revisions') state.tool = 'overview';
        if (panel !== state.lastPanel) {
            if (TOOL_PANELS.includes(panel)) {
                state.tool = panel;
                state.candidateSelected = false;
            }
            state.lastPanel = panel;
        }
        const composerPanel = COMPOSER_PANELS[state.mode];
        const output = find('[data-native-generation-output]');
        const nativeTask = nativeEditorState.generation.task;
        const resultMode = ['rewrite', 'regenerate-selection'].includes(nativeTask)
            ? 'revise'
            : (nativeEditorState.generation.originMode === 'conceive' ? 'conceive' : 'write');
        const hasResult = !!output && !output.hidden && state.mode === resultMode;
        const generating = nativeEditorState.generation.inProgress;
        if (hasResult && (!state.hadResult || generating && !state.wasGenerating)) {
            state.candidateSelected = true;
            if (state.tool === 'revisions') state.tool = 'overview';
        }
        state.hadResult = hasResult;
        state.wasGenerating = generating;
        const hasRevisions = !!revisionBatches && revisionBatches.hasResults();
        const showRevisions = state.mode === 'revise' && hasRevisions && state.tool === 'revisions';
        const showCandidate = hasResult && state.candidateSelected && !showRevisions;
        const showDirections = state.mode === 'conceive' && state.tool === 'directions' && !showCandidate;
        const conceiveHasActiveContent = showDirections && !!(conceive && ((typeof conceive.hasOptions === 'function' && conceive.hasOptions()) || (typeof conceive.isBusy === 'function' && conceive.isBusy())));
        root.classList.add('is-literary-desk');
        root.classList.toggle('has-desk-result', hasResult || conceiveHasActiveContent || showRevisions);
        root.classList.toggle('is-desk-candidate-visible', showCandidate);
        const resultHost = find('[data-native-desk-result-host]');
        if (resultHost) resultHost.hidden = !showCandidate;
        const directionsHost = find('[data-native-conceive-host]');
        if (directionsHost) directionsHost.hidden = !showDirections;
        const revisionsHost = find('[data-native-revision-batch-host]');
        if (revisionsHost) revisionsHost.hidden = !showRevisions;
        const closeRevisions = find('[data-native-revision-batch-close]');
        if (closeRevisions) closeRevisions.hidden = state.mode !== 'revise' || !hasRevisions;
        const revisionCount = find('[data-native-revision-batch-count-control]');
        if (revisionCount) revisionCount.hidden = state.mode !== 'revise';
        const overview = find('[data-native-desk-overview]');
        if (overview) overview.hidden = showCandidate || showDirections || showRevisions || state.tool !== 'overview';
        const showCandidateButton = find('[data-native-desk-show-candidate]');
        if (showCandidateButton) {
            const returnRevisions = state.mode === 'revise' && hasRevisions;
            const returnRegenerate = state.mode === 'revise' && hasResult && !showCandidate;
            const returnDirections = state.mode === 'conceive' && showCandidate;
            showCandidateButton.hidden = returnRevisions && !showRevisions
                ? false
                : returnRegenerate
                    ? false
                    : returnDirections
                        ? false
                        : !hasResult || showCandidate;
            showCandidateButton.textContent = returnRevisions && !showRevisions
                ? '返回批量修订'
                : returnRegenerate
                    ? '返回大段重写结果'
                    : returnDirections
                        ? '← 返回提示词方案'
                        : (state.mode === 'conceive' ? '返回正文候选' : '返回续写候选');
        }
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
            const directionsOption = picker.querySelector('[value="directions"]');
            if (directionsOption) {
                directionsOption.hidden = state.mode !== 'conceive';
                directionsOption.disabled = directionsOption.hidden;
            }
            const revisionsOption = picker.querySelector('[value="revisions"]');
            if (revisionsOption) {
                revisionsOption.hidden = state.mode !== 'revise' || !hasRevisions;
                revisionsOption.disabled = revisionsOption.hidden;
            }
            picker.value = showCandidate ? 'candidate' : state.tool;
        }
        const exit = find('[data-native-desk-focus-exit]');
        if (exit) exit.hidden = !nativeEditorState.focusMode;
        const outlineBtn = find('[data-native-desk-toggle-outline]');
        if (outlineBtn) {
            const open = !nativeEditorState.outlineCollapsed && !nativeEditorState.focusMode;
            outlineBtn.setAttribute('aria-pressed', String(open));
            outlineBtn.classList.toggle('is-active', open);
        }
        const assistantBtn = find('[data-native-desk-toggle-assistant]');
        if (assistantBtn) {
            const open = !nativeEditorState.assistantCollapsed && !nativeEditorState.focusMode;
            assistantBtn.setAttribute('aria-pressed', String(open));
            assistantBtn.classList.toggle('is-active', open);
        }
        syncEditorScrollChrome(find('[data-native-scene-editor]'));
        root.dataset.deskMode = state.mode;
        const titles = { write: '接着写', conceive: '扩写写作提示词', revise: '改这段' };
        setText('[data-native-desk-dock-title]', titles[state.mode]);
        const expandPrompt = find('[data-native-desk-expand-prompt]');
        if (expandPrompt) expandPrompt.disabled = !currentNativeScene();
        const snapshot = nativeEditorState.snapshot;
        if (conceiveSnapshot !== snapshot) {
            conceiveSnapshot = snapshot;
            const input = find(PROMPT_FIELDS.conceive);
            if (input) input.value = '';
        }
        if (expandedPrompt && !isExpandedPromptCurrent()) find('[data-native-desk-prompt-dialog]').close();
        if (conceive) conceive.sync();
        const generation = nativeEditorState.generation;
        if (revisionBatches) revisionBatches.sync();
        else setText('[data-native-start-rewrite]', '生成 3 份修订稿');
        setText('[data-native-generate]', generation.genTask === 'summary' ? '生成场景摘要' : hasResult && generation.task === 'fiction-prose' ? '按新要求续写下一段' : '续写下一段');
        setText('[data-native-retry-generation]', generation.task === 'regenerate-selection' ? '重新生成大段重写结果' : generation.task === 'summary' ? '重新生成摘要' : '重新生成续写正文');
        setText('[data-native-cancel-generation]', '停止续写');
        setText('[data-native-regenerate-selection]', hasResult && generation.task === 'regenerate-selection' ? '按新要求重写' : '开始重生成');
        syncAcceptanceUndo();
    }

    function isExpandedPromptCurrent() {
        return expandedPrompt && expandedPrompt.mode === state.mode
            && expandedPrompt.snapshot === nativeEditorState.snapshot
            && expandedPrompt.sceneId === currentNativeScene()?.id;
    }

    function bindExpandedPrompt() {
        const trigger = find('[data-native-desk-expand-prompt]');
        const dialog = find('[data-native-desk-prompt-dialog]');
        const editor = find('[data-native-desk-prompt-editor]');
        trigger.addEventListener('click', () => {
            const input = find(PROMPT_FIELDS[state.mode]);
            const scene = currentNativeScene();
            if (dialog.open || !input || !scene) return;
            expandedPrompt = { input, mode: state.mode, snapshot: nativeEditorState.snapshot, sceneId: scene.id };
            setText('[data-native-desk-prompt-title]', `编辑${input.getAttribute('aria-label')}`);
            editor.value = input.value;
            editor.placeholder = input.placeholder;
            dialog.showModal();
            editor.focus();
        });
        editor.addEventListener('input', () => {
            if (!isExpandedPromptCurrent()) return;
            expandedPrompt.input.value = editor.value;
            expandedPrompt.input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        dialog.addEventListener('close', () => {
            expandedPrompt = null;
            editor.value = '';
            if (!trigger.disabled) trigger.focus({ preventScroll: true });
        });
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
        if (tool === 'revisions' && state.mode === 'revise' && revisionBatches?.hasResults()) {
            state.tool = 'revisions';
            state.candidateSelected = false;
            syncPresentation();
            return;
        }
        if (tool === 'directions' && state.mode === 'conceive') {
            state.tool = 'directions';
            state.candidateSelected = false;
            syncPresentation();
            return;
        }
        if (tool === 'candidate') {
            if (state.tool === 'revisions') state.tool = 'overview';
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
            nativeEditorState.assistantPanel = COMPOSER_PANELS[state.mode];
        }
        state.lastPanel = nativeEditorState.assistantPanel;
        applyNativeWriterChrome();
        syncPresentation();
        syncOverview();
    }
    // Explicit routes must reveal their tool even when it was the last active
    // native panel before generation temporarily displayed the candidate.
    window.openNativeWriterDeskTool = tool => { if (bound) openTool(tool); };
    window.openNativeWriterDeskMode = mode => { if (bound) selectMode(mode); };
    window.expandNativeWriterDeskDock = () => {
        if (!bound || !state.dockCollapsed) return;
        state.dockCollapsed = false;
        savePreferences();
        applyAppearance();
        if (typeof window.syncNativeWriterRevisionRange === 'function') window.syncNativeWriterRevisionRange();
    };
    function selectMode(mode) {
        if (!Object.hasOwn(COMPOSER_PANELS, mode)) return;
        if (state.dockCollapsed) {
            state.dockCollapsed = false;
            savePreferences();
            applyAppearance();
        }
        nativeEditorState.assistantPanel = COMPOSER_PANELS[mode];
        if (mode === 'conceive') {
            state.tool = 'directions';
            state.candidateSelected = false;
        } else if (mode === 'revise' && revisionBatches?.hasResults()) {
            state.tool = 'revisions';
            state.candidateSelected = false;
        }
        nativeEditorState.assistantPanelByGroup = nativeEditorState.assistantPanelByGroup || {};
        nativeEditorState.assistantPanelByGroup.writing = nativeEditorState.assistantPanel;
        state.lastPanel = nativeEditorState.assistantPanel;
        if (mode === 'revise') {
            // The native capture retains the original scene/snapshot guards.
            if (typeof rememberNativeRewriteSelection === 'function') rememberNativeRewriteSelection();
            renderNativeRewrite();
        } else if (mode === 'write') {
            const task = find('[data-native-gen-task="continue"]');
            if (task) task.click();
        }
        applyNativeWriterChrome();
        syncPresentation();
        if (typeof window.syncNativeGenerationLayer === 'function') window.syncNativeGenerationLayer();
        if (typeof window.syncNativeWriterRevisionRange === 'function') window.syncNativeWriterRevisionRange();
    }

    function generateProseFromConceive(promptText) {
        if (typeof startNativeGeneration === 'function') {
            state.tool = 'directions';
            state.candidateSelected = true;
            startNativeGeneration({ beatOverride: promptText, originMode: 'conceive' });
            syncPresentation();
            return;
        }
        usePlotDirection(promptText);
    }

    function usePlotDirection(direction) {
        selectMode('write');
        const input = find(PROMPT_FIELDS.write);
        input.value = [input.value, direction].filter(Boolean).join('\n\n');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
    }

    function queueRevisionRefresh() {
        if (revisionRenderQueued) return;
        revisionRenderQueued = true;
        queueMicrotask(() => {
            revisionRenderQueued = false;
            syncNativeGenerationEditorLock();
            renderNativeRewrite();
            syncPresentation();
            if (typeof window.syncNativeWriterRevisionRange === 'function') window.syncNativeWriterRevisionRange();
        });
    }

    function syncAppearanceControls() {
        const prefs = nativeEditorState.editorPrefs;
        const size = find('[data-native-desk-font-size]');
        if (size) {
            // Older explicit sizes stay intact until the author changes them.
            size.min = String(Math.min(14, prefs.fontSize));
            size.value = String(prefs.fontSize);
        }
        setText('[data-native-desk-font-size-value]', `${prefs.fontSize} px`);
        const weight = find('[data-native-desk-font-weight]');
        const weightVal = clampNumber(prefs.fontWeight, 300, 700, 400);
        if (weight) weight.value = String(weightVal);
        setText('[data-native-desk-font-weight-value]', String(weightVal));
        const lineHeight = find('[data-native-desk-line-height]');
        const lineVal = clampNumber(prefs.lineHeight, 1.35, 2.2, 1.9);
        if (lineHeight) lineHeight.value = String(lineVal);
        setText('[data-native-desk-line-height-value]', lineVal.toFixed(2));
        all('[data-native-desk-density]').forEach(button => {
            const preset = DENSITY_PRESETS[button.dataset.nativeDeskDensity];
            const matches = !!preset && prefs.fontSize === preset.fontSize
                && Math.abs(lineVal - preset.lineHeight) < 0.01
                && prefs.textWidth === preset.textWidth;
            button.classList.toggle('is-active', matches);
            button.setAttribute('aria-pressed', String(matches));
        });
        const spacing = find('[data-native-desk-letter-spacing]');
        const spacingVal = clampNumber(prefs.letterSpacing, 0, 0.12, 0.025);
        if (spacing) spacing.value = String(spacingVal);
        setText('[data-native-desk-letter-spacing-value]', `${spacingVal.toFixed(3)} em`);
        const width = find('[data-native-desk-text-width]');
        const widthVal = clampNumber(prefs.textWidth, 620, 1240, 760);
        if (width) width.value = String(widthVal);
        setText('[data-native-desk-text-width-value]', `${widthVal} px`);
        const family = find('[data-native-desk-font-family]');
        if (family) family.value = prefs.fontFamily;
        const theme = find('[data-native-desk-theme]');
        if (theme) theme.value = state.theme;
        const wheelMode = find('[data-native-desk-wheel-mode]');
        if (wheelMode) wheelMode.value = state.wheelMode;
        const typewriter = find('[data-native-desk-typewriter]');
        if (typewriter) typewriter.checked = state.typewriter;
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
        bindExpandedPrompt();
        if (typeof window.bindNativeWriterConceive === 'function') {
            conceive = window.bindNativeWriterConceive(root, {
                generateProse: generateProseFromConceive,
                selectDirection: usePlotDirection,
                showResults: () => openTool('directions')
            });
        }
        if (typeof window.bindNativeWriterRevisionBatches === 'function') {
            revisionBatches = window.bindNativeWriterRevisionBatches(root, {
                showResults() {
                    if (state.mode !== 'revise') selectMode('revise');
                    openTool('revisions');
                },
                onChange: queueRevisionRefresh
            });
            window.NativeRevisionBatches = revisionBatches;
        }
        const originalRewrite = renderNativeRewrite;
        renderNativeRewrite = function renderNativeRewriteWithBatches() {
            const result = originalRewrite.apply(this, arguments);
            if (revisionBatches) revisionBatches.sync();
            return result;
        };
        all('[data-native-desk-mode]').forEach(button => button.addEventListener('click', () => selectMode(button.dataset.nativeDeskMode)));
        all('[data-native-desk-open-tool]').forEach(button => button.addEventListener('click', () => openTool(button.dataset.nativeDeskOpenTool)));
        find('[data-native-desk-tool]').addEventListener('change', event => openTool(event.target.value));
        find('[data-native-desk-show-candidate]').addEventListener('click', () => {
            if (state.mode === 'conceive' && root.classList.contains('is-desk-candidate-visible')) {
                openTool('directions');
                return;
            }
            if (state.mode === 'revise' && revisionBatches?.hasResults() && state.tool !== 'revisions') {
                openTool('revisions');
                return;
            }
            openTool('candidate');
        });
        find('[data-native-desk-undo-acceptance]').addEventListener('click', () => {
            if (typeof window.undoNativeGenerationAcceptance === 'function') window.undoNativeGenerationAcceptance();
            syncAcceptanceUndo();
        });
        find('[data-native-desk-toggle-outline]')?.addEventListener('click', () => {
            find('[data-native-toggle-outline]')?.click();
        });
        find('[data-native-desk-toggle-assistant]')?.addEventListener('click', () => {
            find('[data-native-toggle-assistant]')?.click();
        });
        find('[data-native-desk-dock-toggle]')?.addEventListener('click', () => {
            state.dockCollapsed = !state.dockCollapsed;
            savePreferences();
            applyAppearance();
            if (typeof window.syncNativeWriterRevisionRange === 'function') window.syncNativeWriterRevisionRange();
        });
        find('[data-native-desk-page-prev]')?.addEventListener('click', () => {
            turnEditorPage(find('[data-native-scene-editor]'), -1);
        });
        find('[data-native-desk-page-next]')?.addEventListener('click', () => {
            turnEditorPage(find('[data-native-scene-editor]'), 1);
        });
        find('[data-native-desk-scroll-slider]')?.addEventListener('input', event => {
            const editor = find('[data-native-scene-editor]');
            if (!editor) return;
            const maxScroll = Math.max(0, editor.scrollHeight - editor.clientHeight);
            editor.scrollTop = Math.round((Number(event.target.value) / 1000) * maxScroll);
            syncEditorScrollChrome(editor);
        });
        find('[data-native-desk-jump-top]')?.addEventListener('click', () => {
            const editor = find('[data-native-scene-editor]');
            if (!editor) return;
            editor.scrollTop = 0;
            syncEditorScrollChrome(editor);
            editor.focus({ preventScroll: true });
            editor.setSelectionRange(0, 0);
        });
        find('[data-native-desk-jump-bottom]')?.addEventListener('click', () => {
            const editor = find('[data-native-scene-editor]');
            if (!editor) return;
            const end = editor.value.length;
            editor.focus({ preventScroll: true });
            editor.setSelectionRange(end, end);
            editor.scrollTop = editor.scrollHeight;
            syncEditorScrollChrome(editor);
        });
        find('[data-native-desk-focus-exit]').addEventListener('click', () => {
            const nativeButton = find('[data-native-focus-mode]');
            if (nativeEditorState.focusMode && nativeButton) nativeButton.click();
        });
        window.addEventListener('keydown', event => {
            if (event.key !== 'Escape' || !nativeEditorState.focusMode) return;
            if (document.getElementById('desktop-root')?.dataset.view !== 'writer') return;
            if (document.querySelector('dialog[open]')) return;
            if (root.querySelector('[data-native-more-menu]:not([hidden]), [data-native-context-menu]:not([hidden]), .writer-desk-advanced[open]')) return;
            const nativeButton = find('[data-native-focus-mode]');
            if (nativeButton) {
                event.preventDefault();
                nativeButton.click();
            }
        });
        const appearance = find('[data-native-desk-appearance]');
        find('[data-native-desk-appearance-toggle]').addEventListener('click', () => {
            if (typeof window.renderWriterFontOptions === 'function') window.renderWriterFontOptions();
            if (typeof window.syncNativeFormatControls === 'function') window.syncNativeFormatControls();
            syncAppearanceControls();
            if (!appearance.open) appearance.showModal();
        });
        find('[data-native-desk-appearance-close]').addEventListener('click', () => appearance.close());
        appearance.addEventListener('close', () => find('[data-native-desk-appearance-toggle]').focus({ preventScroll: true }));
        const updateTypographyPref = (updater) => {
            updater();
            saveNativeEditorPrefs();
            applyNativeEditorPrefs();
            syncAppearanceControls();
            if (typeof window.syncNativeWriterRevisionRange === 'function') window.syncNativeWriterRevisionRange();
        };
        all('[data-native-desk-density]').forEach(button => button.addEventListener('click', () => {
            const preset = DENSITY_PRESETS[button.dataset.nativeDeskDensity];
            if (!preset) return;
            updateTypographyPref(() => { Object.assign(nativeEditorState.editorPrefs, preset); });
        }));
        find('[data-native-desk-font-size]').addEventListener('input', event => {
            updateTypographyPref(() => { nativeEditorState.editorPrefs.fontSize = clampNumber(event.target.value, 14, 32, 24); });
        });
        find('[data-native-desk-font-weight]')?.addEventListener('input', event => {
            updateTypographyPref(() => { nativeEditorState.editorPrefs.fontWeight = clampNumber(event.target.value, 300, 700, 400); });
        });
        find('[data-native-desk-line-height]')?.addEventListener('input', event => {
            updateTypographyPref(() => { nativeEditorState.editorPrefs.lineHeight = clampNumber(event.target.value, 1.35, 2.2, 1.9); });
        });
        find('[data-native-desk-letter-spacing]')?.addEventListener('input', event => {
            updateTypographyPref(() => { nativeEditorState.editorPrefs.letterSpacing = clampNumber(event.target.value, 0, 0.12, 0.025); });
        });
        find('[data-native-desk-text-width]')?.addEventListener('input', event => {
            updateTypographyPref(() => { nativeEditorState.editorPrefs.textWidth = clampNumber(event.target.value, 620, 1240, 760); });
        });
        find('[data-native-desk-font-family]').addEventListener('change', event => {
            updateTypographyPref(() => { nativeEditorState.editorPrefs.fontFamily = event.target.value; });
        });
        const fontFile = find('[data-native-desk-font-file]');
        const fontStatus = find('[data-native-desk-font-status]');
        find('[data-native-desk-import-font]')?.addEventListener('click', () => fontFile?.click());
        fontFile?.addEventListener('change', async event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (!file) return;
            if (fontStatus) { fontStatus.hidden = false; fontStatus.textContent = '正在导入字体…'; }
            if (typeof window.importSharedUserFont !== 'function') {
                if (fontStatus) fontStatus.textContent = '字体导入服务未就绪，请稍后重试。';
                return;
            }
            const result = await window.importSharedUserFont(file);
            if (!result?.ok || !result.entry) {
                if (fontStatus) fontStatus.textContent = `字体导入失败：${result?.error || '未知错误'}`;
                return;
            }
            updateTypographyPref(() => { nativeEditorState.editorPrefs.fontFamily = result.entry.fontId; });
            if (fontStatus) fontStatus.textContent = `已导入并应用「${result.entry.displayName}」。`;
        });
        find('[data-native-desk-theme]').addEventListener('change', event => {
            state.theme = VALID_THEMES.includes(event.target.value) ? event.target.value : 'day';
            savePreferences();
            applyAppearance();
        });
        find('[data-native-desk-wheel-mode]')?.addEventListener('change', event => {
            state.wheelMode = VALID_WHEEL_MODES.includes(event.target.value) ? event.target.value : 'normal';
            savePreferences();
        });
        find('[data-native-desk-typewriter]')?.addEventListener('change', event => {
            state.typewriter = event.target.checked;
            savePreferences();
            applyAppearance();
            const sceneEditor = find('[data-native-scene-editor]');
            if (state.typewriter && sceneEditor) centerCaretInEditor(sceneEditor);
        });
        find('[data-native-desk-reduce-motion]').addEventListener('change', event => {
            state.reduceMotion = event.target.checked;
            savePreferences();
            applyAppearance();
        });
        const sceneEditor = find('[data-native-scene-editor]');
        if (sceneEditor) {
            sceneEditor.addEventListener('scroll', () => syncEditorScrollChrome(sceneEditor), { passive: true });
            sceneEditor.addEventListener('wheel', event => {
                if (state.wheelMode === 'normal' || event.ctrlKey || event.metaKey || Math.abs(event.deltaY) < 1) return;
                event.preventDefault();
                const now = Date.now();
                const cooldown = state.wheelMode === 'page' ? 140 : 60;
                if (now - lastWheelPageAt < cooldown) return;
                lastWheelPageAt = now;
                turnEditorPage(sceneEditor, event.deltaY > 0 ? 1 : -1, state.wheelMode === 'page' ? 1 : 0.5);
            }, { passive: false });
            sceneEditor.addEventListener('keydown', event => {
                if (event.shiftKey || event.ctrlKey || event.metaKey) return;
                if (event.key === 'PageDown' || (event.altKey && event.key === 'ArrowDown')) {
                    event.preventDefault();
                    turnEditorPage(sceneEditor, 1);
                } else if (event.key === 'PageUp' || (event.altKey && event.key === 'ArrowUp')) {
                    event.preventDefault();
                    turnEditorPage(sceneEditor, -1);
                }
            });
            sceneEditor.addEventListener('compositionstart', () => { typewriterComposing = true; });
            sceneEditor.addEventListener('compositionend', () => { typewriterComposing = false; centerCaretInEditor(sceneEditor); });
            sceneEditor.addEventListener('input', () => { centerCaretInEditor(sceneEditor); syncPageControls(sceneEditor); });
            sceneEditor.addEventListener('keyup', event => {
                if (['Enter', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'].includes(event.key)) centerCaretInEditor(sceneEditor);
            });
            window.addEventListener('resize', () => syncPageControls(sceneEditor));
        }
        if (typeof window.loadReaderFontCatalog === 'function') {
            window.loadReaderFontCatalog().catch(() => null);
        }
        // Theme settings elsewhere in the app update the same explicit scheme.
        new MutationObserver(() => {
            if (state.theme === 'global') applyAppearance();
        }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-desktop-theme-scheme'] });
        root.addEventListener('click', event => {
            if (!event.target.closest('.writer-desk-advanced')) {
                all('.writer-desk-advanced[open]').forEach(details => { details.open = false; });
            }
        });
        root.addEventListener('input', event => {
            if (event.target.matches('[data-native-scene-summary], [data-native-scene-pov], [data-native-scene-tags]')) syncOverview();
            if (event.target.matches('[data-native-scene-editor]')) {
                syncAcceptanceUndo();
                if (revisionBatches?.hasResults() || revisionBatches?.busy()) queueRevisionRefresh();
            }
            if (state.mode === 'conceive' && event.target.matches('[data-native-scene-editor], [data-native-scene-summary]')) conceive?.sync();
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
