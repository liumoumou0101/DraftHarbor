/* global nativeEditorState */
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { createFixture } = require('./workshop-agent-fixture');
const workshop = require('../desktop/services/workshop-service');

(async () => {
    const fixture = await createFixture({ companion: true });
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
        await page.goto(fixture.servers.appUrl);
        await page.locator('[data-view-panel="bookshelf"] .desktop-project-card[data-project-id="agent-demo"]').click();
        await page.waitForFunction(() => nativeEditorState.snapshot?.project.id === 'agent-demo');
        await page.locator('[data-view-target="workshop"]').click();
        await page.waitForFunction(() => !!window.WorkshopUI.session());
        const sessionId = await page.evaluate(async quote => {
            const session = window.WorkshopUI.session();
            session.messages = Array.from({ length: 101 }, (_, index) => ({
                id: 'historical-' + index, role: 'assistant', content: '历史建议 ' + index, createdAt: '2026-10-27T00:00:00.000Z',
                meta: { workshopAgent: { id: 'run-' + index, projectId: 'agent-demo', sessionId: session.id, status: 'completed',
                    artifacts: { reminders: [{ text: '已经忽略的提醒 ' + index, kind: 'scene', id: 'scene-harbor', quote }] } } }
            }));
            session.companion.notices = session.messages.map((message, index) => ({
                id: `run-${index}:reminder:0`, text: '已经忽略的提醒 ' + index, kind: 'scene', sourceId: 'scene-harbor', quote,
                status: 'dismissed', createdAt: '2026-10-27T00:00:00.000Z'
            }));
            window.WorkshopUI.render();
            await window.Companion.flush();
            return session.id;
        }, fixture.QUOTE);
        let persisted = (await workshop.listSessions(fixture.dataRoot, 'agent-demo')).sessions.find(session => session.id === sessionId);
        assert.equal(persisted.companion.notices.length, 100, 'store applies the bounded reminder history');
        assert.equal(persisted.companion.notices.some(notice => notice.id === 'run-0:reminder:0'), false, 'oldest dismissed reminder has actually fallen out of the bounded list');
        assert.ok(persisted.messages.every(message => message.meta.companionNoticesImported === true), 'each historical message durably records reminder import');
        await page.reload();
        await page.waitForFunction(() => nativeEditorState.snapshot?.project.id === 'agent-demo');
        await page.locator('[data-view-target="workshop"]').click();
        await page.waitForFunction(id => window.WorkshopUI.session()?.id === id, sessionId);
        await page.locator('[data-companion-tab="notices"]').click();
        await page.evaluate(async () => { window.WorkshopUI.render(); window.CompanionArtifacts.checkChangedSources(); await window.Companion.flush(); });
        const notices = await page.evaluate(() => window.WorkshopUI.session().companion.notices);
        assert.equal(notices.length, 100);
        assert.equal(notices.filter(notice => notice.status !== 'dismissed').length, 0, 'dismissed reminders never resurrect after a reload beyond the notice cap');
        assert.equal(notices.some(notice => notice.id === 'run-0:reminder:0'), false);
        assert.equal(await page.locator('[data-companion-notice-count]').innerText(), '');
        assert.equal(await page.locator('[data-companion-notices] .companion-notice').count(), 0);
        persisted = (await workshop.listSessions(fixture.dataRoot, 'agent-demo')).sessions.find(session => session.id === sessionId);
        assert.ok(persisted.messages.every(message => message.meta.companionNoticesImported === true));
        assert.equal(fixture.requests.length, 0, 'reminder import and reload make no model requests');
        assert.deepEqual(errors, []);
        console.log('Companion notices passed: 101 dismissed reminders remain dismissed after bounded persistence and reload.');
    } finally { await browser.close(); await fixture.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
