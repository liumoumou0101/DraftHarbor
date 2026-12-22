(function () {
    'use strict';
    const state = { epoch: 0, listSequence: 0, previewSequence: 0, owner: null, versions: [], selectedId: '', scope: 'scene', sceneId: '', cursor: null, at: '', preview: null, storage: null, busy: false, bound: false, trigger: null, returnVersionId: '' };
    const q = key => document.querySelector(`[data-mv-${key}]`);
    const date = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('zh-CN') : '时间未记录';
    const label = version => version?.name || ({ baseline: '初始稿', initial: '初始稿', change: '稿件修改', save: '保存稿件', manual: '手动保存', autosave: '自动保存', 'ai-adopt': 'AI采纳', restore: '恢复稿件', 'restore-scene': '恢复场景', 'restore-project': '恢复整部小说', 'before-restore': '恢复前保留稿' })[version?.reason || version?.source] || '稿件修改';
    const currentSnapshot = () => typeof nativeEditorState === 'undefined' ? null : nativeEditorState.snapshot;
    const currentSceneId = () => typeof nativeEditorState === 'undefined' ? '' : nativeEditorState.activeSceneId || '';
    const owns = (owner = state.owner) => !!owner && owner.snapshot === currentSnapshot() && owner.projectId === currentSnapshot()?.project?.id;
    function status(text, error = false) { if (q('status')) { q('status').textContent = text; q('status').dataset.tone = error ? 'error' : 'info'; } }
    async function api(route = '', body) {
        const response = await fetch('/api/manuscript-versions' + route, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || result.ok === false) throw new Error(result.error?.message || result.error || `操作未完成（${response.status}）`);
        return result;
    }
    function storage(value) {
        if (!value) return;
        state.storage = value;
        state.returnVersionId = value.protectedVersionId || state.returnVersionId;
        const mib = bytes => (Math.max(0, Number(bytes) || 0) / 1048576).toLocaleString('zh-CN', { maximumFractionDigits: 1 });
        q('storage').textContent = `已用 ${mib(value.usedBytes)} / ${mib(value.quotaBytes || 268435456)} MiB · ${value.versionCount ?? state.versions.length} 个版本`;
        q('window').textContent = value.earliestRetainedAt ? `最早保留：${date(value.earliestRetainedAt)}` : '首次保存后的稿件版本会显示在这里。';
        if (document.activeElement !== q('quota')) q('quota').value = String(Math.round((value.quotaBytes || 268435456) / 1048576));
        if (document.activeElement !== q('max-versions')) q('max-versions').value = String(value.maxVersions || 1000);
        controls();
    }
    function controls() {
        const absentScene = state.scope === 'scene' && (state.preview?.selected?.oldExists === false || state.preview?.selected?.currentExists === false);
        const ready = !!state.preview && !!state.selectedId && !state.busy;
        q('restore').disabled = !ready || absentScene;
        q('restore').textContent = state.scope === 'project' ? '恢复整部小说到所选版本' : '恢复这一场到所选版本';
        q('return').hidden = !state.returnVersionId;
        q('return').disabled = state.busy;
        q('close').disabled = state.busy;
        ['save-name', 'pin'].forEach(key => { q(key).disabled = !ready; });
        q('save-limits').disabled = state.busy;
        ['at', 'locate', 'clear-at'].forEach(key => { q(key).disabled = state.busy; });
        document.querySelectorAll('[data-mv-scope]').forEach(button => { button.disabled = state.busy; button.setAttribute('aria-pressed', String(button.dataset.mvScope === state.scope)); });
        q('scene-row').hidden = state.scope !== 'project' || !state.preview?.scenes?.length;
        q('scene').disabled = state.busy;
        q('more').hidden = !state.cursor;
        q('more').disabled = state.busy;
    }
    function renderList() {
        const list = q('list'); list.replaceChildren();
        if (!state.versions.length) {
            const empty = document.createElement('p'); empty.className = 'mv-small'; empty.textContent = '还没有保留的稿件版本。版本历史从启用后的保存开始记录。'; list.append(empty);
        }
        state.versions.forEach(version => {
            const button = document.createElement('button'); button.type = 'button'; button.dataset.mvVersion = version.id;
            button.setAttribute('aria-pressed', String(version.id === state.selectedId));
            const name = document.createElement('strong'); name.textContent = `${version.pinned ? '◆ ' : ''}${label(version)}${version.isCurrent ? ' · 当前' : ''}`;
            const time = document.createElement('time'); time.textContent = date(version.createdAt); if (version.createdAt) time.dateTime = version.createdAt;
            const detail = document.createElement('span');
            detail.textContent = [version.sceneCount ? `${version.sceneCount} 场` : '', version.charCount !== undefined ? `${version.charCount} 字` : '', version.changedSceneIds?.length ? `${version.changedSceneIds.length} 场有变化` : '', version.protected ? '恢复保护' : ''].filter(Boolean).join(' · ');
            button.append(name, time, detail); button.addEventListener('click', () => guarded(() => select(version.id))); list.append(button);
        });
        controls();
    }
    function renderPreview(result) {
        state.preview = result;
        const version = result.version || state.versions.find(item => item.id === state.selectedId) || {};
        q('title').textContent = label(version);
        q('meta').textContent = `${date(version.createdAt)}${version.isCurrent ? ' · 当前已保存版本' : ''}${version.protected ? ' · 恢复前保护版本' : ''}`;
        q('tools').hidden = false; q('name').value = version.name || '';
        q('pin').textContent = version.pinned ? '取消固定' : '固定此版本'; q('pin').setAttribute('aria-pressed', String(!!version.pinned));
        const selected = result.selected || {};
        if (selected.sceneId) state.sceneId = selected.sceneId;
        const sceneSelect = q('scene'); sceneSelect.replaceChildren();
        (result.scenes || []).forEach(scene => {
            const option = document.createElement('option'); option.value = scene.id;
            const change = ({ added: '当前新增', deleted: '历史存在，当前已删除', modified: '有修改', unchanged: '未变化' })[scene.change] || '';
            option.textContent = `${scene.title || scene.previousTitle || scene.id}${change ? ' · ' + change : ''}`; sceneSelect.append(option);
        });
        sceneSelect.value = state.sceneId;
        q('old-text').textContent = selected.oldText || '';
        q('current-text').textContent = selected.currentText || '';
        q('old-label').textContent = `${selected.oldTitle || '此版本中无该场景'} · ${(selected.oldText || '').length} 字`;
        q('current-label').textContent = `${selected.currentTitle || '当前无该场景'} · ${(selected.currentText || '').length} 字`;
        const changed = result.structuralChanges || {};
        const count = value => Array.isArray(value) ? value.length : Number(value) || 0;
        const changedCount = (field, change) => changed[field] === undefined ? (result.scenes || []).filter(scene => scene.change === change).length : count(changed[field]);
        const chapterShape = chapters => (chapters || []).map(chapter => ({ id: chapter.id, title: chapter.title, order: chapter.order }));
        const chaptersChanged = changed.chaptersChanged || (changed.oldChapters && changed.currentChapters && JSON.stringify(chapterShape(changed.oldChapters)) !== JSON.stringify(chapterShape(changed.currentChapters)));
        q('structure').textContent = state.scope === 'project'
            ? `整部对照：当前新增 ${changedCount('addedScenes', 'added')} 场 · 当前删除 ${changedCount(changed.removedScenes === undefined ? 'deletedScenes' : 'removedScenes', 'deleted')} 场 · 修改 ${changedCount(changed.changedScenes === undefined ? 'modifiedScenes' : 'changedScenes', 'modified')} 场${chaptersChanged ? ' · 章节结构有变化' : ''}${changed.titleChanged ? ` · 书名：${changed.oldTitle} → ${changed.currentTitle}` : ''}${chaptersChanged && changed.oldChapters ? `。历史章节：${changed.oldChapters.map(chapter => chapter.title).join('、')}；当前章节：${(changed.currentChapters || []).map(chapter => chapter.title).join('、')}` : ''}`
            : '仅恢复本场景的标题与正文，其他场景保持当前稿。';
        q('effect').textContent = state.scope === 'project' ? '恢复整部小说会还原所选版本的章节、场景顺序和正文；提示词、讨论与模型设置保持现状。' : '对照为完整正文。恢复前会保留当前稿，可随时回到恢复前。';
        storage(result.storage); controls();
    }
    async function load(more = false) {
        const epoch = state.epoch, owner = state.owner, sequence = ++state.listSequence;
        const params = new URLSearchParams({ projectId: owner.projectId, limit: '30' });
        if (state.scope === 'scene' && state.sceneId) params.set('sceneId', state.sceneId);
        if (state.at) params.set('at', state.at);
        if (more && state.cursor) params.set('cursor', state.cursor);
        const result = await api('?' + params);
        if (epoch !== state.epoch || sequence !== state.listSequence || !owns(owner)) return;
        state.versions = more ? [...state.versions, ...(result.versions || []).filter(item => !state.versions.some(v => v.id === item.id))] : result.versions || [];
        state.cursor = result.nextCursor || null; storage(result.storage); renderList();
        if (!more) {
            const id = state.versions.some(v => v.id === state.selectedId) ? state.selectedId : state.versions[0]?.id;
            if (id) await select(id); else {
                state.preview = null; state.selectedId = '';
                q('title').textContent = '没有可对照的版本'; q('tools').hidden = true;
                ['old-text', 'current-text', 'old-label', 'current-label', 'meta', 'structure'].forEach(key => { q(key).textContent = ''; });
                controls();
            }
        }
    }
    async function select(versionId) {
        if (!owns()) throw new Error('作品已切换，请重新打开版本历史。');
        const epoch = state.epoch, sequence = ++state.previewSequence, owner = state.owner;
        state.selectedId = versionId; state.preview = null; renderList(); status('正在读取所选版本…');
        const params = new URLSearchParams({ projectId: owner.projectId, versionId, scope: state.scope });
        if (state.sceneId) params.set('sceneId', state.sceneId);
        const result = await api('/preview?' + params);
        if (epoch !== state.epoch || sequence !== state.previewSequence || !owns(owner)) return;
        renderPreview(result); status('仅预览，当前正文未改变。');
    }
    function blocked() {
        const generation = typeof nativeEditorState === 'undefined' ? {} : nativeEditorState.generation || {};
        if (generation.inProgress || window.NativeRevisionBatches?.busy() || window.StoryWorkspace?.getSession()?.job?.status === 'running') return '请先停止生成，再恢复稿件版本。';
        if (generation.text || generation.pendingSceneId) return '请先采用或放弃当前候选，再恢复稿件版本。';
        if (window.WorkshopAgent?.isBusy?.()) return '搭档正在保存改动，请完成后再恢复稿件。';
        return '';
    }
    function liveText() { return typeof nativeEditorElements === 'function' ? nativeEditorElements().editor?.value : undefined; }
    async function restore(versionId = state.selectedId) {
        if (state.busy || !versionId) return;
        if (!owns()) throw new Error('作品已切换，请重新打开版本历史。');
        const issue = blocked(); if (issue) throw new Error(issue);
        const owner = state.owner, scope = state.scope, sceneId = state.sceneId;
        state.busy = true; controls(); status('正在保存当前稿，并准备恢复…');
        try {
            const flushed = await window.StoryWorkspace?.flush?.();
            if (flushed === false || window.StoryWorkspace?.hasUnsaved?.()) throw new Error('工作流草稿尚未保存，已保留当前输入，请保存后重试。');
            if (!owns(owner)) throw new Error('作品已切换，未恢复稿件。');
            if (typeof ensureNativeProjectSaved !== 'function' || !await ensureNativeProjectSaved({ reason: 'version-restore' })) throw new Error('当前稿保存未完成，输入已保留，请处理保存提示后重试。');
            if (!owns(owner) || blocked()) throw new Error(blocked() || '作品已切换，未恢复稿件。');
            const snapshot = currentSnapshot(), revision = snapshot.writerRevision, beforeInput = liveText();
            if (!revision) throw new Error('无法确认当前保存版本，请重新打开稿件后重试。');
            status('正在保留恢复前版本并恢复稿件…');
            const result = await api('/restore', { projectId: owner.projectId, versionId, scope, ...(scope === 'scene' ? { sceneId } : {}), expectedWriterRevision: revision });
            storage(result.storage); state.returnVersionId = result.protectedVersionId || state.returnVersionId;
            if (!owns(owner) || nativeEditorState.dirty || nativeEditorState.isSaving || liveText() !== beforeInput
                || currentSnapshot().writerRevision !== revision || window.StoryWorkspace?.hasUnsaved?.() || blocked()) {
                status('历史版本已写入磁盘，但编辑区出现新输入或作品切换；已保留这些输入，请核对后重新打开作品。', true); return;
            }
            const restored = result.project;
            if (!restored || restored.project?.id !== owner.projectId || !Array.isArray(restored.scenes) || !restored.sceneContents) throw new Error('历史版本已保存，但暂时无法刷新稿件；请重新打开作品查看。');
            const independent = Object.fromEntries(['prompts', 'workshopSessions', 'compendium', 'promptHistory', 'directiveStack'].filter(key => Object.hasOwn(snapshot, key)).map(key => [key, snapshot[key]]));
            Object.assign(snapshot, restored, independent);
            snapshot.writerRevision = result.writerRevision || restored.writerRevision;
            if (!snapshot.scenes.some(scene => scene.id === nativeEditorState.activeSceneId)) nativeEditorState.activeSceneId = snapshot.scenes[0]?.id || '';
            const scene = snapshot.scenes.find(item => item.id === nativeEditorState.activeSceneId);
            nativeEditorState.activeChapterId = scene?.chapterId || snapshot.chapters?.[0]?.id || '';
            nativeEditorState.dirty = false;
            window.StoryWorkspace?.invalidate?.();
            if (typeof renderNativeEditor === 'function') renderNativeEditor();
            if (typeof loadReaderFromProjectSnapshot === 'function') await loadReaderFromProjectSnapshot(snapshot);
            if (typeof loadProjectLibrary === 'function') await loadProjectLibrary();
            if (typeof window.syncStoryWorkspaceContext === 'function') await window.syncStoryWorkspaceContext();
            await load();
            status(scope === 'project' ? '已恢复整部小说，恢复前的稿件也已保留。' : '已恢复这一场，其他场景保持现状。');
        } finally { state.busy = false; controls(); }
    }
    async function metadata(fields) {
        if (!state.selectedId || state.busy || !owns()) return;
        const owner = state.owner, epoch = state.epoch, versionId = state.selectedId;
        const result = await api('/metadata', { projectId: owner.projectId, versionId, ...fields });
        if (epoch !== state.epoch || !owns(owner)) return;
        const entry = state.versions.find(v => v.id === versionId); if (entry) Object.assign(entry, result.version || fields);
        if (state.preview && state.selectedId === versionId) { state.preview.version = { ...state.preview.version, ...(result.version || fields) }; renderPreview(state.preview); }
        storage(result.storage); renderList(); status('版本标记已保存，正文未改变。');
    }
    async function limits() {
        if (!owns() || state.busy) return;
        const mib = Number(q('quota').value), count = Number(q('max-versions').value);
        if (!Number.isSafeInteger(mib) || mib < 1 || mib > 4096 || !Number.isSafeInteger(count) || count < 10 || count > 10000) throw new Error('容量可设为 1–4096 MiB，保留数量可设为 10–10000 个版本。');
        state.busy = true; controls();
        try {
            const result = await api('/settings', { projectId: state.owner.projectId, quotaBytes: mib * 1048576, maxVersions: count });
            if (!owns()) return;
            storage(result.storage); await load(); status('容量设置已保存。固定版本和恢复保护版本不会自动清理。');
        } finally { state.busy = false; controls(); }
    }
    async function guarded(work) { try { await work(); } catch (error) { status(error.message || '操作未完成，请重试。', true); } }
    async function locate(clear = false) {
        if (state.busy || !owns()) return;
        const value = clear ? '' : q('at').value;
        if (!clear && (!value || !Number.isFinite(new Date(value).getTime()))) throw new Error('请先选择一个本地日期与时间。');
        state.at = value ? new Date(value).toISOString() : '';
        if (clear) q('at').value = '';
        state.cursor = null; state.selectedId = ''; state.preview = null;
        status(value ? '正在查找此时间之前的稿件版本…' : '正在读取最新版本…');
        await load();
        if (!state.versions.length) status(value ? '此时间之前没有保留的版本；可调整时间，或清除定位。' : '尚无保留版本。');
    }
    function close() { if (state.busy) return; ++state.epoch; ++state.previewSequence; q('dialog').close(); if (state.trigger?.isConnected) state.trigger.focus(); }
    async function open(options = {}) {
        if (state.busy) return;
        if (window.DraftHarborFragmentsReady) await window.DraftHarborFragmentsReady;
        bind();
        const snapshot = currentSnapshot();
        if (!snapshot?.project?.id) return;
        state.epoch++; state.previewSequence++; state.owner = { snapshot, projectId: snapshot.project.id };
        state.scope = options.scope === 'project' ? 'project' : 'scene'; state.sceneId = options.sceneId || currentSceneId();
        if (!state.sceneId) state.scope = 'project';
        state.versions = []; state.selectedId = ''; state.preview = null; state.cursor = null; state.at = ''; q('at').value = ''; state.returnVersionId = ''; state.busy = false;
        state.trigger = document.activeElement;
        q('project').textContent = snapshot.project.name || snapshot.project.title || '';
        q('tools').hidden = true; q('old-text').textContent = ''; q('current-text').textContent = ''; q('structure').textContent = '';
        if (!q('dialog').open) q('dialog').showModal();
        renderList(); status('正在读取稿件版本…'); await guarded(() => load());
    }
    function bind() {
        if (state.bound || !q('dialog')) return;
        state.bound = true;
        document.addEventListener('click', event => { if (event.target.closest('[data-open-manuscript-versions]')) guarded(() => open()); });
        q('close').addEventListener('click', close);
        q('dialog').addEventListener('cancel', event => { event.preventDefault(); close(); });
        document.querySelectorAll('[data-mv-scope]').forEach(button => button.addEventListener('click', () => guarded(async () => { if (state.busy) return; state.scope = button.dataset.mvScope; state.selectedId = ''; state.preview = null; state.sceneId = currentSceneId(); controls(); await load(); })));
        q('more').addEventListener('click', () => guarded(() => load(true)));
        q('scene').addEventListener('change', () => guarded(async () => { state.sceneId = q('scene').value; await select(state.selectedId); }));
        q('restore').addEventListener('click', () => guarded(() => restore()));
        q('return').addEventListener('click', () => guarded(() => restore(state.returnVersionId)));
        q('save-name').addEventListener('click', () => guarded(() => metadata({ name: q('name').value.trim() })));
        q('pin').addEventListener('click', () => guarded(() => metadata({ pinned: !(state.preview?.version?.pinned) })));
        q('save-limits').addEventListener('click', () => guarded(limits));
        q('locate').addEventListener('click', () => guarded(() => locate()));
        q('clear-at').addEventListener('click', () => guarded(() => locate(true)));
    }
    window.ManuscriptVersions = { open, bind };
    Promise.resolve(window.DraftHarborFragmentsReady).then(bind);
})();
