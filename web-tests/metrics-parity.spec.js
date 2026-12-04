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
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const end = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
  const section = (label, books) => ({ label, books, simultaneous_groups: [] });
  const baseline_schedule = { start_date: today, deadline: end, daily_target: 2 };
  const book = (id, title) => ({ id, title, start_page: 1, end_page: 100, current_page: 30, baseline_schedule });
  await importBundle(page, {
    'plan.json': { schema_version: 2, start_date: today, end_date: end, end_label: 'Quarter end' },
    'books.json': { schema_version: 2, sections: [section('Physical books', [book('paper', 'Paper')]),
      section('Digital books', [book('digital', 'Digital')]), section('Audiobooks', [{ id: 'audio', title: 'Audio',
        start_time_seconds: 0, end_time_seconds: 3600, current_time_seconds: 600, baseline_schedule }])] },
    // Yesterday: 30 pages and 600 s, so the 14-day pace is about 2.1 pages and 43 s per reading day.
    'sessions.json': { schema_version: 2, sessions: { paper: [{ id: 's-paper', date: yesterday, pages_read: 30, current_page: 30 }], digital: [],
      audio: [{ id: 's-audio', date: yesterday, time_listened_seconds: 600, current_time_seconds: 600 }] } },
  }, today);

  const sheet = await openMetricsPage(page);
  expect(await sheet.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 800 });
  await expect(sheet.getByRole('heading', { name: 'Metrics', exact: true })).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Back to charts', exact: true })).toHaveText('← Charts');
  // The plan summary sits beside the title, with the full wording in its tooltip.
  const plan = sheet.locator('.metrics-heading .metrics-plan');
  await expect(plan.locator('span')).toHaveText('61 reading days');
  await expect(plan).toHaveAttribute('title', /^Current plan · .+ · 61 reading days$/);
  await expect(sheet.getByRole('tablist', { name: 'Metrics views' }).getByRole('tab')).toHaveText(['Overview', 'Forecast', 'Timeline']);
  await expect(sheet.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
  await expect(sheet.locator('.metrics-stats')).toContainText('140pages left');
  await expect(sheet.locator('.metrics-stats')).toContainText('0:50:00listening left');
  await expect(sheet.locator('.metrics-format')).toHaveCount(3);
  await expect(sheet.getByRole('table')).toHaveCount(0);

  await sheet.getByRole('tab', { name: 'Forecast' }).click();
  await expect(sheet.getByRole('tab', { name: 'Forecast' })).toHaveAttribute('aria-selected', 'true');
  const rows = sheet.locator('.metrics-forecast');
  await expect(rows.locator('.name')).toHaveText(['Physical books', 'Digital books', 'Audiobooks']);
  await expect(rows.locator('.metrics-badge')).toHaveText(['28 d early', 'No pace', '9 d late']);
  await expect(rows.nth(0)).toContainText('you do 2.1 p/day');
  await expect(rows.nth(2)).toContainText('you do 0:00:43/day');
  await expect(sheet.locator('.metrics-callout')).toContainText("Digital books won't finish");
  await expect(sheet.locator('.metrics-fix')).toContainText('Read 1.1 more digital pages a day.');
  await expect(sheet.getByRole('img', { name: 'Pages left against the plan' })).toBeVisible();
  await sheet.getByRole('button', { name: '7 d', exact: true }).click();
  await expect(sheet.getByRole('button', { name: '7 d', exact: true })).toBeFocused();
  await expect(rows.locator('.metrics-badge').first()).toHaveText('44 d early');
  await sheet.getByRole('button', { name: 'Listening', exact: true }).click();
  await expect(sheet.getByRole('img', { name: 'Listening left against the plan' })).toBeVisible();

  await sheet.getByRole('tab', { name: 'Forecast' }).press('ArrowRight');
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
  // Today sums the books in progress: paper 2.7 pages, Audio 0:05:00 and Seconds 0:05:03.
  await expect(sheet.locator('.metrics-today b')).toHaveText('2.7 pages · 0:10:03');
  await expect(sheet.locator('.metrics-today span')).toHaveText('across 3 books in progress');
  for (const tab of ['Forecast', 'Timeline', 'Overview']) await sheet.getByRole('tab', { name: tab }).click();
  await sheet.getByRole('button', { name: 'Back to charts', exact: true }).click();
  expect(await storage()).toEqual(original);
});
