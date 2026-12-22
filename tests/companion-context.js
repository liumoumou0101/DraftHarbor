/* global nativeEditorState workshopState */
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { createFixture } = require('./workshop-agent-fixture');
const workshop = require('../desktop/services/workshop-service');

(async () => {
    const fixture = await createFixture({ companion: true });
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1600, height: 1050 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const run = () => page.evaluate(() => window.WorkshopUI.session().messages.findLast(message => message.meta?.workshopAgent)?.meta.workshopAgent);
    async function send(text) {
        await page.locator('[data-workshop-input]').fill(text);
        await page.locator('[data-workshop-send]').click();
        await page.waitForFunction(() => !workshopState.generating && window.WorkshopUI.session()?.messages.some(message => message.meta?.workshopAgent?.artifacts));
        await page.evaluate(() => window.Companion.flush());
        return run();
    }
    try {
        await page.goto(fixture.servers.appUrl);
        await page.locator('[data-view-panel="bookshelf"] .desktop-project-card[data-project-id="agent-demo"]').click();
        await page.waitForFunction(() => nativeEditorState.snapshot?.project.id === 'agent-demo');
        await page.locator('[data-view-target="workshop"]').click();
        await page.locator('[data-companion-shell]').waitFor({ state: 'visible' });
        await page.waitForFunction(() => !!window.WorkshopUI.session());
        const latest = fixture.ORIGINAL + '\n\n刚刚写下的港口暗号，只在打开搭档之后出现。';
        await page.locator('[data-native-scene-editor]').fill(latest);
        const first = await send('核对刚刚写下的港口暗号与人物动机。');
        assert.equal(first.context.sceneId, 'scene-harbor');
        assert.equal(first.context.text, latest, 'first send captures edits made after opening the companion');
        const sessionA = await page.evaluate(() => window.WorkshopUI.session().id);
        const storedA = (await workshop.listSessions(fixture.dataRoot, 'agent-demo')).sessions.find(session => session.id === sessionA);
        assert.deepEqual(storedA.messages.findLast(message => message.meta?.workshopAgent).meta.workshopAgent.context, first.context, 'validated backend context persists in the saved assistant message');
        await page.evaluate(() => window.saveNativeScene());
        await page.reload();
        await page.waitForFunction(() => nativeEditorState.snapshot?.project.id === 'agent-demo');
        await page.locator('[data-view-target="workshop"]').click();
        await page.waitForFunction(id => window.WorkshopUI.session()?.id === id, sessionA);
        assert.deepEqual((await run()).context, first.context, 'context client/controller/backend round trip survives browser reload');
        await page.locator('[data-native-scene-id="scene-after"]').first().click();
        await page.waitForFunction(() => nativeEditorState.activeSceneId === 'scene-after');
        await page.locator('[data-companion-context-reset]').click();
        await page.waitForFunction(() => window.Companion.context()?.sceneId === 'scene-after');
        await page.locator('[data-companion-handoff]').first().click();
        await page.locator('[data-companion-handoff-apply]').click();
        await page.waitForFunction(() => document.querySelector('#desktop-root').dataset.view === 'workflow');
        assert.equal(await page.evaluate(() => window.StoryWorkspace.getSession()?.sceneId), 'scene-harbor', 'historical handoff uses the original run context after task context resets');
        await page.locator('[data-view-target="writer"]').first().click();
        await page.locator('[data-native-scene-id="scene-after"]').first().click();
        await page.waitForFunction(() => nativeEditorState.activeSceneId === 'scene-after');
        await page.evaluate(() => window.WorkshopUI.create());
        const next = await send('讨论别处灯塔里的新路线。');
        assert.equal(next.context.sceneId, 'scene-after', 'new tasks capture the currently selected scene while companion remains open');
        assert.equal(next.context.text, fixture.AFTER_ORIGINAL);
        assert.deepEqual(errors, []);
        console.log('Companion context passed: fresh first send, scene changes, persisted run source, historical handoff.');
    } finally { await browser.close(); await fixture.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
