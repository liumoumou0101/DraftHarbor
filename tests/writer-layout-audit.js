const assert = require('assert');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');
const { startDesktopServers } = require('../desktop/local-server');
const projectService = require('../desktop/services/project-service');
const { openGenerationAdvanced, closeGenerationAdvanced } = require('./helpers/native-panel');

const projectRoot = path.resolve(__dirname, '..');
const reportDir = path.join(projectRoot, '.ai_state', 'test_reports', 'writer_layout_audit');

const viewports = [
  { width: 960, height: 680 },
  { width: 1280, height: 720 },
  { width: 1366, height: 768 },
  { width: 1493, height: 1061 },
  { width: 1920, height: 1080 },
  { width: 2560, height: 1440 }
];

const themes = ['morandi-ink', 'mist-library', 'ash-rose', 'night-paper', 'harbor-dusk', 'xuan-paper'];
const sampleViewports = [
  { width: 1280, height: 720 },
  { width: 1920, height: 1080 }
];

async function openWriterProject(page, appUrl) {
  await page.goto(`${appUrl}/desktop.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.desktop-project-card', { timeout: 10000 });
  await page.focus('.desktop-project-card');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#desktop-root')?.dataset.view === 'writer');
  await page.waitForFunction(() => document.querySelector('[data-native-project-title]')?.textContent.includes('Writer Layout Audit Project'));
  await page.waitForSelector('.desktop-native-scene', { timeout: 10000 });
  await page.waitForFunction(() => document.querySelector('[data-native-scene-editor]') && !document.querySelector('[data-native-scene-editor]').disabled);
}

async function auditCurrentViewport(page, label, focus = false) {
  return page.evaluate(({ auditLabel, focusMode }) => {
    const issues = [], tolerance = 2;
    const get = selector => document.querySelector(selector);
    const visible = element => !!element && element.checkVisibility() && element.getBoundingClientRect().width > 1 && element.getBoundingClientRect().height > 1;
    const box = selector => get(selector)?.getBoundingClientRect();
    const overlaps = (a, b) => a && b && Math.min(a.right, b.right) - Math.max(a.left, b.left) > tolerance
      && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > tolerance;
    const issue = message => issues.push(auditLabel + ': ' + message);
    if (document.documentElement.scrollWidth > innerWidth + tolerance) issue('horizontal document overflow');
    const writer = get('[data-native-writer]');
    if (!writer.classList.contains('is-literary-desk') || writer.classList.contains('is-assistant-bottom')) issue('writer must use the single desk layout');
    if (get('[data-native-desk-layout]') || get('[data-native-assistant-placement]')) issue('retired layout control is still present');
    const required = ['[data-native-desk-toolbar]', '[data-native-scene-editor]', '[data-native-desk-dock]', '[data-native-beat-input]', '[data-native-generate]', '[data-native-desk-appearance-toggle]'];
    required.push(focusMode ? '[data-native-desk-focus-exit]' : '[data-native-desk-tool]');
    for (const selector of required) {
      const element = get(selector);
      if (!visible(element)) { issue(selector + ' is not visible'); continue; }
      const rect = element.getBoundingClientRect();
      if (rect.left < -tolerance || rect.top < -tolerance || rect.right > innerWidth + tolerance || rect.bottom > innerHeight + tolerance) issue(selector + ' is outside the viewport');
    }
    const editor = box('[data-native-scene-editor]'), dock = box('[data-native-desk-dock]'), toolbar = box('[data-native-desk-toolbar]');
    const body = box('.desktop-native-editor-body');
    const minHeight = innerHeight <= 680 ? 260 : innerHeight <= 768 ? 300 : innerHeight >= 1400 ? 850 : 500;
    if (editor.height + tolerance < minHeight) issue('manuscript height ' + Math.round(editor.height) + 'px < ' + minHeight + 'px');
    const minWidth = focusMode ? 700 : innerWidth <= 1280 ? 360 : 420;
    if (editor.width + tolerance < minWidth) issue('manuscript width ' + Math.round(editor.width) + 'px < ' + minWidth + 'px');
    if (overlaps(editor, dock) || overlaps(editor, toolbar)) issue('composer or toolbar overlaps manuscript');
    const action = box('[data-native-generate]');
    if (action.height < 44 || action.width < 44) issue('generation action must have a 44px target');
    if (action.bottom > dock.bottom + tolerance || action.top < dock.top - tolerance) issue('generation action escaped requirements dock');
    const beat = box('[data-native-beat-input]');
    const composer = get('[data-native-composer="generate"]');
    const composerStyle = getComputedStyle(composer);
    const expectedInputWidth = composer.clientWidth - parseFloat(composerStyle.paddingLeft) - parseFloat(composerStyle.paddingRight);
    if (beat.height < 42 || beat.width + tolerance < expectedInputWidth) issue('requirements input does not use the composer');
    if (focusMode) {
      if (!writer.classList.contains('is-focus-mode')) issue('writer is not in focus mode');
      if (visible(get('.desktop-native-outline')) || visible(get('.desktop-native-assistant'))) issue('focus mode still shows sidebars without a candidate');
      if (body.width + tolerance < writer.getBoundingClientRect().width * 0.85) issue('focus mode leaves unused sidebar columns');
    } else {
      const assistant = box('.desktop-native-assistant');
      if (overlaps(editor, assistant)) issue('sidebar overlaps manuscript');
      if (innerWidth > 1100 && !visible(get('.desktop-native-outline'))) issue('outline is not visible');
    }
    const controls = Array.from(document.querySelectorAll('[data-native-desk-mode], .desktop-native-core-actions > button, [data-native-more-tools], .writer-desk-toolbar-actions > button')).filter(visible);
    for (let index = 0; index < controls.length; index++) {
      const element = controls[index], rect = element.getBoundingClientRect();
      if (element.scrollWidth > element.clientWidth + tolerance) issue('clipped toolbar label: ' + element.textContent.trim());
      for (const other of controls.slice(index + 1)) if (overlaps(rect, other.getBoundingClientRect())) issue('toolbar controls overlap');
    }
    return issues;
  }, { auditLabel: label, focusMode: focus });
}

async function auditFocusModeViewport(page, label) {
  return auditCurrentViewport(page, label, true);
}

(async () => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'draftharbor-layout-audit-'));
  let servers = null;
  let browser = null;

  try {
    await fs.mkdir(reportDir, { recursive: true });
    await projectService.createProject(dataRoot, {
      id: 'writer-layout-audit',
      title: 'Writer Layout Audit Project',
      description: 'Project used by layout overlap audit.',
      chapters: [{ id: 'chapter-layout', title: 'Layout Chapter', order: 0 }],
      scenes: [{
        id: 'scene-layout',
        chapterId: 'chapter-layout',
        title: 'Layout Audit Scene',
        summary: 'Layout audit summary.',
        content: 'This scene exists to verify that writer controls do not overlap at common laptop and desktop sizes.',
        order: 0
      }]
    });

    servers = await startDesktopServers({
      appRoot: projectRoot,
      dataRoot,
      revealPath: async () => ''
    });

    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: viewports[0] });
    await openWriterProject(page, servers.appUrl);
    await page.locator('[data-native-desk-appearance-toggle]').click();
    await page.locator('[data-native-desk-theme]').selectOption('global');
    await page.locator('[data-native-desk-appearance-close]').click();
    const beforeSettings = await page.locator('[data-native-scene-editor]').boundingBox();
    await openGenerationAdvanced(page);
    assert.deepStrictEqual(await page.locator('[data-native-scene-editor]').boundingBox(), beforeSettings, 'settings must preserve manuscript geometry');
    await closeGenerationAdvanced(page);

    const allIssues = [];
    {
      for (const theme of themes) {
        await page.evaluate((nextTheme) => {
          if (typeof applyDesktopTheme === 'function') applyDesktopTheme(nextTheme);
          else {
            document.documentElement.dataset.desktopTheme = nextTheme;
            document.querySelector('#desktop-root')?.setAttribute('data-desktop-theme', nextTheme);
          }
        }, theme);

        const themeViewports = theme === 'morandi-ink' ? viewports : sampleViewports;
        for (const viewport of themeViewports) {
          await page.setViewportSize(viewport);
          await page.waitForTimeout(150);
          const label = `${theme}-desk-${viewport.width}x${viewport.height}`;
          const screenshotPath = path.join(reportDir, `writer-${label}.png`);
          await page.screenshot({ path: screenshotPath, fullPage: false });
          allIssues.push(...await auditCurrentViewport(page, label));
        }
      }
    }

    const focusCases = [
      { theme: 'morandi-ink', viewport: { width: 1280, height: 720 } },
      { theme: 'morandi-ink', viewport: { width: 1920, height: 1080 } },
      { theme: 'morandi-ink', viewport: { width: 2560, height: 1440 } },
      { theme: 'mist-library', viewport: { width: 1280, height: 720 } },
      { theme: 'mist-library', viewport: { width: 1920, height: 1080 } }
    ];
    {
      for (const focusCase of focusCases) {
        await page.evaluate((nextTheme) => {
          if (typeof applyDesktopTheme === 'function') applyDesktopTheme(nextTheme);
          else {
            document.documentElement.dataset.desktopTheme = nextTheme;
            document.querySelector('#desktop-root')?.setAttribute('data-desktop-theme', nextTheme);
          }
        }, focusCase.theme);
        await page.setViewportSize(focusCase.viewport);
        const alreadyFocus = await page.evaluate(() => document.querySelector('[data-native-writer]')?.classList.contains('is-focus-mode'));
        if (!alreadyFocus) await page.click('[data-native-focus-mode]');
        await page.waitForFunction(() => document.querySelector('[data-native-writer]').classList.contains('is-focus-mode'));
        await page.waitForTimeout(150);
        const label = `focus-${focusCase.theme}-desk-${focusCase.viewport.width}x${focusCase.viewport.height}`;
        await page.screenshot({ path: path.join(reportDir, `writer-${label}.png`), fullPage: false });
        allIssues.push(...await auditFocusModeViewport(page, label));
        await page.click('[data-native-focus-mode]');
        await page.waitForFunction(() => !document.querySelector('[data-native-writer]').classList.contains('is-focus-mode'));
      }
    }

    assert.deepStrictEqual(allIssues, [], `Writer layout audit failed:\n${allIssues.join('\n')}`);
    console.log(`Writer layout audit passed. Screenshots saved to ${path.relative(projectRoot, reportDir)}`);
  } finally {
    if (browser) await browser.close();
    if (servers && typeof servers.close === 'function') await servers.close();
    await fs.rm(dataRoot, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error.stack || error.message || error);
  process.exitCode = 1;
});
