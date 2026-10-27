(function () {
    'use strict';
    const ui = () => window.WorkshopUI;
    const q = name => document.querySelector(`[data-companion-${name}]`);
    const node = (tag, text, className) => { const element = document.createElement(tag); if (text) element.textContent = text; if (className) element.className = className; return element; };
    const button = (text, action, data) => { const element = node('button', text); element.type = 'button'; if (data) element.setAttribute(data, ''); element.onclick = () => Promise.resolve(action()).catch(error => ui().status(error.message, 'error')); return element; };
    let boardSignature = '';
    function source(item) {
        if (item.kind === 'entry') {
            const entry = compendiumState.entries.find(entry => entry.id === (item.id || item.sourceId));
            if (!entry || entry.id !== compendiumState.selectedId || !compendiumState.dirty) return entry;
            return { ...entry, title: document.querySelector('[data-compendium-title]')?.value ?? entry.title, summary: document.querySelector('[data-compendium-summary]')?.value ?? entry.summary, body: document.querySelector('[data-compendium-body]')?.value ?? entry.body };
        }
        const id = item.id || item.sourceId;
        const scene = ui().native().snapshot?.scenes?.find(scene => scene.id === id);
        if (!scene) return null;
        const content = id === nativeEditorState.activeSceneId && nativeEditorState.dirty ? nativeEditorElements().editor?.value : nativeSceneContent(id);
        return { ...scene, content: content ?? nativeSceneContent(id) };
    }
    function sourceText(item) { const value = source(item); return value ? [value.title, value.summary, value.content, value.body, ...(value.tags || []), ...(value.aliases || []), ...Object.values(value.characterProfile || {})].filter(Boolean).join('\n') : null; }
    async function decide(branch, status, reason, siblings) {
        if (ui().state().generating) throw new Error('请等待当前任务结束，再保存决定。');
        const captured = ui().capture(), task = window.Companion.state(captured.session);
        if (!task) return;
        const existing = task.decisions.find(item => item.branchId === branch.id);
        if (status === 'accepted') task.decisions.forEach(item => { if (siblings.includes(item.branchId) && item.status === 'accepted' && item.branchId !== branch.id) item.status = 'superseded'; });
        const choice = { id: existing?.id || 'decision-' + crypto.randomUUID(), branchId: branch.id, text: [branch.title, branch.action, '代价：' + branch.cost, '后果：' + branch.consequence].join('\n'), reason: reason.trim(), status, createdAt: new Date().toISOString() };
        if (existing) Object.assign(existing, choice); else task.decisions.push(choice);
        ui().render();
        await window.Companion.save(captured);
        if (ui().isCurrent(captured)) { ui().status('作者决定已保存，后续讨论会记住。', 'ok'); ui().render(); }
    }
    function render(item, message) {
        if (!q('shell')) return;
        const run = message.meta?.workshopAgent, artifacts = run?.artifacts;
        let panel = item.querySelector('[data-companion-artifacts]');
        if (!artifacts) { panel?.remove(); return; }
        const task = window.Companion.state(ui().session());
        const context = run.context;
        const signature = JSON.stringify([artifacts, task?.decisions, ui().state().generating]);
        if (panel?.dataset.signature === signature) return;
        if (!panel) { panel = node('section', '', 'companion-artifacts'); panel.dataset.companionArtifacts = ''; item.querySelector('.desktop-workshop-message-body').append(panel); }
        const activeReasons = new Map(Array.from(panel.querySelectorAll('[data-branch-reason]'), field => [field.dataset.branchReason, field.value]));
        panel.replaceChildren(); panel.dataset.signature = signature;
        for (const evidence of artifacts.evidence || []) {
            const details = node('details', '', 'companion-evidence');
            details.append(node('summary', '原文依据 · ' + (source(evidence)?.title || '来源已移除')));
            details.append(node('blockquote', evidence.quote), node('p', evidence.note)); panel.append(details);
        }
        const ids = (artifacts.branches || []).map(branch => branch.id);
        for (const branch of artifacts.branches || []) {
            const card = node('article', '', 'companion-branch'); card.dataset.companionBranch = branch.id;
            card.append(node('h3', branch.title), node('p', branch.action), node('p', '代价 · ' + branch.cost), node('p', '后果 · ' + branch.consequence));
            if (branch.beats?.length) { const steps = node('ol'); branch.beats.forEach(beat => steps.append(node('li', beat))); card.append(steps); }
            const reason = node('textarea'); reason.rows = 2; reason.dataset.branchReason = branch.id; reason.setAttribute('aria-label', '选择或放弃的理由 · ' + branch.title); reason.placeholder = '可补充你的理由，让搭档记住这个取舍'; reason.value = activeReasons.get(branch.id) || task?.decisions.find(item => item.branchId === branch.id)?.reason || '';
            const actions = node('div', '', 'companion-branch-actions');
            actions.append(button('采用这个方向', () => decide(branch, 'accepted', reason.value, ids), 'data-companion-branch-accept'), button('放弃这个方向', () => decide(branch, 'rejected', reason.value, ids), 'data-companion-branch-reject'), button('交给工作流', () => window.Companion.showHandoff({ intent: [branch.title, branch.action, ...(branch.beats || [])].join('\n'), notes: '代价：' + branch.cost + '\n后果：' + branch.consequence }, context), 'data-companion-handoff'));
            const chosen = task?.decisions.find(item => item.branchId === branch.id);
            if (chosen) card.append(node('p', ({ accepted: '已选定 · 作为创作计划保存', rejected: '已放弃 · 后续避免重复推荐', superseded: '已有新的选择' })[chosen.status], 'companion-choice-status'));
            card.append(reason, actions); panel.append(card);
        }
        if (artifacts.handoff) panel.append(button('把本次建议交给工作流', () => window.Companion.showHandoff(artifacts.handoff, context), 'data-companion-handoff'));
    }
    function refresh() {
        const session = ui().session(), task = window.Companion.state(session);
        if (!task) { boardSignature = ''; if (q('notice-count')) q('notice-count').textContent = ''; q('notices')?.replaceChildren(node('p', '打开作品后，提醒会安静地留在这里。')); q('decisions')?.replaceChildren(node('p', '开始一个任务，留下你的创作决定。')); return; }
        let added = false;
        for (const message of session.messages || []) {
            const run = message.meta?.workshopAgent;
            if (!run?.artifacts || message.meta.companionNoticesImported) continue;
            for (const [index, reminder] of (run?.artifacts?.reminders || []).entries()) {
                const id = `${run.id}:reminder:${index}`;
                if (!task.notices.some(item => item.id === id)) { task.notices.push({ id, text: reminder.text, kind: reminder.kind, sourceId: reminder.id, quote: reminder.quote, status: 'new', createdAt: new Date().toISOString() }); added = true; }
            }
            message.meta.companionNoticesImported = true;
            added = true;
        }
        if (added) window.Companion.save().catch(() => {});
        const signature = JSON.stringify([session.projectId, session.id, task.decisions, task.notices, window.Companion.pending(), !!window.Companion.failed()]);
        if (signature === boardSignature) return; boardSignature = signature;
        const notices = q('notices'), decisions = q('decisions');
        if (!notices || !decisions) return;
        notices.replaceChildren(); decisions.replaceChildren();
        const unseen = task.notices.filter(item => item.status !== 'dismissed');
        q('notice-count').textContent = unseen.length ? String(unseen.length) : '';
        if (!unseen.length) notices.append(node('p', '暂时没有待处理提醒。提醒不会打断你的写作。', 'companion-section-empty'));
        unseen.forEach(item => {
            const card = node('article', '', 'companion-notice'); card.append(node('p', item.text));
            if (item.quote) card.append(node('blockquote', item.quote));
            card.append(button('忽略这条提醒', async () => { item.status = 'dismissed'; refresh(); await window.Companion.save(); refresh(); })); notices.append(card);
        });
        if (!task.decisions.length) decisions.append(node('p', '选择或放弃一个分支后，取舍与理由会保存在这里。', 'companion-section-empty'));
        [...task.decisions].reverse().forEach(item => {
            const card = node('article', '', 'companion-decision'); card.append(node('strong', ({ accepted: '已选定的计划', rejected: '已放弃的方向', superseded: '已被后续选择替代' })[item.status]), node('p', item.text));
            if (item.reason) card.append(node('p', '你的理由：' + item.reason));
            if (item.status !== 'superseded') card.append(button('撤回这个决定', async () => { item.status = 'superseded'; refresh(); await window.Companion.save(); refresh(); })); decisions.append(card);
        });
        const status = node('p', window.Companion.failed() ? '保存失败，决定仍保留在当前窗口。' : window.Companion.pending() ? '正在保存决定…' : '决定已保存；设想尚未写入正文。'); status.dataset.companionDecisionStatus = ''; decisions.append(status);
        if (window.Companion.failed()) decisions.append(button('重试保存任务', async () => { await window.Companion.save(); refresh(); }));
    }
    function checkChangedSources() {
        const session = ui().session(), task = window.Companion.state(session);
        if (!task) return;
        let added = false;
        for (const message of session.messages || []) {
            const run = message.meta?.workshopAgent;
            for (const evidence of run?.artifacts?.evidence || []) {
                const value = sourceText(evidence), id = `${run.id}:changed:${evidence.kind}:${evidence.id}`;
                const notified = message.meta.companionChangedSources || [];
                if ((value === null || !value.includes(evidence.quote)) && !notified.includes(id) && !task.notices.some(item => item.id === id)) {
                    task.notices.push({ id, text: '引用内容已变化，先前的判断可能需要复核。此提醒只说明文字有变化。', kind: evidence.kind, sourceId: evidence.id, quote: evidence.quote, status: 'new', createdAt: new Date().toISOString() }); added = true;
                    message.meta.companionChangedSources = [...notified, id];
                }
            }
        }
        if (added) { refresh(); window.Companion.save().then(refresh).catch(() => {}); }
    }
    window.CompanionArtifacts = { render, refresh, checkChangedSources };
})();
