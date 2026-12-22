    const workshopSessionState = { projectId: '', snapshot: null, sessionId: '', loadId: 0, revision: 0, drafts: new Map(), saves: new Map(), chat: null, creating: false };

    function captureWorkshopSession(session = selectedWorkshopSession()) {
        return { projectId: (session && session.projectId) || currentProjectId(), snapshot: nativeEditorState.snapshot, sessionId: session && session.id, session };
    }

    function isCurrentWorkshopSession(captured, includeSelection = true) {
        return !!captured && captured.projectId === currentProjectId() && captured.snapshot === nativeEditorState.snapshot
            && (!includeSelection || captured.sessionId === workshopState.selectedId);
    }

    function syncWorkshopIdentity() {
        const state = workshopSessionState;
        const projectId = currentProjectId();
        const snapshot = nativeEditorState.snapshot;
        if (state.projectId === projectId && state.snapshot === snapshot && state.sessionId === workshopState.selectedId) return;
        const selected = selectedWorkshopSession();
        if (state.projectId !== projectId || (selected && selected.projectId !== projectId)) {
            workshopState.sessions = (snapshot?.workshopSessions || []).filter(session => session.projectId === projectId);
            workshopState.selectedId = workshopState.sessions[0]?.id || '';
            workshopState.selectedAssistantMessageId = '';
        }
        if (state.chat) { state.chat.cancelled = true; state.chat.controller.abort(); state.chat = null; }
        workshopState.generating = false;
        if (state.projectId !== projectId || state.snapshot !== snapshot) state.loadId += 1;
        state.projectId = projectId;
        state.snapshot = snapshot;
        state.sessionId = workshopState.selectedId;
        workshopState.input = state.drafts.get(`${projectId}:${state.sessionId}`) || '';
        setWorkshopStatus(projectId ? `${workshopState.sessions.length} 个对话` : '未打开项目', projectId ? 'ok' : 'info');
        if (window.WorkshopAgent) window.WorkshopAgent.sync();
    }

    function rememberWorkshopInput(value) {
        workshopState.input = value;
        workshopSessionState.drafts.set(`${currentProjectId()}:${workshopState.selectedId}`, value);
    }

    function workshopElements() {
        return {
            projectLabel: document.querySelector('[data-workshop-project-label]'),
            projectSummary: document.querySelector('[data-workshop-project-summary]'),
            projectName: document.querySelector('[data-workshop-project-name]'),
            projectStats: document.querySelector('[data-workshop-project-stats]'),
            status: document.querySelector('[data-workshop-status]'),
            newButton: document.querySelector('[data-workshop-new]'),
            list: document.querySelector('[data-workshop-session-list]'),
            title: document.querySelector('[data-workshop-title]'),
            deleteButton: document.querySelector('[data-workshop-delete]'),
            contractEnabled: document.querySelector('[data-workshop-contract-enabled]'),
            contractContent: document.querySelector('[data-workshop-contract-content]'),
            contractSave: document.querySelector('[data-workshop-contract-save]'),
            messages: document.querySelector('[data-workshop-messages]'),
            emptyState: document.querySelector('[data-workshop-empty]'),
            emptyContent: document.querySelector('[data-workshop-empty-content]'),
            input: document.querySelector('[data-workshop-input]'),
            inputRow: document.querySelector('.desktop-workshop-input-row'),
            composer: document.querySelector('.desktop-workshop-composer'),
            template: document.querySelector('[data-workshop-template]'),
            send: document.querySelector('[data-workshop-send]'),
            toCompendium: document.querySelector('[data-workshop-to-compendium]'),
            toSummary: document.querySelector('[data-workshop-to-summary]'),
            insertDraft: document.querySelector('[data-workshop-insert-draft]'),
            outputActions: document.querySelector('[data-workshop-output-actions]'),
            moreButton: document.querySelector('[data-workshop-more]'),
            moreMenu: document.querySelector('[data-workshop-more-menu]'),
            contractPanel: document.querySelector('[data-workshop-contract-panel]'),
            contractToggle: document.querySelector('[data-workshop-contract-toggle]'),
            contractClose: document.querySelector('[data-workshop-contract-close]')
        };
    }

    const WORKSHOP_STARTERS = [
        '人物卡住了：TA 现在会怎么做？',
        '这场戏不通，卡在哪里？',
        '帮我拆下一场：要完成什么、谁在场、怎么收。'
    ];

    function closeWorkshopMoreMenu() {
        const { moreButton, moreMenu } = workshopElements();
        if (moreMenu) moreMenu.hidden = true;
        if (moreButton) moreButton.setAttribute('aria-expanded', 'false');
    }

    function toggleWorkshopMoreMenu() {
        const { moreButton, moreMenu } = workshopElements();
        if (!moreMenu) return;
        const nextHidden = !moreMenu.hidden;
        moreMenu.hidden = nextHidden;
        if (moreButton) moreButton.setAttribute('aria-expanded', nextHidden ? 'false' : 'true');
    }

    function closeWorkshopContract() {
        const { contractPanel } = workshopElements();
        if (contractPanel) contractPanel.hidden = true;
    }

    function toggleWorkshopContract() {
        closeWorkshopMoreMenu();
        const { contractPanel } = workshopElements();
        if (!contractPanel || !selectedWorkshopSession()) return;
        contractPanel.hidden = !contractPanel.hidden;
    }

    async function applyWorkshopStarter(text) {
        if (!currentProjectId()) {
            setView('bookshelf');
            return;
        }
        if (!selectedWorkshopSession()) await createWorkshopSession();
        rememberWorkshopInput(text);
        renderWorkshop();
        const { input } = workshopElements();
        if (input) {
            input.focus();
            input.setSelectionRange(input.value.length, input.value.length);
        }
    }

    function appendWorkshopStarters(container, starters = WORKSHOP_STARTERS) {
        const list = document.createElement('div');
        list.className = 'desktop-workshop-empty-starters';
        starters.forEach((text) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'desktop-workshop-empty-starter';
            button.textContent = text;
            button.addEventListener('click', () => applyWorkshopStarter(text));
            list.appendChild(button);
        });
        container.appendChild(list);
    }

    function selectedWorkshopSession() {
        return workshopState.sessions.find((session) => session.id === workshopState.selectedId) || null;
    }

    function defaultWorkshopTemplates() {
        const schema = window.DraftHarborPromptTemplateSchema;
        return schema && typeof schema.defaultPromptTemplates === 'function'
            ? schema.defaultPromptTemplates('workshop', currentProjectId())
            : [];
    }

    function selectedWorkshopTemplate() {
        const session = selectedWorkshopSession();
        const templateId = (session && session.promptTemplateId) || 'default-workshop-coach';
        return workshopState.templates.find((prompt) => prompt.id === templateId)
            || workshopState.templates[0]
            || {};
    }

    function renderWorkshopTemplateOptions() {
        const elements = workshopElements();
        if (!elements.template) return;
        const session = selectedWorkshopSession();
        const current = (session && session.promptTemplateId) || 'default-workshop-coach';
        if (!workshopState.templates.length) {
            workshopState.templates = defaultWorkshopTemplates();
        }
        elements.template.replaceChildren();
        workshopState.templates.forEach((prompt) => {
            const option = document.createElement('option');
            option.value = prompt.id;
            option.textContent = prompt.title || prompt.id;
            elements.template.appendChild(option);
        });
        if (workshopState.templates.some((prompt) => prompt.id === current)) {
            elements.template.value = current;
        }
    }

    async function loadWorkshopTemplates(captured = captureWorkshopSession(), isCurrent = () => isCurrentWorkshopSession(captured, false)) {
        const projectId = captured.projectId;
        const defaults = defaultWorkshopTemplates();
        if (!projectId) {
            workshopState.templates = defaults;
            return;
        }
        try {
            const response = await fetch(`/api/prompts?${new URLSearchParams({ projectId, category: 'workshop' }).toString()}`, { cache: 'no-store' });
            const result = await response.json().catch(() => ({}));
            if (!response.ok || !result.ok) throw new Error(result.error || `HTTP ${response.status}`);
            if (isCurrent()) workshopState.templates = result.prompts && result.prompts.length ? result.prompts : defaults;
        } catch (error) {
            console.warn('Failed to load workshop prompts:', error);
            if (isCurrent()) workshopState.templates = defaults;
        }
    }

    function selectedAssistantMessage() {
        const session = selectedWorkshopSession();
        if (!session) return null;
        if (workshopState.selectedAssistantMessageId) {
            const selected = (session.messages || []).find((message) => message.id === workshopState.selectedAssistantMessageId);
            if (selected && selected.role === 'assistant') return selected;
        }
        return [...(session.messages || [])].reverse().find((message) => message.role === 'assistant' && message.content) || null;
    }

    function setWorkshopStatus(message, tone = 'info') {
        const { status } = workshopElements();
        if (!status) return;
        status.textContent = message || '';
        status.dataset.tone = tone;
    }

    function renderWorkshop() {
        syncWorkshopIdentity();
        const elements = workshopElements();
        const projectId = currentProjectId();
        const projectName = currentProjectName();
        const session = selectedWorkshopSession();
        const assistant = selectedAssistantMessage();
        const agentMode = !!(window.WorkshopAgent && window.WorkshopAgent.mode() === 'agent');
        if (elements.projectLabel) elements.projectLabel.textContent = projectId ? `当前项目：${projectName}` : '请先在书库打开或新建一个项目。';
        if (elements.projectSummary) {
            elements.projectSummary.hidden = !projectId;
            if (projectId) {
                if (elements.projectName) elements.projectName.textContent = projectName;
                const scene = currentNativeScene();
                const entries = compendiumState.entries || [];
                if (elements.projectStats) elements.projectStats.textContent = `${workshopState.sessions.length} 个对话${entries.length ? ` · ${entries.length} 张资料` : ''}${scene ? ` · 当前场景：${scene.title || '未命名'}` : ''}`;
            }
        }
        if (elements.newButton) elements.newButton.disabled = !projectId || workshopState.generating || workshopSessionState.creating;
        if (elements.deleteButton) elements.deleteButton.disabled = !session || workshopState.generating;
        if (elements.moreButton) elements.moreButton.disabled = !session;
        if (elements.contractToggle) elements.contractToggle.disabled = !session;
        if (!session) closeWorkshopContract();
        if (elements.title) elements.title.textContent = session ? session.title : '选择或新建对话';
        if (elements.contractEnabled) {
            elements.contractEnabled.disabled = !session || workshopState.generating;
            elements.contractEnabled.checked = !!(session && session.directiveContract && session.directiveContract.enabled);
        }
        if (elements.contractContent) {
            elements.contractContent.disabled = !session || workshopState.generating;
            const contractText = session && session.directiveContract ? session.directiveContract.content || '' : '';
            if (elements.contractContent.value !== contractText) elements.contractContent.value = contractText;
        }
        if (elements.contractSave) elements.contractSave.disabled = !session || workshopState.generating;
        if (elements.input && elements.input.value !== workshopState.input) elements.input.value = workshopState.input;
        if (elements.input) elements.input.disabled = !session || workshopState.generating;
        if (elements.inputRow) elements.inputRow.hidden = !session;
        if (elements.composer) elements.composer.hidden = !session;
        renderWorkshopTemplateOptions();
        if (elements.template) {
            elements.template.disabled = !session || workshopState.generating;
            if (session) elements.template.value = session.promptTemplateId || 'default-workshop-coach';
        }
        if (elements.send) elements.send.disabled = !session || workshopState.generating || !workshopState.input.trim();
        [elements.toCompendium, elements.toSummary, elements.insertDraft].forEach((button) => {
            if (button) {
                button.disabled = !assistant || workshopState.generating;
            }
        });
        if (elements.outputActions) elements.outputActions.hidden = !assistant;

        if (elements.list) {
            elements.list.replaceChildren();
            if (!projectId) {
                const empty = document.createElement('div');
                empty.className = 'desktop-workshop-session';
                empty.textContent = '打开项目后创建对话。';
                elements.list.appendChild(empty);
            } else if (!workshopState.sessions.length) {
                const empty = document.createElement('div');
                empty.className = 'desktop-workshop-session';
                empty.textContent = '还没有对话。';
                elements.list.appendChild(empty);
            } else {
                workshopState.sessions.forEach((item) => {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.className = 'desktop-workshop-session';
                    button.disabled = !!(window.WorkshopAgent && !window.WorkshopAgent.canLeave(false));
                    button.classList.toggle('is-active', item.id === workshopState.selectedId);
                    const title = document.createElement('strong');
                    title.textContent = item.title || '新对话';
                    const meta = document.createElement('span');
                    meta.textContent = `${(item.messages || []).length} 条消息`;
                    button.append(title, meta);
                    button.addEventListener('click', () => {
                        if (window.WorkshopAgent && !window.WorkshopAgent.canLeave()) return;
                        workshopState.selectedId = item.id;
                        workshopState.selectedAssistantMessageId = '';
                        renderWorkshop();
                    });
                    elements.list.appendChild(button);
                });
            }
        }

        if (elements.emptyState && elements.emptyContent) {
            const hasMessages = session && (session.messages || []).length > 0;
            if (!projectId) {
                elements.emptyState.hidden = false;
                elements.emptyContent.replaceChildren();
                const heading = document.createElement('h3');
                heading.textContent = window.Companion ? '在你的故事旁边' : '想清楚再写';
                const desc = document.createElement('p');
                desc.textContent = window.Companion ? '打开一部作品，搭档就能带着正文与资料，陪你查证、推演和作出决定。' : '这里用来讨论人物、情节和下一场，不直接往稿纸里写。';
                const action = document.createElement('button');
                action.className = 'desktop-primary-action';
                action.type = 'button';
                action.textContent = '去书库打开项目';
                action.addEventListener('click', () => setView('bookshelf'));
                elements.emptyContent.append(heading, desc, action);
            } else if (!hasMessages) {
                elements.emptyState.hidden = false;
                elements.emptyContent.replaceChildren();
                const heading = document.createElement('h3');
                heading.textContent = window.Companion ? '哪一处，让故事停了下来？' : agentMode ? '让助手核对当前作品' : session ? '问一句' : '先想清楚';
                const desc = document.createElement('p');
                desc.textContent = window.Companion ? '我会查阅作品、提出有依据的异议，把不同走法的代价摊开。最后由你决定。' : agentMode ? '描述你要核对或整理的内容。助手会读取需要的正文与资料，修改由你确认。' : '选一个开头，或自己输入。可用 @[资料] 和 #[场景] 带上上下文。';
                elements.emptyContent.append(heading, desc);
                appendWorkshopStarters(elements.emptyContent, window.Companion ? [
                    '这里的人物行动可信吗？查阅前文，有依据地反驳我。',
                    '保持结局不变，给我两条真正不同的走法，说明各自的代价。',
                    '试演这场谈判，让它谈崩，但双方都不能突然犯蠢。'
                ] : agentMode ? [
                    '核对当前场景的人物动机与资料是否一致，先列出发现。',
                    '整理当前作品中的伏笔，标出尚未交代的线索。',
                    '检查现有资料卡，提出需要补充或修正的内容。'
                ] : WORKSHOP_STARTERS);
            } else {
                elements.emptyState.hidden = true;
            }
        }

        renderWorkshopMessages();
        if (window.WorkshopAgent) window.WorkshopAgent.renderMode();
        if (window.Companion) window.Companion.refresh();
        renderContextStrip();
    }

    function renderWorkshopReasoning(item, message) {
        if (message.role !== 'assistant') return;
        const run = message.meta?.workshopAgent;
        const state = run?.reasoningSummary || message.meta?.reasoningSummary;
        const text = typeof state?.text === 'string' ? state.text : '';
        const phase = run && !['running', 'applying'].includes(run.status) ? run.status : state?.status;
        const running = !!state && (phase === 'waiting' || phase === 'streaming' || phase === 'running');
        let panel = item.querySelector('[data-workshop-reasoning]');
        if (!panel) {
            panel = document.createElement('details');
            panel.dataset.workshopReasoning = '';
            panel.className = 'desktop-workshop-reasoning';
            const heading = document.createElement('summary');
            heading.textContent = '模型思考摘要';
            const status = document.createElement('p');
            status.dataset.workshopReasoningStatus = '';
            const model = document.createElement('p');
            model.dataset.workshopReasoningModel = '';
            const content = document.createElement('pre');
            content.tabIndex = 0;
            content.setAttribute('aria-label', '模型思考摘要');
            panel.append(heading, model, status, content);
            item.querySelector('.desktop-workshop-message-body').insertBefore(panel, item.querySelector('[data-workshop-agent-result]'));
            panel.open = running || run?.status === 'running';
        }
        const content = panel.querySelector('pre');
        const identity = panel.querySelector('[data-workshop-reasoning-model]');
        identity.textContent = state?.model ? `生成模型：${[state.provider, state.model].filter(Boolean).join(' · ')}` : '生成模型未记录';
        if (content.textContent !== text) {
            const scrollTop = content.scrollTop;
            const selection = window.getSelection();
            const reading = selection && !selection.isCollapsed && content.contains(selection.anchorNode);
            const follow = !reading && content.scrollHeight - content.clientHeight - scrollTop < 48;
            if (content.firstChild && content.childNodes.length === 1 && text.startsWith(content.textContent)) {
                content.firstChild.appendData(text.slice(content.textContent.length));
            } else content.textContent = text;
            content.scrollTop = follow ? content.scrollHeight : scrollTop;
        }
        content.hidden = !text;
        const status = panel.querySelector('[data-workshop-reasoning-status]');
        status.textContent = !state ? '此记录未保存模型思考摘要。' : text
            ? running ? '正在接收模型返回的摘要…' : ['cancelled', 'failed', 'expired'].includes(phase)
                ? '生成已中断，已保留收到的摘要。' : '服务商返回的摘要，供核对提示词效果。'
            : running ? '等待模型返回摘要…' : '本次模型未返回可展示的思考摘要。';
        let copy = panel.querySelector('[data-workshop-reasoning-copy]');
        if (text && !copy) {
            copy = document.createElement('button');
            copy.type = 'button';
            copy.dataset.workshopReasoningCopy = '';
            copy.className = 'desktop-secondary-action';
            copy.textContent = '复制摘要';
            copy.addEventListener('click', async () => {
                try { await navigator.clipboard.writeText(content.textContent); copy.textContent = '已复制'; }
                catch { copy.textContent = '复制失败，请选中文字复制'; }
            });
            panel.append(copy);
        } else if (!text && copy) copy.remove();
    }

    function renderWorkshopMessages() {
        const { messages } = workshopElements();
        if (!messages) return;
        const session = selectedWorkshopSession();
        const key = `${currentProjectId()}:${session ? session.id : ''}`;
        const changedSession = messages.dataset.session !== key;
        const selection = window.getSelection();
        const reading = selection && !selection.isCollapsed && messages.contains(selection.anchorNode);
        const follow = changedSession || (!reading && messages.scrollHeight - messages.clientHeight - messages.scrollTop < 48);
        if (changedSession) { messages.replaceChildren(); messages.dataset.session = key; }
        const existing = new Map(Array.from(messages.children).map(item => [item.dataset.messageId, item]));
        for (const message of (session && session.messages) || []) {
            let item = existing.get(message.id);
            if (!item) {
                item = document.createElement('article');
                item.className = 'desktop-workshop-message';
                item.dataset.messageId = message.id;
                item.dataset.role = message.role;
                const avatar = document.createElement('span');
                avatar.className = 'desktop-workshop-message-avatar';
                avatar.textContent = message.role === 'assistant' ? '助' : '我';
                const body = document.createElement('div');
                body.className = 'desktop-workshop-message-body';
                const role = document.createElement('button');
                role.type = 'button';
                role.className = 'desktop-workshop-message-role';
                role.textContent = message.role === 'assistant' ? '助手' : '你';
                role.disabled = message.role !== 'assistant';
                role.addEventListener('click', () => { workshopState.selectedAssistantMessageId = message.id; renderWorkshop(); });
                const content = document.createElement('div');
                content.className = 'desktop-workshop-message-text';
                body.append(role, content);
                item.append(avatar, body);
                messages.appendChild(item);
            }
            existing.delete(message.id);
            item.classList.toggle('is-selected', message.id === workshopState.selectedAssistantMessageId);
            const content = item.querySelector('.desktop-workshop-message-text');
            const text = message.content || (message.role === 'assistant' && workshopState.generating && !message.meta?.workshopAgent ? '生成中…' : '');
            if (content.textContent !== text) {
                if (content.firstChild && content.childNodes.length === 1 && text.startsWith(content.textContent)) content.firstChild.appendData(text.slice(content.textContent.length));
                else content.textContent = text;
            }
            if (window.WorkshopAgent) window.WorkshopAgent.renderMessage(item, message);
            renderWorkshopReasoning(item, message);
            if (window.Companion) window.Companion.renderArtifacts(item, message);
        }
        existing.forEach(item => item.remove());
        if (follow) messages.scrollTop = messages.scrollHeight;
    }

    async function loadWorkshopSessions() {
        syncWorkshopIdentity();
        const captured = captureWorkshopSession();
        const projectId = captured.projectId;
        const requestId = ++workshopSessionState.loadId;
        const revision = workshopSessionState.revision;
        const current = () => isCurrentWorkshopSession(captured, false) && requestId === workshopSessionState.loadId && revision === workshopSessionState.revision;
        await loadWorkshopTemplates(captured, current);
        if (!current()) return;
        if (!projectId) {
            workshopState.sessions = [];
            workshopState.selectedId = '';
            setWorkshopStatus('未打开项目', 'info');
            renderWorkshop();
            return;
        }
        try {
            const response = await fetch(`/api/workshop-sessions?${new URLSearchParams({ projectId }).toString()}`, { cache: 'no-store' });
            const result = await response.json().catch(() => ({}));
            if (!current() || workshopState.generating) return;
            if (!response.ok || !result.ok) throw new Error(result.error || `HTTP ${response.status}`);
            workshopState.sessions = result.sessions || [];
            if (!workshopState.sessions.some((session) => session.id === workshopState.selectedId)) {
                workshopState.selectedId = workshopState.sessions[0] ? workshopState.sessions[0].id : '';
            }
            if (nativeEditorState.snapshot) nativeEditorState.snapshot.workshopSessions = workshopState.sessions;
        } catch (error) {
            if (!current()) return;
            console.warn('Failed to load workshop sessions:', error);
            setWorkshopStatus(`读取对话失败：${error.message || error}`, 'error');
        }
        renderWorkshop();
        if (current() && window.WorkshopAgent) window.WorkshopAgent.restore();
    }

    async function saveWorkshopSession(session, captured = captureWorkshopSession(session)) {
        const projectId = captured.projectId;
        if (!projectId || !session) return null;
        workshopSessionState.revision += 1;
        const body = JSON.stringify({ projectId, session });
        const key = projectId;
        const previous = workshopSessionState.saves.get(key) || Promise.resolve();
        const pending = previous.catch(() => {}).then(async () => {
            const response = await fetch('/api/workshop-sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
            const result = await response.json().catch(() => ({}));
            if (!response.ok || !result.ok) throw new Error(result.error || `HTTP ${response.status}`);
            if (isCurrentWorkshopSession(captured, false) && captured.snapshot) captured.snapshot.workshopSessions = workshopState.sessions;
            return result.session;
        });
        workshopSessionState.saves.set(key, pending);
        try { return await pending; }
        finally { if (workshopSessionState.saves.get(key) === pending) workshopSessionState.saves.delete(key); }
    }

    async function createWorkshopSession() {
        const projectId = currentProjectId();
        if (!projectId || !window.DraftHarborWorkshopSchema || workshopSessionState.creating || workshopState.generating) return;
        const captured = captureWorkshopSession();
        const elements = workshopElements();
        const session = window.DraftHarborWorkshopSchema.createWorkshopSession({
            projectId,
            title: `对话 ${workshopState.sessions.length + 1}`,
            promptTemplateId: (elements.template && elements.template.value) || 'default-workshop-coach'
        });
        workshopSessionState.creating = true;
        renderWorkshop();
        try {
            const saved = await saveWorkshopSession(session, captured);
            if (!isCurrentWorkshopSession(captured, false)) return;
            workshopState.sessions = [saved, ...workshopState.sessions];
            if (captured.snapshot) captured.snapshot.workshopSessions = workshopState.sessions;
            workshopState.selectedId = saved.id;
            workshopState.selectedAssistantMessageId = '';
        } catch (error) {
            if (isCurrentWorkshopSession(captured, false)) setWorkshopStatus(`创建失败：${error.message || error}`, 'error');
        } finally { workshopSessionState.creating = false; renderWorkshop(); }
    }

    async function saveWorkshopDirectiveContract() {
        const elements = workshopElements();
        const session = selectedWorkshopSession();
        if (!session || workshopState.generating) return;
        const captured = captureWorkshopSession(session);
        const enabled = !!(elements.contractEnabled && elements.contractEnabled.checked);
        const content = elements.contractContent ? elements.contractContent.value.trim() : '';
        if (enabled && !content) {
            setWorkshopStatus('启用会话指令前请填写内容。', 'error');
            return;
        }
        session.directiveContract = {
            enabled,
            content,
            reinforcedAt: new Date().toISOString(),
            pinMode: 'off'
        };
        try {
            await saveWorkshopSession(session, captured);
            if (isCurrentWorkshopSession(captured)) { setWorkshopStatus(enabled ? '会话指令已启用。' : '会话指令已关闭。', 'ok'); closeWorkshopContract(); }
        } catch (error) { if (isCurrentWorkshopSession(captured)) setWorkshopStatus(`保存失败：${error.message || error}`, 'error'); }
        if (isCurrentWorkshopSession(captured)) renderWorkshop();
    }

    async function sendWorkshopMessage() {
        if (window.WorkshopAgent && window.WorkshopAgent.mode() === 'agent') return window.WorkshopAgent.start();
        const projectId = currentProjectId();
        const session = selectedWorkshopSession();
        const text = workshopState.input.trim();
        if (!projectId || !session || !text || workshopState.generating) return;
        const captured = captureWorkshopSession(session);
        const run = { ...captured, controller: new AbortController(), cancelled: false };
        workshopSessionState.chat = run;
        const userMessage = window.DraftHarborWorkshopSchema.createWorkshopMessage({ role: 'user', content: text });
        const assistantMessage = window.DraftHarborWorkshopSchema.createWorkshopMessage({ role: 'assistant', content: '', meta: { reasoningSummary: { text: '', status: 'waiting', truncated: false } } });
        session.messages = [...(session.messages || []), userMessage, assistantMessage];
        session.updatedAt = new Date().toISOString();
        rememberWorkshopInput('');
        workshopState.selectedAssistantMessageId = assistantMessage.id;
        workshopState.generating = true;
        setWorkshopStatus('生成中...', 'info');
        renderWorkshop();
        try {
            const prompt = window.DraftHarborWorkshopPrompt.buildWorkshopPrompt({
                project: {
                    ...captured.snapshot,
                    currentSceneId: nativeEditorState.activeSceneId
                },
                session: {
                    ...session,
                    messages: session.messages.slice(0, -2)
                },
                template: selectedWorkshopTemplate(),
                message: text,
                currentSceneId: nativeEditorState.activeSceneId
            });
            if (!desktopGenerationAvailable()) {
                throw new Error('Provider stream is not loaded');
            }
            await streamDesktopGeneration(prompt, (token, meta) => {
                if (run.cancelled || !isCurrentWorkshopSession(captured)) return;
                if (meta?.type === 'reasoning') {
                    if (typeof token !== 'string' || !token) return;
                    const summary = assistantMessage.meta.reasoningSummary;
                    if (!summary.truncated) {
                        const marker = '\n[摘要过长，已截断]';
                        const text = summary.text + token;
                        summary.truncated = text.length > 100000;
                        summary.text = summary.truncated ? text.slice(0, 100000 - marker.length) + marker : text;
                    }
                    summary.status = 'streaming';
                    renderWorkshopMessages();
                    return;
                }
                if (meta && meta.type && meta.type !== 'content') return;
                assistantMessage.content += token;
                renderWorkshopMessages();
            }, runtimeProviderConfig({
                taskKind: 'workshop-chat',
                signal: run.controller.signal,
                projectDirectiveStack: captured.snapshot && captured.snapshot.directiveStack,
                sessionDirective: session.directiveContract && session.directiveContract.enabled
                    ? {
                        id: 'run_session',
                        title: 'Workshop 会话指令',
                        enabled: true,
                        content: session.directiveContract.content,
                        scopes: ['workshop-chat'],
                        source: 'session'
                    }
                    : null
            }));
            assistantMessage.meta.reasoningSummary.status = run.cancelled ? 'cancelled' : assistantMessage.meta.reasoningSummary.text ? 'completed' : 'not-returned';
            await saveWorkshopSession(session, captured);
            if (isCurrentWorkshopSession(captured)) setWorkshopStatus(run.cancelled ? '讨论已停止' : '对话已保存', 'ok');
        } catch (error) {
            assistantMessage.meta.reasoningSummary.status = run.cancelled ? 'cancelled' : 'failed';
            assistantMessage.meta = { ...assistantMessage.meta, error: run.cancelled ? '已停止' : String(error.message || error) };
            if (!assistantMessage.content) assistantMessage.content = run.cancelled ? '讨论已停止。' : `生成失败：${error.message || error}`;
            assistantMessage.isError = !run.cancelled;
            try { await saveWorkshopSession(session, captured); } catch {}
            if (isCurrentWorkshopSession(captured)) {
                if (!run.cancelled) rememberWorkshopInput(text);
                setWorkshopStatus(run.cancelled ? '讨论已停止' : `生成失败：${error.message || error}`, 'error');
            }
        } finally {
            if (workshopSessionState.chat === run) { workshopSessionState.chat = null; workshopState.generating = false; renderWorkshop(); }
        }
    }

    async function deleteWorkshopSession() {
        const projectId = currentProjectId();
        const session = selectedWorkshopSession();
        if (!projectId || !session || workshopState.generating) return;
        const captured = captureWorkshopSession(session);
        if (!window.confirm(`删除对话“${session.title || '新对话'}”？`)) return;
        const response = await fetch('/api/delete-workshop-session', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ projectId, sessionId: session.id })
        });
        const result = await response.json().catch(() => ({}));
        if (!isCurrentWorkshopSession(captured, false)) return;
        if (!response.ok || !result.ok) {
            setWorkshopStatus(`删除失败：${result.error || response.status}`, 'error');
            return;
        }
        workshopState.sessions = workshopState.sessions.filter((item) => item.id !== session.id);
        workshopState.selectedId = workshopState.sessions[0] ? workshopState.sessions[0].id : '';
        if (captured.snapshot) captured.snapshot.workshopSessions = workshopState.sessions;
        renderWorkshop();
    }

    async function workshopOutputToCompendium() {
        const message = selectedAssistantMessage();
        const projectId = currentProjectId();
        if (!message || !projectId) return;
        if (!window.confirm('把这条回复保存为资料笔记？')) return;
        const scene = currentNativeScene();
        const sceneTitle = scene && scene.title ? scene.title : '';
        const title = sceneTitle ? `讨论：${sceneTitle}` : `讨论 ${new Date().toLocaleDateString('zh-CN')}`;
        const response = await fetch('/api/compendium', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                projectId,
                entry: {
                    type: 'note',
                    title,
                    summary: message.content.slice(0, 140),
                    body: message.content,
                    tags: ['workshop', sceneTitle].filter(Boolean),
                    contextPolicy: { mode: 'manual' },
                    alwaysInContext: false
                }
            })
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.ok) {
            setWorkshopStatus(`转资料失败：${result.error || response.status}`, 'error');
            return;
        }
        await loadCompendium();
        setWorkshopStatus(`已转为资料条目：${title}`, 'ok');
    }

    function workshopOutputToSummary() {
        const message = selectedAssistantMessage();
        const scene = currentNativeScene();
        if (!message || !scene) return;
        if (!window.confirm('用这条回复覆盖当前场景摘要？尚未保存。')) return;
        scene.summary = message.content.slice(0, 600);
        const elements = nativeEditorElements();
        if (elements.summary) elements.summary.value = scene.summary;
        renderNativeEditor();
        markNativeDirty('已写入场景摘要，未保存');
        setWorkshopStatus('已写入当前场景摘要', 'ok');
    }

    function workshopOutputInsertDraft() {
        const message = selectedAssistantMessage();
        const elements = nativeEditorElements();
        if (!message || !elements.editor) return;
        if (window.NativeRevisionBatches?.isEditorLocked()) {
            setWorkshopStatus('请先停止本组修订，再插入正文。', 'info');
            return;
        }
        if (!window.confirm('把这条回复追加到当前场景正文？尚未保存。')) return;
        elements.editor.value = elements.editor.value ? `${elements.editor.value}\n\n${message.content}` : message.content;
        flushNativeEditorFields();
        renderNativeEditor();
        markNativeDirty('已插入正文，未保存');
        setWorkshopStatus('已插入当前正文', 'ok');
    }

    function nativeSelectedOrSceneExcerpt() {
        const elements = nativeEditorElements();
        const scene = currentNativeScene();
        const text = elements.editor ? String(elements.editor.value || '') : (scene ? nativeSceneContent(scene.id) : '');
        let selected = '';
        if (typeof restoreNativeRewriteSelection === 'function') restoreNativeRewriteSelection();
        if (elements.editor && elements.editor.selectionStart !== elements.editor.selectionEnd) {
            selected = text.slice(elements.editor.selectionStart, elements.editor.selectionEnd).trim();
        } else if (nativeEditorState.rewrite && nativeEditorState.rewrite.selectionEnd > nativeEditorState.rewrite.selectionStart) {
            selected = text.slice(nativeEditorState.rewrite.selectionStart, nativeEditorState.rewrite.selectionEnd).trim();
        }
        const fallback = (scene && scene.summary ? scene.summary : text).trim();
        return {
            scene,
            selected,
            text: selected || fallback.slice(0, 1200),
            fullText: text
        };
    }

    async function ensureWorkshopSession() {
        let session = selectedWorkshopSession();
        if (session) return session;
        await createWorkshopSession();
        return selectedWorkshopSession();
    }

    async function sendNativeSelectionToWorkshop() {
        if (window.Companion) { await window.Companion.openFromSelection(); return; }
        const projectId = currentProjectId();
        const payload = nativeSelectedOrSceneExcerpt();
        if (!projectId || !payload.scene || !payload.text) return;
        const session = await ensureWorkshopSession();
        if (!session) return;
        const sceneTitle = payload.scene.title || '当前场景';
        rememberWorkshopInput([
            `请基于《${sceneTitle}》帮我讨论这段内容的下一步处理。`,
            '',
            payload.selected ? '选中片段：' : '场景片段：',
            payload.text
        ].join('\n'));
        setView('workshop');
        renderWorkshop();
        const elements = workshopElements();
        if (elements.input) {
            elements.input.focus();
            elements.input.setSelectionRange(elements.input.value.length, elements.input.value.length);
        }
    }

    async function saveNativeSelectionToCompendium() {
        const projectId = currentProjectId();
        const payload = nativeSelectedOrSceneExcerpt();
        if (!projectId || !payload.scene || !payload.text) return;
        const sceneTitle = payload.scene.title || '当前场景';
        const title = `来自《${sceneTitle}》的片段`;
        const response = await fetch('/api/compendium', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                projectId,
                entry: {
                    type: 'note',
                    title,
                    summary: payload.text.slice(0, 140),
                    body: payload.text,
                    tags: ['writer-fragment', sceneTitle].filter(Boolean),
                    contextPolicy: { mode: 'manual' },
                    alwaysInContext: false
                }
            })
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.ok) {
            setNativeSaveStatus(`保存资料失败：${result.error || response.status}`, 'error');
            return;
        }
        await loadCompendium();
        setNativeSaveStatus(`片段已保存为资料：${title}`, 'ok');
        setView('compendium');
    }

    function bindWorkshop() {
        const elements = workshopElements();
        if (elements.newButton) elements.newButton.addEventListener('click', createWorkshopSession);
        if (elements.deleteButton) elements.deleteButton.addEventListener('click', () => { closeWorkshopMoreMenu(); deleteWorkshopSession(); });
        if (elements.moreButton) {
            elements.moreButton.addEventListener('click', (event) => {
                event.stopPropagation();
                toggleWorkshopMoreMenu();
            });
        }
        if (elements.contractToggle) elements.contractToggle.addEventListener('click', toggleWorkshopContract);
        if (elements.contractClose) elements.contractClose.addEventListener('click', closeWorkshopContract);
        document.addEventListener('click', (event) => {
            const wrap = document.querySelector('.desktop-workshop-more-wrap');
            if (wrap && !wrap.contains(event.target)) {
                closeWorkshopMoreMenu();
                closeWorkshopContract();
            }
        });
        document.addEventListener('keydown', (event) => {
            if (event.key !== 'Escape') return;
            closeWorkshopMoreMenu();
            closeWorkshopContract();
        });
        if (elements.contractSave) elements.contractSave.addEventListener('click', saveWorkshopDirectiveContract);
        if (elements.input) {
            elements.input.addEventListener('input', () => {
                rememberWorkshopInput(elements.input.value);
                if (elements.send) elements.send.disabled = workshopState.generating || !workshopState.input.trim();
            });
            elements.input.addEventListener('keydown', (event) => {
                if (event.isComposing || event.keyCode === 229) return;
                if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    sendWorkshopMessage();
                }
            });
        }
        if (elements.template) {
            elements.template.addEventListener('change', async () => {
                const session = selectedWorkshopSession();
                if (!session || workshopState.generating) return;
                const captured = captureWorkshopSession(session);
                session.promptTemplateId = elements.template.value || 'default-workshop-coach';
                session.updatedAt = new Date().toISOString();
                try {
                    await saveWorkshopSession(session, captured);
                    if (isCurrentWorkshopSession(captured)) setWorkshopStatus('讨论角度已保存', 'ok');
                } catch (error) {
                    if (isCurrentWorkshopSession(captured)) setWorkshopStatus(`保存讨论角度失败：${error.message || error}`, 'error');
                }
                if (isCurrentWorkshopSession(captured)) renderWorkshop();
            });
        }
        if (elements.send) elements.send.addEventListener('click', sendWorkshopMessage);
        if (elements.toCompendium) elements.toCompendium.addEventListener('click', workshopOutputToCompendium);
        if (elements.toSummary) elements.toSummary.addEventListener('click', workshopOutputToSummary);
        if (elements.insertDraft) elements.insertDraft.addEventListener('click', workshopOutputInsertDraft);
        if (window.WorkshopAgent) window.WorkshopAgent.bind();
        renderWorkshop();
    }

    window.WorkshopUI = {
        capture: captureWorkshopSession, isCurrent: isCurrentWorkshopSession, persist: saveWorkshopSession,
        render: renderWorkshop, renderMessages: renderWorkshopMessages, elements: workshopElements,
        state: () => workshopState, native: () => nativeEditorState, compendium: () => compendiumState,
        input: rememberWorkshopInput, status: setWorkshopStatus, session: selectedWorkshopSession,
        create: createWorkshopSession,
        stopChat: () => {
            const run = workshopSessionState.chat;
            if (!run) return;
            run.cancelled = true;
            const summary = run.session?.messages?.at(-1)?.meta?.reasoningSummary;
            if (summary) summary.status = 'cancelled';
            run.controller.abort();
            workshopSessionState.chat = null;
            workshopState.generating = false;
            saveWorkshopSession(run.session, run).catch(error => setWorkshopStatus(`保存失败：${error.message}`, 'error'));
            renderWorkshop();
        }
    };
