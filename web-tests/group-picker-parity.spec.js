const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { arrange } = require('./books-helper');

test('Books Arrange links neighbours, splits and clears groups per format and survives export', async ({ page }) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'group-picker-'));
  const names = ['plan.json', 'books.json', 'sessions.json', 'manifest.json'];
  try {
    execFileSync('python', ['-c', `
import sys
from datetime import date
from reading_plan import Book, BookSection, SummaryStatsOptions, write_json_bundle
sections = [BookSection('Physical books', [Book(i+1, title, 1, 20, id=title.lower()) for i,title in enumerate('ABCDEF')], [(1,2),(3,4),(5,6)]),
            BookSection('Digital books', [Book(1,'Digital A',1,10,id='da'),Book(2,'Digital B',1,10,id='db')], [(1,2)]),
            BookSection('Audiobooks', [], [])]
write_json_bundle(sys.argv[1], sections, date(2030,1,1), date(2030,3,31), 'Quarter end', SummaryStatsOptions(False,False,False,False,False))
`, directory]);
    await page.goto('./');
    const importFiles = async () => {
      await page.getByRole('button', { name: 'Session', exact: true }).click();
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      await page.getByLabel('Bundle files').setInputFiles(names.map((name) => path.join(directory, name)));
      page.once('dialog', (dialog) => dialog.accept());
      await page.getByRole('button', { name: 'Import bundle', exact: true }).click();
      await expect(page.locator('#source-status')).toHaveText('JSON loaded in this browser. Transfers are manual.');
    };
    await importFiles();
    await page.getByRole('button', { name: 'Books', exact: true }).click();
    const raw = () => page.evaluate(() => localStorage.getItem(bundleKey));
    const snapshot = () => page.evaluate(() => readBundleFiles());
    const groups = async () => (await snapshot()).books.sections[0].simultaneous_groups;
    const physical = await arrange(page, 'Physical books');
    const link = (first, second) => physical.getByRole('button', { name: `Read ${first} and ${second} together`, exact: true });
    for (const [first, second, linked] of [['A', 'B', true], ['B', 'C', false], ['C', 'D', true], ['D', 'E', false], ['E', 'F', true]]) {
      await expect(link(first, second)).toHaveAttribute('aria-pressed', String(linked));
    }
    // An insert point inside a group would split it, so only group edges offer one.
    await expect(physical.getByRole('button', { name: 'Insert before B', exact: true })).toHaveCount(0);
    await expect(physical.getByRole('button', { name: 'Insert before C', exact: true })).toHaveCount(1);
    const before = await snapshot();
    await link('A', 'B').click();
    await expect(link('A', 'B')).toHaveAttribute('aria-pressed', 'false');
    await expect(link('A', 'B')).toBeFocused();
    expect(await groups()).toEqual([['c', 'd'], ['e', 'f']]);
    // Linking a book to a group joins that group.
    await link('B', 'C').click();
    await expect(link('B', 'C')).toHaveAttribute('aria-pressed', 'true');
    expect((await groups()).map((group) => group.join())).toEqual(expect.arrayContaining(['b,c,d', 'e,f']));
    // Unlinking inside a group splits it, dropping a lone book.
    await link('C', 'D').click();
    await expect(link('C', 'D')).toHaveAttribute('aria-pressed', 'false');
    expect((await groups()).map((group) => group.join()).sort()).toEqual(['b,c', 'e,f']);
    const after = await snapshot();
    const withoutBaselines = (section) => section.books.map(({ baseline_schedule, ...book }) => book);
    expect(withoutBaselines(after.books.sections[0])).toEqual(withoutBaselines(before.books.sections[0]));
    const [, b, c] = after.books.sections[0].books;
    expect(b.baseline_schedule).not.toBeNull();
    expect(b.baseline_schedule.start_date).toBe(c.baseline_schedule.start_date);
    expect(b.baseline_schedule.deadline).toBe(c.baseline_schedule.deadline);
    expect(after.books.sections[0].baseline_needs_recalculation).toBe(false);
    expect(after.books.sections.slice(1)).toEqual(before.books.sections.slice(1));
    expect(after.encoded['sessions.json']).toBe(before.encoded['sessions.json']);
    expect(after.encoded['plan.json']).toBe(before.encoded['plan.json']);
    // A changed bundle must never apply a link offered for the old list.
    await page.evaluate(() => localStorage.setItem(bundleKey, localStorage.getItem(bundleKey) + ' '));
    const changedRaw = await raw();
    await link('D', 'E').click();
    await expect(page.getByTestId('editor-status')).toContainText('plan changed');
    expect(await raw()).toBe(changedRaw);
    await page.evaluate(() => window.renderEditor());
    const clear = physical.getByRole('button', { name: 'Clear groups', exact: true });
    await clear.click();
    await expect(page.getByTestId('editor-status')).toBeEmpty();
    expect(await groups()).toEqual([]);
    await expect(clear).toBeDisabled();
    for (const [first, second] of [['A', 'B'], ['B', 'C'], ['E', 'F']]) await expect(link(first, second)).toHaveAttribute('aria-pressed', 'false');
    await link('D', 'E').click();
    await link('E', 'F').click();
    await expect(link('E', 'F')).toHaveAttribute('aria-pressed', 'true');
    expect(await groups()).toEqual([['d', 'e', 'f']]);
    // Each format keeps its own groups.
    const digital = await arrange(page, 'Digital books');
    await expect(physical.getByRole('button', { name: 'Arrange Physical books', exact: true })).toBeVisible();
    await expect(digital.getByRole('button', { name: 'Read Digital A and Digital B together', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await digital.getByRole('button', { name: 'Done arranging Digital books', exact: true }).click();
    await expect(physical.locator('.books-node.multi .books-card .t')).toHaveText(['D', 'E', 'F']);
    await expect(physical.locator('.books-node.multi .books-together')).toHaveText('Read together');
    await expect(digital.locator('.books-node.multi .books-card .t')).toHaveText(['Digital A', 'Digital B']);
    const final = await snapshot();
    await page.getByRole('button', { name: 'Session', exact: true }).click();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export bundle ZIP', exact: true }).click();
    const download = await downloading;
    execFileSync('python', ['-c', 'import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])', await download.path(), directory]);
    await importFiles();
    expect((await snapshot()).books).toEqual(final.books);
    expect((await snapshot()).sessions).toEqual(final.sessions);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
