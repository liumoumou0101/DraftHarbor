window.bindStoryModelPicker = function () {
    const q = name => document.querySelector('[data-story-model-' + name + ']');
    const toggle = q('toggle'), panel = q('panel');
    if (!toggle || !panel || toggle.dataset.modelPickerBound) return;
    toggle.dataset.modelPickerBound = 'true';
    const profile = q('profile'), choice = q('choice'), custom = q('custom');
    let settings = {}, catalogs = {}, sequence = 0, loading = false, saving = false;
    const catalog = window.DraftHarborModelCatalog;
    const status = message => { q('status').textContent = message || ''; };
    const selectedProfile = () => profile.value === 'inherit' ? settings.providerSettings : (settings.providerProfiles || []).find(item => item.id === profile.value);

    function option(value, label, disabled = false) {
        const node = document.createElement('option');
        node.value = value; node.textContent = label; node.disabled = disabled;
        return node;
    }
    function lock() {
        const busy = loading || saving;
        profile.disabled = choice.disabled = custom.disabled = busy;
        q('apply').disabled = busy || !selectedProfile() || (choice.value === '__custom__' && !custom.value.trim());
        panel.querySelector('[data-story-settings]').disabled = saving;
        toggle.disabled = saving;
        panel.setAttribute('aria-busy', String(busy));
    }
    function renderModels(savedModel = '') {
        const connection = selectedProfile();
        const defaultModel = connection?.model || '';
        choice.replaceChildren(option('', defaultModel ? '连接默认 · ' + defaultModel : '使用连接默认模型'));
        const models = catalog?.getProviderModels(connection?.provider, {
            catalog: catalogs[connection?.provider] || null,
            hidePrivacyRiskModels: !!settings.modelCatalogPreferences?.hidePrivacyRiskModels
        }) || [];
        const seen = new Set();
        for (const model of models) {
            if (!model.id || model.id === '__custom__' || seen.has(model.id)) continue;
            seen.add(model.id);
            const enabled = catalog.isOpencodeProvider?.(connection?.provider)
                ? catalog.isOpencodeGatewayCallable(model) : !catalog.isModelSelectable || catalog.isModelSelectable(model);
            choice.appendChild(option(model.id, catalog.modelOptionLabel?.(model) || model.label || model.id, !enabled));
        }
        choice.appendChild(option('__custom__', '填写其他模型名称…'));
        const known = savedModel && Array.from(choice.options).some(item => item.value === savedModel && !item.disabled);
        choice.value = savedModel ? (known ? savedModel : '__custom__') : '';
        custom.value = savedModel && !known ? savedModel : '';
        q('custom-row').hidden = choice.value !== '__custom__';
        lock();
    }
    function renderProfiles() {
        profile.replaceChildren(option('inherit', '使用写作默认连接'));
        for (const item of settings.providerProfiles || []) {
            if (item.id) profile.appendChild(option(item.id, item.name || item.provider || item.id));
        }
        const current = settings.workflowGeneration?.providerProfileId || 'inherit';
        if (!Array.from(profile.options).some(item => item.value === current)) profile.appendChild(option(current, '原连接已移除，请重新选择', true));
        profile.value = current;
        renderModels(settings.workflowGeneration?.model || '');
    }
    function close(focus = false) {
        ++sequence;
        panel.hidden = true; toggle.setAttribute('aria-expanded', 'false');
        if (focus) toggle.focus();
    }
    async function open() {
        const current = ++sequence;
        panel.hidden = false; toggle.setAttribute('aria-expanded', 'true');
        loading = true; status('正在读取已保存的模型连接…'); lock();
        try {
            const response = await fetch('/api/settings');
            const result = await response.json();
            if (!response.ok || !result.ok) throw new Error(result.error || '暂时无法读取连接');
            if (sequence !== current) return;
            settings = result.settings || {}; catalogs = result.modelCatalogs || {};
            renderProfiles(); status('');
        } catch (error) {
            if (sequence === current) { settings = {}; profile.replaceChildren(); choice.replaceChildren(); status('读取失败：' + error.message + '。关闭后可重试。'); }
        } finally {
            if (sequence === current) { loading = false; lock(); profile.focus(); }
        }
    }
    async function apply() {
        if (loading || saving || !selectedProfile()) return;
        const model = choice.value === '__custom__' ? custom.value.trim() : choice.value;
        if (choice.value === '__custom__' && !model) return;
        const selection = { providerProfileId: profile.value || 'inherit', model };
        saving = true; status('正在保存模型选择…'); lock();
        try {
            await window.saveStoryWorkspaceModelSettings(selection);
            saving = false; lock(); close(true);
        } catch (error) {
            status('保存未完成：' + error.message + '。请重试，或重新打开确认。');
        } finally { saving = false; lock(); }
    }
    toggle.addEventListener('click', () => panel.hidden ? open() : close());
    q('close').addEventListener('click', () => close(true));
    q('apply').addEventListener('click', apply);
    profile.addEventListener('change', () => { renderModels(); status(''); });
    choice.addEventListener('change', () => { q('custom-row').hidden = choice.value !== '__custom__'; status(''); lock(); if (!q('custom-row').hidden) custom.focus(); });
    custom.addEventListener('input', lock);
    panel.querySelector('[data-story-settings]').addEventListener('click', () => close());
    document.addEventListener('pointerdown', event => { if (!panel.hidden && !toggle.closest('.story-model-control').contains(event.target)) close(); });
    document.addEventListener('keydown', event => { if (event.key === 'Escape' && !panel.hidden) { event.preventDefault(); close(true); } });
};
