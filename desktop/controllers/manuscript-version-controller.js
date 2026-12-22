const BASE = '/api/manuscript-versions';

function createController({ service, readJsonPayload, jsonResponse, projectToLegacySnapshot }) {
    const versions = service || require('../services/manuscript-version-service').createManuscriptVersionService();
    return async function handleManuscriptVersions(request, response, dataRoot, parsedUrl) {
        const route = parsedUrl.pathname;
        if (route !== BASE && !route.startsWith(BASE + '/')) return false;
        try {
            let result;
            if (request.method === 'GET') {
                const query = parsedUrl.searchParams;
                const projectId = query.get('projectId') || '';
                if (route === BASE) result = await versions.list({ dataRoot, projectId, sceneId: query.get('sceneId') || '', cursor: query.get('cursor') || '', limit: query.get('limit') || '', ...(query.get('at') ? { at: query.get('at') } : {}) });
                else if (route === BASE + '/preview') result = await versions.preview({ dataRoot, projectId, versionId: query.get('versionId') || '', scope: query.get('scope') || 'scene', sceneId: query.get('sceneId') || '' });
                else { jsonResponse(response, 404, { ok: false, error: '找不到这个版本操作。' }); return true; }
            } else if (request.method === 'POST') {
                const actions = { restore: ['projectId', 'versionId', 'scope', 'sceneId', 'expectedWriterRevision'], metadata: ['projectId', 'versionId', 'name', 'pinned'], settings: ['projectId', 'quotaBytes', 'maxVersions'] };
                const action = route.slice(BASE.length + 1);
                if (!Object.prototype.hasOwnProperty.call(actions, action)) { jsonResponse(response, 404, { ok: false, error: '找不到这个版本操作。' }); return true; }
                const payload = await readJsonPayload(request);
                if (!payload || typeof payload !== 'object' || Array.isArray(payload)) { jsonResponse(response, 400, { ok: false, error: '版本请求格式无效。' }); return true; }
                const options = { dataRoot };
                for (const field of actions[action]) if (Object.prototype.hasOwnProperty.call(payload, field)) options[field] = payload[field];
                result = await versions[action](options);
                if (action === 'restore' && result.project) result = { ...result, project: projectToLegacySnapshot(result.project) };
            } else { jsonResponse(response, 405, { ok: false, error: '不支持这个版本操作。' }); return true; }
            jsonResponse(response, 200, result);
        } catch (error) {
            const requestedStatus = Number(error.status || error.statusCode);
            const status = [400, 404, 409, 413, 500, 507].includes(requestedStatus) ? requestedStatus : 500;
            jsonResponse(response, status, { ok: false, code: error.code || 'history_operation_failed', error: error.message || '稿件版本操作未完成。' });
        }
        return true;
    };
}

module.exports = { createController };
