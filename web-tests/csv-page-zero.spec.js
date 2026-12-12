const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const raw = (page) => page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'));
const read = (page) => page.evaluate(() => readBundleFiles());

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
