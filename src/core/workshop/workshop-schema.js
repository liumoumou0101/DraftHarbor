(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.DraftHarborWorkshopSchema = factory();
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    const ROLES = Object.freeze(['user', 'assistant', 'system']);

    function cleanString(value, fallback = '') {
        const text = value === null || value === undefined ? fallback : String(value);
        return text.trim();
    }

    function timestamp(value) {
        if (value) {
            const date = new Date(value);
            if (!Number.isNaN(date.getTime())) return date.toISOString();
        }
        return new Date().toISOString();
    }

    function makeId(prefix) {
        return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    }

    function createWorkshopMessage(input = {}) {
        return {
            id: cleanString(input.id, makeId('message')),
            role: ROLES.includes(input.role) ? input.role : 'user',
            content: String(input.content || ''),
            createdAt: timestamp(input.createdAt || input.timestamp),
            isError: !!input.isError,
            meta: input.meta && typeof input.meta === 'object' ? input.meta : {}
        };
    }

    function normalizeCompanionState(input = {}) {
        const source = input && typeof input === 'object' ? input : {};
        const bounded = (value, max) => cleanString(value).slice(0, max);
        const stableTime = value => {
            const date = value ? new Date(value) : null;
            return date && !Number.isNaN(date.getTime()) ? date.toISOString() : '';
        };
        let context = null;
        const raw = source.context;
        if (raw && ['scene', 'selection', 'entry', 'candidate', 'project'].includes(raw.kind)) {
            context = { kind: raw.kind, title: bounded(raw.title, 500), text: String(raw.text || '').slice(0, 12000) };
            ['sceneId', 'entryId'].forEach(key => { if (raw[key]) context[key] = bounded(raw[key], 300); });
            if (raw.truncated || String(raw.text || '').length > 12000) context.truncated = true;
        }
        const decisions = (Array.isArray(source.decisions) ? source.decisions : [])
            .filter(item => item && ['accepted', 'rejected', 'superseded'].includes(item.status) && cleanString(item.text))
            .slice(-100).map((item, index) => {
                const result = { id: bounded(item.id, 300) || 'decision-' + index, text: bounded(item.text, 4000), reason: bounded(item.reason, 4000), status: item.status, createdAt: stableTime(item.createdAt) };
                if (item.branchId) result.branchId = bounded(item.branchId, 300);
                return result;
            });
        const notices = (Array.isArray(source.notices) ? source.notices : [])
            .filter(item => item && cleanString(item.text)).slice(-100).map((item, index) => {
                const result = { id: bounded(item.id, 300) || 'notice-' + index, text: bounded(item.text, 4000), status: item.status === 'dismissed' ? 'dismissed' : 'new', createdAt: stableTime(item.createdAt) };
                if (['scene', 'entry'].includes(item.kind)) result.kind = item.kind;
                if (item.sourceId) result.sourceId = bounded(item.sourceId, 300);
                if (item.quote) result.quote = bounded(item.quote, 4000);
                return result;
            });
        return { context, decisions, notices };
    }

    function createWorkshopSession(input = {}) {
        const now = timestamp(input.createdAt || input.created);
        const rawContract = input.directiveContract && typeof input.directiveContract === 'object'
            ? input.directiveContract : {};
        return {
            id: cleanString(input.id, makeId('workshop')),
            projectId: cleanString(input.projectId),
            title: cleanString(input.title || input.name, '新对话') || '新对话',
            promptTemplateId: cleanString(input.promptTemplateId, 'default-workshop-coach') || 'default-workshop-coach',
            messages: Array.isArray(input.messages) ? input.messages.map(createWorkshopMessage) : [],
            companion: normalizeCompanionState(input.companion),
            directiveContract: {
                enabled: !!rawContract.enabled,
                content: cleanString(rawContract.content),
                reinforcedAt: cleanString(rawContract.reinforcedAt),
                pinMode: ['off', 'tail', 'sandwich'].includes(rawContract.pinMode) ? rawContract.pinMode : 'off'
            },
            createdAt: timestamp(input.createdAt || input.created || now),
            updatedAt: timestamp(input.updatedAt || input.modified || now)
        };
    }

    function normalizeWorkshopSessions(sessions = [], projectId = '') {
        const seen = new Set();
        return (Array.isArray(sessions) ? sessions : [])
            .map((session) => createWorkshopSession({
                ...session,
                projectId: cleanString(session && session.projectId, projectId)
            }))
            .filter((session) => {
                if (seen.has(session.id)) return false;
                seen.add(session.id);
                return true;
            })
            .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    }

    return {
        ROLES,
        normalizeCompanionState,
        createWorkshopMessage,
        createWorkshopSession,
        normalizeWorkshopSessions
    };
});
