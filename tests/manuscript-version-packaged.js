const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron: electron } = require('playwright');

const root = path.resolve(__dirname, '..');
const exePath = path.resolve(process.env.DRAFTHARBOR_PACKAGED_EXE || path.join(root, 'release', 'win-unpacked', 'DraftHarbor.exe'));
const OLD_TEXT = '旧稿全文：潮水退去后，她在码头停下。\n'.repeat(320);
const CURRENT_TEXT = '新版第一场：她离开码头，决定追查来信。';
const OLD_SECOND = '旧稿第二场：钟楼的灯还亮着。';
const CURRENT_SECOND = '新版第二场：钟楼已经熄灯。';
const OLD_NAME = '打包版稿件历史验收';
const CURRENT_NAME = '打包版稿件历史验收·新版';

async function request(page, route, body) {
    return page.evaluate(async ({ route, body }) => {
        const response = await fetch(route, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' });
        const value = await response.json();
        if (!response.ok || !value.ok) throw new Error(`${route}: ${value.error?.message || value.error || response.status}`);
        return value;
    }, { route, body });
}

async function selectVersion(page, versionId, expectedText = OLD_TEXT) {
    await page.locator(`[data-mv-version="${versionId}"]`).click();
    await page.waitForFunction(({ versionId, expectedText }) => {
        const selected = Array.from(document.querySelectorAll('[data-mv-version]')).find(button => button.dataset.mvVersion === versionId);
        return selected?.getAttribute('aria-pressed') === 'true'
            && document.querySelector('[data-mv-old-text]')?.textContent === expectedText
            && document.querySelector('[data-mv-restore]')?.disabled === false
            && document.querySelector('[data-mv-status]')?.textContent.includes('仅预览');
    }, { versionId, expectedText });
    assert.equal(await page.locator('[data-mv-restore]').isDisabled(), false, 'the selected retained version is restorable');
}

(async () => {
    await fs.access(exePath);
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'draftharbor-version-packaged-'));
    const dataRoot = path.join(tempRoot, 'data');
    const profileRoot = path.join(tempRoot, 'profile');
    await fs.mkdir(dataRoot);
    const errors = [];
    let app;
    async function launch() {
        app = await electron.launch({ executablePath: exePath, args: [`--user-data-dir=${profileRoot}`], env: { ...process.env, DRAFTHARBOR_DATA_ROOT: dataRoot } });
        const page = await app.firstWindow(); page.setDefaultTimeout(20000);
        page.on('pageerror', error => errors.push(error.message));
        await page.waitForSelector('#desktop-root', { timeout: 30000 });
        await page.waitForSelector('[data-mv-dialog]', { state: 'attached', timeout: 30000 });
        assert.ok(page.url().startsWith('draftharbor://app/desktop.html'), 'acceptance runs inside the packaged application protocol');
        assert.equal(path.resolve(await app.evaluate(({ app }) => app.getPath('userData'))), path.resolve(profileRoot), 'both launches must use the isolated test profile');
        const list = await request(page, '/api/list-projects');
        const relative = path.relative(dataRoot, path.resolve(list.projectSaveLocation));
        assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'the packaged app must save only under this test data root');
        return page;
    }
    async function closeApp() { if (app) { const owned = app; app = null; await owned.close(); } }
    try {
        let page = await launch();
        const created = await request(page, '/api/create-project', { metadata: { name: OLD_NAME, description: 'Isolated packaged acceptance; no model calls.' } });
        const first = created.project;
        const projectId = first.project.id;
        const firstId = first.scenes[0].id;
        const chapterId = first.chapters[0].id;
        const secondId = 'packaged-version-scene-two';
        const thirdId = 'packaged-version-scene-three';
        first.chapters[0].title = '第一章·初稿';
        first.scenes[0].title = '码头初稿';
        first.scenes.push({ id: secondId, chapterId, title: '钟楼初稿', order: 1 });
        first.sceneContents[firstId] = OLD_TEXT;
        first.sceneContents[secondId] = OLD_SECOND;
        first.currentSceneId = firstId; first.currentChapterId = chapterId;
        await request(page, '/api/save-project', { ...first, versionReason: 'manual' });
        const initialVersions = await request(page, `/api/manuscript-versions?projectId=${encodeURIComponent(projectId)}`);
        const oldVersion = initialVersions.versions.find(version => version.isCurrent) || initialVersions.versions[0];
        assert.ok(oldVersion?.id, 'the first saved manuscript has a durable version');

        const next = (await request(page, `/api/get-project?projectId=${encodeURIComponent(projectId)}`)).project;
        next.project.name = CURRENT_NAME;
        next.chapters[0].title = '第一章·新版';
        next.sceneContents[firstId] = CURRENT_TEXT;
        next.sceneContents[secondId] = CURRENT_SECOND;
        next.scenes.push({ id: thirdId, chapterId, title: '新增第三场', order: 2 });
        next.sceneContents[thirdId] = '新版新增场景。';
        await request(page, '/api/save-project', { ...next, versionReason: 'manual' });
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.locator('.desktop-project-card').filter({ hasText: CURRENT_NAME }).click();
        await page.waitForFunction(text => document.querySelector('[data-native-scene-editor]')?.value === text, CURRENT_TEXT);
        const writerEntry = page.locator('[data-view-panel="writer"] [data-open-manuscript-versions]');
        assert.equal(await writerEntry.isVisible(), true, 'the shipped writer toolbar exposes version history');
        await writerEntry.click();
        await selectVersion(page, oldVersion.id);
        assert.equal(await page.locator('[data-mv-old-text]').textContent(), OLD_TEXT, 'the complete historical manuscript is shown without preview truncation');
        assert.equal(await page.locator('[data-native-scene-editor]').inputValue(), CURRENT_TEXT, 'preview must not alter the manuscript');

        await page.locator('[data-mv-name]').fill('固定初稿·打包验收');
        await page.locator('[data-mv-save-name]').click();
        await page.waitForFunction(() => document.querySelector('[data-mv-title]')?.textContent === '固定初稿·打包验收');
        if (await page.locator('[data-mv-pin]').getAttribute('aria-pressed') !== 'true') await page.locator('[data-mv-pin]').click();
        await page.waitForFunction(() => document.querySelector('[data-mv-pin]')?.getAttribute('aria-pressed') === 'true');
        const named = (await request(page, `/api/manuscript-versions?projectId=${encodeURIComponent(projectId)}`)).versions.find(version => version.id === oldVersion.id);
        assert.equal(named.name, '固定初稿·打包验收'); assert.equal(named.pinned, true);
        console.log('PASS packaged writer entry, full preview, version name and pin');

        await page.locator('[data-mv-at]').fill('2000-01-01T00:00');
        await page.locator('[data-mv-locate]').click();
        await page.waitForFunction(() => document.querySelector('[data-mv-status]')?.textContent.includes('此时间之前没有'));
        assert.equal(await page.locator('[data-mv-version]').count(), 0, 'time navigation actually filters the persisted history');
        assert.equal(await page.locator('[data-mv-old-text]').textContent(), '', 'an empty recovery window clears the previous preview');
        await page.locator('[data-mv-clear-at]').click();
        await page.locator(`[data-mv-version="${oldVersion.id}"]`).waitFor();
        await selectVersion(page, oldVersion.id);
        console.log('PASS packaged local-time navigation and clearing to latest');

        await page.locator('[data-mv-restore]').click();
        await page.waitForFunction(text => document.querySelector('[data-native-scene-editor]')?.value === text, OLD_TEXT);
        const sceneRestored = (await request(page, `/api/get-project?projectId=${encodeURIComponent(projectId)}`)).project;
        assert.equal(sceneRestored.sceneContents[secondId], CURRENT_SECOND, 'scene restore preserves the other scene');
        assert.equal(sceneRestored.scenes.length, 3, 'scene restore preserves novel structure');
        await page.locator('[data-mv-return]').click();
        await page.waitForFunction(text => document.querySelector('[data-native-scene-editor]')?.value === text, CURRENT_TEXT);
        console.log('PASS packaged scene-only restore and protected return');

        await page.locator('[data-mv-scope="project"]').click();
        await selectVersion(page, oldVersion.id);
        await page.locator('[data-mv-scene]').selectOption(secondId);
        await page.waitForFunction(text => document.querySelector('[data-mv-old-text]')?.textContent === text, OLD_SECOND);
        if (process.env.MANUSCRIPT_VERSIONS_SCREENSHOT) await page.screenshot({ path: process.env.MANUSCRIPT_VERSIONS_SCREENSHOT });
        await page.locator('[data-mv-restore]').click();
        await page.waitForFunction(text => document.querySelector('[data-mv-status]')?.textContent.includes('已恢复整部小说')
            && document.querySelector('[data-native-scene-editor]')?.value === text, OLD_TEXT);
        const novelRestored = (await request(page, `/api/get-project?projectId=${encodeURIComponent(projectId)}`)).project;
        assert.equal(novelRestored.project.name, OLD_NAME);
        assert.equal(novelRestored.chapters[0].title, '第一章·初稿');
        assert.deepEqual(novelRestored.scenes.map(scene => scene.id), [firstId, secondId]);
        assert.equal(novelRestored.sceneContents[firstId], OLD_TEXT);
        assert.equal(novelRestored.sceneContents[secondId], OLD_SECOND);
        assert.equal(novelRestored.scenes.some(scene => scene.id === thirdId), false);
        await page.locator('[data-mv-close]').click();
        console.log('PASS packaged whole-novel text, title and structure restore');

        await closeApp();
        page = await launch();
        const persisted = (await request(page, `/api/get-project?projectId=${encodeURIComponent(projectId)}`)).project;
        assert.equal(persisted.sceneContents[firstId], OLD_TEXT);
        assert.equal(persisted.sceneContents[secondId], OLD_SECOND);
        assert.equal(persisted.scenes.length, 2);
        const persistedVersions = await request(page, `/api/manuscript-versions?projectId=${encodeURIComponent(projectId)}`);
        const pinned = persistedVersions.versions.find(version => version.id === oldVersion.id);
        assert.equal(pinned?.name, '固定初稿·打包验收'); assert.equal(pinned?.pinned, true, 'pins survive a full packaged-app restart');
        assert.ok(persistedVersions.storage.protectedVersionId, 'the return-before-restore route survives restart');
        await page.locator('[data-view-target="bookshelf"]').first().click();
        await page.locator('.desktop-project-card').filter({ hasText: OLD_NAME }).click();
        await page.waitForFunction(text => document.querySelector('[data-native-scene-editor]')?.value === text, OLD_TEXT);
        await page.locator('[data-view-panel="writer"] [data-open-manuscript-versions]').click();
        await selectVersion(page, oldVersion.id);
        assert.equal(await page.locator('[data-mv-name]').inputValue(), '固定初稿·打包验收');
        assert.equal(await page.locator('[data-mv-pin]').getAttribute('aria-pressed'), 'true');
        assert.equal(await page.locator('[data-mv-old-text]').textContent(), OLD_TEXT);
        assert.deepEqual(errors, []);
        console.log('PASS packaged restart preserves manuscript versions, full text, names and pins');
        console.log('Packaged manuscript version acceptance passed (isolated data/profile; no model requests).');
    } finally {
        try { await closeApp(); }
        finally {
            // Only remove the exact temporary root created by this acceptance run.
            const target = path.resolve(tempRoot);
            assert.equal(path.dirname(target), path.resolve(os.tmpdir()));
            assert.ok(path.basename(target).startsWith('draftharbor-version-packaged-'));
            assert.ok(dataRoot.startsWith(target + path.sep) && profileRoot.startsWith(target + path.sep));
            await fs.rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
        }
    }
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
