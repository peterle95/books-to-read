const { test, expect } = require('@playwright/test');
const { createHash } = require('node:crypto');
const { logPage } = require('./bundle-helper');
const { openChartPanel, chooseChartBook, toggleChartAll } = require('./chart-menu-helpers');

const date = (offset) => {
  const now = new Date();
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
};

const importFixture = async (page, fixture) => {
  const baseline_schedule = { start_date: date(-10), deadline: date(40), daily_target: 2 };
  const section = (label, books) => ({ label, books, simultaneous_groups: [] });
  const data = fixture || {
    'plan.json': { schema_version: 2, start_date: date(-10), end_date: date(40), end_label: 'Quarter end',
      stats_options: { book_counts: false, page_share: false, average_pages: false, reading_period: false, pace_driver: false } },
    'books.json': { schema_version: 2, sections: [
      section('Physical books', [{ id: 'paper', number: 1, title: 'Paper', start_page: 1, end_page: 100, current_page: 30, baseline_schedule }]),
      section('Digital books', []),
      section('Audiobooks', [{ id: 'audio', number: 1, title: 'Audio', start_time_seconds: 0, end_time_seconds: 3601,
        current_time_seconds: 600, baseline_schedule }]),
    ] },
    'sessions.json': { schema_version: 2, sessions: { paper: [], audio: [] } },
  };
  const files = Object.entries(data).map(([name, value]) => ({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) }));
  const hashes = Object.fromEntries(files.map(({ name, buffer }) => [name, createHash('sha256').update(buffer).digest('hex')]));
  files.push({ name: 'manifest.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
    schema_version: 2, revision: 1, last_modified: date(0), modified_by: 'test', files: hashes,
  })) });
  await page.goto('./');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Bundle files').setInputFiles(files);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Import bundle' }).click();
  await expect(page.locator('#source-status')).toHaveText('JSON loaded in this browser. Transfers are manual.');
  return page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'));
};

test('chart menu and book picker match toggle motion and dismiss one level at a time', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await importFixture(page);
  await page.getByRole('button', { name: 'Charts', exact: true }).click();
  const toggle = page.getByRole('button', { name: 'Chart menu', exact: true });
  const menu = page.locator('#chart-menu');
  const bookToggle = page.locator('#chart-book-toggle');
  const bookMenu = page.locator('#chart-book-menu');
  // The Book control shares the header row with the chart menu button, above the plot.
  await expect(bookToggle).toContainText('Book');
  await expect(page.locator('#chart-book-summary')).toHaveText('Paper');
  const plot = await page.locator('#charts svg').boundingBox(), pill = await bookToggle.boundingBox();
  const menuButton = await toggle.boundingBox();
  expect(pill.y + pill.height / 2).toBeCloseTo(menuButton.y + menuButton.height / 2, 0);
  expect(pill.y + pill.height).toBeLessThanOrEqual(plot.y);
  await page.screenshot({ path: testInfo.outputPath('charts-clean.png') });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  // All lives in the Book picker; the main list keeps a single, larger Metrics action.
  await expect(page.locator('#charts-all')).toBeHidden();
  await expect(page.locator('[data-chart-view="book"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Metrics', exact: true })).toBeVisible();
  expect(await page.locator('#metrics-open').evaluate((button) => button.offsetHeight)).toBeGreaterThanOrEqual(56);
  await expect(menu.locator('[data-chart-view="view"]')).toHaveCount(0);
  await expect(toggle).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(page.locator('.chart-menu-icon')).toHaveCSS('transition-duration', '0.8s');
  await expect(page.locator('.chart-menu-icon')).toHaveCSS('transition-timing-function', 'cubic-bezier(0.16, 1, 0.3, 1)');
  await page.locator('.chart-menu-icon').evaluate(async (icon) => { await Promise.all(icon.getAnimations().map((animation) => animation.finished)); });
  await expect(page.locator('.chart-menu-icon')).toHaveCSS('transform', 'matrix(-0.707107, -0.707107, 0.707107, -0.707107, 0, 0)');
  const rect = await menu.boundingBox(), anchor = await toggle.boundingBox();
  expect(rect.width).toBe(280);
  expect(rect.x).toBeGreaterThanOrEqual(0);
  expect(rect.x + rect.width).toBeCloseTo(anchor.x + anchor.width);
  expect(rect.y - anchor.y - anchor.height).toBe(8);
  await page.screenshot({ path: testInfo.outputPath('charts-menu.png') });
  await toggle.click();
  await bookToggle.click();
  await expect(bookToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(bookMenu).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reading Now', exact: true })).toBeVisible();
  await bookMenu.evaluate(async (element) => { await Promise.all(element.getAnimations().map((animation) => animation.finished)); });
  const sheet = await bookMenu.boundingBox(), button = await bookToggle.boundingBox();
  expect(sheet.x).toBeCloseTo(button.x);
  expect(sheet.y - button.y - button.height).toBe(8);
  expect(sheet.width).toBe(280);
  await page.screenshot({ path: testInfo.outputPath('charts-book-list.png') });
  await page.keyboard.press('Escape');
  await expect(bookMenu).toBeHidden();
  await expect(bookToggle).toBeFocused();
  await expect(page.locator('.chart-menu-icon')).toHaveCSS('transition-duration', '0.35s');
  await expect(page.locator('.chart-menu-icon')).toHaveCSS('transition-timing-function', 'cubic-bezier(0.65, 0, 0.35, 1)');
  await page.locator('.chart-menu-icon').evaluate(async (icon) => { await Promise.all(icon.getAnimations().map((animation) => animation.finished)); });
  await expect(page.locator('.chart-menu-icon')).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
  await toggle.click();
  await page.locator('.app-header').click({ position: { x: 2, y: 2 } });
  await expect(menu).toBeHidden();
  await bookToggle.click();
  await expect(bookMenu).toBeVisible();
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await expect(bookToggle).toBeHidden();
  await page.getByRole('button', { name: 'Charts', exact: true }).click();
  await expect(bookMenu).toBeHidden();
  await expect(bookToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.tab-bar button')).toHaveText(['Session', 'Plan', 'Books', 'Charts']);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await bookToggle.click();
  await expect(bookMenu).toHaveCSS('animation-name', 'none');
  await page.keyboard.press('Escape');
  await toggle.click();
  await expect(page.locator('.chart-menu-icon')).toHaveCSS('transition-duration', '0s');
  await expect(menu).toHaveCSS('animation-name', 'none');
});

test('chart menu focuses Metrics when phone view controls are disabled', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('./');
  await page.getByRole('button', { name: 'Charts', exact: true }).click();
  await page.getByRole('button', { name: 'Chart menu', exact: true }).press('Enter');
  await expect(page.getByRole('button', { name: 'Explore view', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Metrics', exact: true })).toBeFocused();
});

test('chart menu focuses Back when resizing moves Reset view into the hidden list', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await importFixture(page);
  await page.getByRole('button', { name: 'Charts', exact: true }).click();
  await openChartPanel(page, 'projection');
  const back = page.getByRole('button', { name: 'Back to chart menu' });
  const reset = page.locator('#chart-reset');
  await expect(back).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(reset).toBeFocused();

  await page.setViewportSize({ width: 390, height: 800 });
  await expect(reset).toBeHidden();
  await expect(back).toBeFocused();
});

test('charts fill available height with labelled axes while controls stay in the menu', async ({ page }) => {
  await importFixture(page);
  await page.getByRole('button', { name: 'Charts', exact: true }).click();
  const svg = page.locator('#charts svg');
  for (const [width, height] of [[360, 732], [390, 900], [390, 700], [900, 800]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(async () => svg.evaluate((element) => Math.round(document.querySelector('.tab-bar').getBoundingClientRect().top - element.getBoundingClientRect().bottom))).toBe(8);
    await expect.poll(async () => svg.evaluate((element) => Math.abs(element.viewBox.baseVal.width - element.getBoundingClientRect().width))).toBeLessThan(2);
    expect(await svg.evaluate((element) => element.getBoundingClientRect().width <= element.closest('#charts').clientWidth)).toBe(true);
    expect(await svg.evaluate((element) => element.nextElementSibling)).toBeNull();
    expect(await svg.evaluate((element) => element.previousElementSibling)).toBeNull();
    await openChartPanel(page, 'projection');
    const legend = page.locator('#chart-forecast');
    await expect(legend).toContainText('Estimated finish range:');
    await expect(legend).toHaveCSS('color', 'rgb(124, 58, 237)');
    const left = svg.locator('text').filter({ hasText: /^Page$/ });
    const daily = svg.locator('.chart-daily-label');
    await expect(daily).toHaveText('Pages/day');
    await expect(left).toHaveAttribute('transform', /^rotate\(-90 /);
    // Pages/day has its own strip below the pages panel instead of a second axis on the right.
    const [mainToday, stripToday] = await svg.locator('line[stroke="#9f3a2b"]').evaluateAll((lines) => lines.map((line) => ({
      top: Number(line.getAttribute('y1')), bottom: Number(line.getAttribute('y2')) })));
    expect(mainToday.top).toBe(26);
    expect(stripToday.top).toBeGreaterThan(mainToday.bottom);
    expect(stripToday.bottom).toBe(await svg.evaluate((element) => element.viewBox.baseVal.height - 34));
    await expect(svg.locator('.chart-right-tick')).toHaveCount(0);
    await expect(svg.locator('.chart-date-label')).toHaveCount(5);
    await expect(svg.locator('text').filter({ hasText: /^Days$/ })).toHaveCount(0);
    await expect(svg.locator('.chart-daily-peak, foreignObject')).toHaveCount(0);
  }
  await chooseChartBook(page, 'Audiobooks', '1. Audio');
  await expect(page.locator('#chart-book-menu')).toBeHidden();
  await expect(page.locator('#chart-book-toggle')).toBeFocused();
  await expect(svg.locator('text').filter({ hasText: /^Time$/ })).toHaveCount(1);
  await expect(svg.locator('text').filter({ hasText: /^Time\/day$/ })).toHaveCount(1);
  await expect(svg.locator('.chart-left-tick')).toHaveText(['0:00:00', '0:15:01', '0:30:01', '0:45:01', '1:00:01']);
  await openChartPanel(page, 'projection');
  await page.getByRole('checkbox', { name: 'Show projection and estimated finish range' }).uncheck();
  await expect(svg.locator('foreignObject')).toHaveCount(0);
  await expect(svg.locator('polyline')).toHaveCount(3);
  await expect.poll(async () => svg.evaluate((element) => Math.round(document.querySelector('.tab-bar').getBoundingClientRect().top - element.getBoundingClientRect().bottom))).toBe(8);
});

test('chart corner controls transfer expansion and restore compact panels', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await importFixture(page);
  await page.getByRole('button', { name: 'Charts', exact: true }).click();
  const heights = () => page.locator('#charts .chart-explore-surface').evaluateAll((panels) =>
    panels.map((panel) => panel.height.baseVal.value));

  for (const unit of ['Pages', 'Time']) {
    if (unit === 'Time') await chooseChartBook(page, 'Audiobooks', '1. Audio');
    const main = page.getByRole('button', { name: `${unit} chart`, exact: true });
    const daily = page.getByRole('button', { name: `${unit} per day chart`, exact: true });
    await expect(main).toBeVisible();
    const compact = await heights();
    const check = async (active) => {
      for (const button of [main, daily]) {
        const action = button === active ? 'Restore compact view' : 'Expand chart';
        await expect(button).toHaveAttribute('aria-pressed', String(button === active));
        await expect(button.locator('title')).toHaveText(action);
        await expect(button).toHaveAccessibleDescription(action);
      }
      if (!active) await expect.poll(heights).toEqual(compact);
      else await expect.poll(async () => {
        const [upper, lower] = await heights();
        return upper / (upper + lower);
      }).toBeCloseTo(active === main ? .8 : .2, 4);
    };

    if (unit === 'Pages') {
      await main.click();
      await check(main);
      await main.click();
      await check(null);
    }
    const activate = (button, key) => unit === 'Pages' ? button.click() : button.press(key);
    await activate(main, 'Enter');
    await check(main);
    await activate(daily, 'Space');
    await check(daily);
    await activate(daily, 'Enter');
    await check(null);
    await expect(daily).toBeFocused();
  }
});

test('chart panels expand, reveal full daily range and reset without changing storage', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const before = await importFixture(page);
  await page.getByRole('button', { name: 'Charts', exact: true }).click();
  const svg = page.locator('#charts svg');
  const daily = page.getByRole('button', { name: 'Pages per day chart', exact: true });
  const main = page.getByRole('button', { name: 'Pages chart', exact: true });
  const geometry = () => svg.evaluate((element) => {
    const lines = [...element.querySelectorAll('line[stroke="#9f3a2b"]')];
    return lines.map((line) => Number(line.getAttribute('y2')) - Number(line.getAttribute('y1')));
  });
  const original = await geometry();
  const ratio = async () => { const [upper, lower] = await geometry(); return lower / (upper + lower); };
  await daily.click();
  await expect(daily).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(ratio).toBeCloseTo(.8, 3);
  await expect(svg.locator('.chart-daily-tick').last()).toHaveText('80');
  await page.screenshot({ path: testInfo.outputPath('daily-expanded.png') });
  // Every daily point is now within the clip, including the deadline spike.
  expect(await svg.evaluate((element) => {
    const clip = element.querySelector('clipPath rect');
    const top = Number(clip.getAttribute('y'));
    const bottom = top + Number(clip.getAttribute('height'));
    return [...element.querySelector('polyline[stroke="#b56b3c"]').points]
      .every(({ y }) => y >= top && y <= bottom);
  })).toBe(true);
  await main.click();
  await expect.poll(ratio).toBeCloseTo(.2, 3);
  await page.screenshot({ path: testInfo.outputPath('pages-expanded.png') });
  await main.press('Enter');
  await expect.poll(geometry).toEqual(original);
  await expect(main).toBeFocused();
  await daily.press('Space');
  await expect.poll(ratio).toBeCloseTo(.8, 3);
  await daily.press('Space');
  await expect.poll(geometry).toEqual(original);

  // Sample an actual intermediate frame, then reverse during motion.
  const halfway = await daily.evaluate(async (control) => {
    control.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const lines = [...control.ownerSVGElement.querySelectorAll('line[stroke="#9f3a2b"]')];
    const heights = lines.map((line) => Number(line.getAttribute('y2')) - Number(line.getAttribute('y1')));
    control.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return heights[1] / (heights[0] + heights[1]);
  });
  expect(halfway).toBeGreaterThan(original[1] / (original[0] + original[1]));
  expect(halfway).toBeLessThan(.8);
  await expect.poll(geometry).toEqual(original);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await daily.click();
  expect(await ratio()).toBeCloseTo(.8, 3);
  await page.getByRole('button', { name: 'Books', exact: true }).click();
  await page.getByRole('button', { name: 'Charts', exact: true }).click();
  await expect.poll(geometry).toEqual(original);
  await daily.click();
  await chooseChartBook(page, 'Audiobooks', '1. Audio');
  await expect.poll(geometry).toEqual(original);
  await page.getByRole('button', { name: 'Time per day chart', exact: true }).click();
  expect(await ratio()).toBeCloseTo(.8, 3);
  await page.setViewportSize({ width: 320, height: 700 });
  await expect.poll(ratio).toBeCloseTo(.8, 3);
  expect(await page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'))).toBe(before);
});

test('expanded charts add gridlines, dates and a tap-a-day readout, then restore the compact view', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await importFixture(page);
  await page.getByRole('button', { name: 'Charts', exact: true }).click();
  const svg = page.locator('#charts svg');
  const daily = page.getByRole('button', { name: 'Pages per day chart', exact: true });
  const main = page.getByRole('button', { name: 'Pages chart', exact: true });
  const compactDates = await svg.locator('.chart-date-label').count();
  const compactDaily = await svg.locator('.chart-daily-tick').allTextContents();
  const compactLeft = await svg.locator('.chart-left-tick').count();
  expect(compactDates).toBe(5);

  await daily.click();
  await expect.poll(() => svg.locator('.chart-daily-tick').count()).toBeGreaterThan(compactDaily.length);
  await expect.poll(() => svg.locator('.chart-date-label').count()).toBeGreaterThan(compactDates);

  await main.click();
  await expect.poll(() => svg.locator('.chart-left-tick').count()).toBeGreaterThan(compactLeft);
  await expect(svg.locator('.chart-left-tick').last()).toHaveText('100');
  await page.screenshot({ path: testInfo.outputPath('expanded-detail.png') });

  // A tap reads the nearest day; the same tap clears the readout again.
  const box = await svg.boundingBox();
  await page.mouse.click(box.x + box.width * .62, box.y + box.height * .4);
  const readout = svg.locator('.chart-day-readout');
  await expect(readout).toBeVisible();
  await expect(readout).toContainText('Target');
  await expect(readout).not.toContainText('Plan');
  await expect(svg.locator('circle')).not.toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('day-readout.png') });
  await page.mouse.click(box.x + box.width * .62, box.y + box.height * .4);
  await expect(readout).toHaveCount(0);

  // Collapsing returns to the sparse default view.
  await main.click();
  await expect.poll(() => svg.locator('.chart-left-tick').count()).toBe(compactLeft);
  await expect(svg.locator('.chart-daily-tick')).toHaveText(compactDaily);
  await expect(svg.locator('.chart-date-label')).toHaveCount(compactDates);
});

// Same synthetic four-book/five-session state used by the settled Android/web screenshots.
const screenshotFixture = () => {
  const baseline = (start_date = '2026-10-27', deadline = '2026-12-06', daily_target = 2) => ({ start_date, deadline, daily_target });
  const book = (id, number, title, current_page, extra = {}) => ({ id, number, title, baseline_schedule: baseline(),
    deadline_override: null, start_date_override: null, target_completed_date: null,
    start_page: 1, end_page: 100, current_page, pages: 100, pages_read: current_page || 0, ...extra });
  const section = (label, books, simultaneous_groups = []) => ({ label, baseline_needs_recalculation: false, simultaneous_groups, books });
  return {
    'plan.json': { schema_version: 2, start_date: '2026-10-27', end_date: '2026-12-16', end_label: 'Target finish date',
      stats_options: { book_counts: true, page_share: true, average_pages: true, reading_period: true, pace_driver: true },
      rest_days: [{ start_date: '2026-11-08', end_date: '2026-11-09' }] },
    'books.json': { schema_version: 2, sections: [
      section('Physical books', [book('physical-id', 1, 'Synthetic paper - history and projection', 30, { deadline_override: '2026-12-01' }),
        book('paper-partner', 2, 'Synthetic simultaneous partner', null)], [['physical-id', 'paper-partner']]),
      section('Digital books', [book('digital-id', 1, 'Synthetic digital - future start', null, {
        baseline_schedule: baseline('2026-11-10', '2026-12-16', 3), start_date_override: '2026-11-10' })]),
      section('Audiobooks', [{ id: 'audio-id', number: 1, title: 'Synthetic audio - seconds history', baseline_schedule: baseline('2026-10-27', '2026-12-06', 120),
        deadline_override: null, start_date_override: null, target_completed_date: null, start_time_seconds: 0, end_time_seconds: 3600,
        current_time_seconds: 1800, duration_seconds: 3600, time_listened_seconds: 1800, remaining_time_seconds: 1800 }]),
    ], planned_quarter: { start_date: '2027-01-01', sections: [
      section('Physical books', [book('next-paper', 1, 'Synthetic next quarter', null, { baseline_schedule: null })]),
      section('Digital books', []), section('Audiobooks', []),
    ] } },
    'sessions.json': { schema_version: 2, sessions: {
      'physical-id': [{ id: 'first', date: '2026-11-05', current_page: 10, pages_read: 10 },
        { id: 'middle', date: '2026-11-06', current_page: 20, pages_read: 10 },
        { id: 'last', date: '2026-11-06', current_page: 30, pages_read: 10 }],
      'audio-id': [{ id: 'audio-first', date: '2026-11-05', current_time_seconds: 600, time_listened_seconds: 600, remaining_time_seconds: 3000 },
        { id: 'audio-last', date: '2026-11-06', current_time_seconds: 1800, time_listened_seconds: 1200, remaining_time_seconds: 1800 }],
      'paper-partner': [], 'digital-id': [],
    } },
  };
};

test('settled screenshot fixture carries Actual through plot end with native page ticks and unchanged storage', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-06T12:00:00'));
  await page.setViewportSize({ width: 360, height: 732 });
  await importFixture(page, screenshotFixture());
  const storage = () => page.evaluate(() => ({ bundle: localStorage.getItem('reading-plan-bundle-v1'), schedule: localStorage.getItem('reading-plan-schedule-v1') }));
  const original = await storage();
  await page.getByRole('button', { name: 'Charts', exact: true }).click();
  const svg = page.locator('#charts svg');
  const projection = page.getByRole('checkbox', { name: 'Show projection and estimated finish range' });
  for (const all of [false, true]) {
    if (all) {
      await toggleChartAll(page);
    }
    await openChartPanel(page, 'projection');
    for (const visible of [true, false]) {
      await projection.setChecked(visible);
      await expect(svg.locator('.chart-left-tick')).toHaveText(['0', '25', '50', '75', '100']);
      await expect(svg.locator('.chart-daily-tick')).toHaveText(['0', '5', '10']);
      await expect(svg.locator('.chart-daily-peak')).toHaveCount(0);
      const points = await svg.evaluate((element) => {
        const of = (color) => [...element.querySelector(`polyline[stroke="${color}"]`).points].map(({ x, y }) => ({ x, y }));
        const today = element.querySelector('line[stroke="#9f3a2b"]');
        return { target: of('#2a6f97'), actual: of('#3d6b4f'), todayX: Number(today.getAttribute('x1')),
          top: Number(today.getAttribute('y1')), bottom: Number(today.getAttribute('y2')) };
      });
      expect(points.target.at(-1).x).toBeCloseTo(points.actual.at(-1).x, 0);
      expect(points.target[0].x).toBeCloseTo(points.todayX, 0);
      expect(points.actual.length).toBeGreaterThan(points.target.length);
      const future = points.actual.filter(({ x }) => x >= points.todayX);
      expect(future.length).toBeGreaterThan(1);
      for (const { y } of future) expect(y).toBe(Math.fround(points.bottom - .3 * (points.bottom - points.top)));
    }
  }
  await openChartPanel(page, 'book');
  await page.locator('#chart-book-control').getByRole('button', { name: /seconds history/ }).click();
  const ends = await svg.locator('polyline').evaluateAll((lines) => Object.fromEntries(lines.map((line) => [
    line.getAttribute('stroke'), { x: line.points.getItem(line.points.numberOfItems - 1).x, count: line.points.numberOfItems },
  ])));
  expect(ends['#3d6b4f'].x).toBeCloseTo(ends['#2a6f97'].x, 0);
  expect(await storage()).toEqual(original);
});

test('the chart legend toggles all lines, keeps Today visible, and mirrors the chart menu', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-06T12:00:00'));
  await page.setViewportSize({ width: 390, height: 844 });
  await importFixture(page, screenshotFixture());
  await page.getByRole('button', { name: 'Charts', exact: true }).click();
  const svg = page.locator('#charts svg');
  const legend = page.getByRole('group', { name: 'Chart lines' });
  const button = (name) => legend.getByRole('button', { name, exact: true });
  await page.locator('.chart-line-picker summary').click();
  await expect(legend.getByRole('button')).toHaveText(['Actual', 'Target', 'Read / required', 'Projection', 'What if', 'Original plan']);
  await expect(button('What if')).toHaveAttribute('aria-pressed', 'false');
  await expect(button('Original plan')).toHaveAttribute('aria-pressed', 'false');
  await expect(svg.locator('[data-series="planned"]')).toHaveCount(0);
  for (const [label, key] of [['Actual', 'actual'], ['Target', 'target'], ['Read / required', 'required'], ['Projection', 'projection']]) {
    const control = button(label), line = svg.locator(`[data-series="${key}"]`);
    await expect(control).toHaveAttribute('aria-pressed', 'true');
    await expect(line).toHaveCount(1);
    await control.press('Space');
    await expect(control).toBeFocused();
    await expect(control).toHaveAttribute('aria-pressed', 'false');
    await expect(line).toHaveCount(0);
    if (key === 'projection') await expect(svg.locator('.chart-projection-range')).toHaveCount(0);
    await expect(svg.getByText('Today', { exact: true })).toBeVisible();
    await control.press('Space');
  }
  await button('Original plan').click();
  await expect(svg.locator('[data-series="planned"]')).toHaveCount(1);
  await openChartPanel(page, 'projection');
  await expect(page.getByRole('checkbox', { name: 'Show original plan line' })).toBeChecked();
  await page.locator('.app-header').click({ position: { x: 2, y: 2 } });
  await expect(page.locator('#chart-menu')).toBeHidden();
  const box = await svg.boundingBox();
  await page.mouse.click(box.x + box.width * .6, box.y + box.height * .4);
  const readout = svg.locator('.chart-day-readout');
  await expect(readout).toContainText('Target');
  await expect(readout).toContainText('Plan');
  await expect(readout).not.toContainText('Read');
});

test('target line and Session target stay fixed while reading today', async ({ page }) => {
  const today = date(0);
  await page.clock.setFixedTime(new Date(`${today}T12:00:00`));
  const baseline_schedule = { start_date: date(-10), deadline: date(40), daily_target: 2 };
  await importFixture(page, {
    'plan.json': { schema_version: 2, start_date: date(-10), end_date: date(40), end_label: 'Quarter end',
      stats_options: { book_counts: false, page_share: false, average_pages: false, reading_period: false, pace_driver: false } },
    'books.json': { schema_version: 2, sections: [
      { label: 'Physical books', simultaneous_groups: [], books: [{ id: 'paper', number: 1, title: 'Paper', start_page: 1, end_page: 100,
        current_page: 30, baseline_schedule }] },
      { label: 'Digital books', simultaneous_groups: [], books: [] },
      { label: 'Audiobooks', simultaneous_groups: [], books: [] },
    ] },
    'sessions.json': { schema_version: 2, sessions: {
      paper: [{ id: 'yesterday', date: date(-1), current_page: 30, pages_read: 30 }],
    } },
  });
  await page.getByRole('button', { name: 'Charts', exact: true }).click();
  const svg = page.locator('#charts svg');
  const targetStart = () => svg.locator('polyline[stroke="#2a6f97"]').evaluate((line) => {
    const point = line.points[0];
    return { x: point.x, y: point.y };
  });
  const before = await targetStart();
  await page.getByRole('button', { name: 'Session', exact: true }).click();
  await page.getByRole('button', { name: 'Choose book Paper' }).click();
  await expect(page.locator('#session-form')).toContainText(/Target page\s*32/);
  await page.locator('#session-position').fill('35');
  await page.getByRole('button', { name: 'Add session' }).click();
  await expect.poll(() => page.evaluate(() => readBundleFiles().sessions.sessions.paper.length)).toBe(2);
  await expect(page.locator('#session-form')).toContainText(/Target page\s*32/);
  await page.getByRole('button', { name: 'Charts', exact: true }).click();
  await expect.poll(targetStart).toEqual(before);
});

async function importPaperPlan(page, books, sessions, end_date = '2026-12-27') {
  await page.clock.setFixedTime(new Date('2026-12-18T12:00:00'));
  await importFixture(page, {
    'plan.json': { schema_version: 2, start_date: '2026-12-01', end_date, end_label: 'Quarter end' },
    'books.json': { schema_version: 2, sections: [
      { label: 'Physical books', simultaneous_groups: [], books },
      { label: 'Digital books', simultaneous_groups: [], books: [] },
      { label: 'Audiobooks', simultaneous_groups: [], books: [] },
    ] },
    'sessions.json': { schema_version: 2, sessions },
  });
}

async function checkChartToday(page, target, read, need) {
  await page.getByRole('button', { name: 'Charts', exact: true }).click();
  // These examples put today in the middle of the visible book window.
  await page.locator('.chart-explore-surface').first().click();
  await expect(page.locator('.chart-day-readout text')).toHaveText([
    'Dec 18', `Target ${target} · Read ${read}`, `Need ${need}/day`,
  ]);
}

async function inspectChartToday(svg) {
  const x = await svg.locator('line[stroke="#9f3a2b"]').first().getAttribute('x1');
  await svg.click({ position: { x: Number(x), y: 100 } });
}

test.describe('reading dates', () => {
  test.use({ timezoneId: 'UTC', viewport: { width: 390, height: 844 } });

  test('a non-1 paperback chart shows Session page numbers without changing daily pace', async ({ page }) => {
    const baseline_schedule = { start_date: '2026-12-08', deadline: '2026-12-27', daily_target: 6 };
    await importPaperPlan(page, [{ id: 'paper', number: 1, title: 'Paper', start_page: 8, end_page: 127,
      current_page: 68, baseline_schedule }], { paper: [
      { id: 'first', date: '2026-12-09', current_page: 12, pages_read: 5 },
      ...Array.from({ length: 8 }, (_, index) => ({ id: `page-${index}`, date: `2026-12-${10 + index}`,
        current_page: 19 + 7 * index, pages_read: 7 })),
    ] });
    await page.getByRole('button', { name: 'Session', exact: true }).click();
    await expect(page.locator('.session-metrics strong')).toHaveText(['74', '6']);

    await page.getByRole('button', { name: 'Charts', exact: true }).click();
    const svg = page.locator('#charts svg');
    const readout = svg.locator('.chart-day-readout text');
    await inspectChartToday(svg);
    await expect(readout).toHaveText(['Dec 18', 'Target 74 · Read 68', 'Need 6/day']);
    await expect(svg.locator('.chart-left-tick')).toHaveText(['7', '37', '67', '97', '127']);
    await expect(svg.getByRole('img')).toHaveAccessibleDescription(/Page number \(top\); pages\/day \(bottom strip\)/);

    await page.locator('.chart-line-picker summary').click();
    await page.getByRole('button', { name: 'Original plan', exact: true }).click();
    await page.keyboard.press('Escape');
    await openChartPanel(page, 'view');
    await page.getByRole('button', { name: 'Metrics', exact: true }).click();
    await page.getByRole('tab', { name: 'Forecast' }).click();
    await page.getByRole('spinbutton', { name: 'Physical books pace in pages per reading day' }).fill('4');
    await page.locator('#metrics-close').click();

    // The lines, including both ends of the band, use the same page scale as the readout.
    const plotted = await svg.evaluate(element => {
      const points = key => element.querySelector(`[data-series="${key}"]`).points;
      const tomorrow = points('target')[1];
      const ticks = [...element.querySelectorAll('.chart-left-tick')];
      const bottom = Number(ticks[0].getAttribute('y')) - 4, top = Number(ticks.at(-1).getAttribute('y')) - 4;
      const pageAt = ({ y }) => Math.round(7 + 120 * (bottom - y) / (bottom - top));
      const at = (line) => [...line].find(({ x }) => x === tomorrow.x);
      const band = [...element.querySelector('.chart-projection-range').points].filter(({ x }) => x === tomorrow.x);
      return { x: tomorrow.x, pages: ['actual', 'target', 'projection', 'trial', 'planned'].map(key => pageAt(at(points(key)))),
        band: band.map(pageAt) };
    });
    expect(plotted.pages).toEqual([68, 80, 75, 72, 79]);
    expect(plotted.band).toEqual([75, 75]);
    await svg.click({ position: { x: plotted.x, y: 100 } });
    await expect(readout).toHaveText(['Dec 19', 'Target 80 · Projected 75', 'What if 72', 'Plan 79', 'Need 7/day']);
  });

  test('saved charts distinguish an untouched book from page zero and preserve listening amounts', async ({ page }) => {
    const baseline_schedule = { start_date: '2026-12-08', deadline: '2026-12-27', daily_target: 1 };
    await page.clock.setFixedTime(new Date('2026-12-18T12:00:00Z'));
    await importFixture(page, {
      'plan.json': { schema_version: 2, start_date: '2026-12-08', end_date: '2026-12-27', end_label: 'Quarter end' },
      'books.json': { schema_version: 2, sections: [
        { label: 'Physical books', simultaneous_groups: [], books: [] },
        { label: 'Digital books', simultaneous_groups: [], books: [{ id: 'digital', number: 1, title: 'Digital',
          start_page: 0, end_page: 9, current_page: 0, baseline_schedule }] },
        { label: 'Audiobooks', simultaneous_groups: [], books: [{ id: 'audio', number: 1, title: 'Audio',
          start_time_seconds: 600, end_time_seconds: 1800, current_time_seconds: 1200, baseline_schedule }] },
      ] },
      'sessions.json': { schema_version: 2, sessions: {
        digital: [{ id: 'page-zero', date: '2026-12-18', current_page: 0, pages_read: 1 }],
        audio: [{ id: 'listen', date: '2026-12-17', current_time_seconds: 1200, time_listened_seconds: 600 }],
      } },
    });
    await page.reload();
    await page.getByRole('button', { name: 'Session', exact: true }).click();
    await page.getByRole('button', { name: 'Choose Digital books' }).click();
    await expect(page.locator('.session-metrics strong')).toHaveText(['9', '1']);

    await page.getByRole('button', { name: 'Charts', exact: true }).click();
    const svg = page.locator('#charts svg');
    const readout = svg.locator('.chart-day-readout text');
    await inspectChartToday(svg);
    await expect(readout).toHaveText(['Dec 18', 'Target 9 · Read 0', 'Need 1/day']);
    await expect(svg.locator('.chart-left-tick').first()).toHaveText('-1');
    await expect(svg.locator('.chart-left-tick').last()).toHaveText('9');
    const startX = await svg.locator('[data-series="actual"]').evaluate(line => line.points[0].x);
    await svg.click({ position: { x: startX, y: 100 } });
    await expect(readout).toHaveText(['Dec 8', 'Read: no pages', 'Pages/day 0']);

    await chooseChartBook(page, 'Audiobooks', '1. Audio');
    await inspectChartToday(svg);
    await expect(readout).toHaveText(['Dec 18', 'Target 0:11:00 · Read 0:10:00', 'Need 0:01:00/day']);
    await expect(svg.locator('.chart-left-tick')).toHaveText(['0:00:00', '0:05:00', '0:10:00', '0:15:00', '0:20:00']);
  });

  test('a future finish keeps Paper in both default pickers until its reading day', async ({ page }) => {
    // Schema 2 also accepts an unpadded day, which sorts after "18" as text.
    const baseline_schedule = { start_date: '2026-12-9', deadline: '2026-12-27', daily_target: 2 };
    await importPaperPlan(page, [
      { id: 'paper', number: 1, title: 'Paper', start_page: 1, end_page: 100, current_page: 30, baseline_schedule },
      { id: 'next', number: 2, title: 'Next', start_page: 1, end_page: 100,
        baseline_schedule: { start_date: '2026-12-28', deadline: '2026-12-31', daily_target: 25 } },
    ], { paper: [{ id: 'yesterday', date: '2026-12-17', current_page: 30, pages_read: 30 }], next: [] }, '2026-12-31');
    const session = page.getByRole('button', { name: 'Session', exact: true });
    const choices = page.locator('#session-books button');
    const date = page.locator('#session-date');
    await session.click();
    await date.fill('2026-12-19');
    await logPage(page, '100');
    for (const reload of [false, true]) {
      if (reload) await page.reload();
      await session.click();
      await expect(date).toHaveValue('2026-12-18');
      await expect(choices).toHaveText(['1. Paper']);
      await expect(page.locator('.session-metrics strong')).toHaveText(['37', '7']);
      await date.fill('2026-12-28');
      await page.locator('#session-all').click();
      await expect(choices).toHaveText(['1. Paper', '2. Next']);
      await page.locator('#session-all').click();
      await expect(choices).toHaveText(['1. Paper']);
      await checkChartToday(page, 37, 30, 7);
      await expect(page.locator('#chart-book-control button')).toHaveText(['1. Paper']);
      await toggleChartAll(page);
      await expect(page.locator('#chart-book-control button')).toHaveText(['1. Paper', '2. Next']);
    }
    const saved = await page.evaluate(() => readBundleFiles());
    expect(saved.books.sections[0].books[0]).toMatchObject({ current_page: 100, baseline_schedule });
    expect(saved.sessions.sessions.paper[1]).toMatchObject({ date: '2026-12-19', current_page: 100, pages_read: 70 });

    await page.clock.setFixedTime(new Date('2026-12-19T12:00:00Z'));
    await page.reload();
    await session.click();
    await expect(choices).toHaveText(['2. Next']);
    await page.getByRole('button', { name: 'Charts', exact: true }).click();
    await expect(page.locator('#charts')).toContainText('No currently reading books');
    await toggleChartAll(page);
    await expect(page.locator('#chart-book-summary')).toHaveText('Paper');
    await page.keyboard.press('Escape');
    const svg = page.locator('#charts svg');
    const x = await svg.locator('line[stroke="#9f3a2b"]').first().getAttribute('x1');
    await svg.click({ position: { x: Number(x), y: 100 } });
    await expect(svg.locator('.chart-day-readout')).toContainText('Read 100');
  });

  test('the daily strip shows actual reading past the deadline without extending required pace', async ({ page }) => {
    const baseline_schedule = { start_date: '2026-12-09', deadline: '2026-12-16', daily_target: 13 };
    await importPaperPlan(page, [{ id: 'paper', number: 1, title: 'Paper', start_page: 1, end_page: 100,
      current_page: 50, baseline_schedule }], { paper: [
      { id: 'before', date: '2026-12-15', current_page: 15, pages_read: 15 },
      { id: 'deadline', date: '2026-12-16', current_page: 25, pages_read: 10 },
      { id: 'removed', date: '2026-12-16', current_page: 40, pages_read: 15 },
      { id: 'removed ', date: '2026-12-16', current_page: 40, pages_read: 15, deleted: true },
      { id: 'after', date: '2026-12-17', current_page: 50, pages_read: 25 },
      { id: ' after', date: '2026-12-17', current_page: 50, pages_read: 25 },
    ] }, '2026-12-31');
    const storage = () => page.evaluate(() => [readerStorage.getItem(bundleKey), readerStorage.getItem(scheduleKey)]);
    const before = await storage();
    await page.getByRole('button', { name: 'Charts', exact: true }).click();
    await toggleChartAll(page);
    await page.keyboard.press('Escape');
    const svg = page.locator('#charts svg');
    const readout = svg.locator('.chart-day-readout');
    const days = await svg.locator('[data-series="actual"]').evaluate(line => [...line.points].map(point => point.x));
    for (const [day, read, daily] of [[15, 15, 15], [16, 25, 10], [17, 50, 25]]) {
      await svg.click({ position: { x: days[day - 9], y: 100 } });
      await expect(readout.locator('text')).toHaveText([`Dec ${day}`, `Read ${read}`, `Pages/day ${daily}`]);
    }
    await svg.click({ position: { x: days[18 - 9], y: 100 } });
    await expect(readout).toContainText('Dec 18');
    await expect(readout).not.toContainText('Need');
    const plotted = await svg.evaluate(element => {
      const strip = element.querySelectorAll('.chart-explore-surface')[1].getBBox();
      const max = Number([...element.querySelectorAll('.chart-daily-tick')].at(-1).textContent);
      return [...element.querySelector('[data-series="required"]').points].slice(6).map(({ x, y }) =>
        [x, Math.round((strip.y + strip.height - y) * max / strip.height)]);
    });
    expect(plotted).toEqual([[days[6], 15], [days[7], 10], [days[8], 25]]);
    expect(await storage()).toEqual(before);
  });
});

async function checkFutureSession(page, withUnscheduledSibling) {
  const baseline_schedule = { start_date: '2026-12-09', deadline: '2026-12-27', daily_target: 2 };
  const books = [{ id: 'paper', number: 1, title: 'Paper', start_page: 1, end_page: 100, current_page: 60, baseline_schedule }];
  const sessions = { paper: [
    { id: 'yesterday', date: '2026-12-17', current_page: 30, pages_read: 30 },
    { id: 'tomorrow', date: '2026-12-19', current_page: 60, pages_read: 30 },
  ] };
  if (withUnscheduledSibling) {
    books.push({ id: 'next', number: 2, title: 'Next', start_page: 1, end_page: 100 });
    sessions.next = [];
  }
  await importPaperPlan(page, books, sessions, withUnscheduledSibling ? '2026-12-27' : '2026-12-31');
  await checkChartToday(page, 37, 30, 7);
  await page.getByRole('button', { name: 'Session', exact: true }).click();
  await page.getByRole('button', { name: 'Choose book Paper' }).click();
  const target = page.locator('.session-metrics strong').first();
  const pace = page.locator('.session-metrics strong').last();
  await expect(target).toHaveText('37');
  await expect(pace).toHaveText('7');
  await logPage(page, '40');
  await expect(target).toHaveText('37');
  await expect(pace).toHaveText('6');
  await expect(page.locator('.session-metrics')).toHaveAttribute('data-completed', 'true');
  await page.locator('#session-date').fill('2026-12-17');
  await expect(target).toHaveText('60');
  await expect(pace).toHaveText(withUnscheduledSibling ? '14' : '4');
  await checkChartToday(page, 37, 40, 6);
  expect(await page.evaluate(() => readBundleFiles().books.sections[0].books[0].baseline_schedule)).toEqual(baseline_schedule);
}

test('Charts and Session keep page 37 as today’s target despite a future session', async ({ page }) => checkFutureSession(page, false));
test('an unscheduled sibling does not replace the saved window in Charts or Session', async ({ page }) => checkFutureSession(page, true));

test('the first session after import counts only new reading, including after correction and deletion', async ({ page }) => {
  const baseline_schedule = { start_date: '2026-12-09', deadline: '2026-12-27', daily_target: 2 };
  await importPaperPlan(page, [{ id: 'paper', number: 1, title: 'Paper', start_page: 1, end_page: 100,
    current_page: 30, baseline_schedule }], { paper: [] });
  const session = page.getByRole('button', { name: 'Session', exact: true });
  const metrics = page.locator('.session-metrics strong');
  await checkChartToday(page, 37, 30, 7);
  await session.click();
  await expect(metrics).toHaveText(['37', '7']);
  await logPage(page, '40');
  await expect(metrics).toHaveText(['37', '6']);
  await checkChartToday(page, 37, 40, 6);
  await session.click();
  await page.getByRole('button', { name: 'Entries', exact: true }).click();
  const history = page.locator('#history-list');
  await expect(history).toContainText('Started at page 31 | contribution 10');
  await history.getByRole('button', { name: /Edit session Paper/ }).click();
  await page.locator('#session-entry-position').fill('35');
  await page.locator('#session-entry-save').click();
  await expect(history).toContainText('Started at page 31 | contribution 5');
  await page.locator('#close-entries').click();
  await expect(metrics).toHaveText(['37', '7']);
  await expect(page.locator('.session-metrics')).toHaveAttribute('data-completed', 'false');
  await page.getByRole('button', { name: 'Entries', exact: true }).click();
  await history.getByRole('button', { name: /Delete session Paper/ }).click();
  await page.locator('#session-entry-save').click();
  await page.locator('#close-entries').click();
  await page.reload();
  await expect(metrics).toHaveText(['37', '7']);
  expect(await page.evaluate(() => readBundleFiles().books.sections[0].books[0]))
    .toMatchObject({ current_page: 30, pages_read: 30, baseline_schedule });
});

test('unscheduled books keep their daybreak windows after reading either book today', async ({ page }) => {
  await importPaperPlan(page, [
    { id: 'paper', number: 1, title: 'Paper', start_page: 1, end_page: 100, current_page: 30 },
    { id: 'next', number: 2, title: 'Next', start_page: 1, end_page: 100 },
  ], { paper: [
    { id: 'earlier', date: '2026-12-14', current_page: 10, pages_read: 10 },
    { id: 'yesterday', date: '2026-12-17', current_page: 30, pages_read: 20 },
  ], next: [] });
  // At daybreak Paper has 70 of 170 remaining pages: five of ten reading days.
  await checkChartToday(page, 44, 30, 14);
  const session = page.getByRole('button', { name: 'Session', exact: true });
  const metrics = page.locator('.session-metrics strong');
  await session.click();
  await expect(metrics).toHaveText(['44', '14']);
  await logPage(page, '50');
  await expect(metrics).toHaveText(['44', '10']);
  await checkChartToday(page, 44, 50, 10);
  await session.click();
  await page.locator('#session-all').click();
  await page.getByRole('button', { name: 'Choose book Next' }).click();
  await logPage(page, '80');
  await page.getByRole('button', { name: 'Choose book Paper' }).click();
  await expect(metrics).toHaveText(['44', '10']);
  await checkChartToday(page, 44, 50, 10);
});

test('wide Charts shares the header row with the legend and frees space for the plot', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await importFixture(page);
  await page.getByRole('button', { name: 'Charts', exact: true }).click();
  const legend = page.getByRole('group', { name: 'Chart lines' });
  const actual = legend.getByRole('button', { name: 'Actual', exact: true });
  const book = page.locator('#chart-book-toggle');
  const explore = page.locator('#chart-explore');
  const plot = page.locator('#charts svg');
  await expect(actual).toBeVisible();
  const [lines, picker, actions, chart] = await Promise.all([legend, book, explore, plot].map(item => item.boundingBox()));
  expect(lines.y + lines.height / 2).toBeCloseTo(picker.y + picker.height / 2, 0);
  expect(lines.x).toBeGreaterThan(picker.x + picker.width);
  expect(lines.x + lines.width).toBeLessThan(actions.x);
  expect(chart.y - picker.y - picker.height).toBeLessThanOrEqual(10);

  await actual.click();
  await page.setViewportSize({ width: 390, height: 800 });
  const toggle = page.locator('.chart-line-picker summary');
  await expect(toggle).toBeFocused();
  await expect(legend).toBeHidden();
  await toggle.press('Enter');
  await page.keyboard.press('Tab');
  await expect(actual).toBeFocused();
  await expect(actual).toHaveAttribute('aria-pressed', 'false');
  expect((await legend.boundingBox()).y).toBeGreaterThan((await book.boundingBox()).y);

  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.locator('.app-header #chart-lines')).toBeVisible();
  await page.getByRole('button', { name: 'Session', exact: true }).click();
  await expect(legend).toBeHidden();
});

test('compact split view puts all six chart lines behind one header control', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 780 });
  await importFixture(page);
  await page.getByRole('button', { name: 'Charts', exact: true }).click();
  const toggle = page.locator('.chart-line-picker summary');
  const legend = page.locator('#chart-lines');
  const book = page.locator('#chart-book-toggle');
  const explore = page.locator('#chart-explore');
  const plot = page.locator('#charts svg');
  await expect(page.locator('#metrics-panel')).toBeVisible();
  await expect(toggle).toHaveText('Lines');
  await expect(legend).toBeHidden();
  const [lines, picker, actions, chart] = await Promise.all([toggle, book, explore, plot].map(item => item.boundingBox()));
  expect(lines.y + lines.height / 2).toBeCloseTo(picker.y + picker.height / 2, 0);
  expect(lines.x).toBeGreaterThan(picker.x + picker.width);
  expect(lines.x + lines.width).toBeLessThan(actions.x);
  expect(chart.y - picker.y - picker.height).toBeLessThanOrEqual(10);

  await toggle.focus();
  await toggle.press('Enter');
  await expect(legend.getByRole('button')).toHaveText(['Actual', 'Target', 'Read / required', 'Projection', 'What if', 'Original plan']);
  const actual = legend.getByRole('button', { name: 'Actual', exact: true });
  await page.keyboard.press('Tab');
  await expect(actual).toBeFocused();
  await actual.press('Space');
  await expect(actual).toHaveAttribute('aria-pressed', 'false');
  expect((await plot.boundingBox()).y).toBe(chart.y);
  await page.keyboard.press('Escape');
  await expect(legend).toBeHidden();
  await expect(toggle).toBeFocused();
  await toggle.click();
  await expect(actual).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('heading', { name: 'Metrics', exact: true }).click();
  await expect(legend).toBeHidden();
});

test('Metrics tabs show every format without rewriting imported false options', async ({ page }) => {
  const original = await importFixture(page);
  await page.getByRole('button', { name: 'Charts', exact: true }).click();
  const panel = page.locator('#metrics-panel');
  await expect(panel.locator('.metrics-format')).toHaveCount(3);
  for (const tab of ['Forecast', 'Timeline', 'Overview']) {
    await panel.getByRole('tab', { name: tab }).click();
    await expect(panel.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true');
  }
  expect(await page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'))).toBe(original);
});
