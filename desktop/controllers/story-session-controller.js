const { publicProviderError } = require('../services/generation-bridge-service');

const BASE = '/api/story-sessions';
const ACTIONS = Object.freeze({
  create: { method: 'createSession', fields: ['sceneId', 'brief'] },
  'new-scene': { method: 'newScene', fields: ['afterSceneId', 'title'] },
  update: { method: 'updateSession', revision: true, fields: ['brief', 'selectedDecisionId', 'activeCandidateId', 'candidateText'] },
  start: { method: 'startJob', revision: true, fields: ['action', 'range', 'instruction'] },
  cancel: { method: 'cancelJob', fields: [] },
  refresh: { method: 'refreshSource', revision: true, fields: [] },
  revise: { method: 'reviseSource', revision: true, fields: [] },
  adopt: { method: 'adoptCandidate', revision: true, fields: ['candidateId', 'acceptedKnowledgeIds'] },
  undo: { method: 'undoAdoption', revision: true, fields: ['adoptionId'] }
});

function createController({ storySessionService, readJsonPayload, jsonResponse }) {
  const service = storySessionService || require('../services/story-session-service');
  return async function handleStorySession(request, response, dataRoot, parsedUrl) {
    const route = parsedUrl.pathname;
    if (route !== BASE && !route.startsWith(`${BASE}/`)) return false;
    try {
      let result;
      if (request.method === 'GET' && (route === BASE || route === `${BASE}/session`)) {
        const options = { dataRoot, projectId: parsedUrl.searchParams.get('projectId') || '' };
        if (route.endsWith('/session')) {
          options.sessionId = parsedUrl.searchParams.get('sessionId') || '';
          result = await service.getSession(options);
        } else result = await service.listSessions(options);
      } else if (request.method === 'POST') {
        const action = ACTIONS[route.slice(BASE.length + 1)];
        if (!action) { jsonResponse(response, 404, { ok: false, error: '找不到这个创作操作。' }); return true; }
        const payload = await readJsonPayload(request);
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          jsonResponse(response, 400, { ok: false, error: '创作请求格式不正确。' }); return true;
        }
        if (action.revision && (!Number.isInteger(payload.expectedRevision) || payload.expectedRevision < 1)) {
          jsonResponse(response, 400, { ok: false, error: '缺少当前版本，请刷新后重试。' }); return true;
        }
        const options = { dataRoot, projectId: payload.projectId, sessionId: payload.sessionId };
        if (action.revision) options.expectedRevision = payload.expectedRevision;
        for (const field of action.fields) {
          if (Object.prototype.hasOwnProperty.call(payload, field)) options[field] = payload[field];
        }
        result = await service[action.method](options);
      } else {
        jsonResponse(response, request.method === 'GET' ? 404 : 405, { ok: false, error: '不支持这个创作请求。' });
        return true;
      }
      jsonResponse(response, 200, result);
    } catch (error) {
      const publicError = publicProviderError(error);
      const code = String(error && error.code || '');
      const status = Number(error && error.status) === 409 || /conflict|stale|revision/i.test(code)
        || /version changed|revision.*match|已更改|已变化|版本.*冲突/i.test(String(error && error.message || ''))
        ? 409 : /not_found|not found|不存在/i.test(`${code} ${error && error.message || ''}`) ? 404 : 400;
      jsonResponse(response, status, { ok: false, error: publicError.message, code: publicError.code });
    }
    return true;
  };
}

module.exports = { createController };
