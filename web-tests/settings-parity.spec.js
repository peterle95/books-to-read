const { test, expect } = require('@playwright/test');
const { addBook } = require('./books-helper');
const { confirmBundleImport } = require('./bundle-helper');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const options = { book_counts: false, page_share: true, average_pages: false, reading_period: true, pace_driver: false };
const names = ['plan.json', 'books.json', 'sessions.json', 'manifest.json'];
const fixture = () => {
  const data = {
    'plan.json': { schema_version: 2, start_date: '2026-10-01', end_date: '2026-12-31', end_label: 'Quarter end', rest_days: [], stats_options: options },
    'books.json': { schema_version: 2, sections: ['Physical books', 'Digital books', 'Audiobooks'].map((label) => ({ label, books: [], simultaneous_groups: [], baseline_needs_recalculation: false })), planned_quarter: null },
    'sessions.json': { schema_version: 2, sessions: {} },
  };
  const files = Object.entries(data).map(([name, value]) => ({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) }));
  files.push({ name: 'manifest.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ schema_version: 2, revision: 1, last_modified: '2026-11-01', modified_by: 'fixture',
    files: Object.fromEntries(files.map(({ name, buffer }) => [name, createHash('sha256').update(buffer).digest('hex')])) })) });
  return files;
};
const importFiles = async (page, files) => {
  await page.getByLabel('Bundle files').setInputFiles(files);
  await confirmBundleImport(page);
  await expect(page.locator('#source-status')).toHaveText('JSON loaded in this browser. Transfers are manual.');
};

for (const width of [390, 1440]) {
  test(`the Settings button opens only from Session and Done returns there at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('./');
    const nav = page.getByRole('navigation', { name: 'Main navigation' });
    for (const tab of ['Session', 'Plan', 'Books', 'Charts']) {
      await nav.getByRole('button', { name: tab, exact: true }).click();
      const settings = page.getByRole('button', { name: 'Settings', exact: true });
      if (tab !== 'Session') {
        // Only Charts keeps a header, and only for its menu button.
        if (tab === 'Charts') await expect(page.locator('.app-header')).toBeVisible();
        else await expect(page.locator('.app-header')).toBeHidden();
        await expect(page.locator('.app-header h1')).toBeHidden();
        await expect(settings).toBeHidden();
        continue;
      }
      await settings.press('Enter');
      await expect(page.locator('#screen-settings')).toBeVisible();
      await expect(page.locator('#open-settings')).toHaveAttribute('aria-expanded', 'true');
      await expect(page.locator('main > .screen:not([hidden])')).toHaveCount(1);
      await expect(page.locator('.app-header')).toBeHidden();
      const box = await page.locator('.header-actions').boundingBox();
      expect(box).toBeNull();
      await page.getByRole('button', { name: 'Done', exact: true }).click();
      await expect(page.locator('#screen-session')).toBeVisible();
      await expect(nav.getByRole('button', { name: 'Session', exact: true })).toHaveAttribute('aria-current', 'page');
      await expect(page.locator('#open-settings')).toHaveAttribute('aria-expanded', 'false');
      const actions = await page.locator('.header-actions').boundingBox();
      expect(actions.x + actions.width).toBeLessThanOrEqual(width);
    }
    await nav.getByRole('button', { name: 'Session', exact: true }).click();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    expect(await page.locator('#screen-settings').evaluate((screen) => {
      const before = (left, right) => !!(screen.querySelector(left).compareDocumentPosition(screen.querySelector(right)) & Node.DOCUMENT_POSITION_FOLLOWING);
      return before('#source-heading', '#bundle-heading') && before('#bundle-heading', '#csv-heading');
    })).toBe(true);
    await expect(page.getByRole('button', { name: 'Save summary settings' })).toHaveCount(0);
  });
}

test('JSON status validates stored data, survives failed imports and updates after writes and reload', async ({ page }) => {
  await page.goto('./');
  const openSettings = () => page.getByRole('button', { name: 'Settings', exact: true }).click();
  const status = page.locator('#source-status');
  await openSettings();
  await expect(status).toHaveText('JSON not loaded in this browser. Transfers are manual.');
  await importFiles(page, fixture());
  await expect(status).toHaveText('JSON loaded in this browser. Transfers are manual.');
  const original = await page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'));
  const invalid = fixture();
  invalid[0].buffer = Buffer.from(JSON.stringify({ ...JSON.parse(invalid[0].buffer), end_label: 'Tampered' }));
  await page.getByLabel('Bundle files').setInputFiles(invalid);
  await page.getByRole('button', { name: 'Import bundle', exact: true }).click();
  await expect(page.getByTestId('bundle-status')).toContainText('Checksum mismatch');
  expect(await page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'))).toBe(original);
  await expect(status).toHaveText('JSON loaded in this browser. Transfers are manual.');
  await page.evaluate(async () => { const current = readBundleFiles(); await writeBundleFiles({ 'plan.json': { ...current.plan, end_label: 'Target finish date' } }); });
  await page.reload();
  await openSettings();
  await expect(status).toHaveText('JSON loaded in this browser. Transfers are manual.');
  for (const corrupt of ['checksum', 'json']) {
    await page.evaluate(({ original, corrupt }) => {
      const encoded = JSON.parse(original);
      encoded['plan.json'] = btoa(corrupt === 'json' ? '{' : JSON.stringify({ ...JSON.parse(atob(encoded['plan.json'])), end_label: 'changed' }));
      localStorage.setItem('reading-plan-bundle-v1', JSON.stringify(encoded));
    }, { original, corrupt });
    await page.reload();
    await openSettings();
    await expect(status).toHaveText('JSON not loaded in this browser. Transfers are manual.');
  }
});

test('imported summary options survive book edits and manual ZIP round-trip without a Settings editor', async ({ page }) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-parity-'));
  try {
    await page.goto('./');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await importFiles(page, fixture());
    await page.getByRole('button', { name: 'Books', exact: true }).click();
    await addBook(page, 'Physical books', { title: 'Preserve options', from: '1', to: '20' });
    expect(await page.evaluate(() => readBundleFiles().plan.stats_options)).toEqual(options);
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Session', exact: true }).click();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export bundle ZIP' }).click();
    execFileSync('python', ['-c', 'import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])', await (await download).path(), directory]);
    expect(JSON.parse(fs.readFileSync(path.join(directory, 'plan.json'))).stats_options).toEqual(options);
    await importFiles(page, names.map((name) => path.join(directory, name)));
    expect(await page.evaluate(() => readBundleFiles().plan.stats_options)).toEqual(options);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
