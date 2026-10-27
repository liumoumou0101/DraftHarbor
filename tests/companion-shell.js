'use strict';
const assert = require('assert');
const fs = require('fs');
const { chromium } = require('playwright');
async function verifyRealWriterDock(browser) {
    const os = require('os');
    const path = require('path');
    const { startDesktopServers } = require('../desktop/local-server');
    const projectService = require('../desktop/services/project-service');
    const dataRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'draftharbor-companion-dock-'));
    let servers;
    try {
        await projectService.createProject(dataRoot, { id: 'dock-width', title: '停靠稿纸宽度', chapters: [{ id: 'c1', title: '第一章', order: 0 }], scenes: [{ id: 's1', chapterId: 'c1', title: '雨夜', content: '雨落在窗前，她展开了来信。', order: 0 }] });
        servers = await startDesktopServers({ appRoot: path.resolve(__dirname, '..'), dataRoot, revealPath: async () => '' });
        const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
        await page.goto(servers.appUrl + '/desktop.html', { waitUntil: 'domcontentloaded' });
        await page.locator('.desktop-project-card').first().click();
        await page.waitForFunction(() => document.querySelector('[data-native-project-title]').textContent.includes('停靠稿纸宽度'));
        const writer = page.locator('[data-native-writer]');
        const before = await writer.evaluate(el => ({ classes: el.className, columns: getComputedStyle(el).gridTemplateColumns }));
        const prefs = await page.evaluate(() => JSON.stringify(Object.entries(localStorage).filter(([key]) => key.includes('nativeSidebar') || key.includes('nativeAssistant') || key.includes('nativeOutline'))));
        await page.evaluate(() => { window.CompanionShell.open(); window.CompanionShell.setMode('dock'); });
        const proseWidth = await page.locator('[data-native-scene-editor]').evaluate(el => el.clientWidth - parseFloat(getComputedStyle(el).paddingLeft) - parseFloat(getComputedStyle(el).paddingRight));
        if (process.env.COMPANION_SCREENSHOT) await page.screenshot({ path: process.env.COMPANION_SCREENSHOT.replace('.png', '-writer-dock.png') });
        assert.ok(proseWidth >= 360, `1280px dock leaves readable manuscript width, got ${proseWidth}`);
        assert.equal(await page.locator('.desktop-native-assistant').isVisible(), false, 'dock temporarily replaces the right helper');
        assert.equal(await page.locator('.desktop-native-outline').isVisible(), false, 'compact dock temporarily hides the outline');
        await page.setViewportSize({ width: 1100, height: 720 });
        await page.waitForFunction(() => window.innerWidth === 1100);
        await page.evaluate(() => window.CompanionShell.refresh());
        assert.ok(await page.locator('[data-native-scene-editor]').evaluate(el => el.clientWidth - parseFloat(getComputedStyle(el).paddingLeft) - parseFloat(getComputedStyle(el).paddingRight)) >= 360, 'smallest supported dock keeps prose readable');
        await page.setViewportSize({ width: 1600, height: 900 });
        await page.evaluate(() => window.CompanionShell.refresh());
        assert.equal(await page.locator('.desktop-native-outline').isVisible(), true, 'larger dock keeps a compact outline');
        assert.ok((await page.locator('.desktop-native-outline').boundingBox()).width <= 180);
        assert.ok(await page.locator('[data-native-scene-editor]').evaluate(el => el.clientWidth - parseFloat(getComputedStyle(el).paddingLeft) - parseFloat(getComputedStyle(el).paddingRight)) >= 360, 'wide dock keeps readable prose with compact outline');
        await page.setViewportSize({ width: 1280, height: 720 });
        await page.evaluate(() => window.CompanionShell.close());
        assert.deepStrictEqual(await writer.evaluate(el => ({ classes: el.className, columns: getComputedStyle(el).gridTemplateColumns })), before, 'closing restores the original writer layout');
        assert.equal(await page.evaluate(() => JSON.stringify(Object.entries(localStorage).filter(([key]) => key.includes('nativeSidebar') || key.includes('nativeAssistant') || key.includes('nativeOutline')))), prefs, 'dock never writes writer layout preferences');
        await page.close();
    } finally {
        if (servers) await servers.close();
        await fs.promises.rm(dataRoot, { recursive: true, force: true });
    }
}
(async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
        await page.route('http://companion.test/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html></html>' }));
        await page.goto('http://companion.test/');
        const fragment = fs.readFileSync('desktop/fragments/companion.html', 'utf8');
        await page.setContent(`<main class="desktop-main"><textarea id="writer">正文</textarea></main>${fragment}`);
        const styles = [...fs.readFileSync('desktop.html', 'utf8').matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(match => match[1]).filter(path => !path.endsWith('writer-fonts.css') && !path.endsWith('companion.css'));
        for (const path of styles) await page.addStyleTag({ path });
        await page.addStyleTag({ path: 'src/styles/desktop/companion.css' });
        await page.addScriptTag({ path: 'src/desktop/shell/companion-shell.js' });
        await page.evaluate(() => window.CompanionShell.bind());
        const root = page.locator('[data-companion-shell]');
        assert.equal(await root.isVisible(), false);
        await page.locator('#writer').focus();
        await page.keyboard.press('Space');
        assert.equal(await root.isVisible(), false, 'ordinary spaces do not open companion');
        await page.keyboard.press('Control+Shift+Space');
        assert.equal(await root.isVisible(), true);
        await page.locator('[data-workshop-input]').fill('保留的问题');
        await page.locator('[data-companion-tab="notices"]').click();
        assert.equal(await page.locator('[data-companion-pane="notices"]').isVisible(), true);
        assert.equal(await page.locator('[data-companion-pane="conversation"]').isVisible(), false);
        await page.locator('[data-companion-model-toggle]').click();
        await page.keyboard.press('Escape');
        assert.equal(await root.isVisible(), true, 'Escape closes nested panel first');
        await page.keyboard.press('Escape');
        assert.equal(await root.isVisible(), false);
        await page.evaluate(() => window.CompanionShell.open());
        assert.equal(await page.locator('[data-workshop-input]').inputValue(), '保留的问题');
                await page.locator('[data-companion-tab="conversation"]').click();
        await page.mouse.move(1100, 85);
        const initial = await root.boundingBox();
        await page.mouse.move(initial.x + 90, initial.y + 45);
        await page.mouse.down();
        await page.mouse.move(initial.x - 100, initial.y + 95);
        await page.mouse.up();
        const moved = await root.boundingBox();
        assert.ok(moved.x < initial.x, 'header drags window');
        const grip = await page.locator('[data-companion-resize]').boundingBox();
        await page.mouse.move(grip.x + grip.width - 5, grip.y + grip.height - 5);
        await page.mouse.down();
        await page.mouse.move(grip.x + 85, grip.y - 75);
        await page.mouse.up();
        assert.ok((await root.boundingBox()).width > moved.width, 'corner resizes window');
        assert.ok(await page.evaluate(() => JSON.parse(localStorage.getItem('draftharbor.companion.placement.v1')).width) > 620, 'placement persists');
        await page.evaluate(() => window.CompanionShell.setMode('dock'));
        assert.ok(await page.locator('.desktop-main').evaluate(el => parseFloat(getComputedStyle(el).marginRight)) > 400);
        await page.setViewportSize({ width: 900, height: 720 });
        await page.waitForFunction(() => document.querySelector('[data-companion-shell]').dataset.mode === 'float');
        assert.equal(await root.getAttribute('data-mode'), 'float');
        assert.equal(await page.locator('.desktop-main').evaluate(el => parseFloat(getComputedStyle(el).marginRight)), 0);
        const bounds = await root.boundingBox();
        assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 901 && bounds.y + bounds.height <= 721);
        if (process.env.COMPANION_SCREENSHOT) {
            await page.screenshot({ path: process.env.COMPANION_SCREENSHOT.replace('.png', '-compact.png') });
        }
        await page.locator('#writer').focus();
        await page.evaluate(() => window.CompanionShell.refresh());
        assert.equal(await page.locator('#writer').evaluate(el => el === document.activeElement), true);
        await page.evaluate(() => window.CompanionShell.close());
        assert.equal(await page.locator('.desktop-main').evaluate(el => parseFloat(getComputedStyle(el).marginRight)), 0);
                await page.setViewportSize({ width: 2560, height: 1440 });
        await page.evaluate(() => { window.CompanionShell.open(); window.CompanionShell.setMode('expand'); });
        assert.ok((await root.boundingBox()).width > 1000, 'expanded panel uses large viewport');
        await page.evaluate(() => { document.documentElement.dataset.desktopThemeScheme = 'dark'; });
        assert.equal(await root.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(28, 48, 46)');
        if (process.env.COMPANION_SCREENSHOT) {
            await page.screenshot({ path: process.env.COMPANION_SCREENSHOT });
        }
        await verifyRealWriterDock(browser);
        console.log('companion shell: passed');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });








