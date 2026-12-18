const { test, expect } = require('@playwright/test');
const { createHash } = require('node:crypto');
const { openChartPanel } = require('./chart-menu-helpers');

test('category observations use completed days, zeros, rest days and 30-day recency weights', async ({ page }) => {
  await page.goto('./');
  const result = await page.evaluate(() => {
    const { model } = window.ReadingProjection;
    const { parseDate, iso } = window.ReadingSchedule;
    const today = '2026-10-01', day = parseDate(today);
    const section = { label: 'Physical books', audio: false, groups: [], books: [
      { id: 'new', number: 1, total: 10000, completed: 0, remaining: 10000 },
    ] };
    const row = (offset, amount, extra = {}) => ({ format: section.label, book_id: 'removed', date: iso(day + offset), pages_read: amount, ...extra });
    const run = (sessions, restDays = []) => {
      const forecast = model({ sections: [section], sessions, today, restDays }).formats[0];
      return { pace: forecast.pace, count: forecast.observationDays, available: forecast.available,
        limitation: forecast.limitation, amounts: forecast.observations.map((item) => item.amount),
        weights: forecast.observations.map((item) => item.weight), fin: forecast.books[0].fin };
    };
    const rows = [row(-101, 100000), row(-31, 10), row(-1, 20), row(-1, 5),
      row(0, 100000), row(1, 100000), row(-50, 100000, { deleted: true })];
    return {
      window: run(rows), split: run([...rows.filter((row) => row.pages_read !== 5 && row.pages_read !== 20), row(-1, 25)]),
      rest: run([row(-9, 900), row(-7, 7), row(-1, 7)],
        [-8, -7].map((offset) => ({ start: iso(day + offset), end: iso(day + offset) }))),
      sparse: run([row(-7, 100), row(-1, 1)]),
      seven: run([row(-8, 100), row(-1, 1)]),
      zero: run([row(-8, 100)]), todayOnly: run([row(0, 10)]),
      deletedOnly: run([row(-100, 100, { deleted: true })]),
    };
  });
  expect(result.window.count).toBe(90);
  const weights = Array.from({ length: 90 }, (_, i) => 0.5 ** ((89 - i) / 30));
  expect(result.window.pace).toBeCloseTo((10 * 0.5 + 25) / weights.reduce((a, b) => a + b), 12);
  expect(result.window.weights[59]).toBe(0.5);
  expect(result.window.amounts.filter((amount) => amount === 0)).toHaveLength(88);
  expect(result.split).toEqual(result.window);
  expect(result.rest.count).toBe(7); // Rest with reading counts, the empty rest day does not.
  expect(result.rest.amounts.reduce((a, b) => a + b)).toBe(14);
  expect(result.sparse.count).toBe(6);
  expect(result.sparse.available).toBe(false);
  expect(result.sparse.fin.likely).toBeNull();
  expect(result.seven.count).toBe(7);
  expect(result.seven.available).toBe(true);
  expect(result.seven.limitation).toContain('Limited history');
  expect(result.zero.available).toBe(false);
  expect(result.zero.limitation).toBe('Not enough reading progress');
  expect(result.todayOnly.count).toBe(0);
  expect(result.deletedOnly.count).toBe(0);
});

test('one category capacity serves the queue and simultaneous members proportionally without pooling formats', async ({ page }) => {
  await page.goto('./');
  const result = await page.evaluate(() => {
    const { model } = window.ReadingProjection;
    const { parseDate, iso } = window.ReadingSchedule;
    const today = '2026-10-01', day = parseDate(today);
    const book = (id, number, total, completed = 0) => ({ id, title: id, number, total, completed, remaining: total - completed });
    const section = (label, books, groups = []) => ({ label, audio: label === 'Audiobooks', books, groups });
    const sections = [
      section('Physical books', [book('first', 1, 30, 10), book('small', 2, 20), book('large', 3, 60), book('last', 4, 10)], [[2, 3]]),
      section('Digital books', [book('digital', 1, 30)]),
      section('Audiobooks', [book('audio', 1, 120)]),
    ];
    const sessions = Array.from({ length: 9 }, (_, i) => ({ date: iso(day - 8 + i), format: 'Physical books', book_id: 'completed-and-removed',
      pages_read: i === 8 ? 10000 : 10 }));
    sessions.push(...Array.from({ length: 8 }, (_, i) => ({ date: iso(day - 8 + i), format: 'Audiobooks', book_id: 'old-audio', time_listened_seconds: 60 })));
    const input = { sections, sessions, today };
    const before = JSON.stringify(input);
    const summarize = (forecast) => forecast.books.map((book) => ({ id: book.id, fin: book.fin, pace: book.pace,
      days: [0, 1, 2, 3, 6, 10, 11].map((offset) => book.atDay(day + offset)),
      band: [book.atDay(day + 3, 0), book.atDay(day + 3, 2)] }));
    const forecast = model(input);
    const rest = model({ ...input, restDays: [{ start: iso(day + 1), end: iso(day + 2) }] });
    const future = model({ ...input, startDate: iso(day + 3) });
    return { books: summarize(forecast), repeat: summarize(model(input)), rest: summarize(rest), future: summarize(future),
      unchanged: before === JSON.stringify(input) };
  });
  const [first, small, large, last, digital, audio] = result.books;
  expect(first.days).toEqual([10, 20, 30, 30, 30, 30, 30]);
  expect(small.days).toEqual([0, 0, 0, 2, 10, 20, 20]);
  expect(large.days).toEqual([0, 0, 0, 7, 30, 60, 60]);
  expect(last.days).toEqual([0, 0, 0, 0, 0, 0, 10]);
  expect(small.fin).toEqual(large.fin);
  expect(small.fin.likely - first.fin.likely).toBe(8);
  expect(last.fin.likely - small.fin.likely).toBe(1);
  expect(digital.pace).toBe(0);
  expect(digital.fin.likely).toBeNull();
  expect(audio.pace).toBeCloseTo(60, 12);
  expect(audio.days[1]).toBe(60);
  expect(audio.days[2]).toBe(120);
  expect(result.rest[0].fin.likely - first.fin.likely).toBe(2);
  expect(result.rest[0].days.slice(0, 3)).toEqual([10, 10, 10]);
  expect(result.future[0].fin.likely - first.fin.likely).toBe(2);
  expect(result.repeat).toEqual(result.books);
  expect(result.unchanged).toBe(true);
});

test('flat pace keeps exact boundaries, same-day transitions, rest days and the horizon', async ({ page }) => {
  await page.goto('./');
  const result = await page.evaluate(() => {
    const { model, flatPace } = window.ReadingProjection;
    const { parseDate, iso } = window.ReadingSchedule;
    const today = '2026-10-01', day = parseDate(today);
    const books = [5, 5, 4, 8, 3].map((total, index) => ({
      id: `${index}`, number: index + 1, total, completed: index ? 0 : total, remaining: index ? total : 0,
    }));
    const format = model({ sections: [{ label: 'Physical books', books, groups: [[3, 4]] }], today }).formats[0];
    const state = { startDate: today, restDays: [{ start: '2026-10-03', end: '2026-10-03' }] };
    const summarize = (pace, horizon = '2026-10-31') => [...flatPace(format, state, today, horizon, pace)]
      .map(([id, book]) => [id, book.start === null ? null : iso(book.start), book.finish === null ? null : iso(book.finish),
        [1, 2, 3].map((offset) => book.atDay(day + offset))]);
    return { fast: summarize(10), exact: summarize(5), paused: summarize(0), bounded: summarize(5, '2026-10-04') };
  });
  expect(result.fast).toEqual([
    ['1', '2026-10-02', '2026-10-02', [5, 5, 5]],
    ['2', '2026-10-02', '2026-10-04', [1, 1, 4]],
    ['3', '2026-10-02', '2026-10-04', [3, 3, 8]],
    ['4', '2026-10-04', '2026-10-04', [0, 0, 3]],
  ]);
  expect(result.exact[1].slice(1, 3)).toEqual(['2026-10-04', '2026-10-06']);
  expect(result.paused.every(([, start, finish, values]) => start === null && finish === null && values.every((value) => value === 0))).toBe(true);
  expect(result.bounded[1].slice(1, 3)).toEqual(['2026-10-04', null]);
  expect(result.bounded[3].slice(1, 3)).toEqual([null, null]);
});

test('sampled finish quantiles match progress crossings, retain zeros and are deterministic', async ({ page }) => {
  await page.goto('./');
  const result = await page.evaluate(() => {
    const { model } = window.ReadingProjection;
    const { parseDate, iso } = window.ReadingSchedule;
    const today = '2026-10-01', day = parseDate(today);
    const sections = [{ label: 'Digital books', audio: false, groups: [], books: [
      { id: 'irregular', number: 1, total: 100, completed: 20, remaining: 80 },
    ] }];
    const sessions = [{ format: 'Digital books', date: iso(day - 15), pages_read: 1000 },
      ...[1, 3, 5, 7, 9, 11, 13].map((offset) => ({ format: 'Digital books', date: iso(day - offset), pages_read: 20 }))];
    const run = () => {
      const book = model({ sections, sessions, today }).books[0];
      const crossing = (q) => {
        for (let d = day + 1; d <= parseDate(book.horizon); d++) if (book.atDay(d, q) === book.total) return d;
        return null;
      };
      return { fin: book.fin, crossings: [crossing(2), crossing(1), crossing(0)],
        band: [0, 1, 2].map((q) => Array.from({ length: 40 }, (_, i) => book.atDay(day + i, q))) };
    };
    return { first: run(), second: run() };
  });
  expect(result.second).toEqual(result.first);
  const { fin, crossings, band } = result.first;
  expect(crossings).toEqual([fin.early, fin.likely, fin.late]);
  expect(fin.early).toBeLessThan(fin.likely);
  expect(fin.likely).toBeLessThan(fin.late);
  for (let i = 0; i < 40; i++) {
    expect(band[0][i]).toBeLessThanOrEqual(band[1][i]);
    expect(band[1][i]).toBeLessThanOrEqual(band[2][i]);
    for (const curve of band) {
      expect(curve[i]).toBeGreaterThanOrEqual(20);
      expect(curve[i]).toBeLessThanOrEqual(100);
      if (i) expect(curve[i]).toBeGreaterThanOrEqual(curve[i - 1]);
    }
  }
});

test('retained history feeds new books and future logs cannot move the current anchor', async ({ page }) => {
  await page.goto('./');
  const result = await page.evaluate(() => {
    const today = '2026-10-01', { parseDate, iso, sectionsFromBooksFile } = window.ReadingSchedule;
    const day = parseDate(today);
    const bundle = { books: { sections: [{ label: 'Physical books', books: [
      { id: 'new', start_page: 101, end_page: 200, current_page: 200, carry_position: 110 },
    ] }] }, sessions: { new: [{ date: iso(day + 1), current_page: 200, pages_read: 90 }] } };
    const state = { startDate: today, restDays: [] };
    const sections = sectionsFromBooksFile(bundle.books);
    const before = JSON.stringify(bundle);
    const retained = window.forecastReadingSessions;
    window.forecastReadingSessions = () => [
      ...Array.from({ length: 8 }, (_, i) => ({ date: iso(day - 8 + i), format: 'Physical books', book_id: 'removed',
        pages_read: 10, current_page: (i + 1) * 10 })),
      { date: iso(day + 1), format: 'Physical books', book_id: 'new', current_page: 200, pages_read: 90 },
    ];
    const book = window.ReadingProjection.fromBundle({ bundle, sections, state, today }).books[0];
    window.forecastReadingSessions = retained;
    const fallback = window.ReadingProjection.fromBundle({ bundle, sections, state, today }).books[0];
    return { completed: book.completed, pace: book.pace, tomorrow: book.atDay(day + 1), fin: book.projectedDeadline,
      fallbackPace: fallback.pace, fallbackCompleted: fallback.completed, unchanged: before === JSON.stringify(bundle) };
  });
  expect(result.pace).toBeCloseTo(10, 12);
  expect(result).toEqual({ completed: 10, pace: expect.any(Number), tomorrow: 20, fin: '2026-10-10',
    fallbackPace: 0, fallbackCompleted: 10, unchanged: true });
});

test('unfinished paths keep a censored late bound and finished books consume no capacity', async ({ page }) => {
  await page.goto('./');
  const result = await page.evaluate(() => {
    const { parseDate, iso } = window.ReadingSchedule, today = '9999-12-25', day = parseDate(today);
    const sections = [{ label: 'Physical books', audio: false, groups: [], books: [
      { id: 'done', number: 1, total: 40, completed: 40, remaining: 0 },
      { id: 'open', number: 2, total: 60, completed: 0, remaining: 60 },
    ] }];
    const sessions = Array.from({ length: 8 }, (_, i) => ({ format: 'Physical books', date: iso(day - 8 + i), pages_read: i % 2 ? 20 : 0 }));
    const forecast = window.ReadingProjection.model({ sections, sessions, today });
    const [done, open] = forecast.books;
    return { done: { fin: done.fin, label: done.rangeLabel, future: done.atDay(day + 1), band: done.rangeAvailable },
      open: { fin: open.fin, horizon: open.horizon, label: open.rangeLabel,
        upperEnd: open.atDay(parseDate(open.horizon), 2), lowerEnd: open.atDay(parseDate(open.horizon), 0) }, day };
  });
  expect(result.done.fin).toEqual({ early: result.day, likely: result.day, late: result.day });
  expect(result.done).toMatchObject({ label: 'Book finished — no future uncertainty', future: 40, band: false });
  expect(result.open.fin.early).not.toBeNull();
  expect(result.open.fin.late).toBeNull();
  expect(result.open.horizon).toBe('9999-12-31');
  expect(result.open.label).toContain('unknown (beyond supported date range)');
  expect(result.open.upperEnd).toBe(60);
  expect(result.open.lowerEnd).toBeLessThan(60);
});

test('natural estimates stay independent of the Date ledger experiment and never change imported data', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-10-01T12:00:00'));
  const baseline_schedule = { start_date: '2026-09-01', deadline: '2026-10-02', daily_target: 2 };
  const data = {
    'plan.json': { schema_version: 2, start_date: '2026-09-01', end_date: '2026-10-02', end_label: 'Quarter end' },
    'books.json': { schema_version: 2, sections: [
      { label: 'Physical books', books: [], simultaneous_groups: [] },
      { label: 'Digital books', books: [{ id: 'digital-1', title: 'Projection example', start_page: 1, end_page: 200, current_page: 80, baseline_schedule }], simultaneous_groups: [] },
      { label: 'Audiobooks', books: [], simultaneous_groups: [] },
    ] },
    'sessions.json': { schema_version: 2, sessions: { 'digital-1': Array.from({ length: 8 }, (_, i) => ({
      id: `s-${i}`, date: `2026-09-${23 + i}`, current_page: (i + 1) * 10, pages_read: 10,
    })) } },
  };
  const files = Object.entries(data).map(([name, value]) => ({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) }));
  const hashes = Object.fromEntries(files.map(({ name, buffer }) => [name, createHash('sha256').update(buffer).digest('hex')]));
  files.push({ name: 'manifest.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
    schema_version: 2, revision: 1, last_modified: '2026-10-01', modified_by: 'test', files: hashes,
  })) });
  await page.goto('./');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Bundle files').setInputFiles(files);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Import bundle' }).click();
  await expect(page.locator('#source-status')).toHaveText('JSON loaded in this browser. Transfers are manual.');
  const storage = () => page.evaluate(() => ({ bundle: localStorage.getItem('reading-plan-bundle-v1'), schedule: localStorage.getItem('reading-plan-schedule-v1') }));
  const original = await storage();
  await page.getByRole('button', { name: 'Charts', exact: true }).click();
  await openChartPanel(page, 'projection');
  const legend = page.locator('#chart-forecast');
  await expect(legend).toContainText('Projection · est. end date: 13/10');
  await expect(legend).toContainText('Estimated finish range: 13/10–13/10');
  await expect(legend).toContainText('Limited history');
  await expect(legend).toContainText('201 sampled paths');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  const panel = page.locator('#metrics-panel');
  await expect(panel.locator('.metrics-callout')).toContainText('Forecast deadline risk: Projection example');
  await panel.getByRole('tab', { name: 'Forecast' }).click();
  await expect(panel.locator('.forecast-summary b').first()).toHaveText('Oct 13');
  await expect(panel.getByRole('spinbutton')).toHaveValue('10');
  await panel.getByRole('spinbutton').fill('20');
  await expect(panel.locator('.forecast-summary b').first()).toHaveText('Oct 7');
  await expect(panel.locator('.forecast-comparison')).toHaveText('My pace → What if');
  await expect(page.locator('[data-series="trial"]')).toHaveCount(1);
  await panel.getByRole('tab', { name: 'Timeline' }).click();
  await expect(panel.locator('.metrics-deadlines')).toContainText('Baseline Oct 2 · predicted Oct 13 · P10–P90 Oct 13');
  await expect(panel.locator('.metrics-predicted-finish')).toHaveAttribute('title', 'Predicted finish Oct 13');
  await panel.getByRole('tab', { name: 'Overview' }).click();
  await expect(panel.locator('.metrics-callout')).toContainText('Forecast deadline risk');
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await page.getByRole('button', { name: 'Historical data', exact: true }).click();
  await expect(page.locator('#current-schedule-revisions')).toBeVisible();
  expect(await storage()).toEqual(original);
  const stored = JSON.parse(original.bundle);
  expect(stored['books.json']).toBe(files[1].buffer.toString('base64'));
  expect(stored['sessions.json']).toBe(files[2].buffer.toString('base64'));
});
