/* global nativeEditorState */
const assert = require('assert');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const http = require('http');
const { chromium } = require('playwright');
const { startDesktopServers } = require('../desktop/local-server');
const projectService = require('../desktop/services/project-service');
const settingsService = require('../desktop/services/settings-service');

// Real renderer -> local generation bridge -> loopback SSE provider. Only the
// model response is replaced; prompts, stream state, history and saves are real.
async function fakeProvider() {
    const plans = [], requests = [];
    const server = http.createServer(async (request, response) => {
        let raw = '';
        for await (const chunk of request) raw += chunk;
        if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
            response.writeHead(404); response.end(); return;
        }
        const plan = plans.shift();
        if (!plan) { response.writeHead(500); response.end('Unexpected generation request'); return; }
        const body = JSON.parse(raw);
        requests.push(body);
        if (plan.error) {
            response.writeHead(400, { 'Content-Type': 'application/json' });
            response.end(JSON.stringify({ error: { message: plan.error, type: 'invalid_request_error' } }));
            plan.begin(body);
            return;
        }
        response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        response.flushHeaders();
        const send = (content, finishReason = null) => response.write(`data: ${JSON.stringify({
            id: `desk-test-${requests.length}`, object: 'chat.completion.chunk',
            choices: [{ index: 0, delta: content ? { content } : {}, finish_reason: finishReason }]
        })}\n\n`);
        if (plan.reasoning) response.write(`data: ${JSON.stringify({
            id: `desk-test-${requests.length}`, object: 'chat.completion.chunk',
            choices: [{ index: 0, delta: { reasoning_content: plan.reasoning }, finish_reason: null }]
        })}\n\n`);
        const split = Math.max(1, Math.floor(plan.text.length / 2));
        send(plan.text.slice(0, split));
        plan.finish = () => {
            if (response.writableEnded) return;
            send(plan.text.slice(split));
            send('', 'stop');
            response.end('data: [DONE]\n\n');
        };
        plan.begin(body);
        if (!plan.hold) plan.finish();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return {
        endpoint: `http://127.0.0.1:${server.address().port}/v1/chat/completions`, requests,
        enqueue(text, hold = false, options = {}) {
            const plan = { text, hold, finish: () => {}, ...options };
            plan.started = new Promise(resolve => { plan.begin = resolve; });
            plans.push(plan);
            return plan;
        },
        async close() { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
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
            timer = setTimeout(() => reject(new Error('The writer did not reach the loopback provider within 10 seconds')), 10000);
        })]);
    } finally {
        clearTimeout(timer);
    }
}

async function waitCandidate(page, text) {
    await page.waitForFunction(expected => nativeEditorState.generation.text === expected
        && !nativeEditorState.generation.inProgress, text);
    assert.strictEqual(await page.locator('[data-native-generation-output]').isVisible(), true);
}

async function waitRevisionCandidate(page, text) {
    await page.waitForFunction(expected => {
        const group = window.NativeRevisionBatches.state().active;
        const candidate = group?.candidates[group.selectedIndex];
        return candidate?.complete && candidate.text === expected && !window.NativeRevisionBatches.busy();
    }, text);
    assert.strictEqual(await page.locator('[data-native-revision-batch-host]').isVisible(), true);
    assert.strictEqual(await page.locator('[data-native-revision-batch-body]').textContent(), text);
}

async function visibleCandidate(page) {
    if (await page.locator('[data-native-revision-batch-host]').isVisible()) {
        return {
            output: '[data-native-revision-batch-host]', body: '[data-native-revision-batch-body]',
            actions: ['[data-native-revision-batch-accept]', '[data-native-revision-batch-retry]', '[data-native-revision-batch-close]'],
            host: '.desktop-native-assistant'
        };
    }
    return {
        output: '[data-native-generation-output]', body: '[data-native-generation-result]',
        actions: ['[data-native-accept-generation]', '[data-native-retry-generation]', '[data-native-discard-generation]'],
        host: '[data-native-desk-result-host]'
    };
}

async function assertCandidateActions(page) {
    const candidate = await visibleCandidate(page);
    for (const selector of candidate.actions) {
        const action = page.locator(selector);
        await action.scrollIntoViewIfNeeded();
        assert.strictEqual(await action.isEnabled(), true, `${selector} is enabled after a complete candidate`);
        const rect = await action.boundingBox();
        assert.ok(rect && rect.width >= 44 && rect.height >= 44, `${selector} has a minimum 44px target; got ${JSON.stringify(rect)}`);
        assert.ok(await action.evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 15), `${selector} uses readable action text`);
        await action.click({ trial: true });
    }
}

async function manuscriptGeometry(page) {
    const geometry = await page.evaluate(() => {
        const editor = document.querySelector('[data-native-scene-editor]');
        const rectOf = element => {
            const rect = element.getBoundingClientRect();
            return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
        };
        const viewport = rectOf(editor);
        const contentTop = viewport.top + editor.clientTop;
        viewport.top = Math.max(contentTop, 0);
        viewport.bottom = Math.min(contentTop + editor.clientHeight, innerHeight);
        for (let ancestor = editor.parentElement; ancestor; ancestor = ancestor.parentElement) {
            if (!['auto', 'scroll', 'hidden', 'clip'].includes(getComputedStyle(ancestor).overflowY)) continue;
            const rect = ancestor.getBoundingClientRect();
            viewport.top = Math.max(viewport.top, rect.top + ancestor.clientTop);
            viewport.bottom = Math.min(viewport.bottom, rect.top + ancestor.clientTop + ancestor.clientHeight);
        }
        viewport.height = Math.max(0, viewport.bottom - viewport.top);
        const revisions = document.querySelector('[data-native-revision-batch-host]');
        const candidate = revisions && revisions.getClientRects().length ? revisions : document.querySelector('[data-native-generation-output]');
        return { viewport, editor: rectOf(editor), candidate: rectOf(candidate),
            dock: rectOf(document.querySelector('[data-native-desk-dock]')),
            footer: rectOf(document.querySelector('[data-native-paper-footer]')), window: [innerWidth, innerHeight] };
    });
    return geometry;
}

async function assertManuscriptViewport(page, baseline) {
    const geometry = await manuscriptGeometry(page);
    assert.ok(geometry.viewport.height >= 300, `the desk must leave at least 300px of visible manuscript: ${JSON.stringify(geometry)}`);
    if (baseline) {
        assert.ok(Math.abs(geometry.viewport.height - baseline.viewport.height) <= 1,
            `candidate and requirement edits cannot shrink the prose viewport: ${JSON.stringify({ before: baseline, after: geometry })}`);
    }
    const overlaps = (a, b) => Math.min(a.right, b.right) > Math.max(a.left, b.left) + 1
        && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) + 1;
    assert.strictEqual(overlaps(geometry.viewport, geometry.candidate), false, `candidate cannot cover the manuscript: ${JSON.stringify(geometry)}`);
    assert.strictEqual(overlaps(geometry.viewport, geometry.footer), false, `footer cannot cover the manuscript: ${JSON.stringify(geometry)}`);
    assert.ok(geometry.candidate.left >= geometry.editor.right - 1, `candidate remains beside the manuscript: ${JSON.stringify(geometry)}`);
    assert.ok(geometry.candidate.right <= geometry.window[0] + 1, 'candidate remains within the window');
}

const viewports = [{ width: 1280, height: 720 }, { width: 1440, height: 900 }, { width: 2560, height: 1440 }];

async function captureProseBaselines(page) {
    const baselines = new Map();
    for (const viewport of viewports) {
        await page.setViewportSize(viewport);
        baselines.set(viewport.width, await manuscriptGeometry(page));
    }
    await page.setViewportSize(viewports[0]);
    return baselines;
}

async function assertCandidateLayout(page, inputSelector, baselines, expandDetails = false) {
    const input = page.locator(inputSelector);
    const candidate = await visibleCandidate(page);
    assert.strictEqual(await page.locator(candidate.output).evaluate((el, host) => !!el.closest(host), candidate.host), true,
        'the actual candidate output belongs to the right-side host');
    for (const viewport of viewports) {
        await page.setViewportSize(viewport);
        assert.strictEqual(await input.isVisible(), true, 'pending candidate keeps the actual requirements visible');
        assert.strictEqual(await input.isEditable(), true, 'pending candidate keeps the actual requirements editable');
        const rect = await input.boundingBox();
        assert.ok(rect && rect.y >= 0 && rect.y + rect.height <= viewport.height + 1, `requirements remain inside the window: ${JSON.stringify(rect)}`);
        await assertManuscriptViewport(page, baselines.get(viewport.width));
        await assertCandidateActions(page);
    }
    await page.setViewportSize(viewports[0]);
    const previous = await input.inputValue();
    await input.fill(`${previous}\n让结尾留一点余韵。`);
    await assertManuscriptViewport(page, baselines.get(1280));
    await input.fill(previous);
    if (expandDetails) {
        const regenerate = page.locator('[data-native-rewrite-regenerate]');
        const presets = page.locator('.writer-desk-rewrite-details');
        await presets.locator(':scope > summary').click();
        await regenerate.locator(':scope > summary').click();
        assert.strictEqual(await regenerate.evaluate(el => el.open), true);
        assert.strictEqual(await presets.evaluate(el => el.open), true);
        await assertManuscriptViewport(page, baselines.get(1280));
        assert.strictEqual(await input.isEditable(), true);
        const resultScrolls = await page.locator(candidate.body).evaluate(el => el.scrollHeight > el.clientHeight);
        assert.strictEqual(resultScrolls, true, 'the long candidate scrolls within its bounded preview');
        await regenerate.locator(':scope > summary').click();
        await presets.locator(':scope > summary').click();
    }
}

async function assertComposerRestored(page, inputSelector) {
    assert.strictEqual(await page.locator(inputSelector).isVisible(), true, 'the composer stays visible after resolving a candidate');
    assert.strictEqual(await page.locator(inputSelector).isEditable(), true);
}

function promptText(request) { return request.messages.map(message => message.content).join('\n'); }

async function assertUndoAction(page) {
    const action = page.locator('[data-native-desk-undo-acceptance]');
    assert.strictEqual(await action.isEnabled(), true, 'a completed acceptance offers undo');
    const rect = await action.boundingBox();
    assert.ok(rect && rect.width >= 44 && rect.height >= 44, `acceptance undo has a minimum 44px target: ${JSON.stringify(rect)}`);
    assert.ok(await action.evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 15), 'acceptance undo uses readable text');
    await action.click();
}

(async () => {
    const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'draftharbor-desk-generation-'));
    let servers, browser, provider, page;
    const errors = [], unexpectedHosts = [];
    const original = '门外的脚步声停了。她把信放在桌上。\n\n'
        + '雨水漫过石阶。窗格映着街上的灯，她听见远处船笛渐渐沉下去。\n\n'.repeat(45);
    const otherScene = '远处的灯塔亮了。船仍停在港湾。';
    try {
        provider = await fakeProvider();
        await settingsService.writeSettings(dataRoot, {
            providerSettings: { mode: 'api', provider: 'openai-compatible', endpoint: provider.endpoint, model: 'desk-local-fixture', apiKey: 'local-test-only' },
            generationDefaults: { maxTokens: 8000, temperature: 0.7 }
        });
        await projectService.createProject(dataRoot, {
            id: 'desk-generation', title: '书桌生成联动测试',
            chapters: [{ id: 'chapter-1', title: '雨夜', order: 0 }],
            scenes: [
                { id: 'scene-1', chapterId: 'chapter-1', title: '门前', content: original, order: 0 },
                { id: 'scene-2', chapterId: 'chapter-1', title: '灯塔', content: otherScene, order: 1 }
            ]
        });
        servers = await startDesktopServers({ appRoot: path.resolve(__dirname, '..'), dataRoot, revealPath: async () => '' });
        browser = await chromium.launch({ headless: true });
        page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        page.setDefaultTimeout(10000);
        page.on('pageerror', error => errors.push(error.message));
        await page.route('**/*', route => {
            const host = new URL(route.request().url()).hostname;
            if (host === '127.0.0.1' || host === 'localhost') return route.continue();
            unexpectedHosts.push(host);
            return route.abort();
        });
        await page.goto(`${servers.appUrl}/desktop.html`, { waitUntil: 'domcontentloaded' });
        await page.locator('.desktop-project-card').first().click();
        await page.waitForFunction(() => document.querySelector('[data-native-project-title]').textContent.includes('书桌生成联动测试'));
        assert.strictEqual(await page.locator('[data-native-writer]').evaluate(el => el.classList.contains('is-literary-desk')), true);
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), original);

        const writeBaselines = await captureProseBaselines(page);
        const continuation = '门被缓缓推开。';
        const first = provider.enqueue(continuation, true);
        await page.locator('[data-native-desk-mode="write"]').click();
        await page.fill('[data-native-beat-input]', '继续写门后的来客。');
        const readingPosition = await page.locator('[data-native-scene-editor]').evaluate(editor => {
            editor.scrollTop = 200;
            return editor.scrollTop;
        });
        assert.ok(readingPosition > 0, 'the fixture exercises a scrolled manuscript');
        await page.click('[data-native-generate]');
        await page.waitForFunction(() => nativeEditorState.generation.inProgress && nativeEditorState.generation.text.length > 0);
        await waitProviderRequest(first);
        assert.strictEqual(await page.locator('[data-native-scene-editor]').evaluate(el => el.readOnly), true, 'streaming locks manuscript edits');
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), original, 'continuation streaming does not write into the manuscript');
        assert.strictEqual(await page.locator('[data-native-scene-editor]').evaluate(editor => editor.scrollTop), readingPosition, 'generation preserves the current prose reading position');
        assert.strictEqual(await page.locator('[data-native-revision-layer]').isVisible(), false, 'continuation has no original replacement highlight');
        first.finish();
        await waitCandidate(page, continuation);
        assert.strictEqual(await page.locator('[data-native-scene-editor]').evaluate(editor => editor.scrollTop), readingPosition, 'showing the completed candidate preserves prose reading position');
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), original, 'continuation remains a candidate until acceptance');
        await assertCandidateLayout(page, '[data-native-beat-input]', writeBaselines);
        await page.click('[data-native-focus-mode]');
        assert.strictEqual(await page.locator('[data-native-beat-input]').isVisible(), true, 'focus mode keeps requirements visible');
        assert.strictEqual(await page.locator('[data-native-desk-appearance-toggle]').isVisible(), true, 'appearance remains reachable in focus mode');
        await assertCandidateActions(page);
        await assertManuscriptViewport(page);
        await page.click('[data-native-desk-focus-exit]');
        await page.locator('[data-native-desk-tool]').selectOption('history');
        assert.strictEqual(await page.locator('[data-native-beat-input]').isVisible(), true, 'inspecting a tool keeps requirements visible');
        await page.click('[data-native-desk-show-candidate]');
        assert.strictEqual(await page.locator('[data-native-generation-output]').isVisible(), true, 'the tool sidebar can return to the pending candidate');

        const refreshedInstruction = '改为只写门后的雨声，不让来客现身。';
        await page.fill('[data-native-beat-input]', refreshedInstruction);
        const refreshed = provider.enqueue('门缝里只有雨声。');
        await page.click('[data-native-generate]');
        const refreshedRequest = await waitProviderRequest(refreshed);
        await waitCandidate(page, '门缝里只有雨声。');
        assert.ok(promptText(refreshedRequest).includes(refreshedInstruction), 'edited continuation requirements reach the next real request');
        assert.ok(!promptText(refreshedRequest).includes(continuation), 'the previous candidate is excluded from continuation context');
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), original);

        await page.fill('[data-native-beat-input]', '这次编辑不能改变同条件再试。');
        const retryContinuation = '门始终没有打开，雨声渐密。';
        const retry = provider.enqueue(retryContinuation);
        await page.click('[data-native-retry-generation]');
        const retryRequest = await waitProviderRequest(retry);
        await waitCandidate(page, retryContinuation);
        assert.deepStrictEqual(retryRequest, refreshedRequest, 'same-condition retry freezes the complete original request despite later input edits');
        const failed = provider.enqueue('', false, { error: '本地测试拒绝这次新要求' });
        await page.fill('[data-native-beat-input]', '这次失败应保留上次候选。');
        await page.click('[data-native-generate]'); await waitProviderRequest(failed);
        await waitCandidate(page, retryContinuation);
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), original, 'failed continuation replacement never changes original prose');
        await page.click('[data-native-save-scene]');
        await page.waitForFunction(() => !nativeEditorState.dirty && !nativeEditorState.isSaving);
        const pendingSave = await fetch(`${servers.appUrl}/api/get-project?projectId=desk-generation`).then(response => response.json());
        assert.strictEqual(pendingSave.project.sceneContents['scene-1'], original, 'saving a pending candidate saves only original prose');

        await page.click('[data-native-accept-generation]');
        await page.waitForFunction(() => !nativeEditorState.generation.text);
        const continued = `${original}\n\n${retryContinuation}`;
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), continued, 'acceptance inserts continuation at the captured original position');
        assert.strictEqual(await page.inputValue('[data-native-beat-input]'), '这次失败应保留上次候选。', 'adopting the older candidate preserves newer requirements, including after a failed refresh');
        await assertComposerRestored(page, '[data-native-beat-input]');
        await page.click('[data-native-save-scene]');
        await page.waitForFunction(() => !nativeEditorState.dirty && !nativeEditorState.isSaving);
        const saved = await fetch(`${servers.appUrl}/api/get-project?projectId=desk-generation`).then(response => response.json());
        assert.strictEqual(saved.project.sceneContents['scene-1'], continued, 'accepted continuation persists through the real project save service');
        assert.ok(saved.project.promptHistory.some(record => record.resultText === retryContinuation));
        await assertUndoAction(page);
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), original, 'acceptance undo restores the exact original continuation draft');

        const second = provider.enqueue('这段续写随后撤回。');
        await page.click('[data-native-generate]'); await waitProviderRequest(second);
        await waitCandidate(page, '这段续写随后撤回。');
        await page.click('[data-native-discard-generation]');
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), original, 'discarding a candidate leaves the original manuscript intact');
        await assertComposerRestored(page, '[data-native-beat-input]');

        const writingDraft = '下一段先留住门外来客的悬念。';
        await page.fill('[data-native-beat-input]', writingDraft);
        const selected = '她把信放在桌上。';
        const start = original.indexOf(selected), end = start + selected.length;
        await selectRange(page, start, end);
        await page.locator('[data-native-desk-mode="revise"]').click();
        await page.locator('[data-native-revision-batch-count]').selectOption('1');
        await page.fill('[data-native-rewrite-instruction]', '保留动作，使语气更克制。');
        await page.locator('[data-native-rewrite-instruction]').evaluate(input => {
            input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
            input.value += '保持含蓄。';
            input.dispatchEvent(new InputEvent('input', { bubbles: true, data: '保持含蓄。', inputType: 'insertCompositionText', isComposing: true }));
            input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '保持含蓄。' }));
        });
        const rewriteBaselines = await captureProseBaselines(page);
        assert.strictEqual(await page.locator('[data-native-revision-excerpt]').textContent(), selected);
        assert.strictEqual(await page.locator('[data-native-revision-mark]').textContent(), selected);
        assert.strictEqual(await page.locator('[data-native-revision-layer]').isVisible(), true, 'highlight persists while the revision composer has focus and receives composition input');
        const rewriteText = '她将信压在杯底。门外的人迟迟没有开口，只有雨声填满了空荡的走廊。'.repeat(30);
        assert.ok(rewriteText.length >= 800, 'exercise a long revision candidate');
        const rewrite = provider.enqueue(rewriteText, true);
        await page.click('[data-native-start-rewrite]');
        await page.waitForFunction(() => window.NativeRevisionBatches.busy()
            && window.NativeRevisionBatches.state().active.candidates[0].text.length > 0);
        await waitProviderRequest(rewrite);
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), original, 'revision streams remain a candidate without changing original prose');
        assert.strictEqual(await page.locator('[data-native-revision-mark]').textContent(), selected);
        rewrite.finish(); await waitRevisionCandidate(page, rewriteText);
        assert.strictEqual(await page.inputValue('[data-native-beat-input]'), writingDraft, 'generating a revision must preserve the writing draft');
        await selectRange(page, 0, 3);
        assert.strictEqual(await page.locator('[data-native-revision-mark]').textContent(), selected, 'pending captured target outranks a later user selection');
        await page.click('[data-native-revision-locate]');
        assert.deepStrictEqual(await page.locator('[data-native-scene-editor]').evaluate(el => [el.selectionStart, el.selectionEnd]), [start, end]);
        assert.strictEqual(await page.locator('[data-native-revision-reselect]').isDisabled(), true);
        await assertCandidateLayout(page, '[data-native-rewrite-instruction]', rewriteBaselines, true);
        const newRewriteInstruction = '保留原来的信和桌子，改成犹豫的动作。';
        await page.fill('[data-native-rewrite-instruction]', newRewriteInstruction);
        const rewriteRefresh = provider.enqueue('她的手在信上停了片刻。');
        await page.click('[data-native-start-rewrite]');
        const rewriteRefreshRequest = await waitProviderRequest(rewriteRefresh);
        await waitRevisionCandidate(page, '她的手在信上停了片刻。');
        assert.ok(promptText(rewriteRefreshRequest).includes(newRewriteInstruction), 'edited rewrite requirements reach the next real request');
        assert.ok(promptText(rewriteRefreshRequest).includes(selected), 'editing requirements retains the captured original replacement target');
        assert.ok(!promptText(rewriteRefreshRequest).includes(rewriteText), 'previous rewrite candidates do not contaminate the original target');
        assert.strictEqual(await page.locator('[data-native-revision-mark]').textContent(), selected);
        await page.fill('[data-native-rewrite-instruction]', '同条件再试不使用这行新要求。');
        const finalRewrite = '她迟疑着，把信放回桌上。';
        const rewriteRetry = provider.enqueue(finalRewrite);
        await page.click('[data-native-revision-batch-retry]');
        const rewriteRetryRequest = await waitProviderRequest(rewriteRetry);
        await waitRevisionCandidate(page, finalRewrite);
        assert.deepStrictEqual(rewriteRetryRequest, rewriteRefreshRequest, 'rewrite same-condition retry freezes original requirements and target');
        const rewriteFailure = provider.enqueue('', false, { error: '本地测试拒绝这次修订要求' });
        await page.click('[data-native-start-rewrite]'); await waitProviderRequest(rewriteFailure);
        await page.waitForFunction(() => !window.NativeRevisionBatches.busy());
        assert.strictEqual(await page.locator('[data-native-revision-batch-accept]').isDisabled(), true, 'a failed new group cannot be adopted');
        await page.click('[data-native-revision-batch-previous]');
        await waitRevisionCandidate(page, finalRewrite);
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), original, 'failed rewrite replacement preserves manuscript and last candidate');
        await page.click('[data-native-revision-batch-accept]');
        const rewritten = original.slice(0, start) + finalRewrite + original.slice(end);
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), rewritten);
        assert.strictEqual(await page.locator('[data-native-revision-layer]').isVisible(), false, 'accepted replacement is not left marked as original text');
        await assertComposerRestored(page, '[data-native-rewrite-instruction]');
        await assertUndoAction(page);
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), original, 'rewrite acceptance undo restores the exact replaced range');

        await selectRange(page, start, end);
        const guarded = provider.enqueue('她把信收了起来。');
        await page.click('[data-native-start-rewrite]'); await waitProviderRequest(guarded);
        await waitRevisionCandidate(page, '她把信收了起来。');
        await page.click('[data-native-revision-batch-accept]');
        const manualDraft = `${await page.inputValue('[data-native-scene-editor]')}\n这是采纳之后手写的新内容。`;
        await page.fill('[data-native-scene-editor]', manualDraft);
        assert.strictEqual(await page.locator('[data-native-desk-undo-acceptance]').isDisabled(), true, 'subsequent manual edits disable stale acceptance undo');
        assert.match(await page.locator('[data-native-desk-undo-acceptance]').getAttribute('title'), /正文.*修改/, 'disabled undo explains that subsequent prose edits prevent restoration');
        assert.strictEqual(await page.evaluate(() => window.undoNativeGenerationAcceptance().ok), false);
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), manualDraft, 'stale undo cannot overwrite later handwritten prose');

        await page.fill('[data-native-scene-editor]', original);
        await selectRange(page, start, end);
        const sceneUndo = provider.enqueue(finalRewrite);
        await page.click('[data-native-start-rewrite]'); await waitProviderRequest(sceneUndo);
        await waitRevisionCandidate(page, finalRewrite);
        await page.click('[data-native-revision-batch-accept]');
        await page.click('[data-native-scene-id="scene-2"]');
        assert.strictEqual(await page.locator('[data-native-desk-undo-acceptance]').isDisabled(), true, 'another scene cannot undo an acceptance from this scene');
        assert.match(await page.locator('[data-native-desk-undo-acceptance]').getAttribute('title'), /场景/, 'disabled undo explains the scene mismatch');
        assert.strictEqual(await page.evaluate(() => window.undoNativeGenerationAcceptance().ok), false);
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), otherScene, 'acceptance undo does not overwrite another scene');
        await page.click('[data-native-scene-id="scene-1"]');
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), rewritten);

        const rangeEnd = rewritten.indexOf('\n\n');
        await selectRange(page, 0, rangeEnd);
        await page.locator('[data-native-scene-editor]').press('Shift+F10');
        await page.locator('[data-native-context-action="regenerate-selection"]').click();
        await page.waitForFunction(() => {
            const input = document.querySelector('[data-native-regenerate-instruction]');
            return document.activeElement === input && input.getClientRects().length > 0;
        }, null, { timeout: 3000 });
        assert.strictEqual(await page.locator('.writer-desk-rewrite-details').evaluate(el => el.open), true,
            'the context-menu route opens the outer advanced panel after the originating click');
        assert.strictEqual(await page.locator('[data-native-rewrite-regenerate]').evaluate(el => el.open), true);
        await page.fill('[data-native-regenerate-instruction]', '保留门前的来客和信件，重新安排整段节奏。');
        const regenerate = provider.enqueue('来客没有敲门。她先把信收进抽屉。');
        await page.click('[data-native-regenerate-selection]'); await waitProviderRequest(regenerate);
        await waitCandidate(page, '来客没有敲门。她先把信收进抽屉。');
        await page.locator('.writer-desk-rewrite-details > summary').click();
        assert.strictEqual(await page.locator('[data-native-revision-mark]').textContent(), rewritten.slice(0, rangeEnd));
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), rewritten);
        await page.click('[data-native-scene-id="scene-2"]');
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), otherScene);
        assert.strictEqual(await page.locator('[data-native-revision-layer]').isVisible(), false);
        await page.click('[data-native-accept-generation]');
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), otherScene, 'a candidate cannot overwrite another scene');
        assert.ok((await page.locator('[data-native-save-status]').textContent()).includes('原文或项目已变化'));
        await page.click('[data-native-scene-id="scene-1"]');
        assert.strictEqual(await page.locator('[data-native-revision-mark]').textContent(), rewritten.slice(0, rangeEnd));
        assert.strictEqual(await page.locator('[data-native-revision-layer]').isVisible(), true);
        await page.click('[data-native-discard-generation]');
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), rewritten);
        assert.strictEqual(await page.locator('[data-native-revision-layer]').isVisible(), false);
        await assertComposerRestored(page, '[data-native-rewrite-instruction]');

        await page.locator('[data-native-desk-mode="write"]').click();
        const stopped = provider.enqueue('这段未完成的续写不能改变正文。', true, { reasoning: '先核对来客与信件的连续性。' });
        await page.click('[data-native-generate]'); await waitProviderRequest(stopped);
        await page.waitForFunction(() => nativeEditorState.generation.inProgress && nativeEditorState.generation.reasoning.length > 0);
        await page.click('[data-native-reasoning-toggle]');
        assert.ok((await page.locator('[data-native-reasoning-text]').textContent()).includes('先核对来客与信件的连续性'));
        await page.click('[data-native-stop-generation]');
        await page.waitForFunction(() => !nativeEditorState.generation.inProgress);
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), rewritten, 'stopping a stream leaves the original prose intact');
        await page.click('[data-native-discard-generation]');

        for (const task of ['continue', 'beat']) {
            const instruction = `本轮${task}只写来客敲门。`;
            const result = `来客敲了敲门（${task}）。`;
            await page.locator('[data-native-desk-mode="write"]').click();
            if (task === 'beat') {
                const options = page.locator('.writer-desk-generation-details > summary');
                await options.click();
                await page.locator('[data-native-gen-task="beat"]').click();
                assert.strictEqual(await page.locator('[data-native-desk-mode="write"]').getAttribute('aria-pressed'), 'true');
                await options.click();
            }
            await page.fill('[data-native-beat-input]', instruction);
            const plan = provider.enqueue(result);
            await page.click('[data-native-generate]'); await waitProviderRequest(plan);
            await waitCandidate(page, result);
            assert.strictEqual(await page.inputValue('[data-native-beat-input]'), instruction, 'preview retains the submitted requirements');
            await page.click('[data-native-accept-generation]');
            assert.strictEqual(await page.inputValue('[data-native-beat-input]'), '', `${task} adoption clears the consumed requirements`);
            assert.strictEqual(await page.evaluate(() => nativeEditorState.generation.beat), '');
            assert.strictEqual(await page.locator('[data-native-generate]').isDisabled(), task === 'beat', 'empty-input validation refreshes after adoption');
            assert.ok(await page.evaluate(({ instruction, result }) => nativeEditorState.snapshot.promptHistory.some(record =>
                record.beat === instruction && record.resultText === result), { instruction, result }), 'history keeps the consumed request and candidate');
            await assertUndoAction(page);
            assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), rewritten, 'clearing requirements does not break acceptance undo');
        }

        const existingDraft = '维持近距离第三人称，收尾要克制。';
        const question = '给我几个解开来客身份的方向。';
        await page.locator('[data-native-desk-mode="write"]').click();
        await page.fill('[data-native-beat-input]', existingDraft);
        await page.locator('[data-native-desk-mode="conceive"]').click();
        await page.fill('[data-native-conceive-input]', question);
        const options = [
            { title: '认出暗号', description: '她从敲门节奏认出哥哥。' },
            { title: '拆穿伪装', description: '她听见熟悉的口音，故意问错名字。' },
            { title: '意外证词', description: '来客说出只有信使知道的事。' }
        ];
        const plotPlan = provider.enqueue(JSON.stringify({ directions: options }));
        await page.click('[data-native-conceive-generate]');
        const plotRequest = await waitProviderRequest(plotPlan);
        assert.ok(promptText(plotRequest).includes(question) && promptText(plotRequest).includes('三个'));
        assert.ok(!promptText(plotRequest).includes(existingDraft), 'the writing draft is excluded from ideation');
        const radios = page.locator('[data-native-conceive-results] input[type=radio]');
        await radios.last().waitFor();
        assert.strictEqual(await radios.count(), 3);
        assert.strictEqual(await page.locator('[data-native-conceive-apply]').isDisabled(), true);
        await radios.nth(1).check();
        await page.click('[data-native-conceive-apply]');
        assert.strictEqual(await page.locator('[data-native-desk-mode="write"]').getAttribute('aria-pressed'), 'true');
        assert.strictEqual(await page.inputValue('[data-native-beat-input]'), existingDraft + '\n\n沿着「拆穿伪装」推进：她听见熟悉的口音，故意问错名字。');
        assert.strictEqual(await page.inputValue('[data-native-scene-editor]'), rewritten, 'ideation and handoff never change the manuscript');
        await page.locator('[data-native-desk-mode="conceive"]').click();
        assert.strictEqual(await page.inputValue('[data-native-conceive-input]'), question);
        assert.strictEqual(await radios.count(), 3, 'directions stay available on return');

        assert.strictEqual(provider.requests.length, 16);
        assert.ok(provider.requests.every(request => request.model === 'desk-local-fixture' && request.stream === true));
        assert.ok(provider.requests[0].messages.some(message => message.content.includes('继续写门后的来客')));
        assert.ok(provider.requests[5].messages.some(message => message.content.includes(selected) && message.content.includes('需要改写的文本')));
        assert.ok(provider.requests[11].messages.some(message => message.content.includes('保留门前的来客和信件')));
        assert.deepStrictEqual(errors, [], 'complete desk generation lifecycle has no renderer exceptions');
        assert.deepStrictEqual(unexpectedHosts, [], 'test never contacts a remote host');
        console.log('Writer desk generation E2E passed (local SSE requests, edited requirements/frozen retry, candidate-only prose, failure retention, acceptance undo/manual and scene guards, reasoning/stop, 44px actions and stable >=300px prose at 1280/1440/2560).');
    } catch (error) {
        if (page) {
            const status = await page.evaluate(() => ({ save: document.querySelector('[data-native-save-status]')?.textContent,
                generation: document.querySelector('[data-native-generation-output-status]')?.textContent,
                text: nativeEditorState.generation.text, inProgress: nativeEditorState.generation.inProgress,
                revisions: window.NativeRevisionBatches?.state() })).catch(() => ({}));
            error.message += `\nRenderer status: ${JSON.stringify(status)}\nPage errors: ${JSON.stringify(errors)}`;
        }
        throw error;
    } finally {
        if (browser) await browser.close();
        if (provider) await provider.close();
        if (servers) await servers.close();
        await fs.rm(dataRoot, { recursive: true, force: true });
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
