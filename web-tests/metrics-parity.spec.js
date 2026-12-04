const { test, expect } = require('@playwright/test');
const { createHash } = require('node:crypto');
const { openChartPanel } = require('./chart-menu-helpers');

async function importBundle(page, data, modified) {
  const files = Object.entries(data).map(([name, value]) => ({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) }));
  const hashes = Object.fromEntries(files.map(({ name, buffer }) => [name, createHash('sha256').update(buffer).digest('hex')]));
  files.push({ name: 'manifest.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
    schema_version: 2, revision: 1, last_modified: modified, modified_by: 'test', files: hashes,
  })) });
  await page.goto('./');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Bundle files').setInputFiles(files);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Import bundle' }).click();
  await expect(page.locator('#source-status')).toHaveText('JSON loaded in this browser. Transfers are manual.');
}

async function openMetricsPage(page) {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.getByRole('button', { name: 'Charts', exact: true }).click();
  await expect(page.locator('#metrics-panel')).toBeHidden();
  await openChartPanel(page, 'view');
  await page.getByRole('button', { name: 'Metrics', exact: true }).click();
  const sheet = page.locator('#metrics-dialog');
  await expect(sheet).toBeVisible();
  return sheet;
}

test('metrics open as a tabbed page on phones and sit beside the charts on wider screens', async ({ page }) => {
  const today = new Date().toISOString().slice(0, 10);
  const end = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
  const section = (label, books) => ({ label, books, simultaneous_groups: [] });
  const baseline_schedule = { start_date: today, deadline: end, daily_target: 2 };
  const book = (id, title) => ({ id, title, start_page: 1, end_page: 100, current_page: 30, baseline_schedule });
  await importBundle(page, {
    'plan.json': { schema_version: 2, start_date: today, end_date: end, end_label: 'Quarter end' },
    'books.json': { schema_version: 2, sections: [section('Physical books', [book('paper', 'Paper')]),
      section('Digital books', [book('digital', 'Digital')]), section('Audiobooks', [{ id: 'audio', title: 'Audio',
        start_time_seconds: 0, end_time_seconds: 3600, current_time_seconds: 600, baseline_schedule }])] },
    'sessions.json': { schema_version: 2, sessions: { paper: [], digital: [], audio: [] } },
  }, today);

  const sheet = await openMetricsPage(page);
  expect(await sheet.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 800 });
  await expect(sheet.getByRole('heading', { name: 'Metrics', exact: true })).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Back to charts', exact: true })).toHaveText('← Charts');
  await expect(sheet.getByRole('tablist', { name: 'Metrics views' }).getByRole('tab')).toHaveText(['Overview', 'Books', 'Timeline']);
  await expect(sheet.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
  await expect(sheet.locator('.metrics-stats')).toContainText('140pages left');
  await expect(sheet.locator('.metrics-stats')).toContainText('0:50:00listening left');
  await expect(sheet.locator('.metrics-format')).toHaveCount(3);
  await expect(sheet.getByRole('table')).toHaveCount(0);

  await sheet.getByRole('tab', { name: 'Books' }).click();
  await expect(sheet.getByRole('tab', { name: 'Books' })).toHaveAttribute('aria-selected', 'true');
  for (const label of ['Physical books', 'Digital books', 'Audiobooks']) await expect(sheet.getByRole('heading', { name: label, exact: true })).toBeVisible();
  await expect(sheet.getByRole('group', { name: '1. Paper, 30% done' })).toContainText('70 p');
  await expect(sheet.getByRole('group', { name: '1. Audio, 17% done' })).toContainText('0:50:00');

  await sheet.getByRole('tab', { name: 'Books' }).press('ArrowRight');
  await expect(sheet.getByRole('tab', { name: 'Timeline' })).toBeFocused();
  await expect(sheet.locator('.metrics-row')).toHaveCount(3);
  await expect(sheet.locator('.metrics-deadlines dt')).toHaveText(['Paper', 'Digital', 'Audio']);
  await sheet.getByRole('button', { name: 'Back to charts', exact: true }).click();
  await expect(sheet).not.toBeVisible();

  await page.setViewportSize({ width: 1024, height: 800 });
  const panel = page.locator('#metrics-panel');
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('tab', { name: 'Timeline' })).toHaveAttribute('aria-selected', 'true');
  const charts = await page.locator('#screen-charts > section').boundingBox();
  const side = await panel.boundingBox();
  expect(side.x).toBeGreaterThanOrEqual(charts.x + charts.width);
  await openChartPanel(page, 'view');
  await expect(page.locator('#metrics-open')).toBeHidden();
});

test('current daily pace uses remaining work and saved windows without changing baselines or bundle bytes', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-06T12:00:00'));
  const baseline = (start_date = '2026-10-27', deadline = '2026-11-18') => ({ start_date, deadline, daily_target: 218 });
  const book = (id, current_page, baseline_schedule = baseline()) => ({ id, title: id, start_page: 1, end_page: 100, current_page, baseline_schedule });
  const section = (label, books) => ({ label, books, simultaneous_groups: [] });
  await importBundle(page, {
    'plan.json': { schema_version: 2, start_date: '2026-10-27', end_date: '2026-12-31', end_label: 'Quarter end',
      rest_days: ['2026-11-06', '2026-11-09', '2026-11-12'].map((date) => ({ start_date: date, end_date: date })) },
    'books.json': { schema_version: 2, sections: [
      section('Physical books', [book('paper', 73), book('finished', 100)]),
      section('Digital books', [book('future', 72, baseline('2026-11-11')), book('no-days', 30, baseline('2026-11-09', '2026-11-09'))]),
      section('Audiobooks', [{ id: 'audio', title: 'Audio', start_time_seconds: 0, end_time_seconds: 3600,
        current_time_seconds: 600, baseline_schedule: baseline() }, { id: 'seconds', title: 'Seconds', start_time_seconds: 0,
        end_time_seconds: 3630, current_time_seconds: 600, baseline_schedule: baseline() }]),
    ] },
    'sessions.json': { schema_version: 2, sessions: { paper: [], finished: [], future: [], 'no-days': [], audio: [], seconds: [] } },
  }, '2026-11-06');
  const storage = () => page.evaluate(() => ({ bundle: localStorage.getItem('reading-plan-bundle-v1'), schedule: localStorage.getItem('reading-plan-schedule-v1') }));
  const original = await storage();
  const sheet = await openMetricsPage(page);
  await sheet.getByRole('tab', { name: 'Books' }).click();
  const daily = (name) => sheet.getByRole('group', { name: `${name}, ` }).locator('dd').first();
  await expect(daily('1. paper')).toHaveText('2.7 p');
  await expect(daily('2. finished')).toHaveText('0 p');
  await expect(daily('1. future')).toHaveText('4 p');
  await expect(daily('2. no-days')).toHaveText('0 p');
  await expect(daily('1. Audio')).toHaveText('0:05');
  await expect(daily('2. Seconds')).toHaveText('0:05:03');
  for (const tab of ['Timeline', 'Overview']) await sheet.getByRole('tab', { name: tab }).click();
  await sheet.getByRole('button', { name: 'Back to charts', exact: true }).click();
  expect(await storage()).toEqual(original);
});
