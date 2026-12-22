/* global nativeSelectionTargetStable, rememberNativeGenerationAcceptance */
(function () {
    const COUNT_KEY = 'draftharbor:desktop:revisionCandidateCount';
    const LETTERS = ['A', 'B', 'C', 'D'];
    const STATUS_LABELS = { queued: '等待中', running: '生成中', succeeded: '完成', failed: '失败', cancelled: '已停止' };
    const VARIATIONS = [
        '采用贴近原文的自然表达。',
        '在保持原意的前提下，尝试另一种自然的句式。',
        '在保持原意的前提下，尝试另一种自然的叙述节奏。',
        '在保持原意的前提下，尝试另一种准确、流畅的措辞。'
    ];
    const CONFIG_FIELDS = ['mode', 'provider', 'profileId', 'model', 'enableThinking', 'temperature', 'maxTokens',
        'useProviderDefaults', 'includeUsage', 'taskKind', 'directiveStackMode', 'directiveStack', 'projectDirectiveStack', 'globalPrompt'];

    function copy(value) { return JSON.parse(JSON.stringify(value)); }
    function countValue(value) { return Math.max(1, Math.min(4, Math.round(Number(value) || 3))); }
    function makeId() { return `revision-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`; }
    function publicConfig(config) {
        return Object.fromEntries(CONFIG_FIELDS.filter(key => config[key] !== undefined).map(key => [key, copy(config[key])]));
    }
    function targetValid(target) {
        return target && Number.isInteger(target.start) && Number.isInteger(target.end) && target.start >= 0
            && target.end > target.start && typeof target.baseText === 'string' && target.end <= target.baseText.length
            && target.baseText.slice(target.start, target.end) === target.selectedText;
    }
    function candidatePrompt(group, index) {
        const messages = copy(group.prompt.messages);
        messages.push({ role: 'user', content: `这是同一修订要求下的独立候选 ${LETTERS[index]}。${VARIATIONS[index]}优先满足原修订要求，保持事实、人物与含义，只输出替换选区的正文。` });
        return { messages, asString() { return this.messages.map(message => `<|im_start|>${message.role}\n${message.content}<|im_end|>`).join('\n'); } };
    }

    function tokenizeForDiff(value, clauseMode = false) {
        const source = String(value || '');
        if (!source) return [];
        if (clauseMode) return source.match(/[^。！？；\n]+[。！？；\n]*|[。！？；\n]+/g) || [source];
        return source.match(/\s+|[A-Za-z0-9_]+|[\u4e00-\u9fff]|[^\sA-Za-z0-9_\u4e00-\u9fff]/g) || [source];
    }
    function pushSegment(list, type, value) {
        if (!value) return;
        const last = list[list.length - 1];
        if (last && last.type === type) last.text += value;
        else list.push({ type, text: value });
    }
    function computeTextDiff(leftText, rightText) {
        const left = String(leftText || '');
        const right = String(rightText || '');
        if (left === right) return left ? [{ type: 'same', text: left }] : [];
        let a = tokenizeForDiff(left, false);
        let b = tokenizeForDiff(right, false);
        let prefix = 0;
        while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
        let suffix = 0;
        while (suffix < a.length - prefix && suffix < b.length - prefix
            && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
        let aMid = a.slice(prefix, a.length - suffix);
        let bMid = b.slice(prefix, b.length - suffix);
        let prefixText = a.slice(0, prefix).join('');
        let suffixText = suffix ? a.slice(a.length - suffix).join('') : '';
        if (aMid.length * bMid.length > 250000) {
            a = tokenizeForDiff(aMid.join(''), true);
            b = tokenizeForDiff(bMid.join(''), true);
            aMid = a;
            bMid = b;
        }
        const segments = [];
        pushSegment(segments, 'same', prefixText);
        if (aMid.length * bMid.length > 250000) {
            pushSegment(segments, 'del', aMid.join(''));
            pushSegment(segments, 'add', bMid.join(''));
        } else {
            const m = aMid.length;
            const n = bMid.length;
            const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
            for (let i = m - 1; i >= 0; i--) {
                for (let j = n - 1; j >= 0; j--) {
                    dp[i][j] = aMid[i] === bMid[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
                }
            }
            let i = 0;
            let j = 0;
            while (i < m && j < n) {
                if (aMid[i] === bMid[j]) {
                    pushSegment(segments, 'same', aMid[i]);
                    i++;
                    j++;
                } else if (dp[i + 1][j] >= dp[i][j + 1]) {
                    pushSegment(segments, 'del', aMid[i]);
                    i++;
                } else {
                    pushSegment(segments, 'add', bMid[j]);
                    j++;
                }
            }
            while (i < m) pushSegment(segments, 'del', aMid[i++]);
            while (j < n) pushSegment(segments, 'add', bMid[j++]);
        }
        pushSegment(segments, 'same', suffixText);
        return segments;
    }

    window.bindNativeWriterRevisionBatches = function (root, { showResults, onChange } = {}) {
        const find = name => root.querySelector(`[data-native-revision-batch-${name}]`);
        const ui = Object.fromEntries(['host', 'title', 'status', 'count', 'tabs', 'body', 'reasoning', 'reasoning-text',
            'previous', 'next', 'group-label', 'retry', 'regenerate', 'stop', 'accept', 'close', 'compare', 'compare-dialog',
            'compare-reference', 'compare-candidate', 'compare-diff', 'compare-stats',
            'compare-left', 'compare-right', 'compare-title', 'compare-close'].map(name => [name, find(name)]));
        const main = root.querySelector('[data-native-start-rewrite]');
        const stores = new Map();
        let owner = null;
        let ownerProjectId = '';
        let sceneId = '';
        let preparation = null;
        let count = 3;
        let message = '';
        try { count = countValue(window.localStorage.getItem(COUNT_KEY)); } catch (_) { /* Preferences are optional. */ }

        const projectIdOf = snapshot => snapshot?.project?.id || '';
        const store = () => stores.get(nativeEditorState.snapshot)?.get(projectIdOf(nativeEditorState.snapshot));
        const groups = () => store()?.groups || [];
        const active = () => groups()[store()?.index] || null;
        const running = candidate => candidate.status === 'running' || candidate.status === 'queued';
        const groupBusy = group => !!group && group.candidates.some(running);
        const busy = () => (!!preparation && preparation.snapshot === nativeEditorState.snapshot) || groups().some(groupBusy);
        const nativePending = () => {
            const generation = nativeEditorState.generation || {};
            return generation.inProgress || generation.text || generation.pendingSceneId || generation.selectionTarget;
        };
        const stable = group => !!group && !group.closed && !group.applied && targetValid(group.target) && nativeSelectionTargetStable(group.target);
        const chosen = group => group && group.candidates[group.selectedIndex];
        const currentProject = group => nativeEditorState.snapshot === group.target.snapshot
            && projectIdOf(group.target.snapshot) === group.target.projectId;

        function text(element, value) { if (element && element.textContent !== value) element.textContent = value; }
        function feedback(value) { message = value; setNativeSaveStatus(value, 'info'); }
        function signature() {
            const elements = nativeEditorElements();
            const rewrite = nativeEditorState.rewrite || {};
            return JSON.stringify([elements.rewriteInstruction?.value || '', elements.rewritePreset?.value || rewrite.preset || '',
                rewrite.savedPromptId || '', rewrite.rewriteContextChars]);
        }
        function notify() {
            render();
            onChange?.();
        }

        function metadata(group, candidate, status) {
            const target = group.target;
            return {
                schemaVersion: 1, batchId: group.id, candidateId: candidate.id, candidateIndex: candidate.index,
                count: group.count, attempt: candidate.attempt, instruction: group.instruction, status, selectedIndex: group.selectedIndex,
                complete: status === 'succeeded', applied: group.applied, closed: group.closed,
                target: { projectId: target.projectId, sceneId: target.sceneId, start: target.start, end: target.end,
                    selectedText: target.selectedText, baseText: target.baseText, snapshotText: target.snapshotText },
                prompt: copy(group.prompt), signature: group.signature, config: publicConfig(group.config || group.savedConfig || {})
            };
        }

        function saveAttempt(group, candidate, result) {
            const historyApi = window.DraftHarborAITaskHistory;
            const record = result.record && historyApi
                ? historyApi.toLegacyGenerationRecord(result.record, { sceneId: group.target.sceneId, task: 'rewrite', beat: group.instruction })
                : { id: makeId(), projectId: group.target.projectId, sceneId: group.target.sceneId, task: 'rewrite',
                    beat: group.instruction, resultText: candidate.text || '', reasoning: candidate.reasoning || '',
                    provider: group.config?.provider || group.savedConfig?.provider || '', model: group.config?.model || group.savedConfig?.model || '',
                    usage: candidate.usage || null, finishReason: candidate.finishReason || '',
                    messages: candidatePrompt(group, candidate.index).messages, error: result.error || null, createdAt: new Date().toISOString() };
            record.revisionBatch = metadata(group, candidate, result.status);
            const snapshot = group.target.snapshot;
            group.records.push(record);
            if (projectIdOf(snapshot) === group.target.projectId) {
                snapshot.promptHistory = snapshot.promptHistory || [];
                snapshot.promptHistory.push(record);
            }
            candidate.lastRecord = record;
            if (result.status === 'succeeded') candidate.record = record;
            if (currentProject(group)) markNativeDirty('修订候选已存入历史');
            return record;
        }

        function saveGroupState(group) {
            for (const record of group.records) {
                if (record.revisionBatch?.batchId === group.id) {
                    record.revisionBatch.applied = group.applied;
                    record.revisionBatch.closed = group.closed;
                    record.revisionBatch.selectedIndex = group.selectedIndex;
                }
            }
            if (currentProject(group)) markNativeDirty('修订候选状态已保存');
        }

        function newCandidate(index) {
            return { id: `candidate-${LETTERS[index]}`, index, status: 'queued', text: '', reasoning: '', error: '',
                attempt: 1, complete: false, record: null, job: null };
        }

        function restore(snapshot) {
            const restored = { groups: [], index: -1 };
            const byId = new Map();
            for (const record of snapshot?.promptHistory || []) {
                const saved = record.revisionBatch;
                if (!saved?.batchId || !targetValid(saved.target) || !Array.isArray(saved.prompt?.messages)) continue;
                let group = byId.get(saved.batchId);
                if (!group) {
                    const size = countValue(saved.count);
                    group = { id: saved.batchId, target: { ...copy(saved.target), snapshot }, prompt: copy(saved.prompt),
                        instruction: saved.instruction || '', signature: saved.signature || '', count: size,
                        candidates: Array.from({ length: size }, (_, index) => ({ ...newCandidate(index), status: 'cancelled' })),
                        selectedIndex: Math.max(0, Math.min(size - 1, Number(saved.selectedIndex) || 0)), records: [],
                        config: null, savedConfig: saved.config || {}, applied: !!saved.applied, closed: !!saved.closed };
                    byId.set(group.id, group);
                    restored.groups.push(group);
                }
                const candidate = group.candidates[saved.candidateIndex];
                group.records.push(record);
                if (Number.isInteger(saved.selectedIndex) && saved.selectedIndex >= 0 && saved.selectedIndex < group.count) {
                    group.selectedIndex = saved.selectedIndex;
                }
                if (!candidate || Number(saved.attempt) < candidate.attempt) continue;
                candidate.id = saved.candidateId || candidate.id;
                candidate.attempt = Number(saved.attempt) || 1;
                candidate.status = ['succeeded', 'failed', 'cancelled'].includes(saved.status) ? saved.status : 'cancelled';
                candidate.error = record.error?.message || '';
                candidate.lastRecord = record;
                if (saved.status === 'succeeded' && record.resultText) {
                    candidate.complete = true;
                    candidate.text = record.resultText;
                    candidate.reasoning = record.reasoning || '';
                    candidate.record = record;
                } else if (!candidate.complete) {
                    candidate.text = record.resultText || '';
                    candidate.reasoning = record.reasoning || '';
                }
                group.applied = !!saved.applied;
                group.closed = !!saved.closed;
            }
            if (!stores.has(snapshot)) stores.set(snapshot, new Map());
            stores.get(snapshot).set(projectIdOf(snapshot), restored);
            return restored;
        }

        function stopGroup(group) {
            if (!groupBusy(group)) return false;
            for (const candidate of group.candidates.filter(running)) {
                const job = candidate.job;
                candidate.job = null;
                job?.controller.abort();
                candidate.status = 'cancelled';
                candidate.error = '已停止本次生成。';
                saveAttempt(group, candidate, { status: 'cancelled', error: { code: 'aborted', message: candidate.error } });
                if (job?.previous?.complete) Object.assign(candidate, job.previous, { status: 'cancelled', error: candidate.error });
            }
            return true;
        }

        function getFrozenConfig(group) {
            if (group.config) return group.config;
            const config = nativeGenerationConfig();
            const saved = group.savedConfig;
            if (['provider', 'profileId', 'model'].some(key => (config[key] || '') !== (saved[key] || ''))) {
                throw new Error('写作模型已变化，请按当前设置生成新一组修订稿。');
            }
            group.config = { ...config, ...copy(saved) };
            return group.config;
        }

        function pump(group) {
            if (group.applied || group.closed || !currentProject(group)
                || currentNativeScene()?.id !== group.target.sceneId) return;
            while (group.candidates.filter(candidate => candidate.status === 'running').length < 2) {
                const candidate = group.candidates.find(item => item.status === 'queued');
                if (!candidate) break;
                runCandidate(group, candidate);
            }
        }

        async function runCandidate(group, candidate) {
            const previous = candidate.complete ? { text: candidate.text, reasoning: candidate.reasoning, complete: true, record: candidate.record } : null;
            const job = { controller: new AbortController(), previous };
            candidate.job = job;
            candidate.status = 'running';
            candidate.text = '';
            candidate.reasoning = '';
            candidate.error = '';
            candidate.complete = false;
            notify();
            const current = () => candidate.job === job && !group.applied && !group.closed
                && currentProject(group) && currentNativeScene()?.id === group.target.sceneId;
            let result;
            try {
                const config = getFrozenConfig(group);
                const task = {
                    projectId: group.target.projectId, domain: 'prose', action: 'rewrite', scope: 'selection',
                    target: { type: 'revision-candidate', id: `${group.id}:${candidate.id}:${candidate.attempt}`, sceneId: group.target.sceneId },
                    instruction: group.instruction, providerProfileId: config.profileId || '', model: config.model || '', outputContract: 'text',
                    beforeSnapshot: { sceneId: group.target.sceneId, selectionStart: group.target.start, selectionEnd: group.target.end, originalText: group.target.selectedText }
                };
                const runner = getNativeAITaskRunner();
                if (!runner) throw new Error('修订生成服务尚未加载，请重新打开作品后再试。');
                result = await runner.run(task, {
                    prompt: candidatePrompt(group, candidate.index), abortController: job.controller,
                    providerConfig: { ...copy(config), signal: job.controller.signal, taskKind: 'writer-rewrite' },
                    onToken(state) {
                        if (!current()) return;
                        candidate.text = state.text;
                        candidate.reasoning = state.reasoning;
                        candidate.usage = state.usage;
                        candidate.finishReason = state.finishReason;
                        notify();
                    }
                });
            } catch (error) {
                result = { ok: false, status: error.name === 'AbortError' ? 'cancelled' : 'failed', error: { code: error.code || 'generation_error', message: error.message || String(error) } };
            }
            if (!current()) return;
            candidate.status = result.ok && String(result.text || '').trim() ? 'succeeded' : result.status === 'cancelled' ? 'cancelled' : 'failed';
            candidate.error = candidate.status === 'succeeded' ? '' : result.error?.message || '模型未返回可用的修订稿，请重试。';
            if (result.text !== undefined) candidate.text = result.text;
            if (result.reasoning !== undefined) candidate.reasoning = result.reasoning;
            candidate.complete = candidate.status === 'succeeded';
            saveAttempt(group, candidate, { ...result, status: candidate.status });
            if (!candidate.complete && previous) Object.assign(candidate, previous);
            candidate.job = null;
            pump(group);
            notify();
        }

        function capturePrompt(prior) {
            const elements = nativeEditorElements();
            const editor = elements.editor;
            const focused = root.ownerDocument.activeElement;
            const scrollTop = editor?.scrollTop;
            const scrollLeft = editor?.scrollLeft;
            if (elements.rewriteInstruction) nativeEditorState.rewrite.instruction = elements.rewriteInstruction.value;
            if (elements.rewritePreset) nativeEditorState.rewrite.preset = elements.rewritePreset.value;
            if (prior) {
                const target = prior.target;
                Object.assign(nativeEditorState.rewrite, { selectionSceneId: target.sceneId, selectionProjectId: target.projectId,
                    selectionStart: target.start, selectionEnd: target.end, originalText: target.selectedText,
                    selectionBaseText: target.baseText, selectionInvalidated: false });
                editor.setSelectionRange(target.start, target.end);
            }
            try { return buildNativeRewritePrompt(); }
            finally {
                if (focused && focused !== editor) focused.focus?.({ preventScroll: true });
                if (editor) { editor.scrollTop = scrollTop; editor.scrollLeft = scrollLeft; }
            }
        }

        async function start(options = {}) {
            sync();
            if (busy()) return fail('请先等待修订完成，或停止本组修订。', 'in-progress');
            if (nativePending()) return fail('请先处理当前续写或其他待采纳候选，再生成修订稿。', 'native-pending');
            const snapshot = nativeEditorState.snapshot;
            const requestedProjectId = projectIdOf(snapshot);
            const scene = currentNativeScene();
            const editor = nativeEditorElements().editor;
            if (!snapshot || !scene || !editor) return fail('请先在正文中选中要修订的文字。', 'no-selection');
            const prior = active();
            const usePrior = prior && !prior.closed && !prior.applied && prior.target.sceneId === scene.id;
            if (usePrior && !stable(prior)) return fail('原文已变化，请关闭本组后重新选段。', 'stale-source');
            const baseText = editor.value;
            const pendingPreparation = { snapshot, sceneId: scene.id };
            preparation = pendingPreparation;
            notify();
            try {
                if (settingsState.loading && settingsState.loadPromise) await settingsState.loadPromise;
                else if (!settingsState.runtimeProvider) await loadSettings();
                if (preparation !== pendingPreparation || nativeEditorState.snapshot !== snapshot
                    || projectIdOf(snapshot) !== requestedProjectId || currentNativeScene()?.id !== scene.id) {
                    return { ok: false, reason: 'scene-changed' };
                }
                if (editor.value !== baseText) {
                    return fail('正文或场景已变化，请重新生成。', 'scene-changed');
                }
                if (nativePending()) return fail('请先处理当前续写或其他待采纳候选。', 'native-pending');
                const prompt = options.frozen && usePrior ? prior.prompt : capturePrompt(usePrior ? prior : null);
                if (!prompt?.selection || !Array.isArray(prompt.messages)) return fail('请先在正文中选中要修订的文字。', 'no-selection');
                const target = usePrior ? prior.target : { projectId: snapshot.project?.id || '', sceneId: scene.id, snapshot,
                    snapshotText: snapshot.sceneContents?.[scene.id], baseText, ...copy(prompt.selection) };
                if (!targetValid(target) || !nativeSelectionTargetStable(target)) return fail('原文已变化，请重新选段。', 'stale-source');
                const config = options.frozen && usePrior ? copy(getFrozenConfig(prior)) : copy(nativeGenerationConfig());
                delete config.signal;
                const group = { id: makeId(), target, prompt: { messages: copy(prompt.messages), selection: copy(prompt.selection), instruction: prompt.instruction || '' },
                    instruction: prompt.instruction || '', signature: options.frozen && usePrior ? prior.signature : signature(), count,
                    config, selectedIndex: 0, records: [], candidates: Array.from({ length: count }, (_, index) => newCandidate(index)), applied: false, closed: false };
                const owned = store();
                owned.groups.push(group);
                owned.index = owned.groups.length - 1;
                message = '';
                preparation = null;
                showResults?.();
                pump(group);
                notify();
                return { ok: true, group };
            } catch (error) {
                return fail(error.message || '修订生成失败，请重试。', 'failed');
            } finally {
                if (preparation === pendingPreparation) {
                    preparation = null;
                    notify();
                }
            }
        }

        function fail(value, reason) { feedback(value); notify(); return { ok: false, reason }; }
        function regenerateAll() {
            sync();
            if (!stable(active())) return fail('原文或本组已变化，请重新选段生成修订稿。', 'stale-source');
            return start({ frozen: true });
        }
        function retryCurrent() {
            sync();
            const group = active();
            const candidate = chosen(group);
            if (!candidate || busy()) return fail('请先等待修订完成，或停止正在生成的修订组。', 'in-progress');
            if (nativePending()) return fail('请先处理当前续写或其他待采纳候选。', 'native-pending');
            if (!stable(group)) return fail('原文已变化，无法对本组重新生成。', 'stale-source');
            try { getFrozenConfig(group); } catch (error) { return fail(error.message, 'model-changed'); }
            candidate.attempt += 1;
            candidate.status = 'queued';
            message = '';
            pump(group);
            notify();
            return { ok: true };
        }
        function stop() {
            const group = active();
            if (!stopGroup(group)) return { ok: false };
            message = '已停止本组修订，收到的内容已保留。';
            notify();
            return { ok: true };
        }
        function accept() {
            sync();
            const group = active();
            const candidate = chosen(group);
            if (nativePending()) return fail('请先处理当前续写或其他待采纳候选。', 'native-pending');
            if (!candidate?.complete || !stable(group)) return fail('原文已变化或当前修订稿尚未完成，无法替换。', 'stale-source');
            preparation = null;
            for (const owned of groups()) stopGroup(owned);
            if (!stable(group)) return fail('原文已变化，无法替换。', 'stale-source');
            group.applied = true;
            const editor = nativeEditorElements().editor;
            const target = group.target;
            const replacement = target.baseText.slice(0, target.start) + candidate.text + target.baseText.slice(target.end);
            rememberNativeGenerationAcceptance(editor.value, replacement, target.start, target.end);
            editor.value = replacement;
            editor.setSelectionRange(target.start, target.start + candidate.text.length);
            flushNativeEditorFields();
            Object.assign(nativeEditorState.rewrite, { originalText: '', selectionStart: 0, selectionEnd: 0, selectionBaseText: '', selectionInvalidated: false });
            saveGroupState(group);
            markNativeDirty(`已用修订稿 ${LETTERS[candidate.index]} 替换选中原文`);
            message = '已采纳本组修订稿，可以撤销本次采纳。';
            notify();
            return { ok: true };
        }
        function close() {
            const group = active();
            if (!group) return { ok: false };
            stopGroup(group);
            group.closed = true;
            saveGroupState(group);
            if (ui['compare-dialog']?.open) ui['compare-dialog'].close();
            message = '';
            notify();
            return { ok: true };
        }

        function openHistory(record) {
            sync();
            const saved = record?.revisionBatch;
            if (!saved?.batchId || !targetValid(saved.target) || !Array.isArray(saved.prompt?.messages)) {
                return fail('这条历史缺少修订原文与请求信息，无法作为修订候选打开。', 'invalid-history');
            }
            const owned = store();
            if (!owned) return fail('请先打开作品后查看修订历史。', 'no-project');
            const index = Number(saved.candidateIndex);
            const size = countValue(saved.count);
            if (!Number.isInteger(index) || index < 0 || index >= size) return fail('这条历史的修订稿位置无效。', 'invalid-history');
            const attempt = Number(saved.attempt) || 1;
            const complete = saved.status === 'succeeded' && !!record.resultText;
            let group = owned.groups.find(item => {
                const candidate = item.candidates[index];
                return (item.id === saved.batchId || item.historicalRecordId === record.id) && candidate
                    && candidate.attempt === attempt && candidate.text === (record.resultText || '')
                    && candidate.status === saved.status && candidate.complete === complete
                    && (candidate.lastRecord?.id === record.id || candidate.record?.id === record.id);
            });
            if (!group) {
                group = {
                    id: makeId(), historicalRecordId: record.id, sourceBatchId: saved.batchId,
                    target: { ...copy(saved.target), snapshot: nativeEditorState.snapshot }, prompt: copy(saved.prompt),
                    instruction: saved.instruction || record.beat || '', signature: saved.signature || '', count: size,
                    candidates: Array.from({ length: size }, (_, candidateIndex) => ({ ...newCandidate(candidateIndex), status: 'cancelled' })),
                    selectedIndex: index, records: [], config: null, savedConfig: saved.config || {}, applied: !!saved.applied, closed: false
                };
                Object.assign(group.candidates[index], { id: saved.candidateId || group.candidates[index].id, attempt,
                    status: ['succeeded', 'failed', 'cancelled'].includes(saved.status) ? saved.status : 'cancelled',
                    complete, text: record.resultText || '', reasoning: record.reasoning || '',
                    error: record.error?.message || '', record: complete ? record : null, lastRecord: record });
                owned.groups.push(group);
            } else {
                group.closed = false;
                group.selectedIndex = index;
                saveGroupState(group);
            }
            owned.index = owned.groups.indexOf(group);
            message = `历史修订稿 ${LETTERS[index]} · 第 ${attempt} 次生成。${stable(group) ? '' : '原文或场景已变化，可查看与复制。'}`;
            showResults?.();
            notify();
            return { ok: true, group };
        }

        function selectCandidate(group, index) {
            if (!group || !group.candidates[index] || group.selectedIndex === index) return;
            group.selectedIndex = index;
            message = '';
            saveGroupState(group);
            notify();
        }

        function renderDiffColumn(element, segments, mode, rawText) {
            if (!element) return;
            const doc = root.ownerDocument;
            const nodes = [];
            for (const seg of segments) {
                if (mode === 'left' && seg.type === 'add') continue;
                if (mode === 'right' && seg.type === 'del') continue;
                const tag = seg.type === 'del' ? 'del' : seg.type === 'add' ? 'ins' : 'span';
                const node = doc.createElement(tag);
                if (seg.type === 'del') node.className = 'writer-diff-del';
                else if (seg.type === 'add') node.className = 'writer-diff-add';
                node.textContent = seg.text;
                nodes.push(node);
            }
            if (typeof element.replaceChildren === 'function') element.replaceChildren(...nodes);
            if (element.nodeType !== 1) element.textContent = rawText;
        }

        function renderCompare() {
            const group = active();
            const candidate = chosen(group);
            if (!group || !candidate) return;
            const reference = ui['compare-reference']?.value || 'original';
            if (ui['compare-candidate']) {
                ui['compare-candidate'].value = LETTERS[candidate.index];
                for (const option of ui['compare-candidate'].options || []) {
                    option.disabled = LETTERS.indexOf(option.value) >= group.count;
                    option.hidden = option.disabled;
                }
            }
            const index = LETTERS.indexOf(reference);
            const leftReady = index < 0 || !!group.candidates[index]?.text;
            const rightReady = !!candidate.text;
            const left = index < 0 ? group.target.selectedText : group.candidates[index]?.text || '该修订稿尚未生成。';
            const right = candidate.text || '该修订稿尚未生成。';
            const highlight = ui['compare-diff'] ? ui['compare-diff'].checked !== false : true;
            if (highlight && leftReady && rightReady) {
                const segments = computeTextDiff(left, right);
                const deletedChars = segments.filter(s => s.type === 'del').reduce((sum, s) => sum + s.text.length, 0);
                const addedChars = segments.filter(s => s.type === 'add').reduce((sum, s) => sum + s.text.length, 0);
                renderDiffColumn(ui['compare-left'], segments, 'left', left);
                renderDiffColumn(ui['compare-right'], segments, 'right', right);
                text(ui['compare-stats'], deletedChars || addedChars ? `删 ${deletedChars} 字 / 增 ${addedChars} 字` : '两份内容完全一致');
            } else {
                text(ui['compare-left'], left);
                text(ui['compare-right'], right);
                text(ui['compare-stats'], '');
            }
            text(ui['compare-title'], `${index < 0 ? '选中原文' : `修订稿 ${reference}`} 与修订稿 ${LETTERS[candidate.index]}`);
        }

        function render() {
            const group = active();
            const candidate = chosen(group);
            const all = groups();
            const index = store()?.index ?? -1;
            if (ui.count && ui.count.value !== String(count)) ui.count.value = String(count);
            const canUse = stable(group) && !nativePending();
            if (main) {
                const editor = nativeEditorElements().editor;
                const rewrite = nativeEditorState.rewrite || {};
                const selected = !!editor && (editor.selectionEnd > editor.selectionStart || rewrite.originalText);
                main.disabled = busy() || !!nativePending() || !(canUse || selected);
                text(main, `${group && !group.applied && !group.closed && signature() !== group.signature ? '按新要求生成' : '生成'} ${count} 份修订稿`);
            }
            text(ui.title, group ? `修订候选 · ${group.count} 份` : '修订候选');
            text(ui['group-label'], group ? `第 ${index + 1} / ${all.length} 组` : '尚无修订候选');
            const completed = group?.candidates.filter(item => item.complete).length || 0;
            const pending = group?.candidates.filter(running).length || 0;
            const groupStatus = group?.applied ? '本组已采纳。' : group && !stable(group) ? '原文或场景已变化，本组可查看，无法直接替换。'
                : pending ? `已完成 ${completed} / ${group.count} 份，可先选择已完成的修订稿。` : group ? '选择一份修订稿后替换选中原文。' : '';
            const candidateError = candidate?.error && !running(candidate)
                ? `修订稿 ${LETTERS[candidate.index]}：${candidate.error}${candidate.complete ? ' 上一版仍可采纳。' : ''}` : '';
            text(ui.status, message || candidateError || groupStatus);
            if (ui.previous) ui.previous.disabled = index <= 0;
            if (ui.next) ui.next.disabled = index < 0 || index >= all.length - 1;
            if (ui.retry) ui.retry.disabled = !canUse || !candidate || busy();
            if (ui.regenerate) ui.regenerate.disabled = !canUse || busy();
            if (ui.stop) { ui.stop.disabled = !groupBusy(group); ui.stop.hidden = !groupBusy(group); }
            if (ui.accept) ui.accept.disabled = !canUse || !candidate?.complete;
            if (ui.close) ui.close.disabled = !group;
            if (ui.compare) ui.compare.disabled = !candidate?.text;
            text(ui.retry, `重新生成修订稿 ${LETTERS[candidate?.index || 0]}`);
            text(ui.regenerate, `重新生成全部修订稿（${count} 份）`);
            text(ui.accept, `用修订稿 ${LETTERS[candidate?.index || 0]} 替换选中原文`);
            text(ui.stop, '停止本组修订');
            text(ui.close, '关闭本组修订');
            text(ui.body, candidate?.text || (candidate?.status === 'queued' ? '等待生成…' : candidate?.status === 'running' ? '正在生成…' : candidate?.error || ''));
            text(ui['reasoning-text'], candidate?.reasoning || '本次没有返回思考内容。');
            if (ui.reasoning) ui.reasoning.hidden = !candidate?.reasoning;
            if (ui.tabs) {
                const key = group ? `${group.id}:${group.selectedIndex}:${group.candidates.map(item => `${item.status}:${item.complete}`).join(',')}` : '';
                if (ui.tabs.dataset.renderKey !== key) {
                    ui.tabs.dataset.renderKey = key;
                    const buttons = (group?.candidates || []).map(item => {
                        const button = root.ownerDocument.createElement('button');
                        button.type = 'button';
                        const label = `修订稿 ${LETTERS[item.index]}`;
                        const status = `${STATUS_LABELS[item.status]}${item.complete && item.status !== 'succeeded' ? '，保留上版' : ''}`;
                        button.textContent = `${label}\n${status}`;
                        button.setAttribute('aria-label', `${label}，${status}`);
                        button.setAttribute('aria-pressed', String(group.selectedIndex === item.index));
                        button.addEventListener('click', () => selectCandidate(group, item.index));
                        return button;
                    });
                    ui.tabs.replaceChildren(...buttons);
                }
            }
            if (ui['compare-dialog']?.open) renderCompare();
        }

        function sync() {
            const snapshot = nativeEditorState.snapshot;
            const nextProjectId = projectIdOf(snapshot);
            const nextScene = currentNativeScene()?.id || '';
            let mutated = false;
            if (snapshot !== owner || nextProjectId !== ownerProjectId || nextScene !== sceneId) {
                preparation = null;
                for (const group of stores.get(owner)?.get(ownerProjectId)?.groups || []) mutated = stopGroup(group) || mutated;
                owner = snapshot;
                ownerProjectId = nextProjectId;
                sceneId = nextScene;
                const owned = store() || restore(snapshot);
                owned.index = owned.groups.findLastIndex(group => group.target.sceneId === sceneId && !group.closed);
                message = '';
                mutated = true;
                if (ui['compare-dialog']?.open) ui['compare-dialog'].close();
            }
            render();
            if (mutated) onChange?.();
        }

        function navigate(delta) {
            const owned = store();
            if (!owned) return;
            const index = Math.max(0, Math.min(owned.groups.length - 1, owned.index + delta));
            if (index === owned.index || index < 0) return;
            owned.index = index;
            active().closed = false;
            message = '';
            showResults?.();
            notify();
        }

        ui.count?.addEventListener('change', () => {
            count = countValue(ui.count.value);
            try { window.localStorage.setItem(COUNT_KEY, String(count)); } catch (_) { /* Preferences are optional. */ }
            notify();
        });
        ui.previous?.addEventListener('click', () => navigate(-1));
        ui.next?.addEventListener('click', () => navigate(1));
        ui.retry?.addEventListener('click', retryCurrent);
        ui.regenerate?.addEventListener('click', regenerateAll);
        ui.stop?.addEventListener('click', stop);
        ui.accept?.addEventListener('click', accept);
        ui.close?.addEventListener('click', close);
        ui.compare?.addEventListener('click', () => { renderCompare(); if (ui['compare-dialog'] && !ui['compare-dialog'].open) ui['compare-dialog'].showModal(); });
        ui['compare-reference']?.addEventListener('change', renderCompare);
        ui['compare-candidate']?.addEventListener('change', () => selectCandidate(active(), LETTERS.indexOf(ui['compare-candidate'].value)));
        ui['compare-diff']?.addEventListener('change', renderCompare);
        ui['compare-close']?.addEventListener('click', () => ui['compare-dialog']?.close());
        sync();
        return {
            start, regenerateAll, retryCurrent, stop, accept, close, sync, busy, openHistory,
            hasResults: () => !!active() && !active().closed,
            isEditorLocked: () => groups().some(group => groupBusy(group) && nativeSelectionTargetStable(group.target)),
            target: () => active() && !active().closed && !active().applied && active().target.sceneId === currentNativeScene()?.id ? active().target : null,
            state: () => ({ active: active(), groups: groups(), index: store()?.index ?? -1 })
        };
    };
})();
