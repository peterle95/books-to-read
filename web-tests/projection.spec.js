const { test, expect } = require('@playwright/test');
const { createHash } = require('node:crypto');
const { openChartPanel } = require('./chart-menu-helpers');

test('category observations use completed days, zeros, rest days and 30-day recency weights', async ({ page }) => {
  await page.goto('./');
  const result = await page.evaluate(() => {
    const { model, flatObservedPace } = window.ReadingProjection;
    const { parseDate, iso } = window.ReadingSchedule;
    const today = '2026-10-01', day = parseDate(today);
    const section = { label: 'Physical books', audio: false, groups: [], books: [
      { id: 'new', number: 1, total: 10000, completed: 0, remaining: 10000 },
    ] };
    const row = (offset, amount, extra = {}) => ({ format: section.label, book_id: 'removed', date: iso(day + offset), pages_read: amount, ...extra });
    const run = (sessions, restDays = []) => {
      const forecast = model({ sections: [section], sessions, today, restDays }).formats[0];
      const observed = flatObservedPace(forecast, { startDate: today, restDays }, today, forecast.books[0].horizon).get('new');
      return { pace: forecast.pace, count: forecast.observationDays, available: forecast.available,
        limitation: forecast.limitation, amounts: forecast.observations.map((item) => item.amount),
        weights: forecast.observations.map((item) => item.weight), fin: forecast.books[0].fin, flatFinish: observed.finish };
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
  expect(result.sparse.flatFinish).toBeNull();
  expect(result.seven.count).toBe(7);
  expect(result.seven.available).toBe(true);
  expect(result.seven.limitation).toContain('Limited history');
  expect(result.zero.available).toBe(false);
  expect(result.zero.flatFinish).toBeNull();
  expect(result.zero.limitation).toBe('Not enough reading progress');
  expect(result.todayOnly.count).toBe(0);
  expect(result.deletedOnly.count).toBe(0);
});

test('one category capacity serves the queue and splits equally within simultaneous groups without pooling formats', async ({ page }) => {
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
    sessions.push(...Array.from({ length: 8 }, (_, i) => [
      { date: iso(day - 8 + i), format: 'Audiobooks', book_id: 'old-audio', time_listened_seconds: 60 },
      { date: iso(day - 8 + i), format: 'Digital books', pages_read: 15 },
    ]).flat());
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
  expect(small.days).toEqual([0, 0, 0, 5, 20, 20, 20]);
  expect(large.days).toEqual([0, 0, 0, 5, 20, 60, 60]);
  expect(last.days).toEqual([0, 0, 0, 0, 0, 0, 10]);
  expect(small.fin.likely - first.fin.likely).toBe(4);
  expect(large.fin.likely - first.fin.likely).toBe(8);
  expect(last.fin.likely - large.fin.likely).toBe(1);
  expect(digital.pace).toBeCloseTo(15, 12);
  expect(digital.days.slice(0, 3)).toEqual([0, 15, 30]);
  expect(audio.pace).toBeCloseTo(60, 12);
  expect(audio.days[1]).toBe(60);
  expect(audio.days[2]).toBe(120);
  expect(result.rest[0].fin.likely - first.fin.likely).toBe(2);
  expect(result.rest[0].days.slice(0, 3)).toEqual([10, 10, 10]);
  expect(result.future[0].fin.likely - first.fin.likely).toBe(2);
  expect(result.repeat).toEqual(result.books);
  expect(result.unchanged).toBe(true);
});

test('flat observed pace and every constant sampled path agree on group cascades', async ({ page }) => {
  await page.goto('./');
  const result = await page.evaluate(() => {
    const { model, flatObservedPace } = window.ReadingProjection, { parseDate, iso } = window.ReadingSchedule;
    const today = '2026-10-01', day = parseDate(today), state = { startDate: today, restDays: [] };
    const run = (pace, amounts, { completed = 0, label = 'Physical books', checkDay = 5 } = {}) => {
      const audio = label === 'Audiobooks';
      const books = amounts.map((remaining, i) => ({
        id: `${i}`, number: i + 1, total: Math.max(remaining, 0) + completed, completed, remaining,
      }));
      const sections = [{ label, audio, books, groups: [books.map((book) => book.number)] }];
      const sessions = Array.from({ length: 8 }, (_, i) => ({
        format: label, date: iso(day - 8 + i), [audio ? 'time_listened_seconds' : 'pages_read']: pace,
      }));
      const forecast = model({ sections, sessions, today });
      const observed = flatObservedPace(forecast.formats[0], state, today, forecast.horizon);
      return forecast.books.map((book) => {
        const row = observed.get(book.id);
        return {
          flat: row?.finish == null ? null : row.finish - day,
          sampled: Object.values(book.fin).map((finish) => finish === null ? null : finish - day),
          gain: row ? row.atDay(day + checkDay) - book.completed : null,
        };
      });
    };
    return {
      pair: run(14, [70, 210], { completed: 10 }),
      three: run(12, [240, 60, 120], { completed: 10 }),
      equal: run(14, [140, 140]),
      unstarted: run(14, [70, 210]),
      finished: run(14, [0, 210], { completed: 10 }),
      pastEnd: run(14, [-14, 210], { completed: 10 }),
      audio: run(140, [700, 2100], { completed: 100, label: 'Audiobooks' }),
      midDay: run(14, [3, 20], { checkDay: 1 }),
    };
  });
  const expected = (day, gain) => ({ flat: day, sampled: [day, day, day], gain });
  expect(result.pair).toEqual([expected(10, 35), expected(20, 35)]);
  expect(result.three).toEqual([expected(35, 20), expected(15, 20), expected(25, 20)]);
  expect(result.equal).toEqual([expected(20, 35), expected(20, 35)]);
  expect(result.unstarted).toEqual(result.pair);
  expect(result.finished).toEqual([{ flat: null, sampled: [0, 0, 0], gain: null }, expected(15, 70)]);
  expect(result.pastEnd).toEqual(result.finished);
  expect(result.audio).toEqual([expected(10, 350), expected(20, 350)]);
  expect(result.midDay).toEqual([expected(1, 3), expected(2, 11)]);
});

test('sampled audiobook groups finish at exact capacity crossings with fractional durations', async ({ page }) => {
  await page.goto('./');
  const cases = await page.evaluate(() => {
    const { model, flatObservedPace } = window.ReadingProjection, { parseDate, iso } = window.ReadingSchedule;
    const today = '2026-10-01', day = parseDate(today), state = { startDate: today, restDays: [] }, label = 'Audiobooks';
    const run = (amounts, groupSize, pace, expectedDay) => {
      const books = amounts.map((total, i) => ({ id: `${i}`, number: i + 1, total, completed: 0, remaining: total }));
      const sections = [{ label, audio: true, books, groups: [books.slice(0, groupSize).map((book) => book.number)] }];
      const sessions = Array.from({ length: 8 }, (_, i) => ({
        format: label, date: iso(day - 8 + i), time_listened_seconds: pace,
      }));
      const forecast = model({ sections, sessions, today });
      const observed = flatObservedPace(forecast.formats[0], state, today, forecast.horizon);
      return forecast.books.map((book) => ({
        flat: observed.get(book.id).finish - day,
        sampled: Object.values(book.fin).map((finish) => finish === null ? null : finish - day),
        progress: book.atDay(day + expectedDay),
      }));
    };
    return {
      last: run([100.1, 1699.9], 2, 600, 3)[1],
      queued: run([100.1, 1699.9, 600], 2, 600, 3).slice(1),
      tied: run([0.4, 299.8, 299.8], 3, 600, 1).slice(1),
      intermediate: run([0.4, 299.8, 1800], 3, 600, 1)[1],
      above: run([1, 3.0000000000000004, 10], 3, 7, 2)[1],
    };
  });
  const expected = (day, progress) => ({ flat: day, sampled: [day, day, day], progress });
  expect(cases.last).toEqual(expected(3, 1699.9));
  expect(cases.queued).toEqual([expected(3, 1699.9), expected(4, 0)]);
  expect(cases.tied).toEqual([expected(1, 299.8), expected(1, 299.8)]);
  expect(cases.intermediate).toEqual(expected(1, 299.8));
  expect(cases.above.sampled).toEqual([2, 2, 2]);
});

test('ungrouped and independently scheduled books follow plan order even when already started', async ({ page }) => {
  await page.goto('./');
  const result = await page.evaluate(() => {
    const { fromBundle, flatObservedPace } = window.ReadingProjection;
    const { parseDate, iso, sectionsFromBooksFile } = window.ReadingSchedule;
    const today = '2026-10-01', day = parseDate(today), state = { startDate: today, restDays: [] };
    const section = { label: 'Physical books', books: [
      { id: 'a', start_page: 1, end_page: 80, current_page: 10 },
      { id: 'b', start_page: 1, end_page: 220, current_page: 10 },
    ], simultaneous_groups: [] };
    const bundle = { books: { sections: [section] }, sessions: { a: Array.from({ length: 8 }, (_, i) =>
      ({ date: iso(day - 8 + i), pages_read: 14 })) } };
    const run = () => {
      const forecast = fromBundle({ bundle, sections: sectionsFromBooksFile(bundle.books), state, today });
      const observed = flatObservedPace(forecast.formats[0], state, today, forecast.horizon);
      return forecast.books.map((book) => [book.fin.likely - day, observed.get(book.id).finish - day, book.atDay(day + 1)]);
    };
    const ungrouped = run();
    section.simultaneous_groups = [['a', 'b']];
    const grouped = run();
    section.books[0].deadline_override = '2026-10-03';
    const deadlineOverride = run();
    delete section.books[0].deadline_override;
    section.books[0].start_date_override = '2026-10-03';
    const startOverride = run();
    section.books.push({ id: 'c', start_page: 1, end_page: 70 });
    section.simultaneous_groups = [['a', 'b', 'c']];
    const survivingGroup = run();
    section.books.pop();
    section.simultaneous_groups = [];
    section.books[0].current_page = null;
    section.books[0].end_page = 70;
    return { ungrouped, grouped, deadlineOverride, startOverride, survivingGroup, earlierUnstarted: run() };
  });
  expect(result.ungrouped).toEqual([[5, 5, 24], [20, 20, 10]]);
  expect(result.grouped).toEqual([[10, 10, 17], [20, 20, 17]]);
  expect(result.deadlineOverride).toEqual(result.ungrouped);
  expect(result.startOverride).toEqual(result.ungrouped);
  expect(result.survivingGroup).toEqual([[5, 5, 24], [25, 25, 10], [15, 15, 0]]);
  expect(result.earlierUnstarted).toEqual([[5, 5, 14], [20, 20, 10]]);
});

test('flat trial pace keeps proportional groups, same-day transitions, rest days and the horizon', async ({ page }) => {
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
    const sections = [{ label: 'Digital books', audio: false, groups: [[1, 2]], books: [
      { id: 'small', number: 1, total: 60, completed: 20, remaining: 40 },
      { id: 'large', number: 2, total: 140, completed: 20, remaining: 120 },
    ] }];
    const sessions = [{ format: 'Digital books', date: iso(day - 15), pages_read: 1000 },
      ...[1, 3, 5, 7, 9, 11, 13].map((offset) => ({ format: 'Digital books', date: iso(day - offset), pages_read: 20 }))];
    const run = () => model({ sections, sessions, today }).books.map((book) => {
      const crossing = (q) => {
        for (let d = day + 1; d <= parseDate(book.horizon); d++) if (book.atDay(d, q) === book.total) return d;
        return null;
      };
      return { fin: book.fin, total: book.total, crossings: [crossing(2), crossing(1), crossing(0)],
        band: [0, 1, 2].map((q) => Array.from({ length: 40 }, (_, i) => book.atDay(day + i, q))) };
    });
    return { first: run(), second: run() };
  });
  expect(result.second).toEqual(result.first);
  const [small, large] = result.first;
  for (const bound of ['early', 'likely', 'late']) expect(small.fin[bound]).toBeLessThan(large.fin[bound]);
  for (const { fin, crossings, band, total } of result.first) {
    expect(crossings).toEqual([fin.early, fin.likely, fin.late]);
    expect(fin.early).toBeLessThan(fin.likely);
    expect(fin.likely).toBeLessThan(fin.late);
    for (let i = 0; i < 40; i++) {
      expect(band[0][i]).toBeLessThanOrEqual(band[1][i]);
      expect(band[1][i]).toBeLessThanOrEqual(band[2][i]);
      for (const curve of band) {
        expect(curve[i]).toBeGreaterThanOrEqual(20);
        expect(curve[i]).toBeLessThanOrEqual(total);
        if (i) expect(curve[i]).toBeGreaterThanOrEqual(curve[i - 1]);
      }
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

test('historical group estimates stay independent of the shared What-if finish and never change imported data', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-10-01T12:00:00'));
  const baseline_schedule = { start_date: '2026-09-01', deadline: '2026-10-15', daily_target: 2 };
  const data = {
    'plan.json': { schema_version: 2, start_date: '2026-09-01', end_date: '2026-10-15', end_label: 'Quarter end' },
    'books.json': { schema_version: 2, sections: [
      { label: 'Physical books', books: [], simultaneous_groups: [] },
      { label: 'Digital books', books: [
        { id: 'digital-1', title: 'Projection example', start_page: 1, end_page: 120, current_page: 80, baseline_schedule },
        { id: 'digital-2', title: 'Group partner', start_page: 1, end_page: 160, baseline_schedule },
      ], simultaneous_groups: [['digital-1', 'digital-2']] },
      { label: 'Audiobooks', books: [], simultaneous_groups: [] },
    ] },
    'sessions.json': { schema_version: 2, sessions: { 'digital-1': Array.from({ length: 8 }, (_, i) => ({
      id: `s-${i}`, date: `2026-09-${23 + i}`, current_page: (i + 1) * 10, pages_read: 10,
    })), 'digital-2': [] } },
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
  await expect(legend).toContainText('Projection · est. end date: 09/10');
  await expect(legend).toContainText('Estimated finish range: 09/10–09/10');
  await expect(legend).toContainText('Limited history');
  await expect(legend).toContainText('201 sampled paths');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  const panel = page.locator('#metrics-panel');
  const callout = panel.locator('.metrics-callout > div');
  await expect(callout).toHaveText('Forecast deadline risk: Group partner.');
  await panel.getByRole('tab', { name: 'Forecast' }).click();
  const finish = (title) => panel.locator('.forecast-row').filter({ has: page.getByRole('heading', { name: title }) })
    .locator('.forecast-dates > div').filter({ has: page.getByText('Finish', { exact: true }) }).locator('strong time');
  await expect(finish('Projection example')).toHaveAttribute('datetime', '2026-10-09');
  await expect(finish('Group partner')).toHaveAttribute('datetime', '2026-10-21');
  await expect(panel.locator('.forecast-summary b').first()).toHaveText('Oct 21');
  await expect(panel.getByRole('spinbutton')).toHaveValue('10');
  await panel.getByRole('spinbutton').fill('20');
  await expect(finish('Projection example')).toHaveAttribute('datetime', '2026-10-11');
  await expect(finish('Group partner')).toHaveAttribute('datetime', '2026-10-11');
  await expect(panel.locator('.forecast-summary b').first()).toHaveText('Oct 11');
  await expect(panel.locator('.forecast-comparison')).toHaveText('My pace → What if');
  await expect(page.locator('[data-series="trial"]')).toHaveCount(1);
  await panel.getByRole('tab', { name: 'Timeline' }).click();
  await expect(panel.locator('.metrics-deadlines dd')).toHaveText([
    /^Baseline Oct 15 · predicted Oct 9 · P10–P90 Oct 9 ·/, /^Baseline Oct 15 · predicted Oct 21 · P10–P90 Oct 21 ·/,
  ]);
  await expect(panel.locator('.metrics-predicted-finish').first()).toHaveAttribute('title', 'Predicted finish Oct 9');
  await panel.getByRole('tab', { name: 'Overview' }).click();
  await expect(callout).toHaveText('Forecast deadline risk: Group partner.');
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await page.getByRole('button', { name: 'Historical data', exact: true }).click();
  await expect(page.locator('#current-schedule-revisions')).toBeVisible();
  expect(await storage()).toEqual(original);
  const stored = JSON.parse(original.bundle);
  expect(stored['books.json']).toBe(files[1].buffer.toString('base64'));
  expect(stored['sessions.json']).toBe(files[2].buffer.toString('base64'));
});
