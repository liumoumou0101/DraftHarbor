/* global nativeEditorState workshopState */
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { createFixture } = require('./workshop-agent-fixture');
const workshop = require('../desktop/services/workshop-service');
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

(async () => {
    const fixture = await createFixture({ companion: true });
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1600, height: 1050 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    async function holdStart() {
        const arrived = deferred(), release = deferred();
        await page.route('**/api/workshop-agent/start', async route => {
            const response = await route.fetch();
            arrived.resolve(await response.json());
            await release.promise;
            await route.fulfill({ response });
        }, { times: 1 });
        return { arrived, release };
    }
    async function send(text) { await page.locator('[data-workshop-input]').fill(text); await page.locator('[data-workshop-send]').click(); }
    try {
        await page.goto(fixture.servers.appUrl);
        await page.locator('[data-view-target="bookshelf"]').first().click();
        await page.locator('[data-view-panel="bookshelf"] .desktop-project-card[data-project-id="agent-demo"]').click();
        await page.waitForFunction(() => nativeEditorState.snapshot?.project.id === 'agent-demo');
        await page.locator('[data-view-target="workshop"]').click();
        await page.waitForFunction(() => !!window.WorkshopUI.session());
        const firstHold = await holdStart();
        await send('检查动机并提出两个方向。');
        const firstStart = await firstHold.arrived.promise;
        await page.locator('[data-companion-close]').click();
        firstHold.release.resolve();
        await page.waitForFunction(id => !workshopState.generating && window.WorkshopUI.session()?.messages.some(message => message.meta?.workshopAgent?.id === id && message.meta.workshopAgent.status === 'completed'), firstStart.run.id);
        await page.evaluate(() => window.Companion.flush());
        assert.equal(await page.locator('[data-companion-shell]').isVisible(), false, 'completing an in-flight task never reopens the companion');
        let saved = (await workshop.listSessions(fixture.dataRoot, 'agent-demo')).sessions.find(session => session.messages.some(message => message.meta?.workshopAgent?.id === firstStart.run.id));
        assert.equal(saved.messages.find(message => message.meta?.workshopAgent?.id === firstStart.run.id).meta.workshopAgent.status, 'completed');
        await page.locator('[data-view-target="workshop"]').click();
        await page.locator('[data-companion-branch-accept]').first().waitFor();
        const failed = deferred();
        let rejectedOnce = false;
        await page.route('**/api/workshop-sessions', async route => {
            const body = route.request().method() === 'POST' ? route.request().postDataJSON() : null;
            if (!rejectedOnce && body?.session?.companion?.decisions?.length) {
                rejectedOnce = true;
                await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ ok: false, error: '测试保存暂不可用' }) });
                failed.resolve();
            } else await route.continue();
        });
        await page.locator('[data-companion-branch-accept]').first().click();
        await failed.promise;
        await page.locator('[data-companion-tab="decisions"]').click();
        await page.locator('[data-companion-decisions]').getByText('重试保存任务', { exact: true }).waitFor();
        assert.equal(await page.evaluate(() => window.WorkshopUI.session().companion.decisions[0].status), 'accepted');
        saved = (await workshop.listSessions(fixture.dataRoot, 'agent-demo')).sessions.find(session => session.id === saved.id);
        assert.equal(saved.companion.decisions.length, 0, 'failed choice save leaves server unchanged');
        assert.ok((await page.locator('[data-companion-decisions]').innerText()).includes('保存失败'));
        await page.locator('[data-companion-decisions]').getByText('重试保存任务', { exact: true }).click();
        await page.waitForFunction(() => !window.Companion.pending() && !window.Companion.failed());
        await page.reload();
        await page.waitForFunction(() => nativeEditorState.snapshot?.project.id === 'agent-demo');
        await page.locator('[data-view-target="workshop"]').click();
        await page.waitForFunction(() => window.WorkshopUI.session()?.companion?.decisions[0]?.status === 'accepted');
        await page.evaluate(() => window.WorkshopUI.create());
        await page.locator('[data-companion-tab="conversation"]').click();
        const switchHold = await holdStart();
        await send('另一轮检查，稍后返回。');
        const switchStart = await switchHold.arrived.promise;
        await page.locator('[data-view-target="bookshelf"]').click();
        await page.locator('[data-view-panel="bookshelf"] .desktop-project-card[data-project-id="agent-other"]').click();
        await page.waitForFunction(() => nativeEditorState.snapshot?.project.id === 'agent-other');
        const persistedCancellation = page.waitForResponse(response => {
            if (!response.url().endsWith('/api/workshop-sessions') || response.request().method() !== 'POST') return false;
            const body = response.request().postDataJSON();
            return body.projectId === 'agent-demo' && body.session.messages.some(message => message.meta?.workshopAgent?.id === switchStart.run.id && message.meta.workshopAgent.status === 'cancelled');
        });
        switchHold.release.resolve();
        await persistedCancellation;
        const old = (await workshop.listSessions(fixture.dataRoot, 'agent-demo')).sessions.flatMap(session => session.messages).find(message => message.meta?.workshopAgent?.id === switchStart.run.id);
        assert.equal(old.meta.workshopAgent.status, 'cancelled');
        const other = (await workshop.listSessions(fixture.dataRoot, 'agent-other')).sessions;
        assert.equal(other.some(session => session.messages.some(message => message.meta?.workshopAgent?.id === switchStart.run.id)), false, 'late run stays outside the new project');
        await page.locator('[data-view-target="workshop"]').click();
        await page.waitForFunction(() => window.WorkshopUI.session()?.projectId === 'agent-other');
        await page.locator('[data-companion-context-reset]').click();
        await page.waitForFunction(() => window.Companion.context()?.sceneId === 'scene-other');
        assert.equal(await page.evaluate(() => window.Companion.context().text), fixture.OTHER_ORIGINAL);
        assert.deepEqual(errors, []);
        console.log('Companion resilience passed: close during start, retry failed decision save, and project switch isolation.');
    } finally { await browser.close(); await fixture.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
