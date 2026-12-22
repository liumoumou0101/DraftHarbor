/* Scene workspace: author buffers never belong to polling responses. */
(function (host) {
    'use strict';
    function createBuffers() {
        const entries = new Map();
        return {
            set(key, value) { const old = entries.get(key); entries.set(key, { value, stamp: (old ? old.stamp : 0) + 1 }); },
            get(key) { return entries.get(key); },
            snapshot() { return Array.from(entries, ([key, item]) => ({ key, ...item })); },
            acknowledge(items) { items.forEach(item => { if (entries.get(item.key)?.stamp === item.stamp) entries.delete(item.key); }); },
            get dirty() { return entries.size > 0; }
        };
    }
    if (typeof module !== 'undefined' && module.exports) module.exports = { createBuffers };
    if (!host.document) return;
    const state = { project: null, sceneId: '', session: null, summaries: [], knowledge: [], epoch: 0, buffers: createBuffers(), queue: Promise.resolve(), phase: 'prepare', tab: 'candidate', range: null, accepted: new Set(), busy: false, timer: null, bound: false, loading: false, generation: null };
    const q = name => document.querySelector(`[data-story-${name}]`);
    const all = name => Array.from(document.querySelectorAll(`[data-story-${name}]`));
    const active = () => state.session?.candidates?.find(c => c.id === state.session.activeCandidateId);
    const running = () => state.session?.job?.status === 'running';
    const drafting = () => running() && state.session.job.action === 'draft';
    const canEnterPhase = phase => !!state.session && (phase === 'prepare' || !!active() || (phase === 'write' && drafting()));
    const scenes = () => state.project?.scenes || (state.project?.chapters || []).flatMap(ch => (ch.scenes || []).map(scene => ({ ...scene, chapterTitle: ch.title })));
    function clearRange() { state.range = null; if (q('instruction')) q('instruction').value = ''; }
    function setPhase(phase) { if (!['prepare', 'write', 'finish'].includes(phase) || !canEnterPhase(phase)) return; state.phase = phase; if (phase === 'prepare' && q('brief')) q('brief').open = true; render(); }
    function resumePhase() {
        const candidate = active();
        if (!candidate) return 'prepare';
        return state.session?.adoptions?.some(item => item.candidateId === candidate.id && item.status === 'applied' && !item.undoneAt)
            || candidate.review?.findings?.length || candidate.review?.knowledge?.length ? 'finish' : 'write';
    }
    function status(text, error = false) { if (q('status')) { q('status').textContent = text; q('status').dataset.error = String(error); } }
    function showJobStatus(fallback) {
        const job = state.session?.job, issue = job?.status === 'failed' || job?.status === 'interrupted';
        const message = typeof job?.error === 'string' ? job.error : typeof job?.error?.message === 'string' ? job.error.message : '';
        if (job?.status === 'running') { status(({ prepare: '正在探索方向…', draft: '正在试写正文…', repair: '正在修改选中的文字…', review: '正在核对本稿的引文与建议…', extract: '正在整理有据可查的信息…' })[job.action] || '正在处理…'); return; }
        status(issue ? (job.status === 'interrupted' ? '上次生成被中断：' : '生成未完成：') + (message || '请检查模型配置后重新操作。') + '；已有文字已保留，可手动重试。' : job?.status === 'cancelled' ? '生成已停止；此前的文字已保留。' : fallback, issue);
    }
    async function api(route, data, epoch = state.epoch) {
        const response = await fetch('/api/story-sessions' + route, data ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) } : undefined);
        const result = await response.json();
        if (epoch !== state.epoch) return null;
        if (!response.ok || result.ok === false) throw new Error(result.error?.message || result.error || '请求未能完成，请保留修改后重试。');
        return result;
    }
    function validAccepted() { const ids = new Set(active()?.review?.knowledge?.map(item => item.id) || []); return Array.from(state.accepted).filter(id => ids.has(id)); }
    function owner() { return { epoch: state.epoch, projectId: state.project?.id, sessionId: state.session?.id }; }
    function owns(token) { return token.epoch === state.epoch && token.projectId === state.project?.id && token.sessionId === state.session?.id; }
    async function settle(token) {
        do { if (!owns(token) || !await flush()) return false; } while (owns(token) && state.buffers.dirty);
        return owns(token);
    }
    async function transition(work) {
        state.transitionDepth = (state.transitionDepth || 0) + 1; render();
        try { return await work(); } finally { state.transitionDepth--; render(); }
    }
    function receive(result, options = {}) {
        if (!result) return;
        if (result.session) {
            const previous = state.session, previousCandidateId = previous?.activeCandidateId;
            if (previous && result.session.id !== previous.id) return;
            state.session = result.session;
            if (previousCandidateId !== state.session.activeCandidateId) {
                const range = state.range;
                const visibleText = state.buffers.get('candidateText')?.value ?? active()?.text;
                if (options.candidateSave && range && range.candidateId === previousCandidateId && visibleText === range.text && visibleText.slice(range.start, range.end) === range.quote) range.candidateId = state.session.activeCandidateId;
                else clearRange();
                state.accepted.clear();
            } else state.accepted = new Set(validAccepted());
            if (!previous) state.phase = resumePhase();
            const job = state.session.job;
            if (drafting() && (previous?.job?.status !== 'running' || previous.job.id !== job.id)) state.phase = 'write';
            if (job?.status === 'completed' && (previous?.job?.status === 'running' || options.startedAction)) state.phase = ({ draft: 'write', repair: 'write', review: 'finish', extract: 'finish', prepare: 'prepare' })[job.action] || state.phase;
            if (!active() && ['failed', 'cancelled', 'interrupted'].includes(job?.status)) state.phase = 'prepare';
        }
        if (result.knowledge) state.knowledge = result.knowledge;
        if (result.generation) state.generation = result.generation;
        render();
    }
    function enqueue(work) { const epoch = state.epoch; const next = state.queue.then(() => epoch === state.epoch ? work(epoch) : null); state.queue = next.catch(() => {}); return next; }
    async function flush() {
        return enqueue(async epoch => {
            if (!state.session || !state.buffers.dirty) return true;
            const items = state.buffers.snapshot();
            const payload = { projectId: state.project.id, sessionId: state.session.id, expectedRevision: state.session.revision };
            items.forEach(item => { if (item.key.startsWith('brief.')) { payload.brief ||= { ...state.session.brief }; payload.brief[item.key.slice(6)] = item.value; } else payload[item.key] = item.value; });
            status('正在保存你的修改…');
            const result = await api('/update', payload, epoch);
            if (!result) return false;
            state.buffers.acknowledge(items); receive(result, { candidateSave: items.some(item => item.key === 'candidateText') }); status(state.buffers.dirty ? '还有修改待保存' : '修改已保存'); return true;
        });
    }
    function changed(key, value) {
        if (!state.session) return;
        if (key === 'brief.intent' && value !== (state.buffers.get(key)?.value ?? state.session.brief?.intent)) state.buffers.set('selectedDecisionId', null);
        state.buffers.set(key, value); status('修改尚未保存');
        q('save').disabled = state.busy;
        q('adopt').disabled = true;
        if (key === 'brief.intent' || key === 'selectedDecisionId') render();
        clearTimeout(state.timer); state.timer = setTimeout(() => flush().catch(error => status('保存失败：' + error.message + '；文字仍保留在此。', true)), 650);
    }
    function button(text, action, className) { const node = document.createElement('button'); node.type = 'button'; node.textContent = text; if (className) node.className = className; node.onclick = action; return node; }
    function paragraph(text, className) { const node = document.createElement('p'); node.textContent = text || ''; if (className) node.className = className; return node; }
    function safeAction(action) { return async () => { try { await action(); } catch (error) { status(error.message, true); } }; }
    async function mutate(route, extra = {}) {
        const token = owner();
        if (!await settle(token) || !owns(token)) return;
        if (host.prepareStoryWorkspaceMutation) await host.prepareStoryWorkspaceMutation({ projectId: token.projectId, write: route === '/adopt' || route === '/undo' });
        if (!await settle(token) || !owns(token)) return;
        return enqueue(async epoch => {
            if (!state.session || !owns(token)) return;
            state.busy = true; render();
            try {
                if (host.prepareStoryWorkspaceMutation) {
                    // The writer-save gate may have changed the authoritative source and session revision.
                    const fresh = await api(`/session?projectId=${encodeURIComponent(token.projectId)}&sessionId=${encodeURIComponent(token.sessionId)}`, null, epoch);
                    if (!fresh || !owns(token)) return;
                    receive(fresh);
                }
                const result = await api(route, { projectId: state.project.id, sessionId: state.session.id, expectedRevision: state.session.revision, ...(typeof extra === 'function' ? extra() : extra) }, epoch);
                if (!result) return;
                receive(result, { startedAction: route === '/start' });
                if (route === '/revise') state.phase = 'write';
                if (route === '/adopt' || route === '/undo') state.phase = 'finish';
                if (result.project) { state.project = result.project; if (host.applyStoryWorkspaceProject) await host.applyStoryWorkspaceProject(result.project, state.session.sceneId); host.dispatchEvent(new CustomEvent('story-project-updated', { detail: { project: result.project, sceneId: state.session.sceneId } })); }
                if (route === '/start') showJobStatus('已完成');
                else status(({ '/adopt': '这一稿已采用，已写入本幕原稿。', '/undo': '本幕采用已撤销。', '/refresh': '已重新读取原稿与上下文。', '/revise': '原稿已复制为独立候选，可继续修订。' })[route] || '已完成');
                if (running()) poll(epoch, state.session.id);
            } finally { if (epoch === state.epoch) { state.busy = false; render(); } }
        });
    }
    async function poll(epoch, id) {
        if (epoch !== state.epoch || state.session?.id !== id) return;
        try {
            const result = await api(`/session?projectId=${encodeURIComponent(state.project.id)}&sessionId=${encodeURIComponent(id)}`, null, epoch);
            if (!result || state.session?.id !== id) return;
            // Serialize polling with saves so a late poll cannot roll revision backwards.
            if (result.session.revision >= state.session.revision) receive(result);
            if (running()) { showJobStatus(); setTimeout(() => poll(epoch, id), 1000); }
            else showJobStatus('创作结果已保存，等待你审阅。');
        } catch (error) { status('读取进度失败：' + error.message + '；点击保存后可重新打开本幕。', true); }
    }
    function openScene(sceneId) { return transition(() => openSceneUnlocked(sceneId)); }
    async function openSceneUnlocked(sceneId) {
        const token = owner();
        const writerSelection = host.captureStoryWorkspaceSceneSelection?.();
        if (!await settle(token) || !owns(token)) return false;
        if (host.prepareStoryWorkspaceMutation) await host.prepareStoryWorkspaceMutation({ projectId: token.projectId, write: false });
        if (!await settle(token) || !owns(token)) return false;
        const epoch = ++state.epoch;
        let opened = false;
        state.loading = true; render();
        try {
            const result = await api('/create', { projectId: state.project.id, sceneId }, epoch);
            if (!result) return false;
            if (host.selectStoryWorkspaceScene && !await host.selectStoryWorkspaceScene(state.project.id, sceneId, writerSelection)) {
                if (epoch === state.epoch) host.syncStoryWorkspaceContext?.();
                return false;
            }
            if (epoch !== state.epoch) return false;
            state.sceneId = sceneId; state.session = null; clearRange(); state.accepted.clear(); state.buffers = createBuffers(); state.tab = 'candidate'; receive(result);
            opened = true; if (running()) poll(epoch, state.session.id); showJobStatus('本幕已打开'); return true;
        }
        finally { if (epoch === state.epoch) { state.loading = false; render(); if (!opened && running()) poll(epoch, state.session.id); } }
    }
    function locate(item) {
        const candidate = active();
        if (!candidate) return;
        const text = state.buffers.get('candidateText')?.value ?? candidate.text;
        if (text !== candidate.text || typeof item.start !== 'number' || typeof item.end !== 'number' || text.slice(item.start, item.end) !== item.quote) return status('这条引文已不匹配当前版本，请保存后重新检查。', true);
        state.tab = 'candidate'; render(); const editor = q('prose'); editor.focus(); editor.setSelectionRange(item.start, item.end); editor.scrollIntoView({ block: 'center', behavior: 'auto' }); captureRange();
    }
    function captureRange() {
        const editor = q('prose'); if (!active() || editor.selectionStart === editor.selectionEnd) return;
        state.range = { start: editor.selectionStart, end: editor.selectionEnd, candidateId: active().id, quote: editor.value.slice(editor.selectionStart, editor.selectionEnd), text: editor.value };
        renderRange();
    }
    function renderRange() { q('repair').hidden = !state.range; q('range').textContent = state.range?.quote || ''; }
    const reasoningActionLabels = { prepare: '探索方向', draft: '试写', repair: '局部修订', review: '检查草稿', extract: '提取信息' };
    const reasoningStatusLabels = { running: '生成中', completed: '已完成', cancelled: '已停止', failed: '生成失败', interrupted: '已中断' };
    function reasoningRecords() {
        const history = Array.isArray(state.session?.reasoningHistory) ? state.session.reasoningHistory : [];
        const job = state.session?.job;
        return (job?.id ? [job, ...history.filter(item => item.id !== job.id)] : history).filter(item => item && typeof item.id === 'string').slice(0, 21);
    }
    function selectedReasoningRecord() { return reasoningRecords().find(item => item.id === state.reasoningSelectedId); }
    function renderReasoning() {
        const panel = q('reasoning'), pre = q('reasoning-text'), select = q('reasoning-history');
        if (!panel || !pre || !select) return;
        panel.hidden = !state.session;
        const records = reasoningRecords(), jobId = state.session?.job?.id || '';
        if (state.reasoningSessionId !== state.session?.id) {
            state.reasoningSessionId = state.session?.id;
            state.reasoningSelectedId = '';
            state.reasoningJobId = '';
            state.reasoningOptionsKey = '';
            panel.open = false;
        }
        if (jobId !== state.reasoningJobId || !records.some(item => item.id === state.reasoningSelectedId)) {
            state.reasoningJobId = jobId;
            state.reasoningSelectedId = records[0]?.id || '';
            if (state.session?.job?.status === 'running') panel.open = true;
        }
        const optionsKey = JSON.stringify(records.map(item => [item.id, item.action, item.status, item.createdAt]));
        if (optionsKey !== state.reasoningOptionsKey) {
            select.replaceChildren();
            records.forEach(item => {
                const option = document.createElement('option');
                option.value = item.id;
                const date = item.createdAt && new Date(item.createdAt);
                const time = date && Number.isFinite(date.getTime()) ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
                option.textContent = [reasoningActionLabels[item.action] || '生成', reasoningStatusLabels[item.status] || '已保存', time].filter(Boolean).join(' · ');
                select.appendChild(option);
            });
            state.reasoningOptionsKey = optionsKey;
        }
        select.value = state.reasoningSelectedId;
        select.hidden = !records.length;
        const record = selectedReasoningRecord(), text = typeof record?.reasoning === 'string' ? record.reasoning : '';
        q('reasoning-meta').textContent = record ? [reasoningActionLabels[record.action] || '生成', record.model, reasoningStatusLabels[record.status] || '已保存'].filter(Boolean).join(' · ') : '';
        q('reasoning-summary-status').textContent = record ? text ? `${reasoningStatusLabels[record.status] || '已保存'} · ${text.length} 字` : record.status === 'running' ? '等待摘要' : '未返回摘要' : '生成后可查看';
        q('reasoning-status').textContent = !record ? '尚无思考摘要记录；下次生成后可在这里查看。'
            : !text ? record.status === 'running' ? '正在等待接口返回可显示的思考摘要…' : '本次接口未返回可显示的思考摘要。'
                : record.reasoningTruncated ? '摘要较长，仅保留前 100000 字。'
                    : ['cancelled', 'failed', 'interrupted'].includes(record.status) ? '生成已中断；这里保留中断前收到的摘要。' : '接口返回的思考摘要，仅供对照创作要求，不会写入正文。';
        const recordChanged = pre.dataset.recordId !== (record?.id || '');
        const selection = host.getSelection?.();
        const reading = !!(selection && !selection.isCollapsed && (pre.contains?.(selection.anchorNode) || pre.contains?.(selection.focusNode)));
        const previousTop = pre.scrollTop || 0;
        const follow = (pre.scrollHeight || 0) - previousTop - (pre.clientHeight || 0) < 48 && !reading;
        const oldText = pre.textContent || '';
        if (recordChanged || oldText !== text) {
            if (!recordChanged && pre.firstChild && text.startsWith(oldText)) pre.appendChild(document.createTextNode(text.slice(oldText.length)));
            else pre.textContent = text;
            pre.scrollTop = recordChanged ? 0 : follow ? pre.scrollHeight : previousTop;
        }
        pre.dataset.recordId = record?.id || '';
        pre.hidden = !text;
        q('reasoning-copy').disabled = !text;
        if (recordChanged) q('reasoning-feedback').textContent = '';
    }
    function render() {
        if (!q('root')) return;
        const session = state.session, candidate = active(), locked = state.busy || running() || state.loading || !!state.transitionDepth;
        renderReasoning();
        q('root').setAttribute('aria-busy', String(locked));
        q('root').dataset.hasCandidate = String(!!candidate);
        q('root').dataset.phase = state.phase;
        q('root').dataset.comparing = String(state.tab === 'source');
        all('stage').forEach(panel => { panel.hidden = !panel.dataset.storyStage.split(/\s+/).includes(state.phase); });
        all('phase').forEach(node => { node.setAttribute('aria-current', node.dataset.storyPhase === state.phase ? 'step' : 'false'); node.setAttribute('aria-pressed', String(node.dataset.storyPhase === state.phase)); node.disabled = !canEnterPhase(node.dataset.storyPhase); });
        all('go').forEach(node => { node.disabled = !canEnterPhase(node.dataset.storyGo); });
        if (q('empty-project')) q('empty-project').hidden = !!session || state.loading;
        if (q('session-content')) q('session-content').hidden = !session;
        if (q('model')) q('model').textContent = host.getStoryWorkspaceModelLabel?.() || (state.generation?.model ? `${state.generation.providerId || '当前连接'} · ${state.generation.model}${state.generation.enableThinking ? ' · 思考已开启' : ''}` : '在设置中选择创作模型');
        const adoption = session?.adoptions?.slice().reverse().find(a => !a.undoneAt && a.status === 'applied');
        const adopted = !!candidate && adoption?.candidateId === candidate.id;
        const intentPreview = state.buffers.get('brief.intent')?.value ?? session?.brief?.intent ?? '';
        q('intent-summary').textContent = intentPreview || '为这一幕补充你的意图';
        if (candidate && state.phase !== 'prepare' && (state.briefSession !== session.id || !state.hadCandidate) && !q('brief').contains?.(document.activeElement)) q('brief').open = false;
        if (!candidate || state.phase === 'prepare') q('brief').open = true;
        state.briefSession = session?.id; state.hadCandidate = !!candidate; q('project').textContent = state.project?.name || state.project?.title || '打开一个项目，从眼前这一幕开始。';
        q('title').textContent = session?.title || (state.loading ? '正在打开这一幕…' : '等待选择场景');
        q('count').textContent = String(scenes().length);
        const rail = q('scenes'); const railKey = JSON.stringify([scenes().map(scene => [scene.id, scene.title]), session?.sceneId, state.summaries.map(summary => [summary.sceneId, summary.status])]); if (state.railKey !== railKey) { state.railKey = railKey; const focusedSceneId = document.activeElement?.dataset.storySceneId; rail.replaceChildren(); scenes().forEach((scene, index) => { const b = button(`${String(index + 1).padStart(2, '0')}  ${scene.title || '未命名场景'}`, safeAction(() => openScene(scene.id))); b.dataset.storySceneId = scene.id; b.setAttribute('aria-current', String(scene.id === session?.sceneId)); const summary = state.summaries.find(s => s.sceneId === scene.id); if (summary) b.appendChild(paragraph(summary.status === 'adopted' ? '已采用 · 可继续修订' : '继续上次创作', 'story-small')); rail.appendChild(b); }); if (focusedSceneId) Array.from(rail.children).find(node => node.dataset.storySceneId === focusedSceneId)?.focus(); }
        all('field').forEach(input => { const name = input.dataset.storyField, buffer = state.buffers.get('brief.' + name); const value = buffer ? buffer.value : session?.brief?.[name] ?? ''; if (document.activeElement !== input && input.value !== String(value)) input.value = value; input.disabled = !session || !!state.transitionDepth; });
        Array.from(rail.children).forEach(node => { node.disabled = !!state.transitionDepth; });
        const mode = state.buffers.get('brief.entryMode')?.value || session?.brief?.entryMode || 'intent'; all('mode').forEach(b => { b.setAttribute('aria-pressed', String(b.dataset.storyMode === mode)); b.disabled = !!state.transitionDepth || !session; }); q('seed-label').hidden = mode === 'intent';
        const decisionBuffer = state.buffers.get('selectedDecisionId'), selectedDecisionId = decisionBuffer ? decisionBuffer.value : session?.selectedDecisionId;
        const directions = q('directions'); directions.replaceChildren(); (session?.decisions || []).forEach(decision => { const card = document.createElement('article'); card.className = 'story-direction'; const choose = button(decision.title, safeAction(async () => { changed('selectedDecisionId', decision.id); await flush(); })); choose.setAttribute('aria-pressed', String(selectedDecisionId === decision.id)); choose.disabled = locked; card.append(choose, paragraph(decision.action), paragraph('代价 · ' + (decision.cost || '尚未说明')), paragraph('后果 · ' + (decision.consequence || '尚未说明'))); directions.appendChild(card); });
        all('tab').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.storyTab === state.tab)));
        const editor = q('prose'), text = state.buffers.get('candidateText')?.value ?? candidate?.text ?? '';
        if ((document.activeElement !== editor || state.displayedCandidateId !== candidate?.id) && editor.value !== text) editor.value = text;
        state.displayedCandidateId = candidate?.id;
        editor.hidden = !candidate; editor.disabled = locked; q('empty').hidden = !!candidate || drafting(); q('source').hidden = state.tab !== 'source'; q('source').textContent = session?.source?.text || '这一幕还没有已保存正文。';
        if (q('comparison')) q('comparison').hidden = state.tab !== 'source';
        q('version-label').textContent = adopted ? '已采用的版本' : candidate?.stale ? '旧候选稿 · 上下文已变化，请从原稿修订或重新试写' : '候选稿 · 尚未写入原稿';
        const history = q('history'); history.replaceChildren(); (session?.candidates || []).slice().reverse().forEach((item, i) => { const option = document.createElement('option'); option.value = item.id; option.textContent = `${i === 0 ? '最新' : '历史'} · ${({ manual: '手动修改', draft: '试写', repair: '局部修订', source: '原稿修订' })[item.origin] || '候选修订'} · ${new Date(item.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`; history.appendChild(option); }); history.value = candidate?.id || ''; history.disabled = locked;
        const findings = q('findings'); findings.replaceChildren(); const review = candidate?.review; if (!review?.findings?.length) findings.appendChild(paragraph('检查这一稿后，在这里看有据可查的建议。', 'story-placeholder')); (review?.findings || []).forEach(item => { const card = document.createElement('article'); card.className = 'story-finding'; card.append(paragraph(item.kind === 'consistency' ? '一致性提醒' : '写作建议', 'story-eyebrow'), paragraph(item.message), button('“' + item.quote + '”', () => locate(item), 'story-quote'), paragraph(item.suggestion)); findings.appendChild(card); });
        const knowledge = q('knowledge'); knowledge.replaceChildren(); const labels = { world: '世界事实', belief: '人物信念', reader: '读者可知', explicit: '明确陈述', claim: '角色声称', implied: '暗示', undecided: '保留歧义' };
        (review?.knowledge || []).forEach(item => { const card = document.createElement('article'); card.className = 'story-knowledge'; const label = document.createElement('label'), checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.checked = state.accepted.has(item.id); checkbox.disabled = !candidate || locked || !!candidate?.stale; checkbox.onchange = () => checkbox.checked ? state.accepted.add(item.id) : state.accepted.delete(item.id); label.append(checkbox, document.createTextNode(item.text)); card.append(paragraph(`${labels[item.kind] || item.kind} · ${labels[item.certainty] || item.certainty}${item.character ? ' · ' + item.character : ''}`, 'story-eyebrow'), label, button('“' + item.quote + '”', () => locate(item), 'story-quote')); knowledge.appendChild(card); });
        if (!review?.knowledge?.length) knowledge.appendChild(paragraph('尚无信息提案。角色的说法可以保留为信念或歧义。', 'story-placeholder'));
        q('memory').replaceChildren(...state.knowledge.map(item => paragraph((item.stale || item.status === 'stale' ? '证据已过期 · ' : '') + item.text)));
        const invalid = candidate?.stale || candidate?.protectionIssues?.length; q('adopt').disabled = adopted || !candidate || locked || !!invalid || state.buffers.dirty; q('adopt-label').textContent = adopted ? '已采用的版本' : '候选稿，等待你的决定'; q('adopt-note').textContent = adopted ? '已写入本幕原稿。可撤销采用，或从原稿继续修订。' : invalid ? '此稿存在过期上下文或原句保护问题，请检查后重新生成。' : '仅替换本幕原稿；只有勾选的信息随稿进入项目记忆。';
        q('undo').hidden = !adoption; q('undo').disabled = locked;
        if (q('continue')) { q('continue').hidden = !adopted; q('continue').disabled = locked; }
        all('action').forEach(b => { b.disabled = !session || locked || (['review', 'repair', 'extract'].includes(b.dataset.storyAction) && !candidate); if (b.dataset.storyAction === 'draft') b.textContent = selectedDecisionId ? '按选定方向写一稿' : '按这个想法写一稿'; }); q('next').disabled = !session || locked; q('refresh').disabled = !session || locked; q('revise').disabled = !session || locked; q('save').disabled = !state.buffers.dirty || state.busy; q('cancel').hidden = !running(); q('partial').hidden = !running() || !['draft', 'repair'].includes(session?.job?.action) || !session?.job?.partialText; q('partial').textContent = session?.job?.partialText || ''; renderRange();
    }
    function bind() {
        if (state.bound || !q('root')) return; state.bound = true;
        let palette = document.documentElement?.dataset.desktopThemeScheme === 'dark' ? 'night' : 'day';
        try { const saved = host.localStorage?.getItem('draftharbor.story.palette'); if (saved === 'night' || saved === 'day') palette = saved; } catch { /* Palette storage is optional. */ }
        q('root').dataset.palette = palette; q('theme').textContent = palette === 'night' ? '日读' : '夜读'; q('theme').setAttribute('aria-pressed', String(palette === 'night'));
        all('field').forEach(input => input.addEventListener('input', () => changed('brief.' + input.dataset.storyField, input.type === 'number' ? Number(input.value) : input.value)));
        all('mode').forEach(b => b.onclick = () => { changed('brief.entryMode', b.dataset.storyMode); render(); });
        all('tab').forEach(b => b.onclick = () => { state.tab = b.dataset.storyTab; render(); });
        all('phase').forEach(b => b.onclick = () => setPhase(b.dataset.storyPhase));
        all('go').forEach(b => b.onclick = () => setPhase(b.dataset.storyGo));
        q('prose').addEventListener('input', () => { clearRange(); changed('candidateText', q('prose').value); renderRange(); });
        q('prose').addEventListener('mouseup', captureRange); q('prose').addEventListener('keyup', captureRange);
        if (q('reasoning-history')) q('reasoning-history').onchange = () => { state.reasoningSelectedId = q('reasoning-history').value; renderReasoning(); };
        if (q('reasoning-copy')) q('reasoning-copy').onclick = async () => {
            const record = selectedReasoningRecord(), sessionId = state.session?.id;
            if (!record?.reasoning) return;
            try {
                if (!host.navigator?.clipboard?.writeText) throw new Error('clipboard unavailable');
                await host.navigator.clipboard.writeText(record.reasoning);
                if (sessionId === state.session?.id && record.id === state.reasoningSelectedId) q('reasoning-feedback').textContent = '已复制思考摘要';
            } catch (_error) {
                if (sessionId === state.session?.id && record.id === state.reasoningSelectedId) q('reasoning-feedback').textContent = '复制未完成，可以选中文字后复制。';
            }
        };
        q('history').onchange = safeAction(() => { const token = owner(), selectedId = q('history').value; return transition(async () => { if (!await settle(token)) return; if (selectedId !== active()?.id) clearRange(); state.accepted.clear(); changed('activeCandidateId', selectedId); await flush(); }); });
        all('action').forEach(b => b.onclick = safeAction(async () => {
            const action = b.dataset.storyAction;
            if (['repair', 'review', 'extract'].includes(action) && !active()) return status('请先从已保存正文开始修订，或生成一稿。', true);
            await mutate('/start', () => {
                const extra = { action };
                if (action === 'repair') { const range = state.range; if (!range || q('prose').value !== range.text || active()?.id !== range.candidateId || active()?.text !== range.text) throw new Error('选区对应的文字已改变，请重新选择。'); extra.range = { start: range.start, end: range.end }; extra.instruction = q('instruction').value; }
                return extra;
            });
        }));
        q('save').onclick = safeAction(flush); q('clear-range').onclick = () => { clearRange(); renderRange(); };
        q('adopt').onclick = safeAction(() => mutate('/adopt', () => ({ candidateId: active()?.id, acceptedKnowledgeIds: validAccepted() })));
        q('undo').onclick = safeAction(() => mutate('/undo', { adoptionId: state.session.adoptions.slice().reverse().find(a => !a.undoneAt && a.status === 'applied')?.id }));
        q('refresh').onclick = safeAction(() => mutate('/refresh'));
        q('revise').onclick = safeAction(async () => { const epoch = state.epoch; await mutate('/revise'); if (epoch !== state.epoch) return; clearRange(); state.accepted.clear(); state.tab = 'candidate'; render(); status('原稿已复制为独立候选，可直接编辑；采用前不会改动原稿。'); });
        if (q('continue')) q('continue').onclick = q('revise').onclick;
        q('cancel').onclick = safeAction(async () => { const epoch = state.epoch; receive(await api('/cancel', { projectId: state.project.id, sessionId: state.session.id }, epoch)); status('已请求停止；已有候选稿会保留。'); });
        q('next').onclick = safeAction(() => transition(async () => {
            const token = owner();
            if (!await settle(token) || !owns(token)) return;
            if (host.prepareStoryWorkspaceMutation) await host.prepareStoryWorkspaceMutation({ projectId: token.projectId, write: true });
            if (!await settle(token) || !owns(token)) return;
            const result = await api('/new-scene', { projectId: token.projectId, afterSceneId: state.session.sceneId }, token.epoch);
            if (!result || !await settle(token) || !owns(token)) return;
            state.session = null; state.buffers = createBuffers(); state.accepted.clear(); clearRange(); state.tab = 'candidate'; receive(result); state.project = result.project || state.project;
            if (host.applyStoryWorkspaceProject) await host.applyStoryWorkspaceProject(state.project, state.session.sceneId);
            host.dispatchEvent(new CustomEvent('story-project-updated', { detail: { project: state.project, sceneId: state.session.sceneId } })); render(); status('下一幕已创建，可以写下新的意图。');
        }));
        q('theme').onclick = () => { const night = q('root').dataset.palette !== 'night'; q('root').dataset.palette = night ? 'night' : 'day'; q('theme').textContent = night ? '日读' : '夜读'; q('theme').setAttribute('aria-pressed', String(night)); try { host.localStorage?.setItem('draftharbor.story.palette', night ? 'night' : 'day'); } catch { /* Keep the current palette when storage is unavailable. */ } };
        for (const [name, handler] of [['settings', 'openStoryWorkspaceSettings'], ['open-library', 'openStoryWorkspaceLibrary'], ['open-writer', 'openStoryWorkspaceWriter']]) {
            const nodes = all(name); if (!nodes.length && q(name)) nodes.push(q(name));
            nodes.forEach(node => { node.onclick = safeAction(async () => { const token = owner(); if (await settle(token)) await host[handler]?.(); }); });
        }
        host.addEventListener('beforeunload', event => { if (state.buffers.dirty) { event.preventDefault(); event.returnValue = ''; } }); render();
    }
    let contextPromise = null, contextKey = '';
    function loadContext(options) { return transition(() => loadContextUnlocked(options)); }
    async function loadContextUnlocked({ project, sceneId, forceScene } = {}) {
        if (project?.id === state.project?.id && state.session && (!forceScene || !sceneId || sceneId === state.session.sceneId)) {
            state.project = project;
            const epoch = state.epoch, id = state.session.id;
            const result = await api('/session?projectId=' + encodeURIComponent(project.id) + '&sessionId=' + encodeURIComponent(id), null, epoch);
            if (!result || state.session?.id !== id) return false;
            if (result.session.revision >= state.session.revision) receive(result);
            render(); return true;
        }
        const token = owner();
        if (!await settle(token) || !owns(token)) return false;
        ++state.epoch; state.project = project || null; state.session = null; clearRange(); state.phase = 'prepare'; state.tab = 'candidate'; state.summaries = []; state.knowledge = []; state.generation = null; state.accepted.clear(); state.buffers = createBuffers(); render();
        if (!project) return true;
        const epoch = state.epoch; const listing = await api('?projectId=' + encodeURIComponent(project.id), null, epoch); if (!listing) return false; state.summaries = listing.sessions || []; state.knowledge = listing.knowledge || [];
        const target = sceneId || state.summaries[0]?.sceneId || scenes()[0]?.id; if (target) { if (await openScene(target) !== true) return false; } else status('请先在写作台创建章节与场景。'); render(); return true;
    }
    function setContext(options = {}) {
        const key = (options.project?.id || '') + ':' + (options.forceScene ? options.sceneId || '' : 'resume');
        if (contextPromise && contextKey === key) return contextPromise;
        contextKey = key;
        const pending = loadContext(options).catch(error => { status('打开场景失败：' + error.message + '；未保存的修改仍保留。', true); return false; });
        contextPromise = pending;
        pending.finally(() => { if (contextPromise === pending) contextPromise = null; });
        return pending;
    }
    host.bindStoryWorkspace = bind; host.renderStoryWorkspace = render; host.openStoryWorkspace = () => { bind(); render(); };
    async function prepareFromCompanion({ projectId, sceneId, intent } = {}) {
        if (!intent?.trim() || projectId !== state.project?.id) throw new Error('当前作品尚未就绪，搭档的建议仍保留在窗口中。');
        if (state.busy || running()) throw new Error('工作流正在生成，请完成或停止后再交接。');
        return transition(async () => {
            const token = owner();
            if (!await settle(token) || !owns(token)) throw new Error('工作流的修改尚未保存，请重试。');
            if (sceneId && sceneId !== state.session?.sceneId) await openScene(sceneId);
            if (projectId !== state.project?.id || !state.session || (sceneId && state.session.sceneId !== sceneId)) throw new Error('场景已变化，搭档的建议尚未写入。');
            const receiving = owner();
            const previous = state.session.brief?.intent || '';
            const incoming = intent.trim();
            const next = previous.includes(incoming) ? previous : previous ? previous + '\n\n【搭档补充】\n' + incoming : incoming;
            changed('brief.intent', next);
            if (!await settle(receiving)) throw new Error('交接保存失败，建议仍保留在搭档窗口中。');
            setPhase('prepare'); status('已接入搭档的创作决定，可以继续编辑准备。');
            return { sceneId: state.session.sceneId, sessionId: state.session.id };
        });
    }
    host.StoryWorkspace = { setContext, flush, prepareFromCompanion, hasUnsaved: () => state.buffers.dirty, invalidate: () => { ++state.epoch; }, getSession: () => state.session };
})(typeof window !== 'undefined' ? window : globalThis);
