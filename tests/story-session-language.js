const assert = require('assert/strict');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const projects = require('../desktop/services/project-service');
const { createStorySessionService } = require('../desktop/services/story-session-service');

(async () => {
    const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'story-language-'));
    try {
        const made = await projects.createProject(dataRoot, { id: 'language-project', title: '中文小说' });
        const base = { dataRoot, projectId: made.project.id };
        const requests = [];
        const chinese = '雨停了。门上的牌子写着 OPEN。';
        const english = 'The rain stopped. The sign on the door said OPEN.';
        const service = createStorySessionService({ generate: async request => {
            requests.push(request);
            const text = request.context.candidate || request.context.source;
            if (request.action === 'prepare') return JSON.stringify({ decisions: [1, 2, 3].map(index => ({ title: `方向${index}`, action: '她推开门。', cost: '留下脚印。', consequence: '有人发现她来过。', beats: ['推门'] })) });
            if (request.action === 'draft') return request.context.brief.intent.includes('英语写作') ? english : chinese;
            if (request.action === 'repair') return '雨声渐渐停了。';
            return JSON.stringify({ findings: request.action === 'review' ? [{ kind: 'craft', message: '观察可以保留。', quote: 'OPEN', start: text.indexOf('OPEN'), end: text.indexOf('OPEN') + 4, suggestion: '保持人物视角。' }] : [], knowledge: [{ kind: 'world', text: '门上的牌子写着 OPEN。', character: '', certainty: 'explicit', quote: 'OPEN', start: text.indexOf('OPEN'), end: text.indexOf('OPEN') + 4 }] });
        } });
        let { session } = await service.createSession({ ...base, sceneId: made.project.scenes[0].id, brief: { intent: '写她在雨后发现一扇陌生的门。', styleExample: 'The rain was gone, but the streets remembered.' } });
        const args = () => ({ ...base, sessionId: session.id, expectedRevision: session.revision });
        const run = async (action, extra = {}) => {
            session = (await service.startJob({ ...args(), action, ...extra })).session;
            for (let attempt = 0; attempt < 200; attempt++) {
                session = (await service.getSession({ ...base, sessionId: session.id })).session;
                if (session.job.status !== 'running') break;
                await new Promise(resolve => setTimeout(resolve, 5));
            }
            assert.equal(session.job.status, 'completed', `${action}: ${session.job.error || 'timed out'}`);
            return requests.at(-1);
        };
        for (const action of ['prepare', 'draft', 'review', 'extract', 'repair']) {
            const request = await run(action, action === 'repair' ? { range: { start: 0, end: 4 }, instruction: '把声音变化写得自然一点。' } : {});
            assert.match(request.prompt, /默认使用简体中文/, `${action} must state the default output language instead of leaving English task instructions to decide it`);
            assert.match(request.prompt, /brief\.intent.*brief\.styleNotes.*instruction/s, `${action} must identify author-owned requirements that may override the default language`);
            assert.match(request.prompt, /明确要求.*其他语言/s, `${action} must permit an explicit language request`);
            assert.match(request.prompt, /JSON.*字段名.*枚举值.*保持原样/s, `${action} must not translate the machine-readable output contract`);
            assert.match(request.prompt, /quote.*原文.*不得翻译/s, `${action} must preserve exact evidence even if it is English`);
            assert.match(request.prompt, /范例.*不.*切换.*语言/s, `${action} must not silently switch language because a reference sample is English`);
            assert.equal(request.context.brief.styleExample, 'The rain was gone, but the streets remembered.', 'the language rule must preserve the author-provided reference verbatim');
        }
        const reviewed = session.candidates.find(candidate => candidate.review?.findings?.length);
        assert.equal(reviewed.review.findings[0].quote, 'OPEN', 'English evidence remains exact after review and extraction');
        assert.equal(reviewed.review.knowledge[0].quote, 'OPEN');

        session = (await service.updateSession({ ...args(), brief: { intent: '本幕请使用英语写作。' } })).session;
        const explicitEnglish = await run('draft');
        assert.equal(explicitEnglish.context.brief.intent, '本幕请使用英语写作。', 'explicit language instructions reach the model');
        assert.match(explicitEnglish.prompt, /按作者明确要求的语言输出/, 'author language requests take precedence over the default');
        assert.equal(session.candidates.find(candidate => candidate.id === session.activeCandidateId).text, english, 'the service does not reject or translate intentionally English output');
        console.log('Story language contracts passed: Chinese default for five actions, author override, exact evidence and JSON contract preservation.');
    } finally {
        await fs.rm(dataRoot, { recursive: true, force: true });
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
