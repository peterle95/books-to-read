const { test, expect } = require('@playwright/test');
const { chooseDate } = require('./calendar-helper');
const { createHash } = require('node:crypto');

const fixture = () => {
  const data = {
    'plan.json': { schema_version: 2, start_date: '2030-01-01', end_date: '2030-03-31', end_label: 'Quarter end', rest_days: [],
      stats_options: { book_counts: true, page_share: true, average_pages: true, reading_period: true, pace_driver: true } },
    'books.json': { schema_version: 2, sections: ['Physical books', 'Digital books', 'Audiobooks'].map((label) => ({
      label, books: label === 'Physical books' ? [{ id: 'book', number: 1, title: 'Book', start_page: 1, end_page: 90,
        current_page: null, pages: 90, pages_read: 0, baseline_schedule: null, deadline_override: null, start_date_override: null }] : [],
      simultaneous_groups: [], baseline_needs_recalculation: false,
    })) },
    'sessions.json': { schema_version: 2, sessions: { book: [] } },
  };
  const files = Object.entries(data).map(([name, value]) => ({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) }));
  files.push({ name: 'manifest.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
    schema_version: 2, revision: 1, last_modified: '2030-01-01', modified_by: 'test',
    files: Object.fromEntries(files.map((file) => [file.name, createHash('sha256').update(file.buffer).digest('hex')])),
  })) });
  return files;
};

test('rest-day controls use the native labels without changing the imported bundle on navigation', async ({ page }) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Bundle files').setInputFiles(fixture());
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Import bundle', exact: true }).click();
  await expect(page.locator('#source-status')).toHaveText('JSON loaded in this browser. Transfers are manual.');
  const before = await page.evaluate(() => localStorage.getItem(bundleKey));
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await page.getByRole('button', { name: 'Rest days', exact: true }).click();
  await expect(page.getByLabel('Rest-day start', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Rest-day end', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add rest-day range', exact: true })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem(bundleKey))).toBe(before);
});

test('active plan actions expose next quarter and rest edits rebuild the baseline automatically', async ({ page }) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Plan', exact: true })).toBeVisible();
  await expect(page.locator('#plan-rest')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Recalculate current plan' })).toBeHidden();
  await page.getByRole('button', { name: 'Session', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Bundle files').setInputFiles(fixture());
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Import bundle' }).click();
  await expect(page.locator('#source-status')).toHaveText('JSON loaded in this browser. Transfers are manual.');
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Rest days', exact: true })).toBeVisible();
  await page.locator('#plan-actions').getByRole('button', { name: 'Plan next quarter', exact: true }).click();
  await expect(page.locator('#quarter-dialog-heading')).toHaveText('Next quarter — 2030-04-01 to 2030-06-30');
  await expect(page.locator('#quarter-dialog-heading')).toBeInViewport();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Rest days', exact: true }).click();
  const restDialog = page.locator('#rest-days-dialog');
  await chooseDate(page, restDialog.getByLabel('Rest-day start'), '2030-02-01');
  await chooseDate(page, restDialog.getByLabel('Rest-day end'), '2030-02-02');
  await restDialog.getByRole('button', { name: 'Add rest-day range' }).click();
  await expect(restDialog.locator('#rest-days-list li')).toHaveText('2030-02-01 ? 2030-02-02 Remove');
  await page.locator('#close-rest-days').click();
  const baseline = await page.evaluate(() => readBundleFiles().books.sections[0].books[0].baseline_schedule);
  expect(baseline).toEqual({ start_date: '2030-01-01', deadline: '2030-03-31', daily_target: 90 / 88 });
  await page.reload();
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  expect(await page.evaluate(() => readBundleFiles().books.sections[0].books[0].baseline_schedule)).toEqual(baseline);
  await page.getByRole('button', { name: 'Rest days', exact: true }).click();
  await expect(restDialog).toBeVisible();
  await expect(restDialog.locator('#rest-days-list li')).toHaveText('2030-02-01 ? 2030-02-02 Remove');
  await chooseDate(page, restDialog.getByLabel('Rest-day start'), '2030-02-10');
  await chooseDate(page, restDialog.getByLabel('Rest-day end'), '2030-02-11');
  await restDialog.getByRole('button', { name: 'Add rest-day range' }).click();
  await expect(restDialog.locator('#rest-days-list li')).toHaveCount(2);
  await page.locator('#close-rest-days').click();
  await expect(restDialog).toBeHidden();
});
