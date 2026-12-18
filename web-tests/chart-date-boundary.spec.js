const { test, expect } = require('@playwright/test');
const { confirmBundleImport } = require('./bundle-helper');
const { createHash } = require('node:crypto');
const { openChartPanel, chooseChartBook } = require('./chart-menu-helpers');

test.use({ timezoneId: 'UTC' });

const fixture = (today) => {
  const day = new Date(`${today}T12:00:00Z`);
  const earlier = (offset) => new Date(day.getTime() - offset * 86400000).toISOString().slice(0, 10);
  const baseline_schedule = { start_date: today, deadline: today, daily_target: 100 };
  const book = (id, number) => ({ id, number, title: id, start_page: 1, end_page: 100, current_page: 30, baseline_schedule });
  const section = (label, books) => ({ label, books, simultaneous_groups: [] });
  const data = {
    'plan.json': { schema_version: 2, start_date: today, end_date: today, end_label: 'Target finish date' },
    'books.json': { schema_version: 2, sections: [section('Physical books', [book('Pace', 1), book('Quiet', 2)]), section('Digital books', []), section('Audiobooks', [])] },
    'sessions.json': { schema_version: 2, sessions: { Pace: today === '0001-01-01' ? [] : [...Array.from({ length: 8 }, (_, index) => ({
      id: `session-${index}`, date: earlier(8 - index), current_page: 10 + index * 2, pages_read: index ? 2 : 10,
    })), { id: 'today', date: today, current_page: 30, pages_read: 6 }], Quiet: [] } },
  };
  const files = Object.entries(data).map(([name, value]) => ({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) }));
  const hashes = Object.fromEntries(files.map(({ name, buffer }) => [name, createHash('sha256').update(buffer).digest('hex')]));
  files.push({ name: 'manifest.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
    schema_version: 2, revision: 1, last_modified: today, modified_by: 'test', files: hashes,
  })) });
  return files;
};

for (const [today, paceLabels, quietLabels] of [
  ['9999-12-29', ['12-21', '12-24', '12-26', '12-29', '12-31'], ['12-29', '12-30', '12-31']],
  ['9999-12-30', ['12-22', '12-24', '12-27', '12-29', '12-31'], ['12-30', '12-31']],
  ['9999-12-31', ['12-23', '12-25', '12-27', '12-29', '12-31'], ['12-30', '12-31']],
  ['0001-01-01', ['01-01', '01-02'], ['01-01', '01-02']],
  // Quiet inherits the category history but queues behind Pace: 140 pages / 2 per day.
  ...['0001', '0099', '0100', '2026'].map((year) => [`${year}-10-01`, ['09-23', '10-04', '10-15', '10-25', '11-05'], ['10-01', '10-19', '11-05', '11-23', '12-10']]),
]) {
  test(`chart keeps dates and coordinates valid on ${today} without writes`, async ({ page }) => {
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.clock.setFixedTime(new Date(`${today}T12:00:00Z`));
    await page.goto('./');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByLabel('Bundle files').setInputFiles(fixture(today));
    await confirmBundleImport(page);
    await expect(page.locator('#source-status')).toHaveText('JSON loaded in this browser. Transfers are manual.');
    if (today.startsWith('9999')) {
      await expect(page.getByTestId('quarter-status')).toHaveText('Quarter date must be within years 0001–9999.');
      await expect(page.locator('#quarter-shortcut')).toBeDisabled();
    } else {
      await expect(page.locator('#quarter-shortcut')).toBeEnabled();
    }
    const storage = () => page.evaluate(() => Object.fromEntries(Object.entries(localStorage)));
    const original = await storage();
    await page.getByRole('button', { name: 'Charts', exact: true }).click();
    const svg = page.getByRole('img', { name: 'Reading chart for Pace' });
    await expect(svg.locator('.chart-date-label')).toHaveText(paceLabels);
    if (today.startsWith('9999')) await expect(svg).toContainText('beyond supported date range');
    const projection = page.getByRole('checkbox', { name: 'Show projection and estimated finish range' });
    await openChartPanel(page, 'projection');
    for (const visible of [false, true]) {
      await projection.setChecked(visible);
      await expect(svg.locator('.chart-date-label')).toHaveText(paceLabels);
      expect(await svg.innerHTML()).not.toMatch(/NaN|Infinity|\+010000|0000-\d\d-\d\d/);
    }
    // Fractional date navigation must stay within the same supported book window.
    const root = page.locator('#charts > figure > svg');
    await root.focus();
    for (const key of ['+', '+', 'ArrowRight', 'ArrowLeft', '-']) await page.keyboard.press(key);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await svg.innerHTML()).not.toMatch(/NaN|Infinity|\+010000|0000-\d\d-\d\d/);
    await root.press('Home');
    await expect(svg.locator('.chart-date-label')).toHaveText(paceLabels);
    await chooseChartBook(page, 'Physical books', '2. Quiet');
    const quiet = page.getByRole('img', { name: 'Reading chart for Quiet' });
    await expect(quiet.locator('.chart-date-label')).toHaveText(quietLabels);
    expect(await quiet.innerHTML()).not.toMatch(/NaN|Infinity|\+010000|0000-\d\d-\d\d/);
    await page.getByRole('button', { name: 'Plan', exact: true }).click();
    await page.getByRole('button', { name: 'Charts', exact: true }).click();
    await expect(quiet.locator('.chart-date-label')).toHaveText(quietLabels);
    expect(await storage()).toEqual(original);
    expect(errors).toEqual([]);
    if (today === '9999-12-31') {
      await page.clock.setFixedTime(new Date('2026-10-01T12:00:00Z'));
      await page.getByRole('button', { name: 'Session', exact: true }).click();
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      await page.getByLabel('Bundle files').setInputFiles(fixture('2026-10-01'));
      await confirmBundleImport(page);
      await expect(page.locator('#source-status')).toHaveText('JSON loaded in this browser. Transfers are manual.');
      await expect(page.locator('#quarter-shortcut')).toBeEnabled();
      expect(errors).toEqual([]);
    }
  });
}
