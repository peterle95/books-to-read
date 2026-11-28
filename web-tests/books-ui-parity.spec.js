const { test, expect } = require('@playwright/test');
const { chooseDate } = require('./calendar-helper');
const { createHash } = require('node:crypto');

async function openBooks(page) {
  await page.goto('./');
  const files = await page.evaluate(() => {
    const sections = ReadingQuarter.blankSections();
    sections[0].books = ['First', 'Second'].map((title, index) => ({ ...ReadingQuarter.newBook('Physical books', title, 1, 100), id: title.toLowerCase(), number: index + 1 }));
    sections[1].books = [{ ...ReadingQuarter.newBook('Digital books', 'Digital', 1, 50), id: 'digital', number: 1 }];
    sections[2].books = [{ ...ReadingQuarter.newBook('Audiobooks', 'Audio', 0, 3630), id: 'audio', number: 1 }];
    return {
      'plan.json': { schema_version: 2, start_date: '2030-01-01', end_date: '2030-03-31', end_label: 'Quarter end', rest_days: [], stats_options: { book_counts: true, page_share: true, average_pages: true, reading_period: true, pace_driver: true } },
      'books.json': { schema_version: 2, sections, planned_quarter: null },
      'sessions.json': { schema_version: 2, sessions: Object.fromEntries(sections.flatMap((section) => section.books.map((book) => [book.id, []]))) },
    };
  });
  const payloads = Object.entries(files).map(([name, value]) => ({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) }));
  payloads.push({ name: 'manifest.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ schema_version: 2, revision: 1, last_modified: '2026-11-01', modified_by: 'fixture', files: Object.fromEntries(payloads.map(({ name, buffer }) => [name, createHash('sha256').update(buffer).digest('hex')])) })) });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Bundle files').setInputFiles(payloads);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Import bundle', exact: true }).click();
  await expect(page.locator('#source-status')).toHaveText('JSON loaded in this browser. Transfers are manual.');
  await page.getByRole('button', { name: 'Books', exact: true }).click();
}
const { settle, lane, detail, showFormat, openBook, startAdding, fillBook, saveDetail, addBook, arrange } = require('./books-helper');
const FORMATS = ['Physical books', 'Digital books', 'Audiobooks'];

for (const audio of [false, true]) {
  for (const action of ['Add', 'Replace', 'Insert Before']) {
    test(`${audio ? 'audio' : 'page'} ${action} uses native blank defaults and rejects invalid typed ranges atomically`, async ({ page }) => {
      await openBooks(page);
      const index = audio ? 2 : 0;
      const format = audio ? 'Audiobooks' : 'Physical books';
      const title = audio ? 'Audio' : 'Second';
      if (action === 'Replace') {
        await openBook(page, title);
        await page.locator('#complete-book').click();
        await expect(page.locator('#book-detail-status')).toBeEmpty();
        await expect(page.locator('#complete-book')).toBeHidden();
        await settle(page);
      } else if (action === 'Insert Before') {
        await (await arrange(page, format)).getByRole('button', { name: `Insert before ${title}`, exact: true }).click();
        await expect(page.locator('#book-detail-note')).toHaveText(`Will be inserted before “${title}”.`);
      } else {
        await startAdding(page, format);
        await expect(page.locator('#book-detail-note')).toHaveText(`Will be added at the end of ${format}.`);
      }
      const submit = detail(page).getByRole('button', { name: action === 'Replace' ? 'Save' : 'Add book', exact: true });
      const snapshot = () => page.evaluate(() => readBundleFiles());
      const before = await snapshot();
      const raw = await page.evaluate(() => localStorage.getItem(bundleKey));
      const fields = page.locator('#book-form');
      const fill = async (from, to) => {
        await fields.getByLabel('Title', { exact: true }).fill('   ');
        await fields.getByLabel(audio ? 'Start time' : 'Start page', { exact: true }).fill(from);
        await fields.getByLabel(audio ? 'End time' : 'End page', { exact: true }).fill(to);
      };
      const invalid = audio
        ? [['10', '0:30'], ['0:00', '30'], ['0:60', '1:00'], ['0:00', '0:00:60'], ['-1:00', '1:00'], ['0:20', '0:10'], ['0:00', 'oops']]
        : [['1.5', '100'], ['1', 'oops'], ['-1', '100'], ['10', '9'], ['1', '2147483648']];
      if (action !== 'Replace') invalid.push(['   ', '   ']);
      for (const [from, to] of invalid) {
        await fill(from, to);
        await submit.click();
        await expect(page.locator('#book-detail-status')).not.toBeEmpty();
        await expect(detail(page)).toBeVisible();
        expect(await page.evaluate(() => localStorage.getItem(bundleKey))).toBe(raw);
        await expect(fields.getByLabel('Title', { exact: true })).toHaveValue('   ');
        await expect(fields.getByLabel(audio ? 'Start time' : 'Start page', { exact: true })).toHaveValue(from);
        await expect(fields.getByLabel(audio ? 'End time' : 'End page', { exact: true })).toHaveValue(to);
      }
      // Replacement defaults both endpoints; new books still require an end.
      await fill('   ', action === 'Replace' ? '   ' : audio ? '0:1:2' : '10');
      await saveDetail(page);
      const after = await snapshot();
      const position = action === 'Add' ? before.books.sections[index].books.length : audio ? 0 : 1;
      const saved = after.books.sections[index].books[position];
      expect(saved.title).toBe(action === 'Replace' ? title : `Book ${position + 1}`);
      expect(saved[audio ? 'start_time_seconds' : 'start_page']).toBe(audio ? 0 : 1);
      expect(saved[audio ? 'end_time_seconds' : 'end_page']).toBe(action === 'Replace' ? audio ? 3630 : 100 : audio ? 62 : 10);
      if (action === 'Replace') {
        expect(saved).toEqual(before.books.sections[index].books[position]);
        expect(after.sessions).toEqual(before.sessions);
      } else {
        expect(saved.baseline_schedule).not.toBeNull();
        expect(after.books.sections[index].books.filter((book) => book.id !== saved.id)
          .map(({ baseline_schedule, ...book }) => book)).toEqual(before.books.sections[index].books
          .map(({ baseline_schedule, ...book }, offset) => ({ ...book, number: offset + 1 + (action === 'Insert Before' && offset >= position ? 1 : 0) })));
        expect(after.sessions.sessions[saved.id]).toEqual([]);
      }
      expect(after.books.sections.filter((section, offset) => offset !== index)).toEqual(before.books.sections.filter((section, offset) => offset !== index));
      expect(after.plan).toEqual(before.plan);
      expect(after.manifest.revision).toBe(before.manifest.revision + 1);
      await page.reload();
      expect((await snapshot()).books).toEqual(after.books);
      expect((await snapshot()).sessions).toEqual(after.sessions);
    });
  }
}

test('Books accepts native page zero and equal endpoints', async ({ page }) => {
  await openBooks(page);
  await addBook(page, 'Physical books', { title: 'Zero', from: '0', to: '0' });
  expect(await page.evaluate(() => readBundleFiles().books.sections[0].books.at(-1))).toMatchObject({ start_page: 0, end_page: 0, pages: 1 });
});

test('book detail returns focus to the card, add button or Today tile that opened it', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2030-01-01T12:00:00'));
  await openBooks(page);
  const raw = await page.evaluate(() => localStorage.getItem(bundleKey));
  const card = lane(page, 'Physical books').locator('[data-book-id="second"]');
  await card.click();
  await expect(page.locator('#book-title')).toHaveValue('Second');
  await expect(page.locator('#book-detail-title')).toHaveText('Second');
  await page.keyboard.press('Escape');
  await expect(detail(page)).toBeHidden();
  await expect(card).toBeFocused();
  const add = lane(page, 'Physical books').getByRole('button', { name: 'Add book to Physical books', exact: true });
  await add.click();
  await expect(page.locator('#book-title')).toBeFocused();
  await expect(page.locator('#complete-book')).toBeHidden();
  await expect(page.locator('#book-delete-area')).toBeHidden();
  await page.locator('#book-title').fill('Draft');
  await detail(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(add).toBeFocused();
  const tile = page.locator('#books-today-tiles [data-book-id="digital"]');
  await tile.click();
  await expect(page.locator('#book-title')).toHaveValue('Digital');
  await page.locator('#book-detail-back').click();
  await expect(tile).toBeFocused();
  expect(await page.evaluate(() => localStorage.getItem(bundleKey))).toBe(raw);
});

test('Books shows Today tiles, one timeline per format on desktop and a format switch on phones', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2030-01-01T12:00:00'));
  await openBooks(page);
  await expect(page.locator('#books-heading')).toHaveText('Books');
  await expect(page.locator('#books-today-tiles .books-tile')).toHaveCount(3);
  await expect(page.locator('#books-today-tiles .books-tile .t')).toHaveText(['First', 'Digital', 'Audio']);
  await expect(page.locator('#books-formats')).toBeHidden();
  for (const format of FORMATS) await expect(lane(page, format)).toBeVisible();
  await expect(lane(page, 'Physical books').locator('.books-card .t')).toHaveText(['First', 'Second']);
  await expect(lane(page, 'Physical books').locator('.books-when').first()).toHaveText('Now');
  await expect(lane(page, 'Physical books').locator('[data-book-id="first"] small')).toContainText('100 pages · ends ');

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('#books-formats')).toBeVisible();
  await expect(lane(page, 'Physical books')).toBeVisible();
  await expect(lane(page, 'Audiobooks')).toBeHidden();
  await showFormat(page, 'Audiobooks');
  await expect(page.getByRole('button', { name: 'Show Audiobooks', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(lane(page, 'Physical books')).toBeHidden();
  await openBook(page, 'Audio');
  await expect(page.getByLabel('Start time', { exact: true })).toHaveValue('0:00:00');
  await expect(page.getByLabel('End time', { exact: true })).toHaveValue('1:00:30');
  await page.keyboard.press('Escape');
  await startAdding(page, 'Audiobooks');
  await expect(page.getByLabel('Start time', { exact: true })).toHaveValue('0:00');
  await expect(page.getByLabel('End time', { exact: true })).toHaveValue('');
  await fillBook(page, { title: 'Audio copy', to: '1:00:30' });
  await saveDetail(page);
  expect(await page.evaluate(() => readBundleFiles().books.sections[2].books.map((book) => book.title))).toEqual(['Audio', 'Audio copy']);
  await expect(lane(page, 'Audiobooks').locator('.books-card .t')).toHaveText(['Audio', 'Audio copy']);
});

test('finished books stay reachable from a collapsed list per format', async ({ page }) => {
  await openBooks(page);
  await openBook(page, 'First');
  await page.locator('#complete-book').click();
  await expect(page.locator('#book-detail-status')).toBeEmpty();
  await settle(page);
  await expect(page.locator('#book-detail-stats')).toContainText('Finished');
  await page.locator('#book-detail-close').click();
  const physical = lane(page, 'Physical books');
  await expect(physical.locator('.books-card .t')).toHaveText(['Second']);
  const toggle = physical.getByRole('button', { name: '1 finished', exact: true });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(physical.getByRole('button', { name: '1 finished', exact: true })).toHaveAttribute('aria-expanded', 'true');
  await physical.getByRole('button', { name: '✓ First', exact: true }).click();
  await expect(page.locator('#book-title')).toHaveValue('First');
  await expect(page.locator('#complete-book')).toBeHidden();
  await expect(page.locator('#delete-book')).toBeVisible();
});

test('Books overrides apply on Save, keep fresh saved data and leave storage alone when only a date is rejected', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2030-01-01T12:00:00'));
  await openBooks(page);
  await openBook(page, 'First');
  const startField = detail(page).getByLabel('Start date override', { exact: true });
  const deadlineField = detail(page).getByLabel('Deadline override', { exact: true });
  await expect(page.locator('#clear-book-start')).toBeHidden();
  await expect(page.locator('#clear-book-deadline')).toBeHidden();
  await expect(startField.locator('xpath=..').locator('.book-date-hint')).toHaveText('Automatic · Jan 1');
  await expect(deadlineField.locator('xpath=..').locator('.book-date-hint')).toContainText('Automatic · ');
  // Simulate a saved change after the detail opened; a dates-only Save must not write the old snapshot.
  await page.evaluate(async () => {
    const current = readBundleFiles();
    current.books.sections[0].books[0].title = 'Fresh saved title';
    await writeBundleFiles({ 'books.json': current.books });
  });
  const snapshot = () => page.evaluate(() => readBundleFiles());
  const before = await snapshot();
  expect(before.books.sections[0].books[0].baseline_schedule).toBeNull();
  await chooseDate(page, startField, '2030-01-03');
  await expect(page.locator('#clear-book-start')).toBeVisible();
  await chooseDate(page, deadlineField, '2030-02-01');
  // Nothing is written until Save.
  expect((await snapshot()).encoded).toEqual(before.encoded);
  await saveDetail(page);
  const after = await snapshot();
  expect(after.books.sections[0].books[0]).toMatchObject({ title: 'Fresh saved title', start_page: 1, end_page: 100, start_date_override: '2030-01-03', deadline_override: '2030-02-01' });
  expect(after.books.sections[0].books[1]).toEqual(before.books.sections[0].books[1]);
  expect(after.books.sections.slice(1)).toEqual(before.books.sections.slice(1));
  expect(after.sessions).toEqual(before.sessions);
  expect(after.plan).toEqual(before.plan);
  await expect(lane(page, 'Physical books').locator('[data-book-id="first"] .books-due')).toHaveText('due Feb 1');

  await openBook(page, 'Fresh saved title');
  await expect(startField).toHaveValue('2030-01-03');
  await expect(deadlineField).toHaveValue('2030-02-01');
  const raw = await page.evaluate(() => localStorage.getItem(bundleKey));
  await chooseDate(page, startField, '2030-03-01');
  await detail(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('#book-detail-status')).toContainText('after the deadline');
  await expect(page.locator('#book-detail-status')).not.toContainText('saved');
  await expect(detail(page)).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem(bundleKey))).toBe(raw);
  await expect(startField).toHaveValue('2030-03-01');

  // A title edit saves even when a date is rejected, and the message says so.
  await page.locator('#book-title').fill('Renamed');
  await detail(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('#book-detail-status')).toHaveText(/^Title and pages saved\. .*after the deadline/);
  await settle(page);
  expect((await snapshot()).books.sections[0].books[0]).toMatchObject({ title: 'Renamed', start_date_override: '2030-01-03', deadline_override: '2030-02-01' });

  await page.locator('#clear-book-start').click();
  await expect(page.locator('#clear-book-start')).toBeHidden();
  await expect(startField).toHaveValue('');
  await page.locator('#clear-book-deadline').click();
  await expect(page.locator('#clear-book-deadline')).toBeHidden();
  await saveDetail(page);
  await page.reload();
  await page.getByRole('button', { name: 'Books', exact: true }).click();
  await openBook(page, 'Renamed');
  await expect(startField).toHaveValue('');
  await expect(deadlineField).toHaveValue('');
  const saved = (await snapshot()).books.sections[0].books[0];
  expect(saved).toMatchObject({ start_date_override: null, deadline_override: null });
  expect(saved.baseline_schedule.start_date).toBe('2030-01-01');
  expect(saved.baseline_schedule.deadline).toBe('2030-03-31');
});

test('a deadline override schedules an imported book without rewriting other books', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2030-01-01T12:00:00'));
  await openBooks(page);
  await openBook(page, 'First');
  const snapshot = () => page.evaluate(() => readBundleFiles());
  const before = await snapshot();
  await chooseDate(page, detail(page).getByLabel('Deadline override', { exact: true }), '2030-02-01');
  await saveDetail(page);
  const after = await snapshot();
  expect(after.books.sections[0].books[0]).toMatchObject({
    deadline_override: '2030-02-01',
    baseline_schedule: { start_date: '2030-01-01', deadline: '2030-02-01' },
  });
  expect(after.books.sections[0].books[1]).toEqual(before.books.sections[0].books[1]);
  expect(after.books.sections.slice(1)).toEqual(before.books.sections.slice(1));
  expect(after.encoded['sessions.json']).toBe(before.encoded['sessions.json']);
  expect(after.manifest.revision).toBe(before.manifest.revision + 1);
});
