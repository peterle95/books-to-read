const { test, expect } = require('@playwright/test');
const { createHash } = require('node:crypto');

const fixture = (startDate, { currentEnd = '2026-03-31', endDate } = {}) => {
  const sections = ['Physical books', 'Digital books', 'Audiobooks'].map((label) => ({
    label, books: [], simultaneous_groups: [], baseline_needs_recalculation: false,
  }));
  const data = {
    'plan.json': { schema_version: 2, start_date: '2026-01-01', end_date: currentEnd, end_label: 'Target finish date', rest_days: [] },
    'books.json': { schema_version: 2, sections, planned_quarter: startDate ? { start_date: startDate, end_date: endDate, sections } : null },
    'sessions.json': { schema_version: 2, sessions: {} },
  };
  const files = Object.entries(data).map(([name, value]) => ({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) }));
  files.push({ name: 'manifest.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
    schema_version: 2, revision: 1, last_modified: '2026-01-01', modified_by: 'fixture',
    files: Object.fromEntries(files.map(({ name, buffer }) => [name, createHash('sha256').update(buffer).digest('hex')])),
  })) });
  return files;
};

test('off-boundary planned quarter imports fail without replacing the stored bundle', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-06T12:00:00Z'));
  await page.goto('./');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Bundle files').setInputFiles(fixture('2030-04-01'));
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Import bundle' }).click();
  await expect(page.locator('#source-status')).toHaveText('JSON loaded in this browser. Transfers are manual.');
  const original = await page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'));

  for (const startDate of ['2030-04-02', '2030-05-01']) {
    await page.getByLabel('Bundle files').setInputFiles(fixture(startDate));
    await page.getByRole('button', { name: 'Import bundle' }).click();
    await expect(page.getByTestId('bundle-status')).toHaveText('Bundle could not be imported: books.json planned_quarter: must start at a quarter boundary');
    expect(await page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'))).toBe(original);
  }

  for (const [start, end, error] of [
    ['2030-04-02', '2030-04-01', 'end date must be on or after the start date'],
    ['2026-03-31', '2026-04-10', 'start date must be after the current plan ends'],
    ['2030-04-02', '2030-04-31', 'invalid date'],
  ]) {
    await page.getByLabel('Bundle files').setInputFiles(fixture(start, { endDate: end }));
    await page.getByRole('button', { name: 'Import bundle' }).click();
    await expect(page.getByTestId('bundle-status')).toContainText(error);
    expect(await page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'))).toBe(original);
  }
});

for (const [currentEnd, suggestedStart, suggestedEnd] of [
  ['2027-03-31', '2027-04-01', '2027-06-30'],
  ['2027-05-15', '2027-07-01', '2027-09-30'],
]) {
  test(`suggests the first full calendar quarter after ${currentEnd}`, async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-25T12:00:00'));
    await page.goto('./');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByLabel('Bundle files').setInputFiles(fixture(null, { currentEnd }));
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Import bundle' }).click();
    await expect(page.getByTestId('bundle-status')).toBeEmpty();
    await page.getByRole('button', { name: 'Plan', exact: true }).click();
    await page.getByRole('button', { name: 'Plan next quarter' }).click();
    await expect(page.locator('#quarter-dialog-heading')).toHaveText(`Next quarter — ${suggestedStart} to ${suggestedEnd}`);
  });
}

test('the final supported quarter opens the custom editor for legal remaining dates', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-25T12:00:00'));
  await page.goto('./');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Bundle files').setInputFiles(fixture(null, { currentEnd: '9999-10-15' }));
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Import bundle' }).click();
  await expect(page.getByTestId('bundle-status')).toBeEmpty();
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  const shortcut = page.locator('#quarter-shortcut');
  await expect(shortcut).toBeEnabled();
  await expect(page.getByTestId('quarter-status')).toHaveText('');
  await shortcut.click();
  await expect(page.locator('#quarter-dialog-heading')).toHaveText('Next quarter — 9999-10-16 to 9999-12-31');
  await page.getByText('Change dates', { exact: true }).click();
  const start = page.getByLabel('Queued start date'), end = page.getByLabel('Queued end date');
  await expect(end).toHaveAttribute('max', '9999-12-31');
  await start.fill('9999-10-15');
  await page.getByRole('button', { name: 'Save plan', exact: true }).click();
  const error = page.getByRole('status').filter({ hasText: /after the current plan ends/ });
  await expect(error).toContainText('(9999-10-15)');
  await start.fill('9999-10-16');
  await end.fill('9999-11-30');
  await page.getByRole('button', { name: 'Save plan', exact: true }).click();
  await expect(page.locator('#quarter-dialog')).toBeHidden();
  await expect(page.getByRole('list', { name: 'Queued quarters' }).getByRole('listitem')).toContainText('9999-10-16 to 9999-11-30');
});

test('the final supported day leaves no legal queued date', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-25T12:00:00'));
  await page.goto('./');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Bundle files').setInputFiles(fixture(null, { currentEnd: '9999-12-31' }));
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Import bundle' }).click();
  await expect(page.getByTestId('bundle-status')).toBeEmpty();
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await expect(page.locator('#quarter-shortcut')).toBeDisabled();
  await expect(page.getByTestId('quarter-status')).toHaveText('Quarter date must be within years 0001–9999.');
});
