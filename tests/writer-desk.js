const assert = require('assert');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');
const { startDesktopServers } = require('../desktop/local-server');
const projectService = require('../desktop/services/project-service');
const { openNativePanel } = require('./helpers/native-panel');

// Exercise the complete shell using an isolated project and no model requests.
(async () => {
    const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'draftharbor-writer-desk-'));
    let servers;
    let browser;
    try {
        await projectService.createProject(dataRoot, {
            id: 'desk-test', title: '书桌状态测试',
            chapters: [{ id: 'c1', title: '第一章', order: 0 }],
            scenes: [
                { id: 's1', chapterId: 'c1', title: '雨夜', summary: '等待来信。', content: '雨落在窗前。她收起了来信。', order: 0 },
                { id: 's2', chapterId: 'c1', title: '天明', content: '第二场的正文。', order: 1 },
                { id: 's3', chapterId: 'c1', title: '空场景', content: '', order: 2 }
            ],
            compendium: [
                { id: 'e1', title: '来信', type: 'item', summary: '一封来自故乡的信。', body: '正文中的细节更长。' },
                { id: 'e2', title: '街道', type: 'location', body: '沿河的一条旧街。' }
            ]
        });
        servers = await startDesktopServers({ appRoot: path.resolve(__dirname, '..'), dataRoot, revealPath: async () => '' });
        browser = await chromium.launch({ headless: true });
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(() => localStorage.setItem('draftharbor:nativeAssistantPlacement', 'bottom'));
        await page.goto(servers.appUrl + '/desktop.html', { waitUntil: 'domcontentloaded' });
        await page.locator('.desktop-project-card').first().click();
        await page.waitForFunction(() => document.querySelector('[data-native-project-title]').textContent.includes('书桌状态测试'));
        assert.strictEqual(await page.locator('[data-native-writer]').evaluate(el => el.classList.contains('is-literary-desk')), true, 'new profiles start in the literary desk');
        assert.strictEqual(await page.locator('[data-native-desk-layout]').count(), 0, 'the desk is the only writer interface');
        assert.strictEqual(await page.locator('[data-native-generate]').textContent(), '续写下一段', 'continuation uses an explicit mode-specific action');
        assert.strictEqual(await page.locator('[data-native-writer]').evaluate(el => el.classList.contains('is-assistant-bottom')), false, 'retired bottom placement migrates to the fixed right column');
        const resizer = page.locator('[data-native-resize-assistant]');
        assert.strictEqual(await resizer.getAttribute('aria-orientation'), 'vertical');
        await resizer.focus();
        await page.keyboard.press('ArrowLeft');
        assert.ok(await page.evaluate(() => localStorage.getItem('draftharbor:nativeSidebarWidths')), 'keyboard resizing persists column widths');
        await page.locator('.writer-desk-generation-details > summary').click();
        await page.locator('[data-native-open-writer-settings]:visible').first().click();
        await page.keyboard.press('Escape');
        assert.strictEqual(await page.locator('[data-native-writer-settings-dialog]').evaluate(el => el.open), false, 'Escape closes the topmost modal before the background options');
        assert.strictEqual(await page.locator('[data-native-writer]').evaluate(el => el.style.getPropertyValue('--native-editor-font-size')), '24px');
        assert.strictEqual(await page.locator('[data-native-editor-font-family]').inputValue(), 'serif');
        assert.strictEqual(await page.locator('[data-native-gen-task="continue"]').evaluate(el => el.classList.contains('is-active')), true, 'the initial writing mode selects the real continue task');
        assert.strictEqual(await page.locator('[data-native-desk-reference="e1"] span').textContent(), '一封来自故乡的信。', 'reference cards show the native summary before body');
        assert.strictEqual(await page.locator('[data-native-desk-reference="e2"] span').textContent(), '沿河的一条旧街。', 'reference cards fall back to the native body');
        await page.locator('[data-native-scene-editor]').fill('未保存的草稿。雨落在窗前。她收起了来信。');
        await page.locator('[data-native-beat-input]').fill('保持含蓄的叙事。');
        await page.locator('[data-native-scene-editor]').evaluate(el => { el.setSelectionRange(7, 13); el.focus(); });
        const before = await page.locator('[data-native-scene-editor]').evaluate(el => ({ value: el.value, start: el.selectionStart, end: el.selectionEnd }));
        await page.locator('[data-native-desk-mode="revise"]').click();
        assert.strictEqual(await page.locator('[data-native-panel="rewrite"]').evaluate(el => !el.hidden && !!el.closest('[data-native-desk-dock]')), true);
        for (const tool of ['characters', 'context', 'metadata', 'structure', 'search', 'history', 'overview']) {
            await page.locator('[data-native-desk-tool]').selectOption(tool);
            assert.strictEqual(await page.locator('[data-native-panel="rewrite"]').evaluate(el => !el.hidden), true, 'auxiliary tools must not hide the composer');
            if (tool !== 'overview') assert.strictEqual(await page.locator(`[data-native-panel="${tool}"]`).evaluate(el => !el.hidden), true, `tool ${tool} remains reachable`);
        }
        assert.deepStrictEqual(await page.locator('[data-native-scene-editor]').evaluate(el => ({ value: el.value, start: el.selectionStart, end: el.selectionEnd })), before, 'navigation retains manuscript and selection');
        await page.locator('[data-native-rewrite-instruction]').fill('缩短对话。');
        await page.locator('[data-native-desk-mode="conceive"]').click();
        const conceive = page.locator('[data-native-conceive-input]');
        assert.strictEqual(await conceive.isVisible(), true, 'conceive has its own input');
        assert.strictEqual(await conceive.inputValue(), '', 'the writing draft never appears in conceive');
        const idea = '给我几个与信有关的剧情走向。';
        await conceive.fill(idea);
        await page.locator('[data-native-desk-expand-prompt]').click();
        const expanded = page.locator('[data-native-desk-prompt-editor]');
        assert.strictEqual(await expanded.inputValue(), idea);
        const multiline = idea + '\n其中一个走向让来信成为误导。';
        await expanded.fill(multiline);
        await page.keyboard.press('Escape');
        assert.strictEqual(await conceive.inputValue(), multiline, 'closing the expanded editor keeps multiline edits');
        assert.strictEqual(await page.locator('[data-native-desk-expand-prompt]').evaluate(el => el === document.activeElement), true);
        await page.locator('[data-native-desk-mode="write"]').click();
        assert.strictEqual(await page.locator('[data-native-beat-input]').inputValue(), '保持含蓄的叙事。');
        await page.locator('[data-native-desk-mode="revise"]').click();
        assert.strictEqual(await page.locator('[data-native-rewrite-instruction]').inputValue(), '缩短对话。');
        await page.locator('[data-native-desk-mode="conceive"]').click();
        assert.strictEqual(await conceive.inputValue(), multiline);
        await page.locator('[data-native-desk-tool]').selectOption('overview');
        assert.strictEqual(await conceive.isVisible(), true, 'opening the scene overview keeps conceive selected');
        await page.locator('[data-native-desk-tool]').selectOption('directions');
        assert.strictEqual(await conceive.inputValue(), multiline);
        assert.strictEqual(await page.locator('[data-native-conceive-host]').isVisible(), true);
        await page.locator('[data-native-scene-id="s3"]').click();
        await page.waitForFunction(() => document.querySelector('[data-native-scene-editor]').value === '');
        await conceive.fill('');
        const generateDirections = page.locator('[data-native-conceive-generate]');
        assert.strictEqual(await generateDirections.isDisabled(), true);
        await page.locator('[data-native-scene-editor]').fill('空场景的第一句。');
        assert.strictEqual(await generateDirections.isEnabled(), true, 'new prose enables directions without a prompt');
        await page.locator('[data-native-scene-editor]').fill('');
        assert.strictEqual(await generateDirections.isDisabled(), true);
        await page.locator('[data-native-desk-tool]').selectOption('metadata');
        await page.locator('[data-native-scene-summary]').fill('主角发现门敞开着。');
        assert.strictEqual(await generateDirections.isEnabled(), true, 'a new summary is sufficient context');
        await page.locator('[data-native-scene-id="s1"]').click();
        await page.locator('[data-native-desk-mode="write"]').click();
        const nodeIdentity = await page.evaluate(() => {
            window.__deskEditor = document.querySelector('[data-native-scene-editor]');
            window.__deskGenerate = document.querySelector('[data-native-panel="generate"]');
            return document.querySelectorAll('[data-native-scene-editor]').length;
        });
        assert.strictEqual(nodeIdentity, 1);
        await openNativePanel(page, 'metadata');
        assert.strictEqual(await page.locator('[data-native-panel="metadata"]').isVisible(), true, 'native tools remain reachable in the desk');
        await openNativePanel(page, 'generate');
        assert.strictEqual(await page.evaluate(() => window.__deskEditor === document.querySelector('[data-native-scene-editor]') && window.__deskGenerate === document.querySelector('[data-native-panel="generate"]')), true, 'navigation keeps the authoritative editor and composer controls');
        assert.strictEqual(await page.locator('[data-native-panel="generate"]').evaluate(el => !!el.closest('[data-native-desk-dock]')), true);
        await page.locator('[data-native-desk-appearance-toggle]').click();
        await page.locator('[data-native-desk-font-size]').fill('18');
        await page.locator('[data-native-desk-font-size]').dispatchEvent('input');
        assert.strictEqual(await page.locator('[data-native-writer]').evaluate(el => el.style.getPropertyValue('--native-editor-font-size')), '18px', 'readable size range starts at 18px');
        await page.locator('[data-native-desk-font-size]').fill('32');
        await page.locator('[data-native-desk-font-size]').dispatchEvent('input');
        assert.strictEqual(await page.locator('[data-native-writer]').evaluate(el => el.style.getPropertyValue('--native-editor-font-size')), '32px', 'readable size range reaches 32px');
        await page.locator('[data-native-desk-theme]').selectOption('night');
        await page.locator('[data-native-desk-reduce-motion]').check();
        await page.locator('[data-native-desk-appearance-close]').click();
        assert.strictEqual(await page.locator('[data-native-writer]').evaluate(el => el.classList.contains('is-desk-night') && el.classList.contains('is-desk-reduced-motion')), true);
        await page.evaluate(() => localStorage.setItem('draftharbor:writerDesk:v1', JSON.stringify({ enabled: false, night: true, reduceMotion: true })));
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.querySelector('[data-native-writer]').classList.contains('is-desk-night'));
        assert.strictEqual(await page.locator('[data-native-writer]').evaluate(el => el.classList.contains('is-literary-desk')), true, 'legacy enabled:false preferences migrate to the only writer interface');
        assert.strictEqual(await page.locator('[data-native-beat-input]').isVisible(), true, 'legacy disabled preferences cannot hide the desk composer');
        await page.locator('[data-native-desk-appearance-toggle]').click();
        assert.strictEqual(await page.locator('[data-native-desk-theme]').inputValue(), 'night', 'legacy night preference migrates to explicit night theme');
        await page.locator('[data-native-desk-theme]').selectOption('day');
        await page.evaluate(() => window.applyDesktopTheme('night-paper'));
        assert.strictEqual(await page.locator('[data-native-writer]').evaluate(el => el.classList.contains('is-desk-night')), false);
        await page.locator('[data-native-desk-theme]').selectOption('global');
        assert.strictEqual(await page.locator('[data-native-writer]').evaluate(el => el.classList.contains('is-desk-night')), true, 'global mode follows the dark desktop theme');
        await page.evaluate(() => window.applyDesktopTheme('mist-library'));
        await page.waitForFunction(() => !document.querySelector('[data-native-writer]').classList.contains('is-desk-night'));
        assert.strictEqual(await page.locator('[data-native-desk-theme]').inputValue(), 'global', 'global mode follows theme changes while retaining its explicit preference');
        await page.locator('[data-native-desk-appearance-close]').click();
        assert.strictEqual(await page.locator('[data-native-writer]').evaluate(el => el.classList.contains('is-desk-reduced-motion')), true, 'appearance preferences persist locally');
        await page.waitForFunction(() => document.querySelector('[data-native-project-title]').textContent.includes('书桌状态测试'));
        await page.locator('[data-native-focus-mode]').click();
        assert.strictEqual(await page.locator('[data-native-desk-focus-exit]').evaluate(el => !el.hidden), true, 'focus mode always exposes a visible exit');
        await page.locator('[data-native-desk-focus-exit]').click();
        assert.strictEqual(await page.locator('[data-native-writer]').evaluate(el => el.classList.contains('is-focus-mode')), false);
        await page.locator('[data-native-open-rewrite]').evaluate(el => el.click());
        assert.strictEqual(await page.locator('[data-native-panel="rewrite"]').evaluate(el => !el.hidden), true, 'original rewrite entry points route to the central dock');
        await page.locator('[data-native-desk-tool]').selectOption('metadata');
        await page.locator('[data-native-scene-summary]').fill('草稿中的新摘要。');
        await page.locator('[data-native-desk-tool]').selectOption('overview');
        assert.strictEqual(await page.locator('[data-native-scene-summary]').inputValue(), '草稿中的新摘要。', 'tool navigation must retain unfinished metadata edits');
        assert.strictEqual(await page.locator('[data-native-desk-scene-summary]').textContent(), '草稿中的新摘要。', 'overview reflects the current unsaved metadata draft');
        await page.locator('[data-native-context-action="view-summary"]').evaluate(el => el.click());
        await page.locator('[data-native-summary-dialog-edit]').click();
        assert.strictEqual(await page.locator('[data-native-panel="metadata"]').evaluate(el => !el.hidden), true, 'native summary edit reopens metadata after returning to overview');
        assert.strictEqual(await page.locator('[data-native-scene-summary]').evaluate(el => document.activeElement === el), true, 'summary edit focuses the visible metadata field');
        assert.strictEqual(await page.evaluate(() => window.saveNativeScene()), true);
        await page.locator('[data-native-desk-tool]').selectOption('overview');
        assert.strictEqual(await page.locator('[data-native-desk-scene-summary]').textContent(), '草稿中的新摘要。', 'saving metadata keeps the overview in sync');
        await page.evaluate(() => localStorage.setItem('draftharbor:desktop:nativeEditorPrefs', JSON.stringify({ fontSize: 16, fontFamily: 'yahei', lineHeight: 1.75, textWidth: 800, paragraphSpacing: 0.2, wordGoal: 1000 })));
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.querySelector('[data-native-writer]').style.getPropertyValue('--native-editor-font-size') === '16px');
        await page.waitForFunction(() => document.querySelector('[data-native-desk-scene-summary]').textContent === '草稿中的新摘要。');
        assert.strictEqual(await page.locator('[data-native-editor-font-family]').inputValue(), 'yahei', 'explicit existing font preferences survive the new defaults');
        assert.deepStrictEqual(errors, [], 'desk integration has no renderer errors');
        console.log('Writer desk routing, single-layout migration, state and appearance passed.');
    } finally {
        if (browser) await browser.close();
        if (servers) await servers.close();
        await fs.rm(dataRoot, { recursive: true, force: true });
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
