const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { writeFixtureBundle, setFixtureTime } = require('./fixture-bundle');

test('session targets use carry or unlogged progress, the saved window and reading days only', async ({ page }) => {
  await page.goto('./');
  const targets = await page.evaluate(() => {
    const today = '2026-12-18';
    const plan = { start_date: '2026-12-01', end_date: '2026-12-31',
      rest_days: [{ start_date: '2026-12-19', end_date: '2026-12-19' }] };
    const baseline_schedule = { start_date: today, deadline: '2026-12-28', daily_target: 2 };
    const target = (book, sessions, date = today) => {
      const label = 'Digital books';
      const books = { sections: [{ label, books: [{ id: 'book', start_page: 101, end_page: 200, baseline_schedule, ...book }] }] };
      return ReadingSchedule.sessionTarget(plan, books, label, 'book', date, today, sessions);
    };
    const carried = { carry_position: 110, current_page: 160 };
    const sessions = [
      { id: 'future', date: '2026-12-20', current_page: 160 },
      { id: 'deleted', date: '2026-12-17', current_page: 130, deleted: true },
      { id: 'today', date: today, current_page: 120 },
    ];
    return {
      carried: [today, '2026-12-19', '2026-12-20', '2026-12-28'].map((date) => target(carried, sessions, date).value),
      past: target(carried, sessions, '2026-12-17'),
      imported: target({ current_page: 130 }, []),
    };
  });
  expect(targets.carried).toEqual(['119', '119', '128', '200']);
  expect(targets.past).toMatchObject({ value: '160', dailyPace: '4' });
  expect(targets.imported).toEqual({ value: '137', units: 37, completed: 30, dailyPace: '7' });
});

test('fallback windows respect overrides without shortening a sibling’s saved window', async ({ page }) => {
  await page.goto('./');
  const targets = await page.evaluate(() => {
    const today = '2026-12-18', label = 'Physical books';
    const plan = { start_date: today, end_date: '2026-12-27' };
    const books = { sections: [{ label, books: [
      { id: 'saved', start_page: 1, end_page: 100, current_page: 95, start_date_override: '2026-12-21',
        baseline_schedule: { start_date: '2026-12-21', deadline: plan.end_date, daily_target: 1 } },
      { id: 'next', start_page: 1, end_page: 100, deadline_override: '2026-12-20' },
    ] }] };
    return [ReadingSchedule.sessionTarget(plan, books, label, 'saved', '2026-12-21', today),
      ReadingSchedule.sessionTarget(plan, books, label, 'next', '2026-12-19', today)];
  });
  expect(targets).toMatchObject([{ value: '96', dailyPace: '1' }, { value: '50', dailyPace: '50' }]);
});

test('listening today changes the required pace but not the target time left', async ({ page }) => {
  await page.goto('./');
  const targets = await page.evaluate(() => {
    const today = '2026-12-18', label = 'Audiobooks';
    const plan = { start_date: today, end_date: '2026-12-27' };
    const book = { id: 'audio', start_time_seconds: 100, end_time_seconds: 1100, carry_position: 200,
      baseline_schedule: { start_date: today, deadline: plan.end_date, daily_target: 10 } };
    const sessions = [
      { id: 'yesterday', date: '2026-12-17', remaining_time_seconds: 700 },
      { id: 'today', date: today, remaining_time_seconds: 600 },
      { id: 'tomorrow', date: '2026-12-19', remaining_time_seconds: 500 },
    ];
    return sessions.map(({ remaining_time_seconds }, index) => {
      const books = { sections: [{ label, books: [{ ...book, remaining_time_seconds }] }] };
      return ReadingSchedule.sessionTarget(plan, books, label, book.id, today, today, sessions.slice(0, index + 1));
    });
  });
  expect(targets.map(({ value }) => value)).toEqual(['0:10:30', '0:10:30', '0:10:30']);
  expect(targets.map(({ completed }) => completed)).toEqual([300, 400, 400]);
  expect(targets[0].dailyPace).toBe('0:01:10');
  expect(targets[1].dailyPace).toBe('0:01');
  expect(targets[2].dailyPace).toBe('0:01');
});

test('rest-day dates hide session targets but keep reading-window books selectable', async ({ page }) => {
  const { plan, books, sessions } = structuredClone(require('./fixtures/synthetic-bundles.json')['session-targets']);
  Object.assign(books.sections[2].books[0], { current_time_seconds: 12, time_listened_seconds: 2, remaining_time_seconds: 6 });
  await setFixtureTime(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./');
  await page.evaluate((files) => writeBundleFiles(files), {
    'plan.json': { ...plan, rest_days: [{ start_date: '2026-11-25', end_date: '2026-11-26' }] },
    'books.json': books,
    'sessions.json': sessions,
  });
  await page.reload();

  await page.getByRole('button', { name: 'Charts', exact: true }).click();
  await page.locator('#chart-book-toggle').click();
  await expect(page.getByRole('button', { name: 'Reading Now', exact: true })).toBeVisible();
  await expect(page.locator('#chart-book-menu').getByRole('group', { name: 'Audiobooks' })
    .getByRole('button', { name: '1. Audio', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Session', exact: true }).click();

  const form = page.locator('#session-form');
  const restDay = form.getByText('Rest day', { exact: true });
  const date = form.getByLabel('Date', { exact: true });
  const target = form.getByText('Target page', { exact: true });
  const pace = form.getByText('Pages per day', { exact: true });
  const add = form.getByRole('button', { name: 'Add session', exact: true });
  const saved = (id) => page.evaluate((bookId) => readBundleFiles().sessions.sessions[bookId][0], id);

  await expect(date).toHaveValue('2026-11-25');
  await expect(restDay).toBeVisible();
  await expect(target).toBeHidden();
  await expect(pace).toBeHidden();
  await expect(page.getByRole('button', { name: 'All', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Choose Audiobooks' }).click();
  await expect(page.getByRole('button', { name: 'Choose book Audio', exact: true })).toBeVisible();
  await expect(add).toBeEnabled();
  await page.getByRole('button', { name: 'Choose Physical' }).click();
  await expect(add).toBeEnabled();
  await date.fill('2026-11-27');
  await expect(restDay).toBeHidden();
  await expect(target).toBeVisible();
  await expect(pace).toBeVisible();
  await date.fill('2026-11-26');
  await expect(restDay).toBeVisible();
  await form.getByLabel('Current page', { exact: true }).fill('3');
  await add.click();
  await expect.poll(() => saved('paper')).toMatchObject({ date: '2026-11-26', current_page: 3 });
  await expect(date).toHaveValue('2026-11-25');

  await page.getByRole('button', { name: 'Choose Audiobooks' }).click();
  await expect(restDay).toBeVisible();
  const audioTarget = form.getByText('Target time left', { exact: true });
  const audioPace = form.getByText('Time per day', { exact: true });
  await expect(audioTarget).toBeHidden();
  await expect(audioPace).toBeHidden();
  await date.fill('2026-11-27');
  await expect(restDay).toBeHidden();
  await expect(audioTarget).toBeVisible();
  await expect(audioPace).toBeVisible();
  await date.fill('2026-11-25');
  await form.getByLabel('Time left', { exact: true }).fill('5');
  await add.click();
  await expect.poll(() => saved('audio')).toMatchObject({ date: '2026-11-25', remaining_time_seconds: 5 });
});

test('session targets and completion track recorded, corrected and deleted progress in both formats', async ({ page }) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-session-parity-'));
  try {
    writeFixtureBundle('session-targets', directory);
    await setFixtureTime(page);
    await page.goto('./');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByLabel('Bundle files').setInputFiles(['plan.json', 'books.json', 'sessions.json', 'manifest.json'].map((name) => path.join(directory, name)));
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Import bundle' }).click();
    await expect(page.locator('#source-status')).toHaveText('JSON loaded in this browser. Transfers are manual.');
    await page.getByRole('button', { name: 'Session', exact: true }).click();
    const today = await page.evaluate(() => window.ReadingSchedule.today());
    const getBook = (id) => page.evaluate((bookId) => readBundleFiles().books.sections.flatMap((section) => section.books).find((book) => book.id === bookId), id);
    const bookInput = page.locator('#session-book');
    const position = page.locator('#session-position');
    const edit = async (id, date) => {
      await page.getByRole('button', { name: 'Entries', exact: true }).click();
      await page.locator('#entries-dialog').getByRole('combobox', { name: 'Book', exact: true }).click();
      await page.getByRole('option', { name: id === 'paper' ? 'Physical books - 1. Paper' : 'Audiobooks - 1. Audio', exact: true }).click();
      await page.getByRole('button', { name: `Edit session ${id === 'paper' ? 'Paper' : 'Audio'} ${date}` }).click();
    };
    const remove = async (id, date) => {
      await page.getByRole('button', { name: 'Entries', exact: true }).click();
      await page.locator('#entries-dialog').getByRole('combobox', { name: 'Book', exact: true }).click();
      await page.getByRole('option', { name: id === 'paper' ? 'Physical books - 1. Paper' : 'Audiobooks - 1. Audio', exact: true }).click();
      await page.getByRole('button', { name: `Delete session ${id === 'paper' ? 'Paper' : 'Audio'} ${date}` }).click();
      await page.getByRole('dialog', { name: 'Delete entry?', exact: true }).getByRole('button', { name: 'Delete', exact: true }).click();
      await page.getByRole('button', { name: 'Close', exact: true }).click();
    };

    await page.getByRole('button', { name: 'Choose book Paper' }).click();
    await expect(page.locator('#session-form')).toContainText(/Target page\s*2/);
    await expect(page.locator('#session-form')).toContainText(/Pages per day\s*2/);
    await position.fill('2');
    await page.getByRole('button', { name: 'Add session' }).click();
    await expect(page.getByTestId('editor-status')).toBeEmpty();
    await page.waitForFunction(() => typeof bundleWritePending === 'undefined' || !bundleWritePending);
    await expect(page.locator('#session-form')).toContainText(/Target page\s*2/);
    expect((await getBook('paper')).target_completed_date).toBe(today);

    await edit('paper', today);
    await page.locator('#session-entry-position').fill('1');
    await page.locator('#session-entry-save').click();
    expect((await getBook('paper')).target_completed_date).toBeNull();
    await page.locator('#close-entries').click();
    await edit('paper', today);
    await page.locator('#session-entry-position').fill('8');
    await page.locator('#session-entry-save').click();
    await page.locator('#close-entries').click();
    await expect(page.locator('#session-form')).toContainText(/Target page\s*2/);
    await remove('paper', today);
    expect((await getBook('paper')).current_page).toBeNull();

    const yesterday = await page.evaluate(() => window.ReadingSchedule.iso(window.ReadingSchedule.parseDate(window.ReadingSchedule.today()) - 1));
    await page.locator('#session-date').fill(yesterday);
    await expect(page.locator('#session-form')).toContainText(/Target page\s*1/);
    await position.fill('1');
    await page.getByRole('button', { name: 'Add session' }).click();
    expect((await getBook('paper')).target_completed_date).toBeNull();
    await remove('paper', yesterday);

    await page.getByRole('button', { name: 'Choose Audiobooks' }).click();
    await expect(bookInput).toHaveValue('audio');
    await expect(page.locator('#session-form')).toContainText(/Target time left\s*0:00:06/);
    await expect(page.locator('#session-form')).toContainText(/Time per day\s*0:00:02/);
    await position.fill('6');
    await page.getByRole('button', { name: 'Add session' }).click();
    expect((await getBook('audio')).target_completed_date).toBe(today);
    await remove('audio', today);
    expect((await getBook('audio')).target_completed_date).toBeNull();
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
