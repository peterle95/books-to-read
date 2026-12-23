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
  const formats = sheet.getByRole('group', { name: 'Formats' });
  const pace = sheet.getByRole('spinbutton');
  const pick = (name) => formats.getByRole('button', { name, exact: true }).click();
  await expect(pace).toHaveValue('2');
  await sheet.getByRole('button', { name: 'Increase pace' }).click();
  await expect(pace).toHaveValue('3');
  await pick('Digital books');
  await expect(sheet.locator('.forecast-row h4')).toHaveText(['Digital']);
  await expect(sheet.locator('.forecast-row .forecast-badge')).toHaveText('Unknown');
  await expect(sheet.locator('.forecast-observed')).toContainText('Not enough history');
  await pace.fill('2');
  await expect(pace).toBeFocused();
  await expect(sheet.locator('.forecast-row .forecast-badge')).toHaveText('On time');
  await expect(sheet.locator('.forecast-summary')).toContainText('3/3 overall');
  await pace.fill('1.5');
  await expect(pace).toHaveAttribute('aria-invalid', 'true');
  await expect(sheet.locator('.forecast-summary')).toContainText('3/3 overall');
  const reset = sheet.getByRole('button', { name: 'Back to my pace' });
  await reset.click();
  await expect(reset).toBeFocused();
  await expect(sheet.locator('.forecast-row .forecast-badge')).toHaveText('Unknown');
  await pick('Physical books');
  await expect(pace).toHaveValue('3'); // Resetting Digital leaves the Physical experiment intact.
  await pick('Audiobooks');
  await expect(sheet.getByRole('button', { name: 'Audiobooks', pressed: true })).toBeFocused();
  await expect(sheet.getByRole('spinbutton', { name: /minutes per reading day/ })).toHaveValue('1');
  await expect(sheet.locator('.forecast-row h4')).toHaveText(['Audio']);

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

test('Date ledger compares start and finish dates and drives a separate What-if chart line', async ({ page, context }, testInfo) => {
  const today = '2026-12-10';
  const deadline = '2026-12-31';
  await page.clock.setFixedTime(new Date(`${today}T12:00:00`));
  await importBundle(page, {
    'plan.json': { schema_version: 2, start_date: '2026-12-01', end_date: '2027-01-31', end_label: 'Quarter end' },
    'books.json': { schema_version: 2, sections: [
      { label: 'Physical books', books: [{ id: 'paper', title: 'Paper', start_page: 1, end_page: 58, current_page: 16,
        baseline_schedule: { start_date: '2026-12-01', deadline, daily_target: 2 } },
      { id: 'next', title: 'Next book', start_page: 1, end_page: 12,
        baseline_schedule: { start_date: '2027-01-01', deadline: '2027-01-05', daily_target: 3 } }], simultaneous_groups: [] },
      { label: 'Digital books', books: [], simultaneous_groups: [] },
      { label: 'Audiobooks', books: [], simultaneous_groups: [] },
    ] },
    'sessions.json': { schema_version: 2, sessions: { next: [], paper: Array.from({ length: 8 }, (_, i) => ({
      id: `s-paper-${i}`, date: `2026-12-0${i + 2}`, pages_read: 2, current_page: (i + 1) * 2,
    })) } },
  }, today);

  await page.setViewportSize({ width: 1200, height: 900 });
  await page.getByRole('button', { name: 'Charts', exact: true }).click();
  const panel = page.locator('#metrics-panel');
  const whatIf = page.getByRole('button', { name: 'What if', exact: true });
  const curve = page.locator('[data-series="trial"]');
  const projection = page.locator('[data-series="projection"]');
  const naturalPoints = await projection.getAttribute('points');
  await expect(whatIf).toHaveAttribute('aria-pressed', 'false');
  await expect(curve).toHaveCount(0);
  await panel.getByRole('tab', { name: 'Forecast' }).click();
  await context.setOffline(true);
  const paper = panel.locator('.forecast-row').filter({ hasText: 'Paper' });
  const next = panel.locator('.forecast-row').filter({ hasText: 'Next book' });
  const pace = panel.getByRole('spinbutton');
  const currentDates = (row) => row.locator('dd strong').allTextContents();
  expect(await currentDates(paper)).toEqual(['Dec 2', 'Dec 31', 'Dec 31']);
  expect(await currentDates(next)).toEqual(['Jan 1, 2027', 'Jan 6, 2027', 'Jan 5, 2027']);
  await expect(next.locator('.forecast-badge')).toHaveText('1 d late');
  await pace.press('ArrowUp');
  await expect(pace).toBeFocused();
  await expect(pace).toHaveValue('3');
  expect(await currentDates(paper)).toEqual(['Dec 2', 'Dec 24', 'Dec 31']);
  expect(await next.locator('.forecast-previous').allTextContents()).toEqual(['Jan 1, 2027', 'Jan 6, 2027']);
  expect(await currentDates(next)).toEqual(['Dec 25', 'Dec 28', 'Jan 5, 2027']);
  await expect(next.locator('.forecast-badge')).toHaveText('On time');
  await expect(whatIf).toHaveAttribute('aria-pressed', 'true');
  await expect(curve).toHaveCount(1);
  await expect(projection).toHaveAttribute('points', naturalPoints);
  const projectionButton = page.getByRole('button', { name: 'Projection', exact: true });
  const range = page.locator('.chart-projection-range');
  await expect(range).toHaveCount(1);
  await projectionButton.click();
  await expect(range).toHaveCount(0);
  await expect(curve).toHaveCount(1);
  await projectionButton.click();
  await expect(range).toHaveCount(1);

  await whatIf.click();
  await expect(curve).toHaveCount(0);
  await pace.fill('0');
  await expect(panel.locator('.forecast-summary')).toContainText('Paused');
  await expect(whatIf).toHaveAttribute('aria-pressed', 'false'); // subsequent edits respect a manual hide
  await whatIf.press('Space');
  await expect(curve).toHaveCount(1);
  await pace.fill('3');
  for (const width of [1440, 1024, 820, 700]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    const lines = page.locator('.chart-line-picker summary');
    if (width <= 820) {
      await expect(lines).toBeVisible();
      await expect(whatIf).toBeHidden();
      await lines.click();
    }
    await expect(whatIf).toBeVisible();
    await expect(whatIf).toHaveAttribute('aria-pressed', 'true');
    if (width <= 820) await lines.click();
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: testInfo.outputPath('date-ledger-desktop.png') });
  await panel.getByRole('button', { name: 'Back to my pace' }).click();
  await expect(curve).toHaveCount(0);
  await expect(pace).toHaveValue('2');
  await expect(whatIf).toHaveAttribute('aria-pressed', 'false');
  expect(await currentDates(next)).toEqual(['Jan 1, 2027', 'Jan 6, 2027', 'Jan 5, 2027']);
});

async function openGroupedForecast(page, { today, deadline, remaining, observations }) {
  const date = (offset) => new Date(Date.parse(today) + offset * 86400000).toISOString().slice(0, 10);
  const start = date(-observations.length);
  let completed = 0;
  const sessions = observations.flatMap((amount, index) => {
    if (!amount) return [];
    completed += amount;
    return [{ id: `session-${index}`, date: date(index - observations.length), pages_read: amount, current_page: completed }];
  });
  const baseline_schedule = { start_date: start, deadline, daily_target: 10 };
  await page.clock.setFixedTime(new Date(`${today}T12:00:00`));
  await importBundle(page, {
    'plan.json': { schema_version: 2, start_date: start, end_date: deadline, end_label: 'Quarter end' },
    'books.json': { schema_version: 2, sections: [
      { label: 'Physical books', books: [
        { id: 'paper', title: 'Paper', start_page: 1, end_page: completed + remaining[0], current_page: completed, baseline_schedule },
        { id: 'partner', title: 'Partner', start_page: 1, end_page: remaining[1], baseline_schedule },
      ], simultaneous_groups: [['paper', 'partner']] },
      { label: 'Digital books', books: [], simultaneous_groups: [] },
      { label: 'Audiobooks', books: [], simultaneous_groups: [] },
    ] },
    'sessions.json': { schema_version: 2, sessions: { paper: sessions, partner: [] } },
  }, today);
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.getByRole('button', { name: 'Charts', exact: true }).click();
  return page.getByRole('group', { name: 'Reading chart for Paper' });
}

const chartDay = (date) => String(Date.parse(date) / 86400000);

test('a visible What-if line retains the group extent when its finish is beyond the horizon', async ({ page }) => {
  const chart = await openGroupedForecast(page, {
    today: '2026-10-01', deadline: '2026-10-31', remaining: [10, 3990], observations: Array(9).fill(10),
  });
  const panel = page.locator('#metrics-panel');
  await panel.getByRole('tab', { name: 'Forecast' }).click();
  const pace = panel.getByRole('spinbutton');
  await expect(chart).toHaveAttribute('data-last-day', chartDay('2026-10-31'));
  await pace.fill('0');
  await expect(chart).toHaveAttribute('data-last-day', chartDay('2026-10-31'));
  await pace.fill('1');
  await expect(chart).toHaveAttribute('data-last-day', chartDay('2027-11-05'));
  const curve = chart.locator('[data-series="trial"]');
  expect(await curve.evaluate(({ points }) => points.getItem(points.length - 1).y < points.getItem(0).y)).toBe(true);
  await page.getByRole('button', { name: 'What if', exact: true }).click();
  await expect(curve).toHaveCount(0);
  await expect(chart).toHaveAttribute('data-last-day', chartDay('2026-10-31'));
});

test('a censored projection band can keep rising after the median finish', async ({ page }) => {
  const chart = await openGroupedForecast(page, {
    today: '9999-12-22', deadline: '9999-12-28', remaining: [35, 160], observations: [0, 20, 20, 0, 20, 0, 20, 0, 20],
  });
  const plot = chart.getByRole('img', { name: 'Reading chart for Paper' });
  await expect(plot).toContainText('Projection · est. end date: 28/12');
  await expect(plot).toContainText('unknown (beyond supported date range)');
  await expect(chart).toHaveAttribute('data-last-day', chartDay('9999-12-31'));
  const lower = await chart.locator('.chart-projection-range').evaluate((band) => {
    const lowerStart = band.points.length / 2; // The lower edge runs backward from Dec 31.
    return { dec28: band.points.getItem(lowerStart + 3).y, dec30: band.points.getItem(lowerStart + 1).y };
  });
  expect(lower.dec30).toBeLessThan(lower.dec28);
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
