(function () {
    'use strict';
    const ui = () => window.WorkshopUI;
    const q = name => document.querySelector(`[data-companion-${name}]`);
    let bound = false, opening = null, sourceProject = '', pendingHandoff = null, noticeTimer;
    const explicitContext = new Set();
    const pending = new Map();
    const failed = new Map();
    const key = captured => `${captured.projectId}:${captured.sessionId}`;
    const current = captured => ui().isCurrent(captured);
    const state = session => {
        if (!session || session.projectId !== currentProjectId()) return null;
        session.companion ||= window.DraftHarborWorkshopSchema.normalizeCompanionState();
        return session.companion;
    };
    function captureContext() {
        if (!currentProjectId()) return null;
        const view = document.querySelector('#desktop-root')?.dataset.view;
        const scene = currentNativeScene();
        let kind = 'scene', title = scene?.title || '当前作品', text = '', sceneId = scene?.id, entryId;
        if (view === 'compendium') {
            const entry = compendiumState.entries.find(item => item.id === compendiumState.selectedId);
            if (entry) {
                kind = 'entry'; title = document.querySelector('[data-compendium-title]')?.value ?? entry.title;
                const summary = document.querySelector('[data-compendium-summary]')?.value ?? entry.summary;
                const body = document.querySelector('[data-compendium-body]')?.value ?? entry.body;
                text = [summary, body].filter(Boolean).join('\n'); entryId = entry.id; sceneId = undefined;
            }
        } else if (view === 'workflow') {
            const story = window.StoryWorkspace?.getSession();
            const candidate = story?.candidates?.find(item => item.id === story.activeCandidateId);
            const editor = document.querySelector('[data-story-prose]');
            kind = candidate ? 'candidate' : 'scene'; sceneId = story?.sceneId || sceneId;
            title = (candidate ? '候选稿 · ' : '') + (story?.title || title);
            text = candidate ? (editor?.value ?? candidate.text) : nativeSceneContent(sceneId);
        } else if (view === 'writer') {
            const editor = nativeEditorElements().editor;
            const value = editor?.value ?? nativeSceneContent(sceneId);
            const selected = editor && editor.selectionEnd > editor.selectionStart ? value.slice(editor.selectionStart, editor.selectionEnd) : '';
            kind = selected ? 'selection' : 'scene'; text = selected || value;
            if (selected) title = '写作选段 · ' + title;
        } else if (view === 'reader') {
            const selection = window.getSelection();
            const selected = selection && !q('shell')?.contains(selection.anchorNode) ? String(selection).trim() : '';
            kind = selected ? 'selection' : 'scene'; text = selected || nativeSceneContent(sceneId);
            if (selected) { title = '阅读选段'; sceneId = undefined; }
        } else text = sceneId ? nativeSceneContent(sceneId) : '';
        if (!sceneId && !entryId && kind !== 'selection') kind = 'project';
        text = String(text || '');
        return { kind, title: title || '当前作品', text: text.slice(0, 12000), ...(sceneId ? { sceneId } : {}), ...(entryId ? { entryId } : {}), ...(text.length > 12000 ? { truncated: true } : {}) };
    }
    function save(captured = ui().capture()) {
        if (!captured.session) return Promise.resolve();
        const id = key(captured);
        const work = (pending.get(id) || Promise.resolve()).catch(() => {}).then(() => ui().persist(captured.session, captured));
        pending.set(id, work); failed.delete(id);
        work.then(() => { failed.delete(id); }, error => {
            failed.set(id, error);
            if (current(captured)) ui().status('任务记录尚未保存，可重试：' + error.message, 'error');
        }).finally(() => { if (pending.get(id) === work) pending.delete(id); if (current(captured)) refresh(); });
        return work;
    }
    async function flush() {
        const captured = ui().capture();
        if (!captured.session) return;
        if (!state(captured.session)) throw new Error('作品已切换，请重新打开搭档后发送。');
        const questions = captured.session.messages?.filter(message => message.role === 'user') || [];
        if (!state(captured.session).context || (questions.length === 1 && !explicitContext.has(key(captured)))) state(captured.session).context = captureContext();
        const firstQuestion = captured.session.messages?.find(message => message.role === 'user');
        if (firstQuestion && /^(对话 \d+|新对话)$/.test(captured.session.title)) captured.session.title = firstQuestion.content.slice(0, 26);
        await save(captured);
        if (!current(captured)) throw new Error('作品或任务已切换，请重新发送。');
    }
    async function ensureTask() {
        const captured = ui().capture();
        const ownsProject = () => captured.projectId === currentProjectId() && captured.snapshot === ui().native().snapshot;
        if (!captured.projectId) { ui().render(); return false; }
        if (!ownsProject()) return false;
        if (!ui().session()) {
            await loadWorkshopSessions();
            if (!ownsProject()) return false;
            if (!ui().session()) await ui().create();
        }
        if (!ownsProject() || !ui().session() || ui().session().projectId !== captured.projectId) return false;
        const task = state(ui().session());
        if (!task.context) { task.context = captureContext(); save().catch(() => {}); }
        ui().render(); return true;
    }
    function refresh() {
        if (!q('shell')) return;
        if (sourceProject !== currentProjectId()) {
            sourceProject = currentProjectId(); pendingHandoff = null;
            if (q('handoff-panel')) q('handoff-panel').hidden = true;
        }
        const task = state(ui().session());
        if (q('context-title')) q('context-title').textContent = task?.context ? `${task.context.title}${task.context.truncated ? ' · 节选' : ''} · 已固定` : '带入当前内容，开始一个创作问题';
        if (q('context-reset')) q('context-reset').disabled = !currentProjectId() || ui().state().generating;
        const config = window.companionModelConfiguration?.();
        if (q('model-toggle') && config) q('model-toggle').textContent = config.label + ' ▾';
        window.CompanionArtifacts?.refresh();
        window.CompanionShell?.refresh();
    }
    async function resetContext() {
        if (ui().state().generating || !currentProjectId()) return;
        const origin = { projectId: currentProjectId(), snapshot: ui().native().snapshot, session: ui().session() };
        const nextContext = captureContext();
        if (!await ensureTask()) return;
        if (origin.projectId !== currentProjectId() || origin.snapshot !== ui().native().snapshot || (origin.session && origin.session !== ui().session())) return;
        state(ui().session()).context = nextContext;
        explicitContext.add(key(ui().capture()));
        await save(); refresh();
    }
    function showHandoff(handoff, context) {
        if (!currentProjectId() || !handoff?.intent) return;
        pendingHandoff = { ...handoff, projectId: currentProjectId(), sceneId: context?.sceneId || currentNativeScene()?.id };
        q('handoff-intent').value = [handoff.intent, handoff.notes ? '写作要求：' + handoff.notes : ''].filter(Boolean).join('\n\n');
        q('handoff-panel').hidden = false;
        q('handoff-intent').focus();
    }
    async function applyHandoff() {
        const transfer = pendingHandoff;
        if (!transfer || transfer.projectId !== currentProjectId()) return;
        const button = q('handoff-apply'); button.disabled = true;
        try {
            const intent = q('handoff-intent').value.trim();
            if (!intent) throw new Error('请先写下要交给工作流的创作意图。');
            await window.syncStoryWorkspaceContext?.();
            if (transfer.projectId !== currentProjectId()) throw new Error('作品已切换，交接已停止。');
            await window.StoryWorkspace.prepareFromCompanion({ projectId: transfer.projectId, sceneId: transfer.sceneId, intent });
            if (transfer.projectId !== currentProjectId()) return;
            pendingHandoff = null; q('handoff-panel').hidden = true;
            setView('workflow'); ui().status('已加入工作流准备，原有要求一并保留。', 'ok');
        } catch (error) { ui().status(error.message, 'error'); }
        finally { button.disabled = false; }
    }
    function modelPanel() {
        const config = window.companionModelConfiguration();
        const select = q('provider'); select.replaceChildren();
        for (const item of [{ id: 'inherit', name: '跟随当前默认连接' }, ...config.profiles]) {
            const option = document.createElement('option'); option.value = item.id; option.textContent = item.name; select.append(option);
        }
        select.value = config.providerProfileId;
        q('model').value = config.model;
        q('model').placeholder = config.label || '留空使用连接默认模型';
        q('model-status').textContent = '用于下一次任务；正在进行的任务保持原模型。';
    }
    async function modelAction(event) {
        if (event.detail.action === 'open') { modelPanel(); return; }
        if (event.detail.action !== 'apply') return;
        const button = q('model-apply'); button.disabled = true;
        try { await window.saveCompanionModelSettings(event.detail); q('model-status').textContent = '已保存，下一次任务生效。'; refresh(); }
        catch (error) { q('model-status').textContent = error.message; }
        finally { button.disabled = false; }
    }
    function bind() {
        if (bound) return; bound = true;
        window.addEventListener('companion:opened', () => {
            sourceProject = currentProjectId();
            const projectId = currentProjectId();
            if (!opening || opening.projectId !== projectId) {
                const owner = { projectId }; opening = owner;
                owner.promise = ensureTask().catch(error => { if (projectId === currentProjectId()) ui().status(error.message, 'error'); }).finally(() => { if (opening === owner) opening = null; });
            }
        });
        window.addEventListener('companion:context-request', () => resetContext().catch(error => ui().status(error.message, 'error')));
        window.addEventListener('companion:tab', refresh);
        window.addEventListener('companion:model', event => modelAction(event));
        q('provider')?.addEventListener('change', () => { q('model').value = ''; });
        q('handoff-apply')?.addEventListener('click', applyHandoff);
        q('handoff-cancel')?.addEventListener('click', () => { pendingHandoff = null; q('handoff-panel').hidden = true; });
        document.addEventListener('input', event => {
            if (event.target.matches('[data-native-scene-editor], [data-story-prose], [data-compendium-body], [data-compendium-summary], [data-compendium-title]')) {
                clearTimeout(noticeTimer); noticeTimer = setTimeout(() => window.CompanionArtifacts?.checkChangedSources(), 1000);
            }
        });
    }
    window.Companion = { bind, refresh, save, flush, state, captureContext, showHandoff,
        context: () => state(ui().session())?.context || captureContext(),
        renderArtifacts: (item, message) => window.CompanionArtifacts?.render(item, message),
        openFromSelection: async () => { window.CompanionShell.open(); await resetContext(); },
        pending: () => !!pending.size,
        failed: () => failed.get(key(ui().capture()))
    };
})();
