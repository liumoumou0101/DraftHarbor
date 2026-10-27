/* global workshopState */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { startDesktopServers } = require('../desktop/local-server');
const projects = require('../desktop/services/project-service');
const workshop = require('../desktop/services/workshop-service');

(async () => {
    const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'draftharbor-workshop-ui-'));
    let servers, browser;
    try {
        await projects.createProject(dataRoot, { id: 'workshop-ui-project', title: '讨论测试稿', chapters: [{ id: 'chapter-1', title: 'Opening', order: 0 }], scenes: [{ id: 'scene-1', chapterId: 'chapter-1', title: '第一场', summary: '港口起雾。', content: '潮水拍上堤岸。' }] });
        servers = await startDesktopServers({ appRoot: path.resolve(__dirname, '..'), dataRoot });
        browser = await chromium.launch({ headless: true });
        const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
        const errors = []; page.on('pageerror', error => errors.push(error.message));
        await page.goto(servers.appUrl);
        await page.click('[data-view-target="workshop"]');
        await page.locator('[data-companion-shell]').waitFor({ state: 'visible' });
        assert.equal(await page.locator('#desktop-root').getAttribute('data-view'), 'bookshelf');
        assert.equal(await page.locator('[data-workshop-empty-content] h3').textContent(), '在你的故事旁边');
        assert.equal(await page.locator('[data-workshop-mode], [data-workshop-output-actions]').count(), 0, 'retired dual modes and reply conversion strip are not part of the new surface');
        await page.click('[data-companion-close]');
        await page.locator('.desktop-project-card').dblclick();
        await page.click('[data-view-target="workshop"]');
        await page.waitForFunction(() => !!workshopState.selectedId && !document.querySelector('[data-workshop-input]').disabled);
        assert.equal(await page.locator('.desktop-workshop-empty-starter').count(), 3);
        await page.locator('.desktop-workshop-empty-starter').first().click();
        assert.match(await page.locator('[data-workshop-input]').inputValue(), /有依据地反驳我/);
        await page.fill('[data-workshop-input]', '还没发送的问题，关闭窗口后继续。');
        await page.click('[data-companion-close]');
        await page.click('[data-view-target="workshop"]');
        assert.match(await page.locator('[data-workshop-input]').inputValue(), /还没发送的问题/);
        const composition = await page.evaluate(async () => {
            const input = document.querySelector('[data-workshop-input]');
            const originalStart = window.WorkshopAgent.start;
            let starts = 0;
            window.WorkshopAgent.start = async () => { starts += 1; };
            try {
                const draft = input.value;
                const composing = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true });
                input.dispatchEvent(composing);
                const fallback = new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true });
                input.dispatchEvent(fallback);
                const duringComposition = { prevented: composing.defaultPrevented || fallback.defaultPrevented, starts, value: input.value };
                const ordinary = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
                input.dispatchEvent(ordinary);
                return { draft, duringComposition, ordinaryPrevented: ordinary.defaultPrevented, starts };
            } finally { window.WorkshopAgent.start = originalStart; }
        });
        assert.equal(composition.duringComposition.prevented, false, 'IME confirmation Enter keeps the native composing behavior');
        assert.equal(composition.duringComposition.starts, 0, 'IME confirmation cannot start an agent task');
        assert.equal(composition.duringComposition.value, composition.draft, 'IME confirmation preserves the unsent question');
        assert.equal(composition.ordinaryPrevented, true);
        assert.equal(composition.starts, 1, 'ordinary Enter still routes to the agent');
        await page.click('[data-companion-history-toggle]');
        await page.locator('.companion-task-instructions > summary').click();
        await page.check('[data-workshop-contract-enabled]');
        await page.fill('[data-workshop-contract-content]', '保留结局，只讨论人物动机。');
        await page.click('[data-workshop-contract-save]');
        await page.waitForFunction(() => document.querySelector('[data-workshop-status]').textContent.includes('已启用'));
        let sessions = (await workshop.listSessions(dataRoot, 'workshop-ui-project')).sessions;
        assert.equal(sessions[0].directiveContract.content, '保留结局，只讨论人物动机。');
        await page.click('[data-workshop-new]');
        await page.waitForFunction(() => workshopState.sessions.length === 2);
        page.once('dialog', dialog => dialog.accept());
        await page.click('[data-workshop-delete]');
        await page.waitForFunction(() => workshopState.sessions.length === 1);
        sessions = (await workshop.listSessions(dataRoot, 'workshop-ui-project')).sessions;
        assert.equal(sessions.length, 1, 'task deletion uses the existing persisted session store');
        assert.equal(sessions[0].directiveContract.content, '保留结局，只讨论人物动机。');
        const deletedId = sessions[0].id;
        page.once('dialog', dialog => dialog.accept());
        await page.click('[data-workshop-delete]');
        await page.waitForFunction(() => workshopState.sessions.length === 0, null, { timeout: 3000 });
        assert.equal((await workshop.listSessions(dataRoot, 'workshop-ui-project')).sessions.length, 0);
        await page.click('[data-workshop-new]');
        await page.waitForFunction(() => workshopState.sessions.length === 1);
        assert.notEqual(await page.evaluate(() => workshopState.selectedId), deletedId, 'deleting the final task cannot resurrect it from the project snapshot');
        assert.deepEqual(errors, []);
        console.log('Companion first-screen UI passed: project entry, starters, retained draft, task instructions and history deletion.');
    } finally {
        if (browser) await browser.close();
        if (servers) servers.close();
        await fs.rm(dataRoot, { recursive: true, force: true });
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
