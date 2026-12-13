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
  const earlier = (offset) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10);
  const end = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
  const section = (label, books) => ({ label, books, simultaneous_groups: [] });
  const baseline_schedule = { start_date: today, deadline: end, daily_target: 2 };
  const book = (id, title) => ({ id, title, start_page: 1, end_page: 100, current_page: 30, baseline_schedule });
  await importBundle(page, {
    'plan.json': { schema_version: 2, start_date: today, end_date: end, end_label: 'Quarter end' },
    'books.json': { schema_version: 2, sections: [section('Physical books', [book('paper', 'Paper')]),
      section('Digital books', [book('digital', 'Digital')]), section('Audiobooks', [{ id: 'audio', title: 'Audio',
        start_time_seconds: 0, end_time_seconds: 3600, current_time_seconds: 600, baseline_schedule }])] },
    // Seven completed observation days after the baseline: 2 pages and 60 s/day.
    'sessions.json': { schema_version: 2, sessions: { paper: Array.from({ length: 8 }, (_, i) => ({
      id: `s-paper-${i}`, date: earlier(8 - i), pages_read: i ? 2 : 16, current_page: 16 + i * 2,
    })), digital: [], audio: Array.from({ length: 8 }, (_, i) => ({
      id: `s-audio-${i}`, date: earlier(8 - i), time_listened_seconds: i ? 60 : 180, current_time_seconds: 180 + i * 60,
    })) } },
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
  // Categories do not borrow history: digital has no prediction, rather than "never".
  const cards = sheet.locator('.forecast-card');
  await expect(cards.locator('h4')).toHaveText(['Physical books', 'Digital books', 'Audiobooks']);
  await expect(cards.locator('header .forecast-badge')).toHaveText(['On track', 'Unknown', 'On track']);
  await expect(sheet.getByRole('img', { name: '2 of 3 books on time' })).toBeVisible();
  await expect(sheet.locator('.forecast-gauge')).toContainText('Digital books: finish unknown');
  await expect(sheet.locator('.forecast-gauge .sub')).toHaveText('Forecast estimates, not guaranteed deadlines');
  await expect(sheet.getByRole('slider', { name: 'Physical books daily pace' })).toHaveAttribute('aria-valuetext', '2 p');
  await expect(sheet.getByRole('slider', { name: 'Audiobooks daily pace' })).toHaveAttribute('aria-valuetext', '1 min');
  await expect(cards.nth(0).locator('.forecast-result')).toContainText('estimated on time');
  await expect(cards.nth(1).locator('.forecast-result')).toContainText('deadline risk unknown');
  await expect(cards.nth(1).locator('.forecast-result')).toContainText('Not enough history');

  // Dragging a slider updates the verdict in place without rebuilding the slider.
  const digital = sheet.getByRole('slider', { name: 'Digital books daily pace' });
  await digital.evaluate((input) => { input.dataset.kept = 'yes'; });
  await digital.fill('2');
  await expect(digital).toHaveAttribute('data-kept', 'yes');
  await expect(digital).toHaveAttribute('aria-valuetext', '2 p');
  await expect(cards.nth(1).locator('header .forecast-badge')).toHaveText('On track');
  await expect(cards.nth(1).locator('.forecast-result')).toContainText('if you keep exactly this pace');
  await expect(sheet.getByRole('img', { name: '3 of 3 books on time' })).toBeVisible();
  await expect(sheet.locator('.forecast-gauge .sub')).toHaveText('Forecast estimates, not guaranteed deadlines');
  await sheet.getByRole('button', { name: 'Reset to my real pace' }).click();
  await expect(sheet.getByRole('button', { name: 'Reset to my real pace' })).toBeFocused();
  await expect(sheet.getByRole('img', { name: '2 of 3 books on time' })).toBeVisible();

  // Drill into one format: its books by deadline, each with its own slider.
  await sheet.locator('.forecast-drill').nth(1).click();
  await expect(sheet.getByRole('button', { name: '← All formats' })).toBeFocused();
  await expect(sheet.getByRole('group', { name: 'Formats' }).getByRole('button', { name: 'Digital books' })).toHaveAttribute('aria-pressed', 'true');
  await expect(sheet.locator('.forecast-row .title')).toHaveText(['Digital']);
  await expect(sheet.locator('.forecast-row .forecast-badge')).toHaveText(['Unknown']);
  await expect(sheet.locator('.forecast-row .meta')).toContainText('likely unknown');
  await sheet.getByRole('slider', { name: 'Digital daily pace' }).fill('3');
  await expect(sheet.locator('.forecast-row .forecast-badge')).toHaveText(/^\d+ d early$/);
  await sheet.getByRole('group', { name: 'Formats' }).getByRole('button', { name: 'Audiobooks' }).click();
  await expect(sheet.getByRole('button', { name: 'Audiobooks', pressed: true })).toBeFocused();
  await expect(sheet.locator('.forecast-row .title')).toHaveText(['Audio']);
  await sheet.getByRole('button', { name: '← All formats' }).click();
  await expect(sheet.locator('.forecast-drill').nth(2)).toBeFocused();
  await expect(sheet.locator('.forecast-card')).toHaveCount(3);

  await sheet.getByRole('tab', { name: 'Forecast' }).press('ArrowRight');
  await expect(sheet.getByRole('tab', { name: 'Timeline' })).toBeFocused();
  await expect(sheet.locator('.metrics-row')).toHaveCount(3);
  await expect(sheet.locator('.metrics-deadlines dt')).toHaveText(['Paper', 'Digital', 'Audio']);
  await expect(sheet.locator('.metrics-predicted-finish')).toHaveCount(2);
  expect(await sheet.locator('.metrics-deadlines').evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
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

test('a sampled P90 finish on the deadline is on track in the format and book views', async ({ page }) => {
  const today = '2026-12-10';
  const deadline = '2026-12-31';
  await page.clock.setFixedTime(new Date(`${today}T12:00:00`));
  await importBundle(page, {
    'plan.json': { schema_version: 2, start_date: '2026-12-01', end_date: '2027-01-31', end_label: 'Quarter end' },
    'books.json': { schema_version: 2, sections: [
      { label: 'Physical books', books: [{ id: 'paper', title: 'Paper', start_page: 1, end_page: 58, current_page: 16,
        baseline_schedule: { start_date: '2026-12-01', deadline, daily_target: 2 } }], simultaneous_groups: [] },
      { label: 'Digital books', books: [], simultaneous_groups: [] },
      { label: 'Audiobooks', books: [], simultaneous_groups: [] },
    ] },
    'sessions.json': { schema_version: 2, sessions: { paper: Array.from({ length: 8 }, (_, i) => ({
      id: `s-paper-${i}`, date: `2026-12-0${i + 2}`, pages_read: 2, current_page: (i + 1) * 2,
    })) } },
  }, today);

  const sheet = await openMetricsPage(page);
  await sheet.getByRole('tab', { name: 'Forecast' }).click();
  // All sampled paths use 2 pages/day: 42 remaining pages finish 21 days after today.
  const card = sheet.locator('.forecast-card');
  await expect(card.locator('header .forecast-badge')).toHaveText('On track');
  await expect(card.locator('.forecast-result b')).toHaveText('Dec 31');
  await expect(card.locator('.forecast-result small')).toContainText('P10–P90 range Dec 31');
  await expect(sheet.locator('.forecast-gauge .seg')).toHaveClass('seg st-safe');

  await card.locator('.forecast-drill').click();
  await expect(sheet.locator('.forecast-dhead .forecast-badge')).toHaveText('On track');
  const row = sheet.locator('.forecast-row');
  await expect(row.locator('.meta')).toHaveText('due Dec 31 · likely Dec 31 (Dec 31)');
  await expect(row.locator('.forecast-badge')).toHaveClass('forecast-badge st-safe');
  await sheet.getByRole('slider', { name: 'Paper daily pace' }).fill('3');
  await expect(row.locator('.meta')).toHaveText('Hypothetical · due Dec 31 · likely Dec 24');
  await expect(row.locator('.forecast-badge')).toHaveText('7 d early');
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
