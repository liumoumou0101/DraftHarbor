/* global nativeEditorState workshopState */
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { createFixture } = require('./workshop-agent-fixture');
const workshop = require('../desktop/services/workshop-service');
const projects = require('../desktop/services/project-service');

(async () => {
    const text = '先核对离港事实，再比较等待的动机。';
    const fixture = await createFixture({ companion: true, reasoningSummary: text });
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    try {
        await page.goto(fixture.servers.appUrl);
        await page.locator('[data-view-panel="bookshelf"] .desktop-project-card[data-project-id="agent-demo"]').click();
        await page.waitForFunction(() => nativeEditorState.snapshot?.project.id === 'agent-demo');
        await page.locator('[data-view-target="workshop"]').click();
        await page.locator('[data-workshop-input]').fill('核对动机，保留正文。');
        await page.locator('[data-workshop-send]').click();
        await page.waitForFunction(() => !workshopState.generating && document.querySelector('[data-companion-branch]'));
        await page.evaluate(() => window.Companion.flush());
        const saved = (await workshop.listSessions(fixture.dataRoot, 'agent-demo')).sessions[0];
        const assistant = saved.messages.at(-1);
        assert.ok(assistant.meta.workshopAgent.reasoningSummary?.text.includes(text), 'the real session store must retain returned summaries');
        assert.strictEqual(assistant.meta.workshopAgent.reasoningSummary.status, 'completed');
        assert.ok(!assistant.content.includes(text), 'summaries must not become author-facing answer text');
        assert.ok(!JSON.stringify(saved).includes('fixture-thought-signature'), 'opaque thought signatures are never persisted');
        assert.ok(fixture.requests.every(request => !JSON.stringify(request.messages).includes(text)), 'summaries never become later tool prompts');
        assert.strictEqual((await projects.openProject(fixture.dataRoot, 'agent-demo')).project.scenes[0].content, fixture.ORIGINAL);
        await page.reload();
        await page.waitForFunction(() => nativeEditorState.snapshot?.project.id === 'agent-demo');
        await page.locator('[data-view-target="workshop"]').click();
        const summary = page.locator('[data-workshop-reasoning]').last();
        await summary.locator('summary').click();
        assert.ok((await summary.locator('pre').textContent()).includes(text), 'reopening a saved companion task must restore its summary');
        assert.ok((await page.locator('[data-workshop-agent-result] summary').first().textContent()).includes('查阅与处理过程'), 'tool steps keep their separate disclosure');
        if (process.env.COMPANION_REASONING_SCREENSHOT) await page.screenshot({ path: process.env.COMPANION_REASONING_SCREENSHOT });
        assert.deepStrictEqual(errors, []);
        console.log('Companion reasoning passed: local provider → stored assistant summary → reload, separate prose and tool steps.');
    } finally { await browser.close(); await fixture.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
