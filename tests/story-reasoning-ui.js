const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const { startFixture, prose } = require('./story-workspace-fixture');
const projects = require('../desktop/services/project-service');

(async () => {
    const fixture = await startFixture();
    let browser;
    try {
        browser = await chromium.launch({ headless: true });
        const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(() => {
            Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.__copiedSummary = text; } } });
        });
        let openedSessionId = '';
        const openWorkspace = async () => {
            await page.goto(fixture.appUrl, { waitUntil: 'domcontentloaded' });
            if (openedSessionId) {
                // DOMContentLoaded precedes the asynchronous last-project restore.
                // Let the saved workflow/session become observable before navigating.
                await page.waitForFunction(id => document.querySelector('#desktop-root')?.dataset.view === 'workflow'
                    && window.StoryWorkspace?.getSession()?.id === id, openedSessionId);
            }
            await page.locator('[data-view-target="bookshelf"]').click();
            await page.locator('[data-project-continue]').first().click();
            await page.locator('[data-view-target="workflow"]').click();
            await page.waitForFunction(() => !!window.StoryWorkspace.getSession());
            openedSessionId = await page.evaluate(() => window.StoryWorkspace.getSession().id);
        };
        const control = async value => {
            const response = await fetch(fixture.controlUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
            assert.equal(response.status, 200);
        };
        await openWorkspace();
        await page.locator('[data-story-field="intent"]').fill('让人物用动作藏住犹豫，不解释谜底。');
        const reasoning = Array.from({ length: 90 }, (_, i) => `SUMMARY_ONLY_${i}：先检查人物动机，再核对叙事距离。`).join('\n') + '\n<script>window.__executedSummary = true</script>';
        const tail = '\n摘要末尾：让冲突仍然来自人物自己的选择。';
        await control({ hold: true, reasoning, reasoningTail: tail });
        await page.locator('[data-story-action="draft"]:visible').first().click();
        await page.waitForFunction(() => document.querySelector('[data-story-reasoning-text]').textContent.includes('SUMMARY_ONLY_89'));
        const thought = page.locator('[data-story-reasoning-text]');
        assert.equal(await page.locator('[data-story-reasoning]').evaluate(node => node.open), true);
        assert.equal(await thought.textContent(), reasoning);
        assert.equal(await page.evaluate(() => window.__executedSummary), undefined, 'summary HTML must remain literal text');
        await thought.evaluate(node => {
            node.scrollTop = 90;
            const range = document.createRange(); range.setStart(node.firstChild, 2); range.setEnd(node.firstChild, 16);
            const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
            window.__summaryReading = { node: node.firstChild, selected: selection.toString(), top: node.scrollTop };
        });
        // Force the same refresh path used by polling without sleeping for the timer.
        await page.evaluate(() => window.StoryWorkspace.setContext({ project: { id: window.StoryWorkspace.getSession().projectId } }));
        assert.equal(await thought.evaluate(node => node.firstChild === window.__summaryReading.node), true);
        assert.equal(await page.evaluate(() => window.getSelection().toString() === window.__summaryReading.selected), true);
        const collapse = page.locator('[data-story-reasoning] > summary');
        await collapse.click();
        await control({ command: 'release' });
        await page.waitForFunction(() => window.StoryWorkspace.getSession().job.status === 'completed');
        assert.equal(await page.locator('[data-story-reasoning]').evaluate(node => node.open), false, 'completion respects the collapsed panel');
        assert.equal(await thought.textContent(), reasoning + tail);
        const firstId = await page.locator('[data-story-reasoning-history]').inputValue();
        assert.equal(await page.locator('[data-story-prose]').inputValue(), prose, 'summary text never becomes candidate prose');
        await openWorkspace();
        await collapse.click();
        assert.equal(await thought.textContent(), reasoning + tail, 'summary is loaded from the saved session after reopening');
        await page.locator('[data-story-reasoning-copy]').click();
        assert.equal(await page.evaluate(() => window.__copiedSummary), reasoning + tail);
        await fs.mkdir(path.resolve('.ai_state/thoughts-20261105'), { recursive: true });
        await page.screenshot({ path: '.ai_state/thoughts-20261105/story-summary.png', fullPage: true });

        await control({ error: true });
        await page.locator('[data-story-phase="prepare"]').click();
        await page.locator('[data-story-action="draft"]:visible').first().click();
        await page.waitForFunction(() => window.StoryWorkspace.getSession().job.status === 'failed');
        assert.match(await page.locator('[data-story-reasoning-status]').textContent(), /未返回/);
        assert.equal(await page.locator('[data-story-reasoning-copy]').isDisabled(), true);
        await page.locator('[data-story-reasoning-history]').selectOption(firstId);
        assert.equal(await thought.textContent(), reasoning + tail, 'a failed retry retains the earlier summary separately');
        assert.ok(!JSON.stringify(fixture.requests.at(-1).body.messages).includes('SUMMARY_ONLY_'), 'model summaries are not silently added to later prompts');
        await page.locator('[data-story-phase="finish"]').click();
        await page.locator('[data-story-adopt]').click();
        await page.waitForFunction(() => window.StoryWorkspace.getSession().status === 'adopted');
        const session = await page.evaluate(() => window.StoryWorkspace.getSession());
        const saved = await projects.openProject(fixture.dataRoot, session.projectId);
        assert.equal(saved.project.scenes.find(scene => scene.id === session.sceneId).content, prose);
        await page.setViewportSize({ width: 980, height: 760 });
        assert.ok(await page.locator('[data-story-reasoning]').evaluate(node => node.scrollWidth <= node.clientWidth + 1), 'long summaries fit the desktop pane');
        assert.deepEqual(errors, []);
        console.log('Story reasoning UI passed: live stream, safe text, reading selection, collapse, persisted history, copy, retry and prose adoption.');
    } finally {
        if (browser) await browser.close();
        await fixture.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
