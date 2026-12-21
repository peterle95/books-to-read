const { test, expect } = require('@playwright/test');
const { readBackup } = require('./backup-helper');
const { fixtureBundle, setFixtureTime, sha256 } = require('./fixture-bundle');
const { confirmBundleImport } = require('./bundle-helper');
const { openBook } = require('./books-helper');

const button = (page, name) => page.getByRole('button', { name, exact: true });
const files = bundle => Object.entries(bundle).map(([name, bytes]) => ({
  name, mimeType: 'application/json', buffer: Buffer.from(bytes),
}));
const json = (bundle, file) => JSON.parse(Buffer.from(bundle[file]));
const id = bundle => json(bundle, 'manifest.json').lineage;
const chooseFiles = (page, bundle) => page.getByLabel('Bundle files').setInputFiles(files(bundle));
const prompt = page => page.getByRole('dialog', { name: 'Import older backup' });
const archives = page => page.getByRole('region', { name: 'Plans archived on this device' });

function change(bundle, name, edit) {
  const file = json(bundle, name), manifest = json(bundle, 'manifest.json');
  edit(file);
  const bytes = Buffer.from(JSON.stringify(file));
  manifest.files[name] = sha256(bytes);
  return { ...bundle, [name]: bytes, 'manifest.json': Buffer.from(JSON.stringify(manifest)) };
}

async function backup(page, from = button(page, 'Export bundle ZIP')) {
  const download = page.waitForEvent('download');
  await from.click();
  return readBackup(await (await download).path());
}

async function restore(page, bundle) {
  await chooseFiles(page, bundle);
  await confirmBundleImport(page);
  await page.reload();
  await button(page, 'Settings').click();
}

async function eraseOrdered(page) {
  await button(page, 'Books').click();
  await openBook(page, 'Ordered');
  await page.locator('#delete-book').click();
  await button(page, 'Remove and delete book data').click();
  await button(page, 'Delete from all plans').click();
  await expect(page.locator('#book-detail')).toBeHidden();
  await page.reload();
  await button(page, 'Settings').click();
  return backup(page);
}

async function orderedBackup(page) {
  await setFixtureTime(page);
  await page.goto('./');
  await button(page, 'Settings').click();
  await restore(page, change(fixtureBundle('reversed-history'), 'books.json', books => {
    Object.assign(books.sections[0].books[0], {
      deadline_override: '2026-12-20', target_completed_date: '2026-11-02', carry_position: 5,
    });
  }));
  return backup(page);
}

function expectCleared(result, before) {
  expect(id(result)).toBe(id(before));
  expect(result['plan.json']).toEqual(before['plan.json']);
  const books = json(before, 'books.json'), book = books.sections[0].books[0];
  delete book.carry_position;
  Object.assign(book, { current_page: null, pages_read: 0, target_completed_date: null });
  expect(json(result, 'books.json')).toEqual(books);
  const history = json(result, 'sessions.json');
  expect(history.sessions.ordered).toEqual([]);
  expect(history.erased_books.ordered).toBe('2026-11-25');
  expect(json(result, 'manifest.json').revision).toBe(json(before, 'manifest.json').revision + 1);
}

test('only a confirmed deletion backup protects a second browser from an older restore', async ({ browser, baseURL }) => {
  const options = { baseURL, serviceWorkers: 'block' };
  const a = await browser.newPage(options), b = await browser.newPage(options);
  try {
    const before = await orderedBackup(a);
    const ids = json(before, 'sessions.json').sessions.ordered.map(row => row.id);
    const after = await eraseOrdered(a);
    expect(id(after)).toBe(id(before));
    const history = json(after, 'sessions.json');
    expect(history.erased_books).toEqual({ ordered: '2026-11-25' });
    expect(history.sessions).toEqual({});
    for (const id of ids) expect(history.retained[id]).toMatchObject({ id, deleted: true, position: 0 });

    await setFixtureTime(b);
    await b.goto('./');
    await button(b, 'Settings').click();
    await chooseFiles(b, after);
    await confirmBundleImport(b, false);
    expect(await b.evaluate(() => window.erasedReadingBooks())).toEqual({});
    await restore(b, after);
    expect(await backup(b)).toEqual(after);
    await restore(b, before);
    expectCleared(await backup(b), before);
    expect(await b.evaluate(() => window.erasedReadingBooks())).toEqual(history.erased_books);
  } finally { await a.close(); await b.close(); }
});

for (const [when, day, date] of [
  ['same-day', '2026-11-25', '2026-11-25'],
  ['next-day', '2026-11-26', '2026-11-26'],
  ['backdated', '2026-11-26', '2026-11-01'],
]) test(`a ${when} session survives repeated restores after erasure, but stale sessions do not`, async ({ page }) => {
  const before = await orderedBackup(page);
  await eraseOrdered(page);
  await restore(page, before);
  expectCleared(await backup(page), before);
  await page.clock.setFixedTime(new Date(`${day}T12:00:00`));
  await page.reload();
  await page.locator('#session-date').fill(date);
  await page.locator('#session-position').fill('12');
  await button(page, 'Add session').click();
  await expect(page.locator('#session-position')).toHaveValue('');
  await page.reload();
  await button(page, 'Settings').click();
  const fresh = await backup(page), history = json(fresh, 'sessions.json');
  expect(history.sessions.ordered).toMatchObject([{ date, current_page: 12, pages_read: 12 }]);
  expect(history.erased_books).toEqual({ ordered: '2026-11-25' });
  const [session] = history.sessions.ordered;
  expect(json(before, 'sessions.json').sessions.ordered.map(row => row.id)).not.toContain(session.id);
  expect(json(fresh, 'books.json').sections[0].books[0]).toMatchObject({ current_page: 12, pages_read: 12 });
  for (let i = 0; i < 2; i++) {
    await restore(page, fresh);
    const restored = await backup(page);
    expect(json(restored, 'sessions.json')).toEqual(history);
    expect(restored).toEqual(fresh);
  }
  if (when === 'same-day') {
    const repeated = await eraseOrdered(page);
    expect(json(repeated, 'sessions.json').retained[session.id]).toMatchObject({ deleted: true, position: 0 });
    await restore(page, fresh);
    expectCleared(await backup(page), fresh);
  }
  if (when === 'next-day') {
    // An old row merged into a marked file must not erase the valid one or
    // get counted toward its contribution.
    const mixed = change(fresh, 'sessions.json', file => {
      file.sessions.ordered.unshift(json(before, 'sessions.json').sessions.ordered[0]);
    });
    await restore(page, mixed);
    const repaired = await backup(page);
    expect(json(repaired, 'sessions.json')).toEqual(history);
    expect(repaired['books.json']).toEqual(fresh['books.json']);
  }
  await restore(page, before);
  expectCleared(await backup(page), before);
});

test('only an installed archive restore applies a legacy deletion to both copies', async ({ page }) => {
  const first = await orderedBackup(page);
  const separate = { ...first, 'manifest.json': Buffer.from(JSON.stringify({
    ...json(first, 'manifest.json'), lineage: '11111111-1111-4111-8111-111111111111',
  })) };
  await restore(page, separate);
  // A date-only marker cannot prove that any untagged row is new.
  const marked = change(first, 'sessions.json', file => { file.erased_books = { ordered: '2026-11-25' }; });
  await chooseFiles(page, { ...marked, 'manifest.json': first['manifest.json'] });
  await button(page, 'Import bundle').click();
  await expect(page.getByTestId('bundle-status')).toContainText('Checksum mismatch');
  expect(await page.evaluate(() => window.erasedReadingBooks())).toEqual({});

  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === bundleKey) throw Error('Injected replacement failure');
      return setItem.call(this, key, value);
    };
  });
  await chooseFiles(page, change(separate, 'sessions.json', file => { file.erased_books = { ordered: '2026-11-25' }; }));
  page.once('dialog', dialog => dialog.accept());
  await button(page, 'Import bundle').click();
  await expect(page.getByTestId('bundle-status')).toContainText('Injected replacement failure');
  expect(await page.evaluate(() => window.erasedReadingBooks())).toEqual({});
  const archived = button(archives(page), 'Export archived plan ZIP');
  expect(await backup(page, archived)).toEqual(first);
  expect(await backup(page)).toEqual(separate);
  await page.reload();
  await button(page, 'Settings').click();
  await restore(page, marked);
  expectCleared(await backup(page, archived), first);
  expectCleared(await backup(page), separate);
});

test('a backup restores the same lineage and sessions after a cross-browser round trip', async ({ page, browser, baseURL }) => {
  await setFixtureTime(page);
  await page.goto('./');
  await button(page, 'Settings').click();
  const { planned_quarter: queued } = json(fixtureBundle('queued-quarter'), 'books.json');
  await chooseFiles(page, change(fixtureBundle('history-transfer'), 'books.json', books => { books.planned_quarter = queued; }));
  await confirmBundleImport(page);
  const original = await backup(page);
  expect(id(original)).toMatch(/^[a-f\d-]{36}$/);
  const other = await browser.newContext({ baseURL });
  try {
    const restored = await other.newPage();
    await restored.goto('./');
    await button(restored, 'Settings').click();
    for (let i = 0; i < 2; i++) {
      await chooseFiles(restored, original);
      await confirmBundleImport(restored);
    }
    const result = await backup(restored);
    expect(id(result)).toBe(id(original));
    expect(json(result, 'sessions.json')).toEqual(json(original, 'sessions.json'));
    expect(json(result, 'books.json').planned_quarter).toEqual(queued);
    await button(restored, 'Plan').click();
    await expect(restored.locator('#planned-quarter-summary')).toContainText('The current plan is unchanged.');
    await expect(restored.locator('#plan-period-dates')).toHaveText('Oct 1 – Dec 31');
    await expect(archives(restored)).toBeHidden();
  } finally { await other.close(); }
});

test('an older backup can be canceled or imported separately; restores update the matching archive in place', async ({ page }) => {
  await setFixtureTime(page);
  await page.goto('./');
  await button(page, 'Settings').click();
  const old = fixtureBundle('history-transfer');
  await chooseFiles(page, old);
  await confirmBundleImport(page);
  const original = await backup(page);
  await chooseFiles(page, old);
  await button(page, 'Import bundle').click();
  await expect(button(prompt(page), 'Cancel')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(button(page, 'Import bundle')).toBeEnabled();
  expect(await backup(page)).toEqual(original);
  await expect(archives(page)).toBeHidden();

  // The files have identical dates, books, and session IDs but start a distinct plan by choice.
  await button(page, 'Import bundle').click();
  await button(prompt(page), 'Import as separate plan').click();
  const separate = await backup(page);
  expect(id(separate)).not.toBe(id(original));
  const archivedExport = button(archives(page), 'Export archived plan ZIP');
  expect(await backup(page, archivedExport)).toEqual(original);

  const renamed = change(original, 'books.json', books => { books.sections[0].books[0].title = 'Restored paperback'; });
  await page.reload();
  await button(page, 'Settings').click();
  for (let i = 0; i < 2; i++) {
    await chooseFiles(page, renamed);
    await confirmBundleImport(page);
  }
  expect(await backup(page)).toEqual(separate);
  await expect(archivedExport).toHaveCount(1);
  const archived = await backup(page, archivedExport);
  expect(id(archived)).toBe(id(original));
  expect(json(archived, 'books.json')).toEqual(json(renamed, 'books.json'));
  expect(json(archived, 'sessions.json')).toEqual(json(original, 'sessions.json'));

  await chooseFiles(page, old);
  await button(page, 'Import bundle').click();
  await prompt(page).getByRole('radio').last().check();
  await button(prompt(page), 'Restore selected plan').click();
  await expect(button(page, 'Import bundle')).toBeEnabled();
  expect(await backup(page, archivedExport)).toEqual(original);
  expect(await backup(page)).toEqual(separate);
});
