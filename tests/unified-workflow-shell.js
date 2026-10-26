const assert = require('assert/strict');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');
const { startDesktopServers } = require('../desktop/local-server');
const projectStore = require('../desktop/storage/project-file-store');

(async () => {
    const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'draftharbor-unified-shell-'));
    let servers, browser;
    try {
        const created = await projectStore.createProject(dataRoot, { id: 'unified-shell', title: '统一创作入口' });
        await projectStore.saveProject(dataRoot, {
            ...created.project,
            scenes: created.project.scenes.map(scene => ({ ...scene, content: '窗外的船靠近了码头。' }))
        });
        servers = await startDesktopServers({ appRoot: path.resolve(__dirname, '..'), dataRoot, revealPath: async () => '' });
        browser = await chromium.launch({ headless: true });
        const page = await browser.newPage();
        const errors = [];
        const retiredRequests = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('request', request => {
            if (/\/src\/desktop\/shell\/(workflow(?:-[^/]+)?|reader-workflow-transfer)\.js(?:\?|$)/.test(request.url())) retiredRequests.push(request.url());
        });
        await page.goto(`${servers.appUrl}/desktop.html`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('[data-project-continue]');
        assert.deepEqual(retiredRequests, [], 'desktop startup must not load retired workflow controllers');
        assert.equal(await page.locator('[data-story-root]').count(), 1, 'workflow mounts one authoring workspace');
        for (const selector of ['[data-story-advanced-panel]', '[data-workflow-start]', '[data-workflow-run-list]', '[data-workflow-graph]', '[data-reader-workflow-dialog]', '[data-reader-transfer-destination="workflow"]']) {
            assert.equal(await page.locator(selector).count(), 0, `retired workflow entry is absent: ${selector}`);
        }
        await page.click('[data-project-continue]');
        await page.waitForFunction(() => document.querySelector('[data-native-scene-editor]').value === '窗外的船靠近了码头。');
        await page.click('[data-view-target="workflow"]');
        await page.waitForFunction(() => window.StoryWorkspace?.getSession()?.sceneId);
        assert.equal(await page.locator('[data-story-root]').isVisible(), true);
        assert.equal(await page.locator('[data-story-phase]').count(), 3, 'workflow exposes the prepare, write and finish stages');
        await page.click('[data-view-target="writer"]');
        await page.fill('[data-native-scene-editor]', '船已靠岸，她终于看清了船头的人。');
        const saving = page.waitForResponse(response => response.url().endsWith('/api/save-project'));
        await page.click('[data-native-save-scene]');
        assert.equal((await saving).ok(), true);
        await page.click('[data-view-target="workflow"]');
        const revising = page.waitForResponse(response => response.url().endsWith('/api/story-sessions/revise'));
        await page.click('[data-story-revise]');
        const revised = await revising;
        assert.equal(revised.ok(), true, `revision immediately after writer save must succeed: ${await revised.text()}`);
        await page.waitForSelector('[data-story-prose]:not([hidden])');
        assert.equal(await page.locator('[data-story-prose]').inputValue(), '船已靠岸，她终于看清了船头的人。', 'the candidate starts from the latest saved writer text');
        await page.fill('[data-story-prose]', '船已靠岸，她终于看清了船头的人。他没有带伞。');
        assert.equal(await page.locator('[data-story-save]').isEnabled(), true, 'typing a candidate must immediately enable manual save');
        await page.click('[data-story-save]');
        await page.waitForFunction(() => !window.StoryWorkspace.hasUnsaved());
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.getElementById('desktop-root').dataset.view === 'workflow' && window.StoryWorkspace?.getSession()?.sceneId);
        assert.equal(await page.locator('[data-story-root]').isVisible(), true, 'restoring the project reopens the unified workspace');
        assert.equal(await page.locator('[data-story-prose]').inputValue(), '船已靠岸，她终于看清了船头的人。他没有带伞。', 'the saved candidate survives reload independently from the writer manuscript');
        await page.click('[data-view-target="reader"]');
        await page.waitForSelector('[data-reader-shell]');
        assert.equal(await page.locator('[data-reader-transfer-destination="writer"]').count(), 1);
        assert.equal(await page.locator('[data-reader-transfer-destination="compendium"]').count(), 1);
        await page.click('[data-view-target="writer"]');
        await page.waitForSelector('[data-native-scene-editor]');
        assert.equal(await page.locator('[data-native-scene-editor]').inputValue(), '船已靠岸，她终于看清了船头的人。');
        assert.deepEqual(errors, [], 'startup, project open, restore and navigation must work without old workflow globals or DOM');
        console.log('Unified workflow shell passed: single workspace, retired entries absent, saved-writer revision, project restore and reader/writer navigation.');
    } finally {
        if (browser) await browser.close();
        if (servers) await servers.close();
        await fs.rm(dataRoot, { recursive: true, force: true });
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
