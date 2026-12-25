const { test, expect } = require('@playwright/test');
const { chooseDate } = require('./calendar-helper');
const { confirmBundleImport } = require('./bundle-helper');
const { addBook, arrange, openBook, saveDetail } = require('./books-helper');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { writeFixtureBundle, setFixtureTime, sha256 } = require('./fixture-bundle');
const { readBackup } = require('./backup-helper');

const names = ['plan.json', 'books.json', 'sessions.json', 'manifest.json'];
const tab = (page, name) => page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name, exact: true }).click();
const editBook = openBook;
async function withPlan(page, run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-release-'));
  try {
    await setFixtureTime(page);
    writeFixtureBundle('empty-quarter', directory);
    await page.goto('./');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByLabel('Bundle files').setInputFiles(names.map((name) => path.join(directory, name)));
    await confirmBundleImport(page);
    await run(directory);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function downloadBackup(page) {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export bundle ZIP' }).click();
  const files = readBackup(await (await download).path());
  const plan = JSON.parse(Buffer.from(files['plan.json']));
  const books = JSON.parse(Buffer.from(files['books.json']));
  const { sessions } = JSON.parse(Buffer.from(files['sessions.json']));
  return { files, plan, books, sessions };
}

async function backupFromSessionSettings(page) {
  await page.getByRole('button', { name: 'Session', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  return downloadBackup(page);
}

test('saved web plan dates and rest days are included in the backup', async ({ page }) => {
  await withPlan(page, async () => {
    await tab(page, 'Plan');
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'New plan', exact: true }).click();
    await page.getByLabel('Start date', { exact: true }).fill('2026-10-01');
    await page.getByLabel('Finish date', { exact: true }).fill('2026-12-20');
    await page.getByRole('button', { name: 'Create plan' }).click();
    await expect(page.locator('#new-plan-status')).toBeEmpty();
    await page.waitForFunction(() => typeof bundleWritePending === 'undefined' || !bundleWritePending);
    await page.getByRole('button', { name: 'Rest days', exact: true }).click();
    const restDialog = page.locator('#rest-days-dialog');
    await chooseDate(page, restDialog.getByLabel('Rest-day start'), '2026-11-10');
    await chooseDate(page, restDialog.getByLabel('Rest-day end'), '2026-11-11');
    await restDialog.getByRole('button', { name: 'Add rest-day range' }).click();
    await expect(restDialog.locator('#rest-days-list')).toContainText('2026-11-10');
    await page.locator('#close-rest-days').click();
    await page.reload();
    await tab(page, 'Plan');
    await expect(page.locator('#plan-period-dates')).toHaveText('Oct 1 – Dec 20');
    const { plan } = await backupFromSessionSettings(page);
    expect(plan).toMatchObject({
      end_date: '2026-12-20', rest_days: [{ start_date: '2026-11-10', end_date: '2026-11-11' }],
    });
  });
});

test('books in all formats can be created and edited offline, then exported', async ({ page, context }) => {
  await withPlan(page, async () => {
    await tab(page, 'Books');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await context.setOffline(true);
    for (const [format, title, from, to] of [
      ['Physical books', 'Paper', '1', '100'], ['Digital books', 'Digital', '10', '60'], ['Audiobooks', 'Audio', '0:00', '1:00'],
    ]) {
      await addBook(page, format, { title, from, to });
    }
    await editBook(page, 'Paper');
    await page.locator('#book-title').fill('Paper revised');
    await saveDetail(page);
    await page.reload();
    await tab(page, 'Books');
    await editBook(page, 'Paper revised');
    await expect(page.locator('#book-title')).toHaveValue('Paper revised');
    await page.keyboard.press('Escape');
    await tab(page, 'Session');
    await page.getByRole('button', { name: 'Choose Audiobooks' }).click();
    await page.locator('#session-date').fill('2026-11-01');
    await page.getByLabel('Time left', { exact: true }).fill('3000');
    await page.getByRole('button', { name: 'Add session', exact: true }).click();
    await expect(page.getByTestId('editor-status')).toBeEmpty();
    await page.waitForFunction(() => typeof bundleWritePending === 'undefined' || !bundleWritePending);
    const { books, sessions } = await backupFromSessionSettings(page);
    const [paper, digital, audio] = books.sections.map((section) => section.books[0]);
    expect([paper.title, digital.title, audio.title]).toEqual(['Paper revised', 'Digital', 'Audio']);
    expect(digital.start_page).toBe(10);
    expect(audio).toMatchObject({ end_time_seconds: 3600, current_time_seconds: 600 });
    expect(sessions[audio.id][0].time_listened_seconds).toBe(600);
  });
});

test('positive imported chain mismatches self-heal and export canonical history', async ({ page }) => {
  await withPlan(page, async (directory) => {
    writeFixtureBundle('mismatched-history', directory);
    await page.getByLabel('Bundle files').setInputFiles(names.map((name) => path.join(directory, name)));
    await confirmBundleImport(page);
    await page.reload();
    await tab(page, 'Session');
    await page.getByRole('button', { name: 'Entries', exact: true }).click();
    await expect(page.getByRole('list', { name: 'Reading history', exact: true })).toContainText('contribution 20');
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    const { sessions } = await backupFromSessionSettings(page);
    expect(sessions.repair.map((session) => session.pages_read)).toEqual([10, 20]);
  });
});

test('import canonicalizes reversed history even when its contributions already match', async ({ page }) => {
  await withPlan(page, async (directory) => {
    const files = names.map((name) => path.join(directory, name));
    writeFixtureBundle('reversed-history', directory);
    await page.getByLabel('Bundle files').setInputFiles(files);
    await confirmBundleImport(page);
    const { sessions } = await downloadBackup(page);
    expect(sessions.ordered.map(({ current_page, pages_read }) => [current_page, pages_read])).toEqual([[10, 10], [30, 20]]);
  });
});

test('renaming imported books retains progress represented without a current-position field', async ({ page }) => {
  await withPlan(page, async (directory) => {
    writeFixtureBundle('implicit-progress', directory);
    await page.getByLabel('Bundle files').setInputFiles(names.map((name) => path.join(directory, name)));
    await confirmBundleImport(page);
    await tab(page, 'Books');
    for (const title of ['Implicit paper', 'Implicit audio']) {
      await editBook(page, title);
      await page.locator('#book-title').fill(`${title} revised`);
      await saveDetail(page);
    }
    await page.reload();
    const { books } = await backupFromSessionSettings(page);
    expect(books.sections[0].books[0]).toMatchObject({ title: 'Implicit paper revised', current_page: 40 });
    expect(books.sections[2].books[0]).toMatchObject({ title: 'Implicit audio revised', current_time_seconds: 600 });
  });
});

test('backdated history can be recorded, corrected and deleted without changing the baseline', async ({ page, context }) => {
  await withPlan(page, async () => {
    await tab(page, 'Books');
    await addBook(page, 'Physical books', { title: 'History', from: '1', to: '100' });
    const baseline = await page.evaluate(() => readBundleFiles().books.sections[0].books[0].baseline_schedule);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await context.setOffline(true);
    await tab(page, 'Session');
    for (const [date, position] of [['2026-11-02', '30'], ['2026-11-01', '10']]) {
      await page.locator('#session-date').fill(date);
      await page.getByLabel('Current page', { exact: true }).fill(position);
      await page.getByRole('button', { name: 'Add session', exact: true }).click();
      await expect(page.getByTestId('editor-status')).toBeEmpty();
      await page.waitForFunction(() => typeof bundleWritePending === 'undefined' || !bundleWritePending);
    }
    await page.getByRole('button', { name: 'Entries', exact: true }).click();
    await page.getByRole('button', { name: 'Edit session History 2026-11-01', exact: true }).click();
    await page.locator('#session-entry-position').fill('15');
    await page.locator('#session-entry-save').click();
    await expect(page.getByTestId('editor-status')).toBeEmpty();
    await page.waitForFunction(() => typeof bundleWritePending === 'undefined' || !bundleWritePending);
    await page.reload();
    await page.getByRole('button', { name: 'Entries', exact: true }).click();
    await expect(page.getByRole('list', { name: 'Reading history', exact: true })).toContainText('contribution 15');
    // Moving a later reading session behind the earlier one must not save partial progress.
    await page.getByRole('button', { name: 'Edit session History 2026-11-02', exact: true }).click();
    await page.locator('#session-entry-position').fill('5');
    await page.locator('#session-entry-save').click();
    await expect(page.getByTestId('editor-status')).toContainText('advance');
    await page.locator('#session-entry-cancel').click();
    await page.locator('#close-entries').click();
    const corrected = await backupFromSessionSettings(page);
    const book = corrected.books.sections[0].books[0];
    expect(book).toMatchObject({ current_page: 30, baseline_schedule: baseline });
    expect(corrected.sessions[book.id].map((session) => session.pages_read)).toEqual([15, 15]);
    await tab(page, 'Session');
    await page.getByRole('button', { name: 'Entries', exact: true }).click();
    await page.getByRole('button', { name: 'Delete session History 2026-11-01', exact: true }).click();
    await page.getByRole('dialog', { name: 'Delete entry?', exact: true }).getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.getByTestId('editor-status')).toBeEmpty();
    await page.waitForFunction(() => typeof bundleWritePending === 'undefined' || !bundleWritePending);
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    const deleted = await backupFromSessionSettings(page);
    expect(deleted.books.sections[0].books[0].current_page).toBe(30);
    expect(deleted.books.sections[0].books[0].baseline_schedule).toEqual(baseline);
    expect(deleted.sessions[book.id].filter((session) => !session.deleted).map((session) => session.pages_read)).toEqual([30]);
    expect(deleted.sessions[book.id].filter((session) => session.deleted)).toHaveLength(1);
  });
});

test('a desktop fixture imports, exports and restores without losing history', async ({ page }) => {
  await withPlan(page, async (directory) => {
    const source = path.join(directory, 'source');
    writeFixtureBundle('history-transfer', source);
    const original = Object.fromEntries(names.map((name) => [name, fs.readFileSync(path.join(source, name))]));
    const expectedBooks = JSON.parse(original['books.json']);
    const expectedSessions = JSON.parse(original['sessions.json']).sessions;
    const [first, companion] = expectedBooks.sections[0].books;
    first.page_density = 'light';
    companion.page_density = 'dense';
    const booksBytes = Buffer.from(JSON.stringify(expectedBooks));
    const manifest = JSON.parse(original['manifest.json']);
    manifest.files['books.json'] = sha256(booksBytes);
    const input = { ...original, 'books.json': booksBytes, 'manifest.json': Buffer.from(JSON.stringify(manifest)) };
    expect(expectedBooks.sections.flatMap((section) => section.books)).toHaveLength(6);
    expect(Object.values(expectedSessions).flat()).toHaveLength(4);
    await page.getByLabel('Bundle files').setInputFiles(names.map((name) => ({ name, mimeType: 'application/json', buffer: input[name] })));
    await confirmBundleImport(page);
    await expect(page.locator('#source-status')).toHaveText('JSON loaded in this browser. Transfers are manual.');
    await tab(page, 'Books');
    await editBook(page, first.title);
    await page.locator('#book-title').fill(`${first.title} — web transfer check`);
    await saveDetail(page);
    const backup = await backupFromSessionSettings(page);
    const revised = `${first.title} — web transfer check`;
    first.title = revised;
    expect(backup.books).toEqual(expectedBooks);
    expect(backup.sessions).toEqual(expectedSessions);
    expect(backup.plan).toEqual(JSON.parse(original['plan.json']));
    // Replace the current data before restoring so a no-op cannot pass.
    await page.getByLabel('Bundle files').setInputFiles(names.map((name) => path.join(directory, name)));
    await confirmBundleImport(page);
    expect(await page.evaluate(() => readBundleFiles().books.sections[0].books)).toEqual([]);
    await page.getByLabel('Bundle files').setInputFiles(names.map((name) => ({
      name, mimeType: 'application/json', buffer: Buffer.from(backup.files[name]),
    })));
    await confirmBundleImport(page);
    const restored = await page.evaluate(() => readBundleFiles());
    expect(restored.books).toEqual(expectedBooks);
    expect(restored.sessions.sessions).toEqual(expectedSessions);
    await tab(page, 'Books');
    await editBook(page, revised);
    await expect(page.locator('#book-title')).toHaveValue(revised);
    for (const name of names) expect(fs.readFileSync(path.join(source, name))).toEqual(original[name]);
  });
});

test('clock input, start-date overrides, preserved summary settings and planned-book edits transfer', async ({ page }) => {
  await withPlan(page, async () => {
    await tab(page, 'Books');
    await addBook(page, 'Audiobooks', { title: 'Clock audio', from: '0:00', to: '2:00:30' });
    await editBook(page, 'Clock audio');
    await chooseDate(page, page.getByLabel('Start date override', { exact: true }), '2026-11-10');
    await saveDetail(page);
    await page.getByRole('button', { name: 'Session', exact: true }).click();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Save summary settings' })).toHaveCount(0);
    await tab(page, 'Plan');
    const [expectedStart, expectedEnd] = ['2027-01-01', '2027-03-31'];
    await page.getByRole('button', { name: 'Plan next quarter', exact: true }).click();
    await expect(page.locator('#quarter-dialog-heading')).toHaveText(`Next quarter — ${expectedStart} to ${expectedEnd}`);
    await page.locator('#quarter-dialog').getByRole('combobox', { name: 'Format', exact: true }).click();
    await page.getByRole('option', { name: 'Audiobooks', exact: true }).click();
    await page.locator('#quarter-title').fill('Next clock');
    await page.locator('#quarter-from').fill('0:00');
    await page.locator('#quarter-to').fill('1:00');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByRole('button', { name: 'Audiobooks — Next clock', exact: true }).click();
    await page.locator('#quarter-title').fill('Next revised');
    await page.getByRole('button', { name: 'Update selected', exact: true }).click();
    await page.locator('#save-quarter').click();
    await expect(page.locator('#planned-quarter-summary')).toContainText(`Queued: ${expectedStart} to ${expectedEnd}`);
    await page.reload();
    const { plan, books } = await backupFromSessionSettings(page);
    expect(books.sections[2].books[0]).toMatchObject({
      end_time_seconds: 7230, start_date_override: '2026-11-10', baseline_schedule: { start_date: '2026-11-10' },
    });
    expect(plan.stats_options).toEqual({
      book_counts: true, page_share: true, average_pages: true, reading_period: true, pace_driver: true,
    });
    expect(books.planned_quarter[0].start_date).toBe(expectedStart);
    expect(books.planned_quarter[0].sections[2].books[0]).toMatchObject({ title: 'Next revised', end_time_seconds: 3600 });
  });
});

test('desktop CSV imports and web CSV exports preserve ranges, groups, rest days and progress', async ({ page }) => {
  await withPlan(page, async (directory) => {
    const csv = path.join(__dirname, 'fixtures', 'transfer.csv');
    await page.getByLabel('CSV plan file').setInputFiles(csv);
    page.once('dialog', (dialog) => dialog.accept());
    const csvRevision = await page.evaluate(() => readBundleFiles()?.manifest.revision ?? -1);
    await page.getByRole('button', { name: 'Import CSV plan', exact: true }).click();
    await expect(page.getByTestId('csv-status')).toBeEmpty();
    await expect.poll(() => page.evaluate(() => readBundleFiles()?.manifest.revision)).toBeGreaterThan(csvRevision);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export CSV plan', exact: true }).click();
    const exported = path.join(directory, 'web.csv');
    await (await download).saveAs(exported);
    // Check the CSV itself so a matching import and export bug cannot hide data loss.
    const rows = fs.readFileSync(exported, 'utf8').split(/\r?\n/);
    expect(rows.slice(0, 4)).toEqual([
      '"Reading plan"', '"Start date","2026-10-01"', '"Quarter end","2026-12-31"', '"Rest days","2026-11-10/2026-11-11"',
    ]);
    expect(rows.slice(5)).toEqual([
      '"Physical books"', '"Daily pace",""', '"Simultaneous groups","1,2"',
      '"Book","Title","Start page","End page","Current page","Pages","Read pages"',
      '"1","Quoted, ""title""","5","104","20","100","16"',
      '"2","Companion","1","50","","50","0"',
      '', '"Digital books"', '"Daily pace",""', '"Simultaneous groups",""',
      '"Book","Title","Start page","End page","Current page","Pages","Read pages"',
      '"1","Digital","1","20","","20","0"',
      '', '"Audiobooks"', '"Daily pace",""', '"Simultaneous groups",""',
      '"Book","Title","Start time","End time","Remaining time","Duration"',
      '"1","Audio","0:00:00","2:00:30","1:50:30","2:00:30"',
    ]);
  });
});

test('charts default to unfinished reading, All includes finished books, and metrics have focused views', async ({ page }) => {
  await withPlan(page, async () => {
    await tab(page, 'Books');
    for (const title of ['Finished', 'Ongoing']) await addBook(page, 'Physical books', { title, from: '1', to: '100' });
    await tab(page, 'Session');
    for (const [title, position] of [['Finished', '100'], ['Ongoing', '30']]) {
      await page.getByRole('button', { name: `Choose book ${title}`, exact: true }).click();
      await page.locator('#session-date').fill('2026-11-01');
      await page.getByLabel('Current page', { exact: true }).fill(position);
      await page.getByRole('button', { name: 'Add session', exact: true }).click();
      await expect(page.getByTestId('editor-status')).toBeEmpty();
      await page.waitForFunction(() => typeof bundleWritePending === 'undefined' || !bundleWritePending);
    }
    // The second book's baseline starts later: the mid-quarter adds schedule only the remaining days.
    const start = await page.evaluate(() => readBundleFiles().books.sections[0].books[1].baseline_schedule.start_date);
    await page.clock.setFixedTime(new Date(`${start}T12:00:00`));
    await tab(page, 'Charts');
    await expect(page.locator('#charts-all')).toHaveText('Reading Now');
    await openChartPanel(page, 'book');
    expect(await chartBookEntries(page)).toEqual({ entries: ['Physical books - 2. Ongoing'], current: 'Physical books - 2. Ongoing' });
    await expect(page.locator('#charts figure')).toHaveCount(1);
    await expect(page.getByRole('img', { name: 'Reading chart for Ongoing', exact: true })).toBeVisible();
    await expect(page.getByRole('img', { name: 'Reading chart for Finished', exact: true })).toHaveCount(0);
    await toggleChartAll(page);
    await expect(page.locator('#charts-all')).toHaveText('All');
    expect(await chartBookEntries(page)).toEqual({
      entries: ['Physical books - 1. Finished', 'Physical books - 2. Ongoing'], current: 'Physical books - 2. Ongoing' });
    await chartBookOption(page, 'Physical books', '1. Finished').click();
    await expect(page.getByRole('img', { name: 'Reading chart for Finished', exact: true })).toBeVisible();
    await expect(page.getByRole('img', { name: 'Reading chart for Ongoing', exact: true })).toHaveCount(0);
    await expect(page.locator('#charts figure')).toHaveCount(1);
    const metrics = page.locator('#metrics-panel');
    await expect(metrics.locator('.metrics-stats')).toContainText('70pages left');
    await metrics.getByRole('tab', { name: 'Forecast' }).click();
    await expect(metrics.locator('.forecast-row')).toHaveCount(2);
  });
});

test('book positions and deletion persist, while invalid range edits leave the saved book intact', async ({ page }) => {
  await withPlan(page, async () => {
    await tab(page, 'Books');
    for (const title of ['First', 'Second']) await addBook(page, 'Physical books', { title, from: '1', to: '50' });
    const physical = await arrange(page, 'Physical books');
    await physical.getByRole('button', { name: 'Move Second up', exact: true }).click();
    await expect(page.getByTestId('editor-status')).toBeEmpty();
    await page.waitForFunction(() => typeof bundleWritePending === 'undefined' || !bundleWritePending);
    const reordered = await backupFromSessionSettings(page);
    expect(reordered.books.sections[0].books.map((book) => book.title)).toEqual(['Second', 'First']);
    await tab(page, 'Books');
    await editBook(page, 'Second');
    await page.locator('#book-to').fill('0');
    await page.locator('#save-book').click();
    await expect(page.locator('#book-detail-status')).toContainText('valid whole-number range');
    await expect(page.locator('#book-detail')).toBeVisible();
    await page.reload();
    await tab(page, 'Books');
    await editBook(page, 'First');
    await page.getByRole('button', { name: 'Delete this book', exact: true }).click();
    await page.locator('#confirm-delete-book').click();
    await expect(page.locator('#book-detail')).toBeHidden();
    await expect(page.getByTestId('editor-status')).toBeEmpty();
    await page.waitForFunction(() => typeof bundleWritePending === 'undefined' || !bundleWritePending);
    const deleted = await backupFromSessionSettings(page);
    expect(deleted.books.sections[0].books).toEqual([expect.objectContaining({ title: 'Second', end_page: 50 })]);
  });
});
const { openChartPanel, chartBookOption, toggleChartAll, chartBookEntries } = require('./chart-menu-helpers');
