/* global nativeEditorState */
const assert = require('assert');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const http = require('http');
const { chromium, _electron: electron } = require('playwright');
const { startDesktopServers } = require('../desktop/local-server');
const projectService = require('../desktop/services/project-service');
const settingsService = require('../desktop/services/settings-service');

// Keep the renderer, prompt construction, bridge, selection and adoption real.
// Only the external model is replaced by a controllable loopback SSE server.
async function fakeProvider() {
    const plans = [];
    const requests = [];
    let active = 0;
    let maximumActive = 0;
    const server = http.createServer(async (request, response) => {
        let raw = '';
        for await (const chunk of request) raw += chunk;
        if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
            response.writeHead(404);
            response.end();
            return;
        }
        const body = JSON.parse(raw);
        // Parallel HTTP requests can reach the server in either order.
        const candidateLetter = body.messages.at(-1)?.content.match(/独立候选\s+([A-D])/)?.[1];
        const planIndex = plans.findIndex(item => !item.letter || item.letter === candidateLetter);
        const plan = planIndex < 0 ? null : plans.splice(planIndex, 1)[0];
        if (!plan) {
            response.writeHead(500, { 'Content-Type': 'application/json' });
            response.end(JSON.stringify({ error: { message: 'Unexpected revision request' } }));
            return;
        }
        requests.push(body);
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        let released = false;
        const release = () => {
            if (released) return;
            released = true;
            active -= 1;
        };
        response.on('close', release);
        response.on('finish', release);
        if (plan.error) {
            response.writeHead(400, { 'Content-Type': 'application/json' });
            response.end(JSON.stringify({ error: { message: plan.error, type: 'invalid_request_error' } }));
            plan.begin(body);
            return;
        }
        response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        response.flushHeaders();
        const requestId = `revision-batch-test-${requests.length}`;
        const send = (content, finishReason = null) => response.write(`data: ${JSON.stringify({
            id: requestId, object: 'chat.completion.chunk',
            choices: [{ index: 0, delta: content ? { content } : {}, finish_reason: finishReason }]
        })}\n\n`);
        const split = Math.max(1, Math.floor(plan.text.length / 2));
        send(plan.text.slice(0, split));
        plan.finish = () => {
            if (response.writableEnded || response.destroyed) return;
            send(plan.text.slice(split));
            send('', 'stop');
            response.end('data: [DONE]\n\n');
        };
        plan.begin(body);
        if (!plan.hold) plan.finish();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return {
        endpoint: `http://127.0.0.1:${server.address().port}/v1/chat/completions`,
        requests,
        get maximumActive() { return maximumActive; },
        enqueue(text, options = {}) {
            const plan = { text, hold: false, finish() {}, ...options };
            plan.started = new Promise(resolve => { plan.begin = resolve; });
            plans.push(plan);
            return plan;
        },
        async close() {
            server.closeAllConnections();
            await new Promise(resolve => server.close(resolve));
        }
    };
}

async function selectRange(page, start, end) {
    await page.locator('[data-native-scene-editor]').evaluate((editor, range) => {
        editor.focus();
        editor.setSelectionRange(range.start, range.end);
        editor.dispatchEvent(new Event('select', { bubbles: true }));
        editor.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    }, { start, end });
}

async function waitProviderRequest(plan) {
    let timer;
    try {
        return await Promise.race([plan.started, new Promise((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error('Revision did not reach the loopback provider within 10 seconds')), 10000);
        })]);
    } finally {
        clearTimeout(timer);
    }
}

function promptText(request) {
    return request.messages.map(message => typeof message.content === 'string'
        ? message.content : JSON.stringify(message.content)).join('\n');
}

function revisionControl(page, name) {
    return page.locator(`[data-native-revision-batch-${name}]`);
}

function candidateTab(page, letter) {
    return revisionControl(page, 'tabs').getByRole('button', { name: new RegExp(`修订稿 ${letter}`) });
}

async function waitCandidate(page, index, text) {
    await page.waitForFunction(expected => {
        const candidate = window.NativeRevisionBatches.state().active?.candidates[expected.index];
        return candidate?.complete && candidate.text === expected.text;
    }, { index, text });
}

async function selectCandidate(page, letter, text) {
    await candidateTab(page, letter).click();
    await page.waitForFunction(expected => document.querySelector('[data-native-revision-batch-body]')?.textContent === expected, text);
}

async function waitIdle(page) {
    await page.waitForFunction(() => !window.NativeRevisionBatches.busy());
}

async function verifyNativeMaximizedLayout(page, electronApp, screenshotRoot) {
    const native = await electronApp.evaluate(({ BrowserWindow, screen, app }) => {
        const win = BrowserWindow.getAllWindows()[0];
        return { version: app.getVersion(), maximized: win.isMaximized(), bounds: win.getBounds(),
            contentBounds: win.getContentBounds(), displays: screen.getAllDisplays().map(display => ({
                bounds: display.bounds, workArea: display.workArea, size: display.size, scaleFactor: display.scaleFactor
            })) };
    });
    const layout = await page.evaluate(() => {
        const selectors = {
            outline: '.desktop-native-outline', assistant: '.desktop-native-assistant',
            editor: '[data-native-scene-editor]', candidate: '[data-native-revision-batch-body]',
            host: '[data-native-revision-batch-host]', count: '[data-native-revision-batch-count]',
            expand: '[data-native-desk-expand-prompt]', generate: '[data-native-start-rewrite]',
            accept: '[data-native-revision-batch-accept]', regenerate: '[data-native-revision-batch-regenerate]',
            compare: '[data-native-revision-batch-compare]', retry: '[data-native-revision-batch-retry]'
        };
        const rect = element => {
            const box = element.getBoundingClientRect();
            return { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom,
                scrollHeight: element.scrollHeight, clientHeight: element.clientHeight };
        };
        return { width: innerWidth, height: innerHeight, outerWidth, outerHeight, devicePixelRatio,
            documentWidth: document.documentElement.scrollWidth,
            elements: Object.fromEntries(Object.entries(selectors).map(([name, selector]) => [name, rect(document.querySelector(selector))])),
            tabs: [...document.querySelectorAll('[data-native-revision-batch-tabs] button')].map(element => ({
                text: element.textContent, ...rect(element)
            })) };
    });
    assert.strictEqual(native.maximized, true, 'the packaged BrowserWindow is natively maximized');
    assert.ok(native.displays.some(display => Math.round(display.size.width * display.scaleFactor) === 2560
        && Math.round(display.size.height * display.scaleFactor) === 1440), 'an actual 2560 by 1440 display is connected');
    assert.ok(layout.documentWidth <= layout.width, 'the maximized page has no horizontal overflow');
    for (const [name, rect] of Object.entries(layout.elements)) {
        assert.ok(rect.width > 0 && rect.height > 0 && rect.x >= -1 && rect.y >= -1
            && rect.right <= layout.width + 1 && rect.bottom <= layout.height + 1,
        `${name} fits the maximized native content area: ${JSON.stringify(rect)}`);
    }
    assert.strictEqual(layout.tabs.length, 4, 'four real candidates are present');
    assert.ok(layout.tabs.every(tab => tab.height >= 44 && Math.abs(tab.y - layout.tabs[0].y) < 1), 'four candidate tabs fit one row');
    assert.ok(layout.elements.editor.height >= 300, 'the manuscript keeps a readable height');
    assert.ok(layout.elements.candidate.height >= 200, 'long revision drafts keep a readable height');
    assert.ok(layout.elements.candidate.scrollHeight > layout.elements.candidate.clientHeight, 'the long revision scrolls inside its own panel');
    assert.ok(layout.elements.editor.right <= layout.elements.assistant.x + 1, 'the candidate sidebar never covers the manuscript');
    await fs.writeFile(path.join(screenshotRoot, 'revision-packaged-2k-maximized.json'), JSON.stringify({ native, layout }, null, 2));
    console.log(`Native 2K maximized verified: ${layout.width}x${layout.height} content, scale ${layout.devicePixelRatio}, four candidates.`);
}

(async () => {
    const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'draftharbor-revision-batches-'));
    const selected = '她把信放在桌上，手指却一直压着信封的一角。来客没有报上姓名，只把一枚湿透的铜扣推到灯下。';
    const prefix = '门外的脚步声停了。她等到钟声落下，才移开挡在门后的椅子。\n\n';
    const original = prefix + selected + '\n\n'
        + '雨水漫过石阶。窗格映着街上的灯，远处的船笛在港湾里渐渐沉下去。'.repeat(12);
    const start = prefix.length;
    const end = start + selected.length;
    const instruction = '保留信封和铜扣，把犹豫写成动作，减少解释。';
    const screenshotRoot = process.env.DRAFTHARBOR_REVISION_SCREENSHOTS
        ? path.resolve(process.env.DRAFTHARBOR_REVISION_SCREENSHOTS) : '';
    const packagedExe = process.env.DRAFTHARBOR_REVISION_PACKAGED_EXE
        ? path.resolve(process.env.DRAFTHARBOR_REVISION_PACKAGED_EXE) : '';
    const screenshotPrefix = packagedExe ? 'revision-packaged' : 'revision-source';
    const maximized = process.env.DRAFTHARBOR_REVISION_MAXIMIZED === '1';
    assert.ok(!maximized || packagedExe && screenshotRoot, 'native maximized checks require a packaged executable and screenshot folder');
    const initialCount = maximized ? 4 : 3;
    let servers;
    let browser;
    let electronApp;
    let provider;
    let page;
    const errors = [];
    const unexpectedHosts = [];
    try {
        provider = await fakeProvider();
        await settingsService.writeSettings(dataRoot, {
            providerSettings: { mode: 'api', provider: 'openai-compatible', endpoint: provider.endpoint,
                model: 'revision-local-fixture', apiKey: 'local-test-only' },
            generationDefaults: { maxTokens: 3000, temperature: 0.7 }
        });
        await projectService.createProject(dataRoot, {
            id: 'revision-batches', title: '多稿修订联动测试',
            chapters: [{ id: 'chapter-1', title: '雨夜', order: 0 }],
            scenes: [{ id: 'scene-1', chapterId: 'chapter-1', title: '门前', content: original, order: 0 }]
        });
        if (packagedExe) {
            await fs.access(packagedExe);
            const profileRoot = path.join(dataRoot, 'profile');
            electronApp = await electron.launch({ executablePath: packagedExe, args: [`--user-data-dir=${profileRoot}`],
                env: { ...process.env, DRAFTHARBOR_DATA_ROOT: dataRoot } });
            page = await electronApp.firstWindow();
            // Closing Electron can dismiss its before-unload prompt before the reply arrives.
            page.on('dialog', dialog => dialog.accept().catch(() => {}));
            if (maximized) {
                await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].maximize());
                await page.waitForTimeout(400);
                assert.strictEqual(await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized()), true);
            } else await page.setViewportSize({ width: 1440, height: 900 });
            assert.strictEqual(path.resolve(await electronApp.evaluate(({ app }) => app.getPath('userData'))), profileRoot,
                'the compiled app uses the isolated test profile');
            assert.strictEqual(await electronApp.evaluate(({ app }) => app.getVersion()), require('../package.json').version,
                'the compiled app version matches the current source release');
        } else {
            servers = await startDesktopServers({ appRoot: path.resolve(__dirname, '..'), dataRoot, revealPath: async () => '' });
            browser = await chromium.launch({ headless: true });
            page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        }
        page.setDefaultTimeout(10000);
        page.on('pageerror', error => errors.push(error.message));
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.hostname === '127.0.0.1' || url.hostname === 'localhost'
                || url.protocol === 'draftharbor:' && url.hostname === 'app') return route.continue();
            unexpectedHosts.push(url.hostname);
            return route.abort();
        });
        if (packagedExe) {
            await page.waitForSelector('[data-native-revision-batch-count]', { state: 'attached', timeout: 30000 });
            assert.ok(page.url().startsWith('draftharbor://app/desktop.html'), 'the scenario runs through the compiled app protocol');
        } else {
            await page.goto(`${servers.appUrl}/desktop.html`, { waitUntil: 'domcontentloaded' });
        }
        await page.locator('.desktop-project-card').first().click();
        await page.waitForFunction(() => document.querySelector('[data-native-project-title]').textContent.includes('多稿修订联动测试'));
        assert.ok(original.length > 200, 'the fixture exercises a manuscript with surrounding context');
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), original);
        await selectRange(page, start, end);
        await page.locator('[data-native-desk-mode="revise"]').click();

        const count = page.locator('[data-native-revision-batch-count]');
        assert.strictEqual(await count.count(), 1, 'revision quantity control is available in the real writer');
        assert.strictEqual(await count.inputValue(), '3', 'new users start with three revision candidates');
        assert.deepStrictEqual(await count.locator('option').evaluateAll(options => options.map(option => option.value)), ['1', '2', '3', '4']);
        if (maximized) await count.selectOption('4');

        // An in-flight selection or requirement change must not retarget a queued sibling.
        const firstA = '她把信封按在桌上，拇指沿着封口停了停，才松开那枚湿透的铜扣。'.repeat(30);
        const firstB = '来客将铜扣推到灯下。她的手离开信封，又在桌沿收紧。';
        const retryCText = '她捏住信封的一角，望着灯下的铜扣，慢慢将椅子向后挪开。';
        const a = provider.enqueue(firstA, { letter: 'A', hold: true });
        const b = provider.enqueue(firstB, { letter: 'B', hold: true });
        const c = provider.enqueue('', { letter: 'C', error: '本地测试：修订稿 C 暂时失败' });
        if (maximized) provider.enqueue('她推开灯盏，让信封和那枚铜扣落在同一片光里。', { letter: 'D' });
        await page.fill('[data-native-rewrite-instruction]', instruction);
        await page.click('[data-native-start-rewrite]');
        const [requestA, requestB] = await Promise.all([waitProviderRequest(a), waitProviderRequest(b)]);
        await page.waitForFunction(expectedCount => {
            const candidates = window.NativeRevisionBatches.state().active.candidates;
            return candidates.filter(candidate => candidate.status === 'running').length === 2
                && candidates.filter(candidate => candidate.status === 'queued').length === expectedCount - 2;
        }, initialCount);
        assert.strictEqual(provider.requests.length, 2, 'the third revision waits while the first two requests are held');
        assert.strictEqual(provider.maximumActive, 2, 'the default queue opens two provider requests concurrently');
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), original, 'streaming three drafts leaves the manuscript untouched');
        assert.strictEqual(await revisionControl(page, 'tabs').getByRole('button').count(), initialCount);
        const firstGroupId = await page.evaluate(() => window.NativeRevisionBatches.state().active.id);
        await selectRange(page, 0, 3);
        const newInstruction = '保留信封与铜扣，用更简短的动作收尾。';
        await page.fill('[data-native-rewrite-instruction]', newInstruction);
        assert.strictEqual(await page.locator('[data-native-revision-mark]').textContent(), selected, 'the captured replacement range survives later editor selection');
        a.finish();
        const requestC = await waitProviderRequest(c);
        await waitCandidate(page, 0, firstA);
        await selectCandidate(page, 'A', firstA);
        assert.strictEqual(await revisionControl(page, 'accept').isEnabled(), true, 'a completed draft can be adopted while a sibling is still streaming');
        assert.strictEqual(await page.evaluate(() => window.NativeRevisionBatches.busy()), true);
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), original);
        for (const request of [requestA, requestB, requestC]) {
            assert.strictEqual(request.model, 'revision-local-fixture', 'each independent request uses the chosen model');
            assert.strictEqual(request.stream, true);
            assert.ok(promptText(request).includes(selected), 'every sibling receives the frozen selected prose');
            assert.ok(promptText(request).includes(instruction), 'every sibling receives the frozen revision requirement');
            assert.ok(!promptText(request).includes(newInstruction), 'a queued sibling excludes subsequently edited requirements');
            assert.ok(!promptText(request).includes(firstA), 'one sibling is not inserted into another sibling prompt');
        }
        b.finish();
        await waitIdle(page);
        await waitCandidate(page, 1, firstB);
        await candidateTab(page, 'C').click();
        assert.match(await candidateTab(page, 'C').textContent(), /失败/, 'one provider failure is identified on its own tab');
        assert.strictEqual(await revisionControl(page, 'accept').isDisabled(), true, 'a failed first attempt cannot be adopted');
        await selectCandidate(page, 'A', firstA);
        await selectCandidate(page, 'B', firstB);

        // Retry replaces only the chosen slot and keeps that slot's original request.
        await candidateTab(page, 'C').click();
        const retryC = provider.enqueue(retryCText, { letter: 'C' });
        await revisionControl(page, 'retry').click();
        const retryCRequest = await waitProviderRequest(retryC);
        await waitCandidate(page, 2, retryCText);
        await waitIdle(page);
        assert.deepStrictEqual(retryCRequest, requestC, 'same-condition retry freezes the complete original request');
        assert.strictEqual(provider.requests.length, initialCount + 1, 'retrying one draft sends exactly one additional request');
        assert.strictEqual(await page.evaluate(() => window.NativeRevisionBatches.state().active.id), firstGroupId);
        await selectCandidate(page, 'A', firstA);
        await selectCandidate(page, 'B', firstB);
        await selectCandidate(page, 'C', retryCText);

        if (screenshotRoot) {
            await fs.mkdir(screenshotRoot, { recursive: true });
            if (!maximized) await page.setViewportSize({ width: 1280, height: 720 });
            const screenshotSize = maximized ? '2k-maximized' : '1280';
            await selectCandidate(page, 'A', firstA);
            if (maximized) await verifyNativeMaximizedLayout(page, electronApp, screenshotRoot);
            await page.screenshot({ path: path.join(screenshotRoot, `${screenshotPrefix}-day-${screenshotSize}.png`), animations: 'disabled' });
            await revisionControl(page, 'compare').click();
            await page.screenshot({ path: path.join(screenshotRoot, `${screenshotPrefix}-compare-${screenshotSize}.png`), animations: 'disabled' });
            await revisionControl(page, 'compare-close').click();
            if (maximized) {
                const previousPrompt = await page.inputValue('[data-native-rewrite-instruction]');
                await page.fill('[data-native-rewrite-instruction]', '保留人物动作与细节，避免重复解释，使场景保持克制而有张力。\n'.repeat(30));
                await page.click('[data-native-desk-expand-prompt]');
                const dialog = page.locator('[data-native-desk-prompt-dialog]');
                const box = await dialog.boundingBox();
                const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
                assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width && box.y + box.height <= size.height,
                    'the long prompt editor fits the maximized native window');
                await page.screenshot({ path: path.join(screenshotRoot, `${screenshotPrefix}-prompt-${screenshotSize}.png`), animations: 'disabled' });
                await dialog.getByRole('button', { name: '完成', exact: true }).click();
                await page.fill('[data-native-rewrite-instruction]', previousPrompt);
            }
            await page.click('[data-native-desk-appearance-toggle]');
            await page.locator('[data-native-desk-theme]').selectOption('night');
            await page.click('[data-native-desk-appearance-close]');
            await page.screenshot({ path: path.join(screenshotRoot, `${screenshotPrefix}-night-${screenshotSize}.png`), animations: 'disabled' });
            await page.click('[data-native-desk-appearance-toggle]');
            await page.locator('[data-native-desk-theme]').selectOption('day');
            await page.click('[data-native-desk-appearance-close]');
            if (!maximized) await page.setViewportSize({ width: 1440, height: 900 });
        }

        // The reference is the original selection by default and stays pinned when changed to A.
        await selectCandidate(page, 'B', firstB);
        await revisionControl(page, 'compare').click();
        assert.strictEqual(await revisionControl(page, 'compare-dialog').isVisible(), true);
        assert.strictEqual(await revisionControl(page, 'compare-reference').inputValue(), 'original');
        assert.strictEqual(await revisionControl(page, 'compare-left').textContent(), selected);
        assert.strictEqual(await revisionControl(page, 'compare-right').textContent(), firstB);
        await revisionControl(page, 'compare-reference').selectOption('A');
        assert.strictEqual(await revisionControl(page, 'compare-left').textContent(), firstA);
        assert.strictEqual(await revisionControl(page, 'compare-right').textContent(), firstB);
        assert.strictEqual(await revisionControl(page, 'compare-candidate').inputValue(), 'B');
        await revisionControl(page, 'compare-candidate').selectOption('C');
        assert.strictEqual(await revisionControl(page, 'compare-reference').inputValue(), 'A', 'changing the right draft keeps the left comparison reference pinned');
        assert.strictEqual(await revisionControl(page, 'compare-left').textContent(), firstA);
        assert.strictEqual(await revisionControl(page, 'compare-right').textContent(), retryCText);
        await revisionControl(page, 'compare-close').click();
        assert.strictEqual(await revisionControl(page, 'body').textContent(), retryCText, 'the right comparison selector also selects the viewed revision draft');
        await revisionControl(page, 'compare').click();
        assert.strictEqual(await revisionControl(page, 'compare-reference').inputValue(), 'A', 'switching the viewed candidate preserves the chosen comparison reference');
        assert.strictEqual(await revisionControl(page, 'compare-left').textContent(), firstA);
        assert.strictEqual(await revisionControl(page, 'compare-right').textContent(), retryCText);
        await revisionControl(page, 'compare-close').click();

        await page.locator('[data-native-desk-mode="write"]').click();
        assert.match(await page.locator('[data-native-generate]').textContent(), /续写/, 'the writing action names continuation');
        assert.strictEqual(await revisionControl(page, 'host').isVisible(), false, 'revision drafts do not occupy the continuation panel');
        await page.locator('[data-native-desk-mode="conceive"]').click();
        assert.match(await page.locator('[data-native-conceive-generate]').textContent(), /剧情走向/);
        assert.strictEqual(await revisionControl(page, 'host').isVisible(), false, 'revision drafts do not occupy the ideation panel');
        await page.locator('[data-native-desk-mode="revise"]').click();
        assert.match(await page.locator('[data-native-start-rewrite]').textContent(), /修订/, 'the revision action names revision drafts');
        assert.strictEqual(await revisionControl(page, 'host').isVisible(), true);
        assert.strictEqual(await page.locator('[data-native-generation-output]').isVisible(), false, 'the continuation result panel does not duplicate revision drafts');
        await selectCandidate(page, 'A', firstA);

        // Regenerating a full group uses the current quantity and leaves earlier groups readable.
        await count.selectOption('2');
        const secondA = '她将信封折角抚平，把铜扣留在桌心，起身替来客关上了门。';
        const secondB = '铜扣碰响桌面。她收回手，让那封信静静躺在灯下。';
        const nextA = provider.enqueue(secondA, { letter: 'A', hold: true });
        const nextB = provider.enqueue(secondB, { letter: 'B', hold: true });
        await revisionControl(page, 'regenerate').click();
        const nextRequests = await Promise.all([waitProviderRequest(nextA), waitProviderRequest(nextB)]);
        const secondGroupId = await page.evaluate(() => window.NativeRevisionBatches.state().active.id);
        assert.notStrictEqual(secondGroupId, firstGroupId, 'regenerating all creates a separate group');
        assert.strictEqual(await revisionControl(page, 'tabs').getByRole('button').count(), 2);
        assert.match(await revisionControl(page, 'group-label').textContent(), /2/);
        for (const request of nextRequests) {
            assert.strictEqual(request.model, 'revision-local-fixture');
            assert.ok(promptText(request).includes(selected), 'new groups retain the captured target until adoption');
            assert.ok(promptText(request).includes(instruction), 'full regeneration repeats the original frozen revision requirement');
            assert.ok(!promptText(request).includes(newInstruction), 'full regeneration excludes subsequently edited requirements');
            assert.ok(!promptText(request).includes(firstA), 'new groups use original prose without absorbing an earlier draft');
        }
        assert.strictEqual(await page.inputValue('[data-native-rewrite-instruction]'), newInstruction, 'frozen regeneration preserves the newer requirement draft');
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), original, 'full regeneration never writes into original prose');
        await revisionControl(page, 'previous').click();
        assert.strictEqual(await page.evaluate(() => window.NativeRevisionBatches.state().active.id), firstGroupId);
        assert.strictEqual(await revisionControl(page, 'tabs').getByRole('button').count(), initialCount);
        await selectCandidate(page, 'B', firstB);
        await revisionControl(page, 'next').click();
        assert.strictEqual(await page.evaluate(() => window.NativeRevisionBatches.state().active.id), secondGroupId);
        nextA.finish();
        await waitCandidate(page, 0, secondA);
        await selectCandidate(page, 'A', secondA);
        assert.strictEqual(await page.evaluate(() => window.NativeRevisionBatches.busy()), true);
        await revisionControl(page, 'accept').click();
        const accepted = prefix + secondA + original.slice(end);
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), accepted, 'early adoption replaces only the exact frozen selection');
        await waitIdle(page);
        nextB.finish();
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), accepted, 'late sibling completion cannot overwrite adopted prose');
        const undo = page.locator('[data-native-desk-undo-acceptance]');
        assert.strictEqual(await undo.isEnabled(), true);
        await undo.click();
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), original, 'adoption undo restores the original range and surrounding prose exactly');

        // Stop leaves an incomplete draft unusable, and a later prose edit invalidates a ready draft.
        await selectRange(page, start, end);
        await count.selectOption('1');
        const stopped = provider.enqueue('这段尚未完成的修订不能写进正文。', { hold: true });
        await page.click('[data-native-start-rewrite]');
        const stoppedRequest = await waitProviderRequest(stopped);
        await revisionControl(page, 'stop').click();
        await waitIdle(page);
        assert.strictEqual(await revisionControl(page, 'accept').isDisabled(), true);
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), original, 'stopping the group keeps the original prose');
        stopped.finish();
        const finalText = '她把信推向来客，指尖在铜扣旁停了一瞬。';
        const final = provider.enqueue(finalText);
        await revisionControl(page, 'retry').click();
        assert.deepStrictEqual(await waitProviderRequest(final), stoppedRequest, 'a stopped slot retries with its frozen request');
        await waitCandidate(page, 0, finalText);
        await waitIdle(page);
        await selectCandidate(page, 'A', finalText);
        const edited = `${original}\n作者后来补写的句子。`;
        await page.fill('[data-native-scene-editor]', edited);
        await page.waitForFunction(() => document.querySelector('[data-native-revision-batch-accept]').disabled);
        assert.strictEqual(await revisionControl(page, 'accept').isDisabled(), true, 'editing the manuscript disables stale draft adoption');
        await page.evaluate(() => window.NativeRevisionBatches.accept());
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), edited, 'the adoption guard also protects direct invocations');

        await count.selectOption('4');
        await page.click('[data-native-save-scene]');
        await page.waitForFunction(() => !nativeEditorState.dirty && !nativeEditorState.isSaving);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.querySelector('[data-native-project-title]')?.textContent.includes('多稿修订联动测试')
            || Array.from(document.querySelectorAll('.desktop-project-card')).some(card => card.getClientRects().length > 0));
        if (!(await page.locator('[data-native-project-title]').textContent()).includes('多稿修订联动测试')) {
            await page.locator('.desktop-project-card:visible').first().click();
        }
        await page.waitForFunction(() => document.querySelector('[data-native-project-title]')?.textContent.includes('多稿修订联动测试'));
        await page.locator('[data-native-desk-mode="revise"]').click();
        assert.strictEqual(await revisionControl(page, 'count').inputValue(), '4', 'the requested quantity persists across renderer reload');
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), edited);
        assert.strictEqual(await page.evaluate(id => window.NativeRevisionBatches.state().groups.find(group => group.id === id)?.selectedIndex, firstGroupId), 1,
            'the earlier group preserves its selected B draft after save and reload');
        await page.locator('[data-native-desk-tool]').selectOption('history');
        const historyItem = page.locator('.desktop-native-history-item').filter({
            has: page.locator('[data-native-history-preview]', { hasText: firstB })
        });
        await historyItem.getByRole('button', { name: '查看修订稿 B', exact: true }).click();
        await waitCandidate(page, 1, firstB);
        assert.strictEqual(await page.evaluate(() => window.NativeRevisionBatches.state().active.id), firstGroupId,
            'the normal history view action opens the recorded revision group');
        assert.strictEqual(await page.evaluate(() => window.NativeRevisionBatches.state().active.selectedIndex), 1,
            'the normal history view action selects the recorded revision candidate');
        assert.strictEqual(await revisionControl(page, 'host').isVisible(), true);
        assert.strictEqual(await revisionControl(page, 'body').textContent(), firstB);
        assert.strictEqual(await page.locator('[data-native-generation-output]').isVisible(), false,
            'viewing a revision history record uses the revision panel');
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), edited, 'viewing history leaves the manuscript intact');
        await page.click('[data-native-save-scene]');
        await page.waitForFunction(() => !nativeEditorState.dirty && !nativeEditorState.isSaving);
        assert.strictEqual(provider.maximumActive, 2, 'all groups respect the two-request concurrency ceiling');
        assert.strictEqual(provider.requests.length, maximized ? 9 : 8, 'only explicit generation, regeneration and single-slot retries call the provider');
        assert.deepStrictEqual(errors, [], 'revision lifecycle has no renderer exceptions');
        assert.deepStrictEqual(unexpectedHosts, [], 'the test contacts only loopback hosts');
        console.log('Writer revision batches E2E passed (two-request queue, frozen selection and prompts, partial success, single retry, retained groups, pinned comparison and right draft selector, early adoption/undo, stop and stale-text guard, mode panels, persisted quantity/selection and normal history view).');
    } catch (error) {
        if (page) {
            const status = await page.evaluate(() => {
                const batches = window.NativeRevisionBatches?.state();
                return {
                    save: document.querySelector('[data-native-save-status]')?.textContent,
                    revision: document.querySelector('[data-native-revision-batch-status]')?.textContent,
                    activeGroup: batches?.active?.id,
                    groups: batches?.groups.map(group => ({ id: group.id, applied: group.applied, closed: group.closed,
                        candidates: group.candidates.map(candidate => ({ index: candidate.index, status: candidate.status,
                            complete: candidate.complete, text: candidate.text, error: candidate.error })) }))
                };
            }).catch(() => ({}));
            console.error(`Renderer status: ${JSON.stringify(status)}\nPage errors: ${JSON.stringify(errors)}`);
        }
        throw error;
    } finally {
        // Release held streams even when an assertion interrupts a running group.
        if (provider) await provider.close();
        if (electronApp) await electronApp.close();
        if (browser) await browser.close();
        if (servers) await servers.close();
        await fs.rm(dataRoot, { recursive: true, force: true });
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
