const { test, expect } = require('@playwright/test');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const raw = (page) => page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'));
const read = (page) => page.evaluate(() => readBundleFiles());

// Bundle carrying one queued quarter starting 2027-07-01 (builder pattern
// copied from quarter-import-boundary.spec.js).
const queuedBundle = () => {
  const sections = ['Physical books', 'Digital books', 'Audiobooks'].map((label) => ({
    label, books: [], simultaneous_groups: [], baseline_needs_recalculation: false,
  }));
  const data = {
    'plan.json': { schema_version: 2, start_date: '2026-10-01', end_date: '2026-12-31', end_label: 'Target finish date', rest_days: [] },
    'books.json': { schema_version: 2, sections, planned_quarter: { start_date: '2027-07-01', end_date: '2027-09-30', sections } },
    'sessions.json': { schema_version: 2, sessions: {} },
  };
  const files = Object.entries(data).map(([name, value]) => ({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) }));
  files.push({ name: 'manifest.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
    schema_version: 2, revision: 1, last_modified: '2026-11-25', modified_by: 'fixture',
    files: Object.fromEntries(files.map(({ name, buffer }) => [name, createHash('sha256').update(buffer).digest('hex')])),
  })) });
  return files;
};

const csvPlan = (directory, name, end) => {
  const file = path.join(directory, name);
  fs.writeFileSync(file, [
    '"Reading plan"', '"Start date","2027-04-01"', `"Quarter end","${end}"`,
    '"Physical books"', '"Book","Title","Start page","End page","Current page","Pages","Read pages"',
    '1,"Queued overlap",1,100,"",100,0',
  ].join('\r\n'));
  return file;
};

test('page-zero physical and digital books survive CSV import, export and reimport', async ({ page }) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'csv-zero-'));
  try {
    await page.goto('./');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const desktop = path.join(__dirname, 'fixtures', 'page-zero.csv');
    await page.getByLabel('CSV plan file').setInputFiles(desktop);
    page.once('dialog', (dialog) => dialog.accept());
    const firstRevision = await page.evaluate(() => readBundleFiles()?.manifest.revision ?? -1);
    await page.getByRole('button', { name: 'Import CSV plan', exact: true }).click();
    await expect(page.getByTestId('csv-status')).toBeEmpty();
    await expect.poll(() => page.evaluate(() => readBundleFiles()?.manifest.revision)).toBeGreaterThan(firstRevision);
    const imported = await read(page);
    expect(imported.books.sections[0].books.map((book) => [book.title, book.start_page, book.end_page, book.pages])).toEqual([['Zero start paper', 0, 100, 101]]);
    expect(imported.books.sections[1].books.map((book) => [book.title, book.start_page, book.end_page, book.pages])).toEqual([['Zero start digital', 0, 0, 1]]);
    expect(imported.books.sections[0].books[0].current_page).toBe(10);

    await page.reload();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export CSV plan', exact: true }).click();
    const exported = path.join(directory, 'web.csv');
    await (await download).saveAs(exported);
    expect(fs.readFileSync(exported, 'utf8').split(/\r?\n/)).toEqual(expect.arrayContaining([
      '"1","Zero start paper","0","100","10","101","11"',
      '"1","Zero start digital","0","0","","1","0"',
    ]));

    // The app must accept the CSV it just wrote for a page-zero book.
    await page.getByLabel('CSV plan file').setInputFiles(exported);
    page.once('dialog', (dialog) => dialog.accept());
    const secondRevision = await page.evaluate(() => readBundleFiles().manifest.revision);
    await page.getByRole('button', { name: 'Import CSV plan', exact: true }).click();
    await expect(page.getByTestId('csv-status')).toBeEmpty();
    await expect.poll(() => page.evaluate(() => readBundleFiles()?.manifest.revision)).toBeGreaterThan(secondRevision);
    const reimported = await read(page);
    expect(reimported.books.sections[0].books.map((book) => [book.start_page, book.end_page, book.current_page, book.pages_read])).toEqual([[0, 100, 10, 11]]);
    expect(reimported.books.sections[1].books.map((book) => [book.start_page, book.end_page, book.current_page])).toEqual([[0, 0, null]]);

    // A negative or reversed range is still rejected and leaves the bundle untouched.
    const unchanged = await raw(page);
    const table = ['"Physical books"', '"Book","Title","Start page","End page","Current page","Pages","Read pages"'];
    const header = ['"Reading plan"', '"Start date","2026-10-01"', '"Quarter end","2026-12-31"'];
    const negative = path.join(directory, 'negative.csv');
    fs.writeFileSync(negative, [...header, ...table, '1,"Negative start",-5,10,"",16,0'].join('\r\n'));
    await page.getByLabel('CSV plan file').setInputFiles(negative);
    await page.getByRole('button', { name: 'Import CSV plan', exact: true }).click();
    await expect(page.getByTestId('csv-status')).toHaveText('CSV could not be imported: Use whole page numbers.');
    expect(await raw(page)).toBe(unchanged);
    const reversed = path.join(directory, 'reversed.csv');
    fs.writeFileSync(reversed, [...header, ...table, '1,"Reversed",20,10,"",1,0'].join('\r\n'));
    await page.getByLabel('CSV plan file').setInputFiles(reversed);
    await page.getByRole('button', { name: 'Import CSV plan', exact: true }).click();
    await expect(page.getByTestId('csv-status')).toHaveText('CSV could not be imported: Each book needs a title and valid range.');
    expect(await raw(page)).toBe(unchanged);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('CSV overlapping the queued quarter is rejected before confirmation', async ({ page }) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'csv-queued-'));
  try {
    let prompted = false;
    page.on('dialog', (dialog) => { prompted = true; dialog.accept(); });
    await page.clock.setFixedTime(new Date('2026-11-25T12:00:00Z'));
    await page.goto('./');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByLabel('Bundle files').setInputFiles(queuedBundle());
    await page.getByRole('button', { name: 'Import bundle' }).click();
    await expect.poll(() => page.evaluate(() => readBundleFiles()?.books.planned_quarter?.start_date)).toBe('2027-07-01');

    // Ends 2027-07-15, on/after the queued start: rejected with no prompt.
    const unchanged = await raw(page);
    prompted = false;
    await page.getByLabel('CSV plan file').setInputFiles(csvPlan(directory, 'overlap.csv', '2027-07-15'));
    await page.getByRole('button', { name: 'Import CSV plan', exact: true }).click();
    await expect(page.getByTestId('csv-status')).toContainText('queued quarter starting 2027-07-01');
    await expect(page.getByTestId('csv-status')).toContainText(/move or remove/i);
    expect(prompted).toBe(false);
    expect(await raw(page)).toBe(unchanged);

    // Ends 2027-06-30, before the queued start: prompt fires, import succeeds, queue retained.
    prompted = false;
    const revision = await page.evaluate(() => readBundleFiles().manifest.revision);
    await page.getByLabel('CSV plan file').setInputFiles(csvPlan(directory, 'ok.csv', '2027-06-30'));
    await page.getByRole('button', { name: 'Import CSV plan', exact: true }).click();
    await expect.poll(() => page.evaluate(() => readBundleFiles()?.manifest.revision)).toBeGreaterThan(revision);
    expect(prompted).toBe(true);
    await expect(page.getByTestId('csv-status')).toBeEmpty();
    const imported = await read(page);
    expect(imported.plan.end_date).toBe('2027-06-30');
    expect(imported.books.planned_quarter.start_date).toBe('2027-07-01');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
