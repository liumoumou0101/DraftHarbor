const assert = require('assert');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { _electron: electron } = require('playwright');

const root = path.resolve(__dirname, '..');
const exePath = process.env.DRAFTHARBOR_PACKAGED_EXE || path.join(root, 'release', 'win-unpacked', 'DraftHarbor.exe');

(async () => {
  await fs.access(exePath);
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'draftharbor-packaged-smoke-'));
  let electronApp = null;

  try {
    electronApp = await electron.launch({
      executablePath: exePath,
      args: [`--user-data-dir=${path.join(dataRoot, 'profile')}`],
      env: {
        ...process.env,
        DRAFTHARBOR_DATA_ROOT: dataRoot
      }
    });

    const window = await electronApp.firstWindow();
    const pageUrl = window.url();
    assert.ok(pageUrl.startsWith('draftharbor://app/desktop.html'), `loaded URL should start with draftharbor://app/desktop.html, got: ${pageUrl}`);

    await window.waitForSelector('#desktop-root', { timeout: 30000 });
    await window.waitForSelector('[data-companion-shell]', { state: 'attached', timeout: 30000 });

    const profilePath = await electronApp.evaluate(({ app }) => app.getPath('userData'));
    assert.strictEqual(path.resolve(profilePath), path.join(dataRoot, 'profile'), 'packaged smoke must use an isolated browser profile');

    const listBefore = await window.evaluate(async () => {
      const response = await fetch('/api/list-projects');
      const json = await response.json();
      return { status: response.status, json };
    });
    assert.ok(listBefore.status === 200 && listBefore.json && listBefore.json.ok, 'packaged app should list projects');
    assert.ok(String(listBefore.json.projectSaveLocation || '').startsWith(path.join(dataRoot, 'projects')), 'packaged app should use test data root');

    const created = await window.evaluate(async () => {
      const response = await fetch('/api/create-project', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          metadata: {
            name: 'Packaged Smoke Project',
            description: 'Created by packaged smoke test.'
          }
        })
      });
      const json = await response.json();
      return { status: response.status, json };
    });
    assert.ok(created.status === 200 && created.json && created.json.ok, `create-project failed: ${JSON.stringify(created.json)}`);
    const projectId = created.json.project.project.id;
    const sceneId = created.json.project.scenes[0].id;
    const chapterId = created.json.project.chapters[0].id;

    const saved = await window.evaluate(async (projectData) => {
      const p = projectData.project;
      p.sceneContents[projectData.sceneId] = 'Packaged persistence line.';
      p.scenes[0].title = 'Packaged Scene';
      p.currentSceneId = projectData.sceneId;
      p.currentChapterId = projectData.chapterId;
      const response = await fetch('/api/save-project', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(p)
      });
      const json = await response.json();
      return { status: response.status, json };
    }, { project: created.json.project, sceneId, chapterId });
    assert.ok(saved.status === 200 && saved.json && saved.json.ok, `save-project failed: ${JSON.stringify(saved.json)}`);

    const reopened = await window.evaluate(async (pid) => {
      const response = await fetch(`/api/get-project?projectId=${encodeURIComponent(pid)}`);
      const json = await response.json();
      return { status: response.status, json };
    }, projectId);
    assert.ok(reopened.status === 200 && reopened.json && reopened.json.ok, 'saved project should reopen');
    assert.ok(
      Object.values(reopened.json.project.sceneContents || {}).some((content) => String(content).includes('Packaged persistence line.')),
      'saved project content should persist in packaged app data root'
    );

    // Open the isolated project through the packaged UI so this also verifies
    // that the new fragment, controller, stylesheet and revision module ship.
    await window.reload({ waitUntil: 'domcontentloaded' });
    await window.locator('.desktop-project-card').filter({ hasText: 'Packaged Smoke Project' }).click();
    const writer = window.locator('[data-native-writer]');
    const editor = window.locator('[data-native-scene-editor]');
    await window.waitForFunction(() => document.querySelector('[data-native-scene-editor]')?.value === 'Packaged persistence line.');
    assert.strictEqual(await writer.evaluate(node => node.classList.contains('is-literary-desk')), true, 'packaged projects should open in the literary desk');
    assert.strictEqual(await window.locator('[data-native-desk-layout]').count(), 0, 'packaged writer has a single layout');
    assert.strictEqual(await writer.evaluate(node => node.classList.contains('is-assistant-bottom')), false, 'packaged writer uses the right column');
    assert.strictEqual(await editor.evaluate(node => getComputedStyle(node).fontSize), '24px', 'packaged prose should use the actual 24px default');
    assert.strictEqual(await window.evaluate(async () => {
      await document.fonts.load('24px "Noto Serif SC"', '写作');
      return document.fonts.check('24px "Noto Serif SC"', '写作');
    }), true, 'the full Chinese serif font loads from the offline package');
    const undoMetrics = await window.locator('[data-native-desk-undo-acceptance]').evaluate(node => ({ height: node.getBoundingClientRect().height, fontSize: parseFloat(getComputedStyle(node).fontSize) }));
    assert.ok(undoMetrics.height >= 44 && undoMetrics.fontSize >= 15, 'packaged undo remains readable and easy to click');
    await window.locator('[data-native-desk-appearance-toggle]').click();
    await window.locator('[data-native-desk-theme]').selectOption('night');
    assert.strictEqual(await writer.evaluate(node => node.classList.contains('is-desk-night')), true);
    await window.locator('[data-native-desk-theme]').selectOption('day');
    assert.strictEqual(await writer.evaluate(node => node.classList.contains('is-desk-night')), false, 'packaged appearance switches back to day');
    await window.locator('[data-native-desk-appearance-close]').click();
    for (const mode of ['write', 'conceive', 'revise']) {
      assert.strictEqual(await window.locator(`[data-native-desk-mode="${mode}"]`).isVisible(), true, `packaged ${mode} mode should be reachable`);
    }
    await window.locator('[data-native-desk-mode="conceive"]').click();
    const conceive = window.locator('[data-native-conceive-input]');
    await conceive.fill('探索来客为什么在雨夜到访。');
    await window.locator('[data-native-desk-expand-prompt]').click();
    const promptEditor = window.locator('[data-native-desk-prompt-editor]');
    assert.strictEqual(await promptEditor.inputValue(), '探索来客为什么在雨夜到访。');
    await promptEditor.fill('给出三个方向。\n考虑来客不肯进门的理由。');
    await window.getByRole('button', { name: '完成', exact: true }).click();
    assert.strictEqual(await conceive.inputValue(), '给出三个方向。\n考虑来客不肯进门的理由。');
    assert.strictEqual(await window.locator('[data-native-conceive-host]').isVisible(), true);
    await window.locator('[data-native-desk-mode="write"]').click();
    assert.strictEqual(await window.locator('[data-native-gen-task="continue"]').evaluate(node => node.classList.contains('is-active')), true, 'write should route to the real continuation control');
    assert.strictEqual(await window.locator('[data-native-beat-input]').inputValue(), '', 'packaged writing and ideation drafts remain separate');
    assert.match(await window.locator('[data-native-generate]').textContent(), /续写/, 'packaged continuation action is explicit');
    assert.strictEqual(await window.locator('[data-native-revision-batch-count]').isVisible(), false, 'revision quantity belongs to revision mode');

    // Select exactly "Packaged" with native keyboard input. No model is called.
    await editor.focus();
    await window.keyboard.press('Control+Home');
    await window.keyboard.down('Shift');
    for (let index = 0; index < 'Packaged'.length; index += 1) await window.keyboard.press('ArrowRight');
    await window.keyboard.up('Shift');
    await window.locator('[data-native-desk-mode="revise"]').click();
    await window.locator('[data-native-panel="rewrite"]').waitFor({ state: 'visible' });
    const revisionCount = window.locator('[data-native-revision-batch-count]');
    assert.strictEqual(await revisionCount.inputValue(), '3', 'packaged revision defaults to three drafts');
    await revisionCount.selectOption('2');
    assert.match(await window.locator('[data-native-start-rewrite]').textContent(), /2 份修订稿/, 'quantity changes the explicit revision action');
    assert.strictEqual(await window.evaluate(() => !!window.NativeRevisionBatches), true, 'the packed revision controller is bound');
    assert.strictEqual(await window.locator('[data-native-revision-batch-compare-candidate]').count(), 1, 'comparison ships its independent right-side picker');
    await window.locator('[data-native-revision-layer]').waitFor({ state: 'visible' });
    assert.strictEqual(await window.locator('[data-native-revision-mark]').textContent(), 'Packaged', 'packaged revision highlight should retain the exact selection');
    assert.strictEqual(await window.locator('[data-native-revision-excerpt]').textContent(), 'Packaged', 'packaged revision context should match the highlighted original');
    await window.locator('[data-native-revision-locate]').click();
    assert.deepStrictEqual(await editor.evaluate(node => [node.selectionStart, node.selectionEnd]), [0, 8], 'locate should restore the same native selection');
    assert.strictEqual(await editor.inputValue(), 'Packaged persistence line.', 'opening revision must preserve the manuscript');

    const backup = await window.evaluate(async (projectData) => {
      const response = await fetch('/api/create-backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...projectData,
          backupRequest: {
            reason: 'packaged-smoke',
            note: 'Packaged smoke backup.'
          }
        })
      });
      const json = await response.json();
      return { status: response.status, json };
    }, reopened.json.project);
    assert.ok(backup.status === 200 && backup.json && backup.json.ok, `save-local-backup failed: ${JSON.stringify(backup.json)}`);

    const backups = await window.evaluate(async (pid) => {
      const response = await fetch(`/api/list-backups?projectId=${encodeURIComponent(pid)}`);
      const json = await response.json();
      return { status: response.status, json };
    }, projectId);
    assert.ok(backups.status === 200 && backups.json && backups.json.ok, 'packaged app should list backups');
    assert.ok(backups.json.backups.some((item) => item.reason === 'packaged-smoke'), 'packaged backup should be visible');

    // Exercise the shipped story controller/storage without any provider call.
    const story = await window.evaluate(async ({ projectId, sceneId }) => {
      async function request(route, body) {
        const response = await fetch(`/api/story-sessions${route}`, body ? {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
        } : {});
        const result = await response.json();
        if (!response.ok || !result.ok) throw new Error(`${route}: ${JSON.stringify(result)}`);
        return result;
      }
      let result = await request('/create', { projectId, sceneId, brief: { intent: '核验打包后的场景候选持久化。' } });
      let session = result.session;
      const mutation = extra => ({ projectId, sessionId: session.id, expectedRevision: session.revision, ...extra });
      result = await request('/revise', mutation({}));
      session = result.session;
      const sourceRevision = session.candidates.find(candidate => candidate.id === session.activeCandidateId)?.text;
      result = await request('/update', mutation({ candidateText: 'Packaged story candidate. 作者明确采纳。' }));
      session = result.session;
      const candidateId = session.activeCandidateId;
      result = await request(`/session?projectId=${encodeURIComponent(projectId)}&sessionId=${encodeURIComponent(session.id)}`);
      session = result.session;
      const persisted = session.candidates.find(candidate => candidate.id === candidateId)?.text;
      result = await request('/adopt', mutation({ candidateId, acceptedKnowledgeIds: [] }));
      session = result.session;
      const adopted = result.project.scenes.find(scene => scene.id === sceneId).content;
      result = await request('/undo', mutation({ adoptionId: session.adoptions[session.adoptions.length - 1].id }));
      return { sourceRevision, persisted, adopted, undone: result.project.scenes.find(scene => scene.id === sceneId).content };
    }, { projectId, sceneId });
    assert.strictEqual(story.sourceRevision, 'Packaged persistence line.', 'packaged source revision copies authoritative prose');
    assert.strictEqual(story.persisted, 'Packaged story candidate. 作者明确采纳。');
    assert.strictEqual(story.adopted, story.persisted, 'packaged adoption writes the selected candidate');
    assert.strictEqual(story.undone, 'Packaged persistence line.', 'packaged undo restores the original scene');
    await window.locator('[data-view-target="workflow"]').click();
    await window.locator('[data-story-root]').waitFor({ state: 'visible' });
    assert.strictEqual(await window.locator('[data-story-phase]').count(), 3, 'packaged workflow exposes the unified prepare/write/finish flow');
    assert.strictEqual(await window.locator('[data-story-advanced-panel], [data-workflow-start], [data-workflow-graph]').count(), 0, 'retired workflow UI is absent from the shipped app');
    await window.locator('[data-story-model-toggle]').click();
    await window.locator('[data-story-model-choice]').selectOption('__custom__');
    await window.locator('[data-story-model-custom]').fill('packaged-model-probe');
    await window.locator('[data-story-model-apply]').click();
    await window.locator('[data-story-model-panel]').waitFor({ state: 'hidden' });
    assert.match(await window.locator('[data-story-model]').textContent(), /packaged-model-probe/, 'packaged model selection updates its label');
    assert.strictEqual(await window.evaluate(async () => (await (await fetch('/api/settings')).json()).settings.workflowGeneration.model), 'packaged-model-probe', 'packaged model selection persists through the real protocol');
    assert.strictEqual(await window.evaluate(() => typeof window.bindStoryWorkspace), 'function', 'story script ships in the package');
    assert.ok(await window.locator('[data-story-root]').evaluate(node => {
      return Array.from(document.styleSheets).some(sheet => String(sheet.href || '').includes('story-workspace.css')) && getComputedStyle(node).display !== 'none';
    }), 'story stylesheet ships and workspace renders');

    const beforeCompanion = await window.locator('#desktop-root').getAttribute('data-view');
    await window.locator('[data-view-target="workshop"]').click();
    await window.locator('[data-companion-shell]').waitFor({ state: 'visible' });
    assert.strictEqual(await window.locator('#desktop-root').getAttribute('data-view'), beforeCompanion, 'packaged companion opens beside the current page');
    await window.waitForFunction(() => !document.querySelector('[data-workshop-input]')?.disabled);
    await window.locator('[data-workshop-input]').fill('Packaged companion draft stays in the window.');
    await window.locator('[data-companion-close]').click();
    await window.locator('[data-view-target="workshop"]').click();
    assert.strictEqual(await window.locator('[data-workshop-input]').inputValue(), 'Packaged companion draft stays in the window.');
    await window.locator('[data-companion-model-toggle]').click();
    await window.locator('[data-companion-model]').fill('packaged-companion-model');
    await window.locator('[data-companion-model-apply]').click();
    await window.waitForFunction(() => document.querySelector('[data-companion-model-status]')?.textContent.includes('已保存'));
    assert.strictEqual(await window.evaluate(async () => (await (await fetch('/api/settings')).json()).settings.companionGeneration.model), 'packaged-companion-model');
    assert.strictEqual(await window.evaluate(() => typeof window.CompanionArtifacts.checkChangedSources), 'function');
    await window.locator('[data-companion-close]').click();
    console.log('Packaged smoke test passed.');
  } catch (error) {
    console.error('Packaged smoke test failed:', error && error.stack ? error.stack : error);
    process.exitCode = 1;
  } finally {
    if (electronApp) {
      try { await electronApp.close(); } catch { /* ignore */ }
    }
    await fs.rm(dataRoot, { recursive: true, force: true });
  }
})();
