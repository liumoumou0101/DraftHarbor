/* global buildNativeRevisionContextSections */
(function () {
    const LETTERS = ['A', 'B', 'C', 'D'];
    const CACHE_KEY = 'draftharbor:writerConceiveCache:v1';
    const MAX_CACHED_SCENES = 30;

    function readCache() {
        try {
            const raw = window.localStorage && window.localStorage.getItem(CACHE_KEY);
            const parsed = raw ? JSON.parse(raw) : {};
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch (_) {
            return {};
        }
    }

    function writeCache(map) {
        try {
            if (!window.localStorage) return;
            const entries = Object.entries(map)
                .sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0))
                .slice(0, MAX_CACHED_SCENES);
            window.localStorage.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
        } catch (_) { /* Persistence is optional if storage is unavailable. */ }
    }

    function cacheKey(projectId, sceneId) {
        return projectId && sceneId ? `${projectId}::${sceneId}` : '';
    }

    function loadCachedScene(projectId, sceneId) {
        const key = cacheKey(projectId, sceneId);
        if (!key) return null;
        const entry = readCache()[key];
        if (!entry || !Array.isArray(entry.options) || !entry.options.length) return null;
        const validOptions = entry.options
            .filter(item => item && typeof item.title === 'string' && typeof item.prompt === 'string' && item.prompt.trim())
            .map(item => ({ title: item.title, focus: typeof item.focus === 'string' ? item.focus : '', prompt: item.prompt }));
        if (!validOptions.length) return null;
        const selected = Number.isInteger(entry.selected) && entry.selected >= 0 && entry.selected < validOptions.length
            ? entry.selected : 0;
        return { options: validOptions, selected };
    }

    function saveCachedScene(projectId, sceneId, options, selected) {
        const key = cacheKey(projectId, sceneId);
        if (!key) return;
        const map = readCache();
        if (!options.length) delete map[key];
        else map[key] = { options, selected, updatedAt: Date.now() };
        writeCache(map);
    }

    function parseJsonPayload(output) {
        const raw = String(output || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
        try {
            return JSON.parse(raw);
        } catch (_) {
            const objectMatch = raw.match(/\{[\s\S]*\}/);
            if (objectMatch) {
                try { return JSON.parse(objectMatch[0]); } catch (_inner) { /* try array fallback */ }
            }
            const arrayMatch = raw.match(/\[[\s\S]*\]/);
            if (arrayMatch) {
                try { return JSON.parse(arrayMatch[0]); } catch (_inner) { /* fall through */ }
            }
            return null;
        }
    }

    function readPromptOptions(output) {
        const invalid = () => new Error('模型未返回多份互异的写作提示词，请重试。');
        const parsed = parseJsonPayload(output);
        if (!parsed) throw invalid();
        const items = Array.isArray(parsed) ? parsed : (parsed.prompts || parsed.directions);
        if (!Array.isArray(items) || items.length < 2) throw invalid();
        const normalized = items.slice(0, 4).map((item, index) => ({
            title: typeof item?.title === 'string' ? item.title.trim() : `方案 ${LETTERS[index] || index + 1}`,
            focus: typeof item?.focus === 'string' ? item.focus.trim() : '',
            prompt: typeof item?.prompt === 'string' ? item.prompt.trim()
                : (typeof item?.description === 'string' ? item.description.trim() : '')
        })).filter(item => item.title && item.prompt);
        if (normalized.length < 2) throw invalid();
        const promptKeys = normalized.map(item => item.prompt.replace(/\s+/g, ' ').toLowerCase());
        if (new Set(promptKeys).size !== normalized.length) throw invalid();
        return normalized;
    }

    function buildPrompt(scene, manuscript, question) {
        const sections = [];
        if (typeof buildNativeRevisionContextSections === 'function') {
            sections.push(...buildNativeRevisionContextSections(
                scene,
                [question, manuscript.slice(-2000)].filter(Boolean).join('\n\n'),
                { maxChars: 4500, recentSceneLimit: 4 }
            ));
        } else {
            const chapter = currentNativeChapter(scene);
            const fallback = [
                chapter?.title && `章节：${chapter.title}`,
                scene.title && `场景：${scene.title}`,
                (scene.povCharacter || scene.pov) && `视角人物：${scene.povCharacter || scene.pov}`,
                chapter?.summary && !chapter.summaryStale && `章节摘要：${chapter.summary}`,
                scene.summary && `${scene.summaryStale ? '待更新的场景摘要（仅供参考）' : '场景摘要'}：${scene.summary}`
            ].filter(Boolean).join('\n\n');
            if (fallback) sections.push(fallback);
        }
        if (manuscript.trim()) {
            sections.push(`当前场景正文末尾：\n${manuscript.slice(-6000)}`);
        }
        sections.push(`作者的构思想法：\n${question || '请根据当前场景自然延伸，构思接下来这一拍的写作提示词。'}`);
        return {
            messages: [
                {
                    role: 'system',
                    content: [
                        '你是小说写作提示词扩写助手。根据作者的粗略想法、现有正文与人物/世界观设定，用简体中文扩写出 3 份不同侧重、可直接交给 AI 写正文的详细写作提示词（节拍脚本）。',
                        '3 份方案应有不同的叙事切入角度（例如：偏动作与冲突推进、偏对话与心理博弈、偏感官氛围与细节铺陈）。',
                        '每份提示词应包含具体可执行的切入动作、人物潜台词或情绪变化、关键细节/障碍与本拍停笔点（约 100~220 字），严格沿用既有设定与人物性格，不直接写成小说正文。',
                        '只返回 JSON 对象，格式为 {"prompts":[{"title":"简短标题","focus":"侧重标签（4~8字）","prompt":"详细可执行的写作提示词"}]}，数组包含 3 项。'
                    ].join('\n')
                },
                {
                    role: 'user',
                    content: sections.filter(Boolean).join('\n\n')
                }
            ]
        };
    }

    window.bindNativeWriterConceive = function (root, { generateProse, selectDirection, showResults } = {}) {
        const find = name => root.querySelector(`[data-native-conceive-${name}]`);
        const input = find('input');
        const generate = find('generate');
        const status = find('status');
        const results = find('results');
        const editorWrap = find('editor-wrap');
        const promptEditor = find('editor');
        const focusBadge = find('focus');
        const apply = find('apply');
        const refresh = find('refresh');
        const cancel = find('cancel');
        if (!input || !generate || !status || !results || !apply) return { sync() {} };
        const manuscriptEditor = root.querySelector('[data-native-scene-editor]');

        let snapshot = null;
        let projectId = '';
        let sceneId = '';
        let request = null;
        let options = [];
        let tabButtons = [];
        let selected = -1;
        let hasFeedback = false;
        const active = () => root.dataset.deskMode === 'conceive';
        const manuscript = () => manuscriptEditor?.value ?? nativeSceneContent(sceneId);
        const current = () => nativeEditorState.snapshot === snapshot
            && (nativeEditorState.snapshot?.project?.id || '') === projectId
            && (currentNativeScene()?.id || '') === sceneId;
        const proseBusy = () => !!(nativeEditorState.generation?.inProgress || window.NativeRevisionBatches?.busy());

        function setStatus(message, tone = 'info') {
            hasFeedback = true;
            if (status.textContent !== message) status.textContent = message;
            status.dataset.tone = tone;
        }

        function currentPromptText() {
            const option = options[selected];
            if (!option) return '';
            return (promptEditor ? promptEditor.value : option.prompt).trim();
        }

        function syncSelectedEditor() {
            const option = options[selected];
            if (editorWrap) editorWrap.hidden = !option;
            if (focusBadge) focusBadge.textContent = option?.focus || '';
            if (promptEditor) {
                const nextValue = option ? option.prompt : '';
                if (promptEditor.value !== nextValue) promptEditor.value = nextValue;
            }
            tabButtons.forEach((button, index) => {
                button.setAttribute('aria-pressed', String(index === selected));
            });
        }

        function renderOptions() {
            const document = root.ownerDocument;
            tabButtons = [];
            const nodes = options.map((option, index) => {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'writer-desk-conceive-tab';
                button.setAttribute('aria-pressed', String(index === selected));
                const title = document.createElement('strong');
                title.textContent = `方案 ${LETTERS[index] || index + 1} · ${option.title}`;
                button.append(title);
                if (option.focus) {
                    const focus = document.createElement('span');
                    focus.textContent = option.focus;
                    button.append(focus);
                }
                button.addEventListener('click', () => {
                    if (tabButtons[index] !== button || !active() || !current() || request) return;
                    selected = index;
                    syncSelectedEditor();
                    saveCachedScene(projectId, sceneId, options, selected);
                    syncControls();
                });
                tabButtons.push(button);
                return button;
            });
            results.replaceChildren(...nodes);
            syncSelectedEditor();
        }

        function syncControls() {
            const enabled = active() && !!sceneId && !request;
            const hasSceneContext = !!sceneId && !!(manuscript().trim() || currentNativeScene()?.summary?.trim());
            const canExpand = enabled && !!(input.value.trim() || hasSceneContext);
            generate.disabled = !canExpand;
            apply.disabled = !enabled || proseBusy() || !currentPromptText();
            if (refresh) {
                refresh.hidden = !options.length;
                refresh.disabled = !canExpand;
            }
            if (promptEditor) promptEditor.disabled = !enabled || !options[selected];
            for (const button of tabButtons) button.disabled = !enabled;
            results.setAttribute('aria-busy', request ? 'true' : 'false');
            if (cancel) cancel.hidden = !active() || !request;
            if (!hasFeedback) {
                const guidance = !sceneId ? '请先选择一个场景。' : hasSceneContext
                    ? '输入粗略想法，或直接基于当前场景扩写 3 份写作提示词。'
                    : '当前场景还没有正文或摘要，先写下想扩写的想法。';
                if (status.textContent !== guidance) status.textContent = guidance;
                status.dataset.tone = 'info';
            }
        }

        function stop() {
            const pending = request;
            request = null;
            pending?.abort();
        }

        function sync() {
            if (!current()) {
                stop();
                snapshot = nativeEditorState.snapshot;
                projectId = snapshot?.project?.id || '';
                sceneId = currentNativeScene()?.id || '';
                const cached = loadCachedScene(projectId, sceneId);
                options = cached ? cached.options : [];
                selected = cached ? cached.selected : -1;
                renderOptions();
                if (cached) {
                    setStatus('已恢复本场景上次扩写的提示词方案，可直接微调或生成正文。', 'info');
                } else {
                    hasFeedback = false;
                }
            } else if (!active() && request) {
                stop();
                setStatus('已取消提示词扩写。');
            }
            syncControls();
        }

        async function runExpand() {
            sync();
            if (generate.disabled) return;
            const scene = currentNativeScene();
            const prompt = buildPrompt(scene, manuscript(), input.value.trim());
            const pending = new AbortController();
            request = pending;
            const ownsRequest = () => request === pending && active() && current();
            setStatus('正在结合当前设定与正文扩写 3 份写作提示词…');
            syncControls();
            try {
                showResults?.();
                if (settingsState.loading && settingsState.loadPromise) {
                    await settingsState.loadPromise.catch(() => null);
                } else if (!settingsState.runtimeProvider) {
                    await loadSettings();
                }
                if (!ownsRequest()) return;
                let output = '';
                await streamDesktopGeneration(prompt, (token, meta) => {
                    if (!meta || meta.type === 'content') output += token;
                }, {
                    ...nativeGenerationConfig(pending.signal),
                    taskKind: 'workflow-json',
                    directiveStackMode: 'scoped'
                });
                if (!ownsRequest()) return;
                options = readPromptOptions(output);
                selected = 0;
                renderOptions();
                saveCachedScene(projectId, sceneId, options, selected);
                setStatus('选择一份方案并可微调细节，再直接生成正文。', 'ok');
            } catch (error) {
                if (!ownsRequest()) return;
                if (error?.name === 'AbortError') setStatus('已取消提示词扩写。');
                else setStatus(error?.message || '提示词扩写失败，请重试。', 'error');
            } finally {
                if (request === pending) {
                    request = null;
                    sync();
                }
            }
        }

        generate.addEventListener('click', runExpand);
        refresh?.addEventListener('click', runExpand);
        cancel?.addEventListener('click', () => {
            if (!request) return;
            stop();
            setStatus('已取消提示词扩写。');
            sync();
        });
        promptEditor?.addEventListener('input', () => {
            if (options[selected]) {
                options[selected].prompt = promptEditor.value;
                saveCachedScene(projectId, sceneId, options, selected);
            }
            syncControls();
        });
        promptEditor?.addEventListener('keydown', (event) => {
            if (!(event.ctrlKey || event.metaKey) || event.key !== 'Enter') return;
            event.preventDefault();
            if (!apply.disabled) apply.click();
        });
        apply.addEventListener('click', () => {
            sync();
            if (apply.disabled) return;
            const promptText = currentPromptText();
            if (!promptText) return;
            if (typeof generateProse === 'function') generateProse(promptText);
            else selectDirection?.(promptText);
        });
        input.addEventListener('input', sync);
        input.addEventListener('keydown', (event) => {
            if (!(event.ctrlKey || event.metaKey) || event.key !== 'Enter') return;
            event.preventDefault();
            if (!generate.disabled) runExpand();
        });
        sync();
        return { sync, hasOptions: () => options.length > 0, isBusy: () => !!request };
    };
})();
