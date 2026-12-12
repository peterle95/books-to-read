const { test, expect } = require('@playwright/test');
const { arrange, openBook, settle } = require('./books-helper');
const { chooseDate } = require('./calendar-helper');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { writeFixtureBundle } = require('./fixture-bundle');
const { schedules, scheduleDates, deadlineOverrides } = require('./fixtures/desktop-oracles.json');

const section = (label, books, groups = []) => ({ label, baseline_needs_recalculation: false, simultaneous_groups: groups, books });
const book = (id, title, startPage, endPage, currentPage) => ({
  id, number: 1, title, baseline_schedule: null, deadline_override: null, start_date_override: null, target_completed_date: null,
  start_page: startPage, end_page: endPage, current_page: currentPage,
  pages: endPage - startPage + 1, pages_read: currentPage == null ? 0 : currentPage - startPage + 1,
});
const audiobook = (id, title, duration, current) => ({
  id, number: 1, title, baseline_schedule: null, deadline_override: null, start_date_override: null, target_completed_date: null,
  start_time_seconds: 0, end_time_seconds: duration, current_time_seconds: current,
  duration_seconds: duration, time_listened_seconds: current, remaining_time_seconds: duration - current,
});
const booksFile = (sections) => ({ schema_version: 2, sections });

const reading = (id = 'reading', startPage, endPage, current) => book(id, 'Reading', startPage, endPage, current);

const cases = [
  {
    name: 'pages, seconds, finished and unstarted work',
    start: '2026-01-01', end: '2026-03-31', today: '2026-02-10', restDays: [],
    books: booksFile([
      section('Physical books', [reading('pages', 1, 100, 25), reading('fresh', 1, 50, null)]),
      section('Digital books', [reading('done', 1, 30, 30)]),
      section('Audiobooks', [audiobook('audio', 'Audio', 3600, 900)]),
    ]),
  },
  {
    name: 'overlapping rest days merge and only reduce pace',
    start: '2026-01-01', end: '2026-03-31', today: '2026-03-15',
    restDays: [
      { start_date: '2026-02-01', end_date: '2026-02-05' },
      { start_date: '2026-01-20', end_date: '2026-01-22' },
      { start_date: '2026-02-04', end_date: '2026-02-06' },
      { start_date: '2026-03-31', end_date: '2026-03-31' },
    ],
    books: booksFile([
      section('Physical books', [reading('pages', 1, 100, 25), reading('short', 1, 3, 2)]),
      section('Digital books', [reading('digital', 1, 40, 10)]),
      section('Audiobooks', [audiobook('audio', 'Audio', 7200, 1800)]),
    ]),
  },
  {
    name: 'simultaneous groups share a start and finish',
    start: '2026-01-01', end: '2026-03-31', today: '2026-02-01', restDays: [],
    books: booksFile([
      section('Physical books', [reading('first', 1, 60, 20), reading('companion', 1, 40, null), reading('later', 1, 50, null)], [['first', 'companion']]),
      section('Digital books', []),
      section('Audiobooks', []),
    ]),
  },
  {
    name: 'one-day plan and empty sections',
    start: '2026-05-01', end: '2026-05-01', today: '2026-05-01', restDays: [],
    books: booksFile([
      section('Physical books', [reading('small', 1, 10, null), reading('tiny', 1, 10, null)]),
      section('Digital books', []),
      section('Audiobooks', []),
    ]),
  },
  {
    name: 'today after the plan finish',
    start: '2026-01-01', end: '2026-03-31', today: '2026-06-01', restDays: [{ start_date: '2026-03-30', end_date: '2026-03-31' }],
    books: booksFile([
      section('Physical books', [reading('pages', 1, 100, 60)]),
      section('Digital books', []),
      section('Audiobooks', [audiobook('audio', 'Audio', 3600, 3600)]),
    ]),
  },
  {
    name: 'today before the plan starts',
    start: '2026-01-01', end: '2026-03-31', today: '2025-12-01', restDays: [{ start_date: '2026-01-01', end_date: '2026-01-03' }],
    books: booksFile([
      section('Physical books', [reading('pages', 1, 100, 10)]),
      section('Digital books', [reading('digital', 1, 80, 80)]),
      section('Audiobooks', [audiobook('audio', 'Audio', 1800, 0)]),
    ]),
  },
];

test('web scheduling agrees with the desktop calculation model', async ({ page }) => {
  await page.goto('./');
  for (const item of cases) {
    const actual = await page.evaluate((payload) => {
      const api = window.ReadingSchedule;
      const sections = api.sectionsFromBooksFile(payload.books);
      const baselines = api.calculateBaselines(sections, payload.start, payload.end, payload.restDays);
      const pace = api.requiredPace(sections, baselines, payload.today, payload.restDays);
      return Object.fromEntries(Object.entries(baselines).map(([id, value]) => [id, { ...value, required: pace[id] }]));
    }, item);
    expect(actual, item.name).toEqual(schedules[item.name]);
  }
});

test('schedule date domain and UTC day numbers match the desktop reference for early and boundary years', async ({ page }) => {
  await page.goto('./');
  const actual = await page.evaluate((dates) => dates.map((value) => {
    try { const day = ReadingSchedule.parseDate(value); return { iso: ReadingSchedule.iso(day), day }; }
    catch { return null; }
  }), Object.keys(scheduleDates));
  expect(actual).toEqual(Object.values(scheduleDates));
  expect(await page.evaluate(() => ReadingSchedule.availableReadingDays('0099-12-31', '0100-01-01', [])))
    .toEqual(['0099-12-31', '0100-01-01']);
});

test('imported baselines stay intact until a rest-day edit recalculates them', async ({ page }) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-schedule-'));
  const names = ['plan.json', 'books.json', 'sessions.json', 'manifest.json'];
  try {
    writeFixtureBundle('schedule-baselines', directory);
    const files = names.map((name) => ({ name, mimeType: 'application/json', buffer: fs.readFileSync(path.join(directory, name)) }));
    const row = (title) => page.locator('#schedule-rows tr').filter({ has: page.getByRole('cell', { name: title, exact: true }) });

    await page.goto('./');
    await page.getByRole('button', { name: 'Session', exact: true }).click();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByLabel('Bundle files').setInputFiles(files);
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Import bundle' }).click();
    await page.getByRole('button', { name: 'Plan', exact: true }).click();
    await expect(page.locator('#source-status')).toHaveText('JSON loaded in this browser. Transfers are manual.');
    await expect(page.getByTestId('schedule-status')).toBeEmpty();
    await page.getByRole('button', { name: 'Reading schedule', exact: true }).click();
    const storedBundle = await page.evaluate(() => readBundleFiles().encoded);
    for (const { name, buffer } of files) expect(Buffer.from(storedBundle[name], 'base64')).toEqual(buffer);

    await expect(row('First').locator('td').nth(2)).toHaveText('2026-01-01');
    await expect(row('First').locator('td').nth(3)).toHaveText('2026-02-14');
    await expect(row('First').locator('td').nth(4)).toHaveText('0.44');
    await expect(row('Second').locator('td').nth(2)).toHaveText('2026-02-15');
    await expect(row('Second').locator('td').nth(3)).toHaveText('2026-03-31');
    await expect(row('Audio').locator('td').nth(2)).toHaveText('2026-01-01');
    await expect(row('Audio').locator('td').nth(3)).toHaveText('2026-03-31');
    await expect(row('Audio').locator('td').nth(4)).toHaveText('40');

    await page.getByRole('navigation', { name: 'Plan sections' }).getByRole('button', { name: 'Plan', exact: true }).click();
    await page.getByRole('button', { name: 'Rest days', exact: true }).click();
    const restDialog = page.locator('#rest-days-dialog');
    await chooseDate(page, restDialog.getByLabel('Rest-day start'), '2026-02-01');
    await chooseDate(page, restDialog.getByLabel('Rest-day end'), '2026-02-02');
    await restDialog.getByRole('button', { name: 'Add rest-day range' }).click();
    await expect(restDialog.locator('#rest-days-list li')).toHaveText('2026-02-01 ? 2026-02-02 Remove');
    await page.locator('#close-rest-days').click();
    await page.getByRole('button', { name: 'Reading schedule', exact: true }).click();
    await expect(row('First').locator('td').nth(3)).toHaveText('2026-02-14');
    await expect(row('First').locator('td').nth(4)).toHaveText('0.47');

    await page.reload();
    await page.getByRole('button', { name: 'Plan', exact: true }).click();
    await page.getByRole('button', { name: 'Rest days', exact: true }).click();
    await expect(restDialog.locator('#rest-days-list li')).toHaveText('2026-02-01 ? 2026-02-02 Remove');
    await page.locator('#close-rest-days').click();
    await page.getByRole('button', { name: 'Reading schedule', exact: true }).click();
    await expect(row('Second').locator('td').nth(3)).toHaveText('2026-03-31');
    await expect(row('First').locator('td').nth(3)).toHaveText('2026-02-14');
    await expect(row('First').locator('td').nth(4)).toHaveText('0.47');

    // An older bundle without baselines gains them on the next scheduling edit.
    const books = JSON.parse(files[1].buffer.toString());
    for (const group of books.sections) for (const item of group.books) item.baseline_schedule = null;
    const manifest = JSON.parse(files[3].buffer.toString());
    const cleared = Buffer.from(JSON.stringify(books));
    manifest.files['books.json'] = createHash('sha256').update(cleared).digest('hex');
    await page.getByRole('button', { name: 'Session', exact: true }).click();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByLabel('Bundle files').setInputFiles([
      files[0],
      { ...files[1], buffer: cleared },
      files[2],
      { ...files[3], buffer: Buffer.from(JSON.stringify(manifest)) },
    ]);
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Import bundle' }).click();
    await page.getByRole('button', { name: 'Plan', exact: true }).click();
    await expect(page.getByTestId('schedule-status')).toHaveText(/No baseline schedule/);
    await page.getByRole('button', { name: 'Rest days', exact: true }).click();
    await chooseDate(page, restDialog.getByLabel('Rest-day start'), '2026-02-01');
    await chooseDate(page, restDialog.getByLabel('Rest-day end'), '2026-02-02');
    await restDialog.getByRole('button', { name: 'Add rest-day range' }).click();
    await expect(restDialog.locator('#rest-days-list li')).toHaveText('2026-02-01 ? 2026-02-02 Remove');
    await page.locator('#close-rest-days').click();
    await page.getByRole('button', { name: 'Reading schedule', exact: true }).click();
    await expect(row('First').locator('td').nth(3)).toHaveText('2026-02-14');
    await expect(row('First').locator('td').nth(4)).toHaveText('0.47');
    await expect(row('Second').locator('td').nth(3)).toHaveText('2026-03-31');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

const overridden = (book, deadline) => ({ ...book, deadline_override: deadline });

const overrideCases = [
  {
    name: 'a group member override detaches only that book',
    start: '2026-07-01', end: '2026-09-30', today: '2026-07-10', restDays: [],
    books: booksFile([
      section('Physical books', [
        overridden(reading('one', 1, 10, 5), '2026-08-01'),
        reading('two', 1, 20, null),
        reading('three', 1, 30, null),
      ], [['one', 'two', 'three']]),
      section('Digital books', []),
      section('Audiobooks', []),
    ]),
  },
  {
    name: 'overrides, groups and rest days in every unit',
    start: '2026-07-01', end: '2026-09-30', today: '2026-07-20',
    restDays: [
      { start_date: '2026-07-05', end_date: '2026-07-07' },
      { start_date: '2026-08-12', end_date: '2026-08-14' },
    ],
    books: booksFile([
      section('Physical books', [
        overridden(reading('first', 1, 40, 10), '2026-08-15'),
        reading('second', 1, 60, null),
      ], [['first', 'second']]),
      section('Digital books', [overridden(reading('digital', 1, 40, 40), '2026-09-01')]),
      section('Audiobooks', [overridden(audiobook('audio', 'Audio', 3600, 900), '2026-08-10')]),
    ]),
  },
  {
    name: 'an ungrouped override keeps the plan finish out of reach',
    start: '2026-07-01', end: '2026-07-10', today: '2026-07-02', restDays: [{ start_date: '2026-07-08', end_date: '2026-07-08' }],
    books: booksFile([
      section('Physical books', [reading('one', 1, 10, null), overridden(reading('two', 1, 90, null), '2026-07-10')]),
      section('Digital books', []),
      section('Audiobooks', []),
    ]),
  },
];

test('groups and deadline overrides agree with the desktop calculation model', async ({ page }) => {
  await page.goto('./');
  for (const item of overrideCases) {
    const actual = await page.evaluate((payload) => {
      const api = window.ReadingSchedule;
      const state = api.stateFromBundle({ start_date: payload.start, end_date: payload.end, rest_days: payload.restDays }, payload.books);
      const sections = api.withLocalSettings(api.sectionsFromBooksFile(payload.books), state.groups, state.overrides);
      const baselines = api.calculateBaselines(sections, payload.start, payload.end, payload.restDays);
      api.applyPersistedOverrides(sections, baselines, payload.end, payload.today, payload.restDays);
      const pace = api.requiredPace(sections, baselines, payload.today, payload.restDays);
      return Object.fromEntries(Object.entries(baselines).map(([id, value]) => [id, { ...value, required: pace[id] }]));
    }, item);
    expect(actual, item.name).toEqual(deadlineOverrides[item.name]);
  }
});

test('groups and deadline overrides can be planned, cleared and persist', async ({ page }) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-overrides-'));
  const names = ['plan.json', 'books.json', 'sessions.json', 'manifest.json'];
  try {
    writeFixtureBundle('schedule-overrides', directory);
    const files = names.map((name) => ({ name, mimeType: 'application/json', buffer: fs.readFileSync(path.join(directory, name)) }));
    const row = (title) => page.locator('#schedule-rows tr').filter({ has: page.getByRole('cell', { name: title, exact: true }) });
    const selectFirst = async () => {
      await page.getByRole('button', { name: 'Books', exact: true }).click();
      await openBook(page, 'First');
    };
    const showSchedule = async () => {
      await page.getByRole('button', { name: 'Plan', exact: true }).click();
      await page.getByRole('button', { name: 'Reading schedule', exact: true }).click();
    };

    await page.goto('./');
    await page.getByRole('button', { name: 'Session', exact: true }).click();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByLabel('Bundle files').setInputFiles(files);
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Import bundle' }).click();
    await page.getByRole('button', { name: 'Plan', exact: true }).click();
    await expect(page.getByTestId('schedule-status')).toBeEmpty();
    await page.getByRole('button', { name: 'Reading schedule', exact: true }).click();
    await expect(row('First').locator('td').nth(3)).toHaveText('2030-01-26');

    // Only neighbours can be linked, so a shared schedule is always consecutive.
    await page.getByRole('button', { name: 'Books', exact: true }).click();
    const physical = await arrange(page, 'Physical books');
    await expect(physical.getByRole('button', { name: /^Read First and Third together$/ })).toHaveCount(0);
    await physical.getByRole('button', { name: 'Read First and Second together', exact: true }).click();
    await expect(physical.getByRole('button', { name: 'Read First and Second together', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await settle(page);
    await page.getByRole('button', { name: 'Plan', exact: true }).click();
    await page.getByRole('button', { name: 'Reading schedule', exact: true }).click();
    await expect(page.getByLabel('Simultaneous groups').locator('li')).toHaveText('Physical books: First, Second');
    await expect(row('First').locator('td').nth(2)).toHaveText('2030-01-01');
    await expect(row('First').locator('td').nth(3)).toHaveText('2030-03-06');
    await expect(row('Second').locator('td').nth(2)).toHaveText('2030-01-01');
    await expect(row('Second').locator('td').nth(3)).toHaveText('2030-03-06');
    await expect(row('First').locator('td').nth(4)).toHaveText('0.31');
    await expect(row('Second').locator('td').nth(4)).toHaveText('0.46');
    await expect(row('Third').locator('td').nth(2)).toHaveText('2030-03-07');
    await expect(row('Third').locator('td').nth(4)).toHaveText('0.8');

    // A deadline override gives one book an independent schedule.
    await selectFirst();
    const deadline = page.getByLabel('Deadline override', { exact: true });
    // Dates apply on Save; a rejected date keeps the detail open with its reason.
    const save = page.locator('#save-book');
    const status = page.locator('#book-detail-status');
    await chooseDate(page, deadline, '2030-04-05');
    await save.click();
    await expect(status).toHaveText('A deadline override cannot be after the plan finish date.');
    await expect(page.locator('#book-detail')).toBeVisible();
    await chooseDate(page, deadline, '2030-02-14');
    await save.click();
    await expect(page.locator('#book-detail')).toBeHidden();
    await settle(page);
    await showSchedule();
    await expect(row('First').locator('td').nth(3)).toHaveText('2030-02-14');
    await expect(row('First').locator('td').nth(4)).toHaveText('0.44');
    await expect(row('Second').locator('td').nth(3)).toHaveText('2030-03-06');
    await expect(row('Third').locator('td').nth(3)).toHaveText('2030-03-31');

    await page.reload();
    await showSchedule();
    await expect(page.getByLabel('Simultaneous groups').locator('li')).toHaveText('Physical books: First, Second');
    await expect(row('First').locator('td').nth(3)).toHaveText('2030-02-14');

    // Clearing returns the book to the remaining group and leaves the rest alone.
    await selectFirst();
    await expect(deadline).toHaveValue('2030-02-14');
    await page.locator('#clear-book-deadline').click();
    await expect(deadline).toHaveValue('');
    await save.click();
    await expect(page.locator('#book-detail')).toBeHidden();
    await settle(page);
    await openBook(page, 'First');
    await expect(deadline).toHaveValue('');
    await page.keyboard.press('Escape');
    await showSchedule();
    await expect(row('First').locator('td').nth(3)).toHaveText('2030-03-06');
    await expect(row('Second').locator('td').nth(3)).toHaveText('2030-03-06');
    await expect(row('First').locator('td').nth(4)).toHaveText('0.31');
    await expect(row('Second').locator('td').nth(4)).toHaveText('0.46');
    await expect(row('Third').locator('td').nth(3)).toHaveText('2030-03-31');
    await expect(row('Third').locator('td').nth(4)).toHaveText('0.8');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
