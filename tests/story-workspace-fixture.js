const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const http = require('http');
const projectService = require('../desktop/services/project-service');
const settingsService = require('../desktop/services/settings-service');
const { startDesktopServers } = require('../desktop/local-server');

const prose = '潮水退到石阶下面时，苏晚才看见那封信。\n\n信封没有邮戳，只有父亲失踪前画过的蓝色灯塔。她没有拆开，只把它压在旧航海日志下面。\n\n“今晚别点灯。”摆渡人说。\n\n苏晚望向对岸。废弃的灯塔亮了三次，第三次之后，渡船上的钟停了。';
const repairText = '苏晚望向对岸。废弃的灯塔亮了三次，钟声却迟迟没有落下。';
const source = '凌晨两点，旧港亮起了蓝色灯号。苏晚沿着石阶走下去，海水在最后一级台阶前停住。';
const projects = ['story-harbor', 'story-mountain'];

function scriptedReply(action, context = {}) {
    if (action === 'draft') return prose;
    if (action === 'repair') return repairText;
    if (action === 'prepare') return JSON.stringify({ decisions: [
        { title: '拆信：以亲情换取线索', action: '苏晚当着摆渡人的面拆信，追问父亲的下落。', cost: '摆渡人拒绝再送她过河。', consequence: '她必须自己寻找通往灯塔的旧路。', beats: ['发现信封', '拆信质问', '渡船离开'] },
        { title: '藏信：让秘密继续发酵', action: '她藏起信件，假装相信摆渡人的警告。', cost: '错过当晚唯一的渡船。', consequence: '次日有人来索取她没有承认见过的信。', beats: ['藏信', '试探', '目送渡船'] },
        { title: '点灯：主动承担危险', action: '苏晚点亮旧港信号灯，向对岸发出回应。', cost: '暴露自己的位置，牵连守港人。', consequence: '沉默多年的灯塔给出回应。', beats: ['听见警告', '决定点灯', '等待回应'] }
    ] });
    const text = context.candidate || context.source || (action === 'extract' ? source : prose);
    const quote = ['废弃的灯塔亮了三次', '旧港亮起了蓝色灯号'].find(value => text.includes(value)) || text.slice(0, Math.min(20, text.length));
    const start = text.indexOf(quote);
    return JSON.stringify({ findings: action === 'extract' ? [] : [{ kind: 'craft', message: '钟停了是明确的异变；可以保留原因未明的悬念。', quote, start, end: start + quote.length, suggestion: '保留观察，不替人物解释。' }], knowledge: [
        { kind: 'world', text: quote.includes('旧港') ? '旧港曾出现蓝色灯号。' : '废弃灯塔在此夜亮了三次。', certainty: 'explicit', character: '', quote, start, end: start + quote.length },
        ...(action === 'extract' || !text.includes('今晚别点灯。') ? [] : [{ kind: 'belief', text: '摆渡人认为今晚不该点灯。', character: '摆渡人', certainty: 'claim', quote: '今晚别点灯。', start: text.indexOf('今晚别点灯。'), end: text.indexOf('今晚别点灯。') + '今晚别点灯。'.length }])
    ] });
}

async function startFixture() {
    const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'draftharbor-story-fixture-'));
    const verifiedRoot = path.resolve(dataRoot);
    const requests = [], pending = new Set(), plans = [];
    let servers;
    const provider = http.createServer(async (req, res) => {
        let raw = ''; for await (const chunk of req) { raw += chunk; if (raw.length > 2e6) { res.writeHead(413); res.end(); return; } }
        const sendJson = (status, value) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
        if (req.url === '/control' && req.method === 'GET') return sendJson(200, { requests, held: pending.size, queued: plans.length });
        if (req.url === '/control' && req.method === 'POST') {
            const value = JSON.parse(raw || '{}');
            if (value.command === 'release') { for (const finish of pending) finish(); }
            else if (value.command === 'disconnect') { for (const finish of pending) finish(true); }
            else plans.push(value);
            return sendJson(200, { ok: true });
        }
        if (req.url !== '/v1/chat/completions' || req.method !== 'POST') return sendJson(404, { error: 'Fixture route not found' });
        const body = JSON.parse(raw), prompt = body.messages.map(message => message.content).join('\n');
        const action = /STORY_ACTION:(\w+)/.exec(prompt)?.[1];
        requests.push({ action, body });
        const plan = plans.shift() || {};
        if (plan.error) return sendJson(400, { error: { message: '本地验收：计划中的生成失败', type: 'fixture_failure' } });
        if (!action) return sendJson(400, { error: { message: 'Missing STORY_ACTION marker' } });
        const context = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
        const text = plan.text ?? scriptedReply(action, context);
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' }); res.flushHeaders();
        const emit = content => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`);
        const emitReasoning = reasoning => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: reasoning }, finish_reason: null }] })}\n\n`);
        if (plan.reasoning) emitReasoning(plan.reasoning);
        const split = Math.max(1, Math.floor(text.length / 2)); emit(text.slice(0, split));
        const finish = disconnect => { pending.delete(finish); if (res.destroyed || res.writableEnded) return; if (disconnect) return res.destroy(); if (plan.reasoningTail) emitReasoning(plan.reasoningTail); emit(text.slice(split)); res.end('data: [DONE]\n\n'); };
        res.on('close', () => pending.delete(finish));
        if (plan.hold) pending.add(finish); else finish();
    });
    await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
    const controlUrl = `http://127.0.0.1:${provider.address().port}/control`;
    try {
        await settingsService.writeSettings(dataRoot, { providerSettings: { mode: 'api', provider: 'openai-compatible', endpoint: `http://127.0.0.1:${provider.address().port}/v1/chat/completions`, model: 'story-loopback-fixture', apiKey: 'fixture-only' }, generationDefaults: { maxTokens: 4000, temperature: 0.7 } });
        for (const [index, id] of projects.entries()) await projectService.createProject(dataRoot, { id, title: index ? '山城末班电车' : '潮汐城档案', chapters: [{ id: 'chapter-1', title: index ? '雨停之前' : '雾港来信', order: 0 }], scenes: [
            { id: 'scene-1', chapterId: 'chapter-1', title: index ? '遗失的车票' : '石阶上的信', content: index ? '林砚在末班电车上拾到一张过期二十年的车票。背面写着母亲的名字，墨迹还是湿的。' : source, order: 0 },
            { id: 'scene-2', chapterId: 'chapter-1', title: index ? '总站的灯' : '航海日志', content: index ? '总站没有人。值班室的收音机里，却传来她刚才在车上说过的话。' : '日志最后一页写着明天的日期，落款却是苏晚自己的名字。', order: 1 }
        ] });
        servers = await startDesktopServers({ appRoot: path.resolve(__dirname, '..'), dataRoot, revealPath: async () => '' });
        return { appUrl: servers.appUrl, dataRoot, controlUrl, projects, requests, plans, async close() {
            await servers.close(); provider.closeAllConnections(); await new Promise(resolve => provider.close(resolve));
            if (path.dirname(verifiedRoot) !== path.resolve(os.tmpdir()) || !path.basename(verifiedRoot).startsWith('draftharbor-story-fixture-')) throw new Error('Refusing cleanup outside verified fixture directory');
            await fs.rm(verifiedRoot, { recursive: true, force: true });
        } };
    } catch (error) { provider.closeAllConnections(); provider.close(); throw error; }
}

module.exports = { startFixture, prose, repairText, source, projects };
if (require.main === module) startFixture().then(fixture => {
    console.log(JSON.stringify({ appUrl: fixture.appUrl, dataRoot: fixture.dataRoot, controlUrl: fixture.controlUrl, projects }, null, 2));
    let closing = false;
    const close = async () => { if (closing) return; closing = true; await fixture.close(); process.exit(0); };
    process.on('SIGTERM', close); process.on('SIGINT', close);
}).catch(error => { console.error(error); process.exitCode = 1; });
