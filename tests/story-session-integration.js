const assert = require('assert/strict');
const { startFixture, prose, repairText, source } = require('./story-workspace-fixture');
const projectService = require('../desktop/services/project-service');
const settingsService = require('../desktop/services/settings-service');

(async () => {
    const fixture = await startFixture();
    const projectId = fixture.projects[0];
    let session;
    async function api(route, input, expectedStatus = 200) {
        const response = await fetch(`${fixture.appUrl}/api/story-sessions${route}`, input ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) } : {});
        const text = await response.text();
        assert.equal(response.status, expectedStatus, `${route}: ${text}`);
        const result = JSON.parse(text);
        if (result.session) session = result.session;
        return result;
    }
    const mutation = extra => ({ projectId, sessionId: session.id, expectedRevision: session.revision, ...extra });
    async function reload() { return api(`/session?projectId=${projectId}&sessionId=${session.id}`); }
    async function waitJob() {
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline) {
            await reload();
            if (session.job?.status !== 'running') return session;
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        throw new Error('Fixture job did not finish in ten seconds');
    }
    async function action(name, extra = {}) { await api('/start', mutation({ action: name, ...extra })); await waitJob(); assert.equal(session.job.status, 'completed', session.job.error); }
    async function control(value) { await fetch(fixture.controlUrl, { method: 'POST', body: JSON.stringify(value) }); }
    try {
        const settings = await settingsService.readSettings(fixture.dataRoot);
        await settingsService.updateSettings(fixture.dataRoot, {
            providerProfiles: [{ ...settings.providerSettings, id: 'workflow-fixture', name: '工作流验收', model: 'workflow-loopback-fixture' }],
            workflowGeneration: { providerProfileId: 'workflow-fixture' }
        });
        await api('/create', { projectId, sceneId: 'scene-1', brief: { intent: '苏晚发现父亲留下的信，保持灯塔的秘密。' } });
        const id = session.id;
        await api('/update', mutation({ brief: { ...session.brief, boundaries: '不解释灯塔发光的原因。' } }));
        await reload(); assert.equal(session.id, id); assert.match(session.brief.boundaries, /不解释/);
        await api('/update', mutation({ expectedRevision: session.revision - 1, selectedDecisionId: '' }), 409);
        await api(`/session?projectId=${fixture.projects[1]}&sessionId=${id}`, undefined, 404);
        await action('extract'); assert.ok(session.sourceReview.knowledge.length, 'source can be inspected before drafting');
        await action('prepare'); assert.equal(session.decisions.length, 3);
        await api('/update', mutation({ selectedDecisionId: session.decisions[1].id }));
        await action('draft');
        let candidate = session.candidates.find(value => value.id === session.activeCandidateId);
        assert.equal(candidate.text, prose);
        assert.equal((await projectService.openProject(fixture.dataRoot, projectId)).project.scenes.find(scene => scene.id === 'scene-1').content, source, 'draft is separate from manuscript');
        const start = prose.lastIndexOf('苏晚望向对岸。');
        await action('repair', { range: { start, end: prose.length, quote: prose.slice(start) }, instruction: '只修改末段的钟声，保留灯塔闪烁。' });
        candidate = session.candidates.find(value => value.id === session.activeCandidateId);
        const repaired = prose.slice(0, start) + repairText;
        assert.equal(candidate.text, repaired, 'repair changes only the captured range');
        await action('review');
        candidate = session.candidates.find(value => value.id === session.activeCandidateId);
        const knowledge = candidate.review.knowledge;
        assert.ok(knowledge.length >= 2);
        for (const entry of knowledge) assert.equal(candidate.text.slice(entry.start, entry.end), entry.quote);
        await reload(); assert.equal(session.activeCandidateId, candidate.id, 'candidate persists across reload');
        await control({ error: true });
        await api('/start', mutation({ action: 'draft' })); await waitJob();
        assert.equal(session.job.status, 'failed'); assert.equal(session.activeCandidateId, candidate.id, 'failure preserves candidate');
        await control({ hold: true });
        const requestCount = fixture.requests.length;
        await api('/start', mutation({ action: 'draft' }));
        const holdDeadline = Date.now() + 10000;
        while (fixture.requests.length === requestCount && Date.now() < holdDeadline) await new Promise(resolve => setTimeout(resolve, 20));
        assert.equal(fixture.requests.length, requestCount + 1, 'cancel reaches a real held loopback stream');
        await api('/cancel', { projectId, sessionId: id }); await waitJob();
        assert.equal(session.job.status, 'cancelled'); assert.equal(session.activeCandidateId, candidate.id);
        await control({ command: 'release' });
        await api('/adopt', mutation({ candidateId: candidate.id, acceptedKnowledgeIds: [knowledge[0].id] }));
        let project = (await projectService.openProject(fixture.dataRoot, projectId)).project;
        assert.equal(project.scenes.find(scene => scene.id === 'scene-1').content, repaired);
        const adoption = session.adoptions[session.adoptions.length - 1];
        assert.equal(session.source.text, repaired, 'adoption reconciles the saved source');
        await action('review');
        candidate = session.candidates.find(value => value.id === session.activeCandidateId);
        const findings = candidate.review.findings;
        await control({ text: JSON.stringify({ findings: [], knowledge: [{ kind: 'reader', certainty: 'explicit', text: '苏晚尚未拆信。', quote: '她没有拆开' }] }) });
        await action('extract');
        candidate = session.candidates.find(value => value.id === session.activeCandidateId);
        assert.deepEqual(candidate.review.findings, findings, 'knowledge extraction preserves review findings');
        await api('/update', mutation({ candidateText: `${repaired}\n苏晚收起信封。` }));
        candidate = session.candidates.find(value => value.id === session.activeCandidateId);
        assert.equal(candidate.stale, false, 'editing an adopted candidate uses the current saved source');
        await api('/adopt', mutation({ candidateId: candidate.id, acceptedKnowledgeIds: [] }));
        const secondAdoption = session.adoptions.at(-1);
        const restored = await api('/undo', mutation({ adoptionId: secondAdoption.id }));
        assert.equal(session.source.text, repaired);
        assert.equal(restored.knowledge.find(item => item.id === knowledge[0].id).status, 'accepted', 'undo restores earlier evidence provenance');
        project = (await projectService.openProject(fixture.dataRoot, projectId)).project;
        const otherText = `${project.scenes.find(scene => scene.id === 'scene-2').content}\n这行是另一场景的手写修改。`;
        project.scenes.find(scene => scene.id === 'scene-2').content = otherText;
        await projectService.saveProject(fixture.dataRoot, project);
        await api('/undo', mutation({ adoptionId: adoption.id }));
        project = (await projectService.openProject(fixture.dataRoot, projectId)).project;
        assert.equal(project.scenes.find(scene => scene.id === 'scene-1').content, source); assert.equal(project.scenes.find(scene => scene.id === 'scene-2').content, otherText, 'undo preserves unrelated edits');
        const other = (await projectService.openProject(fixture.dataRoot, fixture.projects[1])).project;
        assert.match(other.scenes.find(scene => scene.id === 'scene-1').content, /林砚/, 'other project remains isolated');
        await api('/new-scene', { projectId, afterSceneId: 'scene-1', title: '下一夜' });
        assert.notEqual(session.sceneId, 'scene-1'); assert.equal(session.source.text, '');
        await action('draft');
        candidate = session.candidates.find(value => value.id === session.activeCandidateId);
        project = (await projectService.openProject(fixture.dataRoot, projectId)).project;
        project.scenes.find(scene => scene.id === session.sceneId).content = '作者在生成后手写的新原文。';
        await projectService.saveProject(fixture.dataRoot, project);
        await api('/adopt', mutation({ candidateId: candidate.id, acceptedKnowledgeIds: [] }), 409);
        assert.equal((await projectService.openProject(fixture.dataRoot, projectId)).project.scenes.find(scene => scene.id === session.sceneId).content, '作者在生成后手写的新原文。', 'source conflict preserves author edits');
        assert.ok(fixture.requests.length >= 5); assert.ok(fixture.requests.every(request => request.body.model === 'workflow-loopback-fixture'));
        const effective = await reload();
        assert.equal(effective.generation.profileId, 'workflow-fixture');
        assert.equal(effective.generation.model, 'workflow-loopback-fixture');
        console.log('Story HTTP integration passed: persisted brief/candidate, optimistic/source conflict, project isolation, configured workflow model, prepare/draft/exact repair/review/extract evidence, failure/cancel retention, continued revision after adoption and two-step scene-scoped undo, next scene.');
    } finally { await fixture.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

