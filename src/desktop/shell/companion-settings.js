/* global beginSettingsMutation */
(function () {
    'use strict';

    function normalize(value) {
        const source = value && typeof value === 'object' ? value : {};
        return { providerProfileId: String(source.providerProfileId || 'inherit').trim() || 'inherit', model: String(source.model || '').trim() };
    }

    window.companionModelConfiguration = function () {
        const settings = settingsState.settings || {};
        const config = normalize(settings.companionGeneration);
        const profiles = (settings.providerProfiles || []).map(profile => ({ id: profile.id, name: profile.name, model: profile.model || '' }));
        const selected = profiles.find(profile => profile.id === config.providerProfileId);
        const provider = settings.providerSettings || {};
        const local = settings.localModelSettings || {};
        const resolvedModel = config.model || (selected && selected.model) || provider.model || local.model || '';
        return { ...config, profiles, label: (selected ? selected.name : '沿用默认连接') + (resolvedModel ? ' · ' + resolvedModel : '') };
    };

    window.saveCompanionModelSettings = async function (input) {
        const next = normalize(input);
        const release = beginSettingsMutation();
        try {
            const response = await fetch('/api/settings', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ settings: { companionGeneration: next } })
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok || !result.ok) throw new Error(result.error || '搭档模型设置保存失败。');
            const confirmed = result.settings && result.settings.companionGeneration;
            if (!confirmed || typeof confirmed.providerProfileId !== 'string' || typeof confirmed.model !== 'string'
                || confirmed.providerProfileId !== next.providerProfileId || confirmed.model !== next.model) {
                throw new Error('服务器未确认搭档模型设置，请重试。');
            }
            settingsState.settings.companionGeneration = normalize(confirmed);
            return window.companionModelConfiguration();
        } finally {
            release();
        }
    };
})();
