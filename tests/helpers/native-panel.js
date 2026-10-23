const PANEL_GROUP = {
  generate: 'writing',
  rewrite: 'writing',
  characters: 'context',
  context: 'context',
  metadata: 'document',
  structure: 'document',
  search: 'document',
  history: 'writing'
};

async function openNativePanel(page, tab) {
  if (tab === 'generate' || tab === 'rewrite') {
    await page.locator(`[data-native-desk-mode="${tab === 'rewrite' ? 'revise' : 'write'}"]`).click();
  } else {
    await page.locator('[data-native-desk-tool]').selectOption(tab);
  }
  await page.locator(`[data-native-panel="${tab}"]`).waitFor({ state: 'visible' });
}

async function openGenerationAdvanced(page) {
  const dialog = page.locator('[data-native-writer-settings-dialog]');
  if (await dialog.count()) {
    const open = await dialog.evaluate((el) => el.open);
    if (!open) {
      const panel = page.locator('[data-native-desk-dock] [data-native-panel]:visible');
      const button = panel.locator('[data-native-open-writer-settings]').first();
      await revealNativeControl(button);
      await button.click();
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-native-writer-settings-dialog]');
        return el && el.open;
      });
    }
    return;
  }
  const advanced = page.locator('[data-native-generation-advanced]');
  if (!await advanced.evaluate(el => el.open)) await advanced.locator('summary').click();
}

async function revealNativeControl(control) {
  // Open nested disclosures through their actual summaries, from the outside in.
  // This also keeps keyboard/visibility failures observable to the caller.
  const ancestors = control.locator('xpath=ancestor::details');
  for (let index = 0; index < await ancestors.count(); index += 1) {
    const details = ancestors.nth(index);
    if (!await details.evaluate(el => el.open)) await details.locator(':scope > summary').click();
  }
}

async function closeGenerationAdvanced(page) {
  const dialog = page.locator('[data-native-writer-settings-dialog]');
  if (await dialog.count()) {
    if (await dialog.evaluate(el => el.open)) await page.locator('[data-native-close-writer-settings]').click();
    return;
  }
  const advanced = page.locator('[data-native-generation-advanced]');
  if (await advanced.count() && await advanced.evaluate(el => el.open)) await advanced.locator('summary').click();
}

async function openMoreMenu(page) {
  const alreadyOpen = await page.evaluate(() => {
    const menu = document.querySelector('[data-native-more-menu]');
    return menu && !menu.hidden;
  });
  if (alreadyOpen) return;
  await page.click('[data-native-more-tools]');
  await page.waitForFunction(() => {
    const menu = document.querySelector('[data-native-more-menu]');
    return menu && !menu.hidden;
  });
}

async function clickMoreAction(page, selector) {
  await openMoreMenu(page);
  await page.click(selector);
}

async function openOutlineMenu(page, selector) {
  await page.locator(selector).click({ button: 'right' });
  await page.waitForFunction(() => {
    const menu = document.querySelector('[data-native-outline-menu]');
    return menu && !menu.hidden;
  });
}

module.exports = {
  PANEL_GROUP,
  openNativePanel,
  openGenerationAdvanced,
  closeGenerationAdvanced,
  openMoreMenu,
  clickMoreAction,
  openOutlineMenu,
  revealNativeControl
};
