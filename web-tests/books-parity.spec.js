const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { arrange, openBook, fillBook, saveDetail, settle, detail } = require('./books-helper');
const { chooseDate } = require('./calendar-helper');

test('Books Arrange moves groups as blocks, never splits them, completes audio and round-trips', async ({ page }) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'books-parity-'));
  try {
    execFileSync('python', ['-c', `
import sys
from datetime import date, timedelta
from reading_plan import Book, BookSection, SummaryStatsOptions, write_json_bundle
today = date.today()
sections = [BookSection('Physical books', [Book(1, 'A', 1, 8, id='a'), Book(2, 'B', 1, 8, id='b'), Book(3, 'C', 1, 8, id='c')], [(1, 2)]),
            BookSection('Digital books', [Book(1, 'Digital', 1, 4, id='digital')], []),
            BookSection('Audiobooks', [Book(1, 'Audio', 0, 8, id='audio')], [])]
write_json_bundle(sys.argv[1], sections, today, today + timedelta(days=3), 'Quarter end', SummaryStatsOptions(True, True, True, True, True))
`, directory]);
    await page.goto('./');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByLabel('Bundle files').setInputFiles(['plan.json', 'books.json', 'sessions.json', 'manifest.json'].map((name) => path.join(directory, name)));
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Import bundle' }).click();
    await expect(page.locator('#source-status')).toHaveText('JSON loaded in this browser. Transfers are manual.');
    await page.getByRole('button', { name: 'Books', exact: true }).click();
    await expect(page.locator('.books-tile .t')).toHaveText(['A', 'B', 'Digital', 'Audio']);
    const snapshot = () => page.evaluate(() => readBundleFiles());
    const order = async () => (await snapshot()).books.sections[0].books.map((book) => book.id);
    const physical = await arrange(page, 'Physical books');
    // A group is never split: no insert point between A and B.
    await expect(physical.getByRole('button', { name: 'Insert before B', exact: true })).toHaveCount(0);
    await expect(physical.getByRole('button', { name: 'Move A up', exact: true })).toBeDisabled();
    await physical.getByRole('button', { name: 'Move B down', exact: true }).click();
    await expect(physical.locator('.books-arrange-row .t')).toHaveText(['C', 'A', 'B']);
    await settle(page);
    expect((await snapshot()).books.sections[0]).toMatchObject({ simultaneous_groups: [['a', 'b']] });
    expect(await order()).toEqual(['c', 'a', 'b']);
    await expect(physical.getByRole('button', { name: 'Move B down', exact: true })).toBeDisabled();
    await physical.getByRole('button', { name: 'Move A up', exact: true }).click();
    await expect(physical.locator('.books-arrange-row .t')).toHaveText(['A', 'B', 'C']);
    await settle(page);
    expect(await order()).toEqual(['a', 'b', 'c']);
    await openBook(page, 'Audio');
    await page.locator('#complete-book').click();
    await expect(page.locator('#book-detail-status')).toBeEmpty();
    await expect(page.locator('#complete-book')).toBeHidden();
    await settle(page);
    const data = await snapshot();
    expect(data.books.sections[2].books[0].remaining_time_seconds).toBe(0);
    expect(data.sessions.sessions.audio.at(-1)).toMatchObject({ remaining_time_seconds: 0, date: await page.evaluate(() => ReadingSchedule.today()) });
    await page.keyboard.press('Escape');
    await expect(detail(page)).toBeHidden();
    // Clearing Audiobooks groups leaves the Physical group alone.
    const audiobooks = await arrange(page, 'Audiobooks');
    await expect(audiobooks.getByRole('button', { name: 'Clear groups', exact: true })).toBeDisabled();
    expect((await snapshot()).books.sections[0].simultaneous_groups).toEqual([['a', 'b']]);
    await arrange(page, 'Physical books');
    await physical.getByRole('button', { name: 'Clear groups', exact: true }).click();
    await settle(page);
    expect((await snapshot()).books.sections[0].simultaneous_groups).toEqual([]);
    await physical.getByRole('button', { name: 'Insert before A', exact: true }).click();
    await fillBook(page, { title: 'First', from: '1', to: '5' });
    await saveDetail(page);
    expect((await order()).slice(1)).toEqual(['a', 'b', 'c']);
    await page.getByRole('button', { name: 'Session', exact: true }).click();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export bundle ZIP' }).click();
    const download = await downloadPromise;
    execFileSync('python', ['-c', 'import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])', await download.path(), directory]);
    await page.getByLabel('Bundle files').setInputFiles(['plan.json', 'books.json', 'sessions.json', 'manifest.json'].map((name) => path.join(directory, name)));
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Import bundle' }).click();
    expect((await snapshot()).books.sections[0].simultaneous_groups).toEqual([]);
    expect((await snapshot()).books.sections[0].books.map((book) => book.id).slice(1)).toEqual(['a', 'b', 'c']);
    expect((await snapshot()).sessions.sessions.audio.at(-1).remaining_time_seconds).toBe(0);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('today reading uses remaining work for three formats and skips rest days', async ({ page }) => {
  await page.goto('./');
  const result = await page.evaluate(() => {
    const plan = { start_date: '2026-01-01', end_date: '2026-01-04', rest_days: [{ start_date: '2026-01-02', end_date: '2026-01-02' }] };
    const books = { sections: ['Physical books', 'Digital books', 'Audiobooks'].map((label, index) => ({
      label, simultaneous_groups: [], books: [{ id: `book${index}`, title: label, start_page: 1, end_page: 3,
        start_time_seconds: 0, end_time_seconds: 9, current_page: null, current_time_seconds: null }],
    })) };
    return [1, 2, 3].map((day) => Object.fromEntries(books.sections.map((section) =>
      [section.label, ReadingSchedule.todayReading(plan, books, section.label, `2026-01-0${day}`)[section.books[0].id].value])));
  });
  expect(result[0]).toEqual({ 'Physical books': '1', 'Digital books': '1', Audiobooks: '0:00:03' });
  expect(result[1]).toEqual({ 'Physical books': '0', 'Digital books': '0', Audiobooks: '0:00' });
  expect(result[2]).toEqual({ 'Physical books': '2', 'Digital books': '2', Audiobooks: '0:00:05' });
});

test('Today cards match the Session page pace without changing the Today list', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-01-01T12:00:00'));
  await page.goto('./');
  await page.evaluate(async () => {
    const sections = ReadingQuarter.blankSections();
    const book = (label, id, pages, start_date, deadline, number) => ({
      ...ReadingQuarter.newBook(label, id, 1, pages), id, number,
      baseline_schedule: { start_date, deadline, daily_target: 7 },
    });
    sections[0].books = [
      book('Physical books', 'Exact', 400, '2026-01-02', '2026-04-11', 1),
      book('Physical books', 'Just over', 401, '2026-01-02', '2026-04-11', 2),
    ];
    sections[0].simultaneous_groups = [['Exact', 'Just over']];
    sections[1].books = [
      book('Digital books', 'Design apps', 153, '2026-01-01', '2026-02-03', 1),
      book('Digital books', 'Later', 447, '2026-02-04', '2026-04-11', 2),
    ];
    await writeBundleFiles({
      'plan.json': { schema_version: 2, start_date: '2026-01-01', end_date: '2026-04-11', end_label: 'Target finish date', rest_days: [] },
      'books.json': { schema_version: 2, sections, planned_quarter: null },
      'sessions.json': { schema_version: 2, sessions: Object.fromEntries(sections.flatMap(({ books }) => books.map(({ id }) => [id, []]))) },
    });
  });
  await page.reload();
  const tab = (name) => page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name, exact: true }).click();
  await tab('Books');
  const tiles = page.locator('#books-today-tiles button');
  await expect(tiles.locator('.t')).toHaveText(['Exact', 'Just over', 'Design apps']);
  await expect(tiles.locator('.today-pages strong')).toHaveText(['4', '5', '5']);

  await tab('Session');
  const pace = page.locator('.session-metrics span').filter({ hasText: 'Pages per day' }).locator('strong');
  for (const [title, pages] of [['Exact', '4'], ['Just over', '5']]) {
    await page.getByRole('button', { name: `Choose book ${title}`, exact: true }).click();
    await expect(pace).toHaveText(pages);
  }
  await page.getByRole('button', { name: 'Choose Digital books', exact: true }).click();
  await expect(pace).toHaveText('5');

  await tab('Plan');
  await page.getByRole('button', { name: 'Reading schedule', exact: true }).click();
  const row = page.locator('#schedule-rows tr').filter({ has: page.getByRole('cell', { name: 'Design apps', exact: true }) });
  await expect(row.locator('[data-label="Required now"]')).toHaveText('4.5');
});

test('a saved deadline passing does not break Today or unfilter the Session chooser', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-12T12:00:00'));
  await page.goto('./');
  await page.evaluate(async () => {
    const sections = ReadingQuarter.blankSections();
    const book = (section, id, title, size, start, end, overrides = {}) => ({
      ...ReadingQuarter.newBook(section.label, title, section.label === 'Audiobooks' ? 0 : 1, size),
      id, number: section.books.length + 1,
      baseline_schedule: { start_date: start, deadline: end, daily_target: 10 },
      ...overrides,
    });
    const [physical, digital, audio] = sections;
    physical.books.push(book(physical, 'finished', 'Finished', 100, '2026-11-01', '2026-12-11', {
      deadline_override: '2026-12-11', current_page: 100, pages_read: 100,
    }));
    physical.books.push(book(physical, 'current', 'Current', 92, '2026-12-08', '2026-12-18', {
      start_date_override: '2026-12-08', deadline_override: '2026-12-18', current_page: 64, pages_read: 64,
    }));
    physical.books.push(book(physical, 'starts-today', 'Starts today', 175, '2026-12-12', '2027-01-06', {
      start_date_override: '2026-12-12', deadline_override: '2027-01-06',
    }));
    physical.books.push(book(physical, 'later', 'Later', 200, '2027-01-07', '2027-01-31', {
      start_date_override: '2027-01-07',
    }));
    digital.books.push(book(digital, 'digital', 'Digital', 50, '2026-11-01', '2027-01-31'));
    audio.books.push(book(audio, 'audio', 'Audio', 3600, '2026-11-01', '2027-01-31'));
    await writeBundleFiles({
      'plan.json': { schema_version: 2, start_date: '2026-11-01', end_date: '2027-01-31', end_label: 'Target finish date', rest_days: [] },
      'books.json': { schema_version: 2, sections, planned_quarter: null },
      'sessions.json': { schema_version: 2, sessions: { finished: [], current: [], 'starts-today': [], later: [], digital: [], audio: [] } },
    });
  });
  await page.reload();
  const tab = (name) => page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name, exact: true }).click();
  await tab('Books');
  await expect(page.locator('.books-lane-error')).toHaveCount(0);
  await expect(page.locator('.books-tile .t')).toHaveText(['Current', 'Starts today', 'Digital', 'Audio']);
  await tab('Session');
  const all = page.locator('#session-all');
  const choices = page.locator('#session-books button');
  await expect(all).toHaveAttribute('aria-pressed', 'false');
  await expect(choices).toHaveText(['2. Current', '3. Starts today']);
  await all.click();
  await expect(choices).toHaveText(['1. Finished', '2. Current', '3. Starts today', '4. Later']);

  await tab('Books');
  await openBook(page, 'Current');
  const saved = await page.evaluate(() => localStorage.getItem(bundleKey));
  await chooseDate(page, page.getByLabel('Deadline override', { exact: true }), '2026-12-10');
  await detail(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('#book-detail-status')).toHaveText('A deadline override cannot be before today.');
  expect(await page.evaluate(() => localStorage.getItem(bundleKey))).toBe(saved);
});
