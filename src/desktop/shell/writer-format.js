    const FORMAT_PREFS_STORAGE_KEY = 'draftharbor:manuscriptFormatPrefs:v1';
    const DEFAULT_FORMAT_PREFS = Object.freeze({
        indent: true,
        blankLines: 1,
        punctuation: true,
        unwrap: true,
        quoteStyle: 'keep'
    });
    const FORMAT_PRESET_LABELS = Object.freeze({
        webnovel: '网文分段',
        book: '传统紧排',
        modern: '清爽无缩进'
    });
    let nativeFormatPrefs = { ...DEFAULT_FORMAT_PREFS };

    function nativeManuscriptFormatApi() {
        return window.DraftHarborManuscriptFormat;
    }

    function normalizeFormatPrefs(raw) {
        const src = raw && typeof raw === 'object' ? raw : {};
        return {
            indent: src.indent !== false,
            blankLines: Number(src.blankLines) === 0 ? 0 : 1,
            punctuation: src.punctuation !== false,
            unwrap: src.unwrap !== false,
            quoteStyle: ['keep', 'curly', 'corner'].includes(src.quoteStyle) ? src.quoteStyle : 'keep'
        };
    }

    function loadNativeFormatPrefs() {
        try {
            const saved = JSON.parse(window.localStorage.getItem(FORMAT_PREFS_STORAGE_KEY) || 'null');
            nativeFormatPrefs = saved ? normalizeFormatPrefs(saved) : { ...DEFAULT_FORMAT_PREFS };
        } catch (_error) {
            nativeFormatPrefs = { ...DEFAULT_FORMAT_PREFS };
        }
        return { ...nativeFormatPrefs };
    }

    function saveNativeFormatPrefs() {
        try {
            window.localStorage.setItem(FORMAT_PREFS_STORAGE_KEY, JSON.stringify(nativeFormatPrefs));
        } catch (_error) { /* Ignore storage failures. */ }
    }

    function detectFormatPreset(prefs) {
        const api = nativeManuscriptFormatApi();
        const presets = api && api.FORMAT_PRESETS ? api.FORMAT_PRESETS : {
            webnovel: { indent: true, blankLines: 1 },
            book: { indent: true, blankLines: 0 },
            modern: { indent: false, blankLines: 1 }
        };
        for (const [key, spec] of Object.entries(presets)) {
            if (prefs.indent === spec.indent && prefs.blankLines === spec.blankLines) return key;
        }
        return 'custom';
    }

    function syncNativeFormatControls() {
        const activePreset = detectFormatPreset(nativeFormatPrefs);
        document.querySelectorAll('[data-native-format-preset]').forEach((button) => {
            const active = button.dataset.nativeFormatPreset === activePreset;
            button.classList.toggle('is-active', active);
            button.setAttribute('aria-pressed', String(active));
        });
        const indentEl = document.querySelector('[data-native-format-indent]');
        if (indentEl) indentEl.checked = nativeFormatPrefs.indent;
        const blankEl = document.querySelector('[data-native-format-blank-lines]');
        if (blankEl) blankEl.checked = nativeFormatPrefs.blankLines === 1;
        const punctEl = document.querySelector('[data-native-format-punctuation]');
        if (punctEl) punctEl.checked = nativeFormatPrefs.punctuation;
        const unwrapEl = document.querySelector('[data-native-format-unwrap]');
        if (unwrapEl) unwrapEl.checked = nativeFormatPrefs.unwrap;
        const quoteEl = document.querySelector('[data-native-format-quote-style]');
        if (quoteEl) quoteEl.value = nativeFormatPrefs.quoteStyle;
    }

    function syncNativeFormatButtons() {
        const editor = document.querySelector('[data-native-scene-editor]');
        const generation = nativeEditorState.generation || {};
        const blocked = !currentNativeScene()
            || !!(editor && editor.disabled)
            || !!generation.inProgress
            || !!(generation.text && generation.inlineBaseText);
        document.querySelectorAll('[data-native-format-manuscript]').forEach((button) => {
            button.disabled = blocked;
        });
    }

    function replaceNativeEditorRange(editor, start, end, nextText) {
        const value = editor.value || '';
        const from = Math.max(0, Math.min(value.length, start));
        const to = Math.max(from, Math.min(value.length, end));
        const expected = `${value.slice(0, from)}${nextText}${value.slice(to)}`;
        if (value === expected) return false;
        editor.focus({ preventScroll: true });
        editor.setSelectionRange(from, to);
        let applied = false;
        if (typeof document.execCommand === 'function') {
            applied = nextText === ''
                ? !!document.execCommand('delete')
                : !!document.execCommand('insertText', false, nextText);
        }
        if (!applied || editor.value !== expected) {
            editor.value = expected;
            const cursor = from + nextText.length;
            editor.selectionStart = cursor;
            editor.selectionEnd = cursor;
        }
        return true;
    }

    function nativeFormatSelectionBounds(editor) {
        const value = editor.value || '';
        let start = Number(editor.selectionStart) || 0;
        let end = Number(editor.selectionEnd) || 0;
        if (end < start) {
            const swap = start;
            start = end;
            end = swap;
        }
        if (end > start) {
            while (start > 0 && value[start - 1] !== '\n') start -= 1;
            while (end < value.length && value[end] !== '\n') end += 1;
            return { start, end, scoped: true };
        }
        return { start: 0, end: value.length, scoped: false };
    }

    function applyNativeManuscriptFormat(overrideOptions) {
        const api = nativeManuscriptFormatApi();
        const editor = document.querySelector('[data-native-scene-editor]');
        if (!api || typeof api.formatManuscript !== 'function') {
            setNativeSaveStatus('排版模块未加载', 'error');
            return false;
        }
        if (!currentNativeScene() || !editor || editor.disabled) {
            setNativeSaveStatus('请先选择一个场景', 'error');
            return false;
        }
        const generation = nativeEditorState.generation || {};
        if (generation.inProgress || window.NativeRevisionBatches?.isEditorLocked()) {
            setNativeSaveStatus('生成进行中，稍后再排版', 'warn');
            return false;
        }
        if (generation.text && generation.inlineBaseText) {
            setNativeSaveStatus('请先确认或撤回生成结果，再排版', 'warn');
            return false;
        }

        const savedScrollTop = editor.scrollTop;
        const savedCursor = Number(editor.selectionStart) || 0;
        const oldLength = (editor.value || '').length;
        const bounds = nativeFormatSelectionBounds(editor);
        const source = (editor.value || '').slice(bounds.start, bounds.end);
        if (!String(source).trim()) {
            setNativeSaveStatus('没有可排版的正文', 'info');
            return false;
        }
        const options = overrideOptions && typeof overrideOptions === 'object'
            ? { ...nativeFormatPrefs, ...overrideOptions }
            : { ...nativeFormatPrefs };
        const result = api.formatManuscript(source, options);
        if (!result.changed) {
            setNativeSaveStatus('当前正文已是排版格式', 'info');
            return false;
        }
        if (!replaceNativeEditorRange(editor, bounds.start, bounds.end, result.text)) {
            setNativeSaveStatus('当前正文已是排版格式', 'info');
            return false;
        }
        const nextSelectionStart = bounds.scoped
            ? bounds.start
            : (oldLength > 0 ? Math.min(result.text.length, Math.round((savedCursor / oldLength) * result.text.length)) : 0);
        const nextSelectionEnd = bounds.scoped ? bounds.start + result.text.length : nextSelectionStart;
        const restoreEditorViewport = () => {
            editor.focus({ preventScroll: true });
            editor.setSelectionRange(nextSelectionStart, nextSelectionEnd);
            editor.scrollTop = savedScrollTop;
        };
        restoreEditorViewport();
        window.requestAnimationFrame(restoreEditorViewport);
        if (typeof flushNativeEditorFields === 'function') flushNativeEditorFields();
        const presetKey = detectFormatPreset(options);
        const presetLabel = FORMAT_PRESET_LABELS[presetKey] || '自定义';
        markNativeDirty(bounds.scoped
            ? `已按「${presetLabel}」排版选区 ${result.paragraphCount} 段（可 Ctrl+Z 撤销），未保存`
            : `已按「${presetLabel}」排版 ${result.paragraphCount} 段（可 Ctrl+Z 撤销），未保存`);
        if (nativeEditorState.searchQuery && nativeEditorState.searchQuery.trim() && typeof updateNativeSearchMatchState === 'function') {
            updateNativeSearchMatchState();
        }
        if (typeof renderNativeRewrite === 'function') renderNativeRewrite();
        return true;
    }

    function bindNativeManuscriptFormat() {
        if (bindNativeManuscriptFormat.bound) return;
        bindNativeManuscriptFormat.bound = true;
        loadNativeFormatPrefs();
        document.querySelectorAll('[data-native-format-manuscript]').forEach((button) => {
            button.addEventListener('click', () => {
                applyNativeManuscriptFormat();
            });
        });
        document.querySelectorAll('[data-native-format-preset]').forEach((button) => {
            button.addEventListener('click', () => {
                const key = button.dataset.nativeFormatPreset;
                const presets = nativeManuscriptFormatApi()?.FORMAT_PRESETS;
                const spec = presets && presets[key];
                if (!spec) return;
                nativeFormatPrefs = { ...nativeFormatPrefs, indent: spec.indent, blankLines: spec.blankLines };
                saveNativeFormatPrefs();
                syncNativeFormatControls();
            });
        });
        const bindCheck = (selector, updater) => {
            const el = document.querySelector(selector);
            if (!el) return;
            el.addEventListener('change', () => {
                updater(el);
                saveNativeFormatPrefs();
                syncNativeFormatControls();
            });
        };
        bindCheck('[data-native-format-indent]', (el) => { nativeFormatPrefs.indent = el.checked; });
        bindCheck('[data-native-format-blank-lines]', (el) => { nativeFormatPrefs.blankLines = el.checked ? 1 : 0; });
        bindCheck('[data-native-format-punctuation]', (el) => { nativeFormatPrefs.punctuation = el.checked; });
        bindCheck('[data-native-format-unwrap]', (el) => { nativeFormatPrefs.unwrap = el.checked; });
        bindCheck('[data-native-format-quote-style]', (el) => {
            nativeFormatPrefs.quoteStyle = ['keep', 'curly', 'corner'].includes(el.value) ? el.value : 'keep';
        });
        if (typeof renderNativeEditor === 'function') {
            const previous = renderNativeEditor;
            renderNativeEditor = function renderNativeEditorWithFormatButtons() {
                previous();
                syncNativeFormatButtons();
            };
        }
        syncNativeFormatControls();
        syncNativeFormatButtons();
    }

    window.getNativeFormatPrefs = () => ({ ...nativeFormatPrefs });
    window.syncNativeFormatControls = syncNativeFormatControls;
