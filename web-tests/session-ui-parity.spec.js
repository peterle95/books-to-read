const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fixtureBundle, sha256, writeFixtureBundle, setFixtureTime } = require('./fixture-bundle');
const { confirmBundleImport, logPage } = require('./bundle-helper');
const { readBackup } = require('./backup-helper');

function withSessions(bundle, file) {
  const manifest = JSON.parse(bundle['manifest.json']);
  bundle['sessions.json'] = Buffer.from(JSON.stringify(file));
  manifest.files['books.json'] = sha256(bundle['books.json']);
  manifest.files['sessions.json'] = sha256(bundle['sessions.json']);
  bundle['manifest.json'] = Buffer.from(JSON.stringify(manifest));
  return bundle;
}

function legacyBundle(variant) {
  const bundle = fixtureBundle('reversed-history');
  const file = JSON.parse(bundle['sessions.json']);
  const [later, earlier] = file.sessions.ordered;
  later.date = earlier.date;
  const copy = { ...later, id: ` ${later.id}` };
  const removed = { id: 'deleted', date: earlier.date, current_page: 20, pages_read: 10 };
  const tombstone = { ...removed, id: 'deleted ', deleted: true };
  file.sessions.ordered = {
    combined: [later, removed, earlier, tombstone, copy],
    duplicate: [later, earlier, copy],
    deleted: [later, removed, earlier, tombstone],
    clean: [later, earlier],
    padded: [copy, earlier],
    unpadded: [{ ...later, date: '2026-11-1' }, earlier, copy],
    stale: [later, earlier, { ...earlier, id: `${earlier.id} `, deleted: true }],
    conflict: [later, earlier, { ...copy, current_page: 31 }],
  }[variant];
  return withSessions(bundle, file);
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
async function chooseBundle(page, bundle) {
  await page.getByLabel('Bundle files').setInputFiles(Object.entries(bundle).map(([name, bytes]) =>
    ({ name, mimeType: 'application/json', buffer: Buffer.from(bytes) })));
}

async function importBundle(page, bundle) {
  await setFixtureTime(page);
  await page.goto('./');
  await button(page, 'Settings').click();
  await chooseBundle(page, bundle);
  await confirmBundleImport(page);
}

async function openEntries(page) {
  await button(page, 'Session').click();
  await button(page, 'Entries').click();
}

async function expectHistory(page, lines, title = 'Ordered') {
  await button(page, 'Plan').click();
  await button(page, 'Historical data').click();
  const card = page.locator('.b-book').filter({ hasText: title });
  await card.getByRole('button', { name: /Show .* sessions/ }).click();
  await expect(card.locator('.b-session-line .r')).toHaveText(lines);
}

async function changeEntry(page, action, position) {
  await action.click();
  if (position) await page.locator('#session-entry-position').fill(position);
  await page.locator('#session-entry-save').click();
  await expect(page.locator('#session-entry-dialog')).toBeHidden();
}

for (const variant of ['combined', 'duplicate', 'deleted', 'clean', 'padded', 'unpadded']) {
  test(`Entries agrees with Historical data for ${variant} legacy sessions after import and reload`, async ({ page }) => {
    await importBundle(page, legacyBundle(variant));
    for (const reload of [false, true]) {
      if (reload) await page.reload();
      await expectHistory(page, ['p. 10 · +10 pages', 'p. 30 · +20 pages']);
      await openEntries(page);
      await expect(page.locator('#entries-content > p')).toHaveText('Current page 30 | 30% | total recorded 30 | last read 2026-11-01');
      const list = page.locator('#history-list');
      await expect(list.locator('summary')).toHaveText(['2026-11-01 | pages read: 30 (2 sessions)']);
      await list.locator('summary').click();
      await expect(list.locator('details > div')).toContainText(['Started at page 1 | contribution 10', 'Started at page 11 | contribution 20']);
      for (const action of ['Edit', 'Delete']) await expect(button(list, `${action} session Ordered 2026-11-01`)).toHaveCount(2);
    }
    if (variant === 'clean' || variant === 'padded' || variant === 'unpadded') {
      await changeEntry(page, button(page, 'Edit session Ordered 2026-11-01').last(), '25');
      await expect(page.locator('#history-list summary')).toContainText('25 (2 sessions)');
      await changeEntry(page, button(page, 'Delete session Ordered 2026-11-01').last());
      await expect(page.locator('#history-list summary')).toHaveText('2026-11-01 | pages read: 10');
    }
  });
}

async function roundTrip(page) {
  await page.locator('#close-entries').click();
  await button(page, 'Settings').click();
  const download = page.waitForEvent('download');
  await button(page, 'Export bundle ZIP').click();
  const backup = readBackup(await (await download).path());
  await chooseBundle(page, backup);
  await confirmBundleImport(page);
  await page.reload();
  return {
    revision: JSON.parse(Buffer.from(backup['manifest.json'])).revision,
    book: JSON.parse(Buffer.from(backup['books.json'])).sections[0].books[0],
    sessions: JSON.parse(Buffer.from(backup['sessions.json'])).sessions.ordered,
  };
}

test('one Entries edit corrects both legacy copies in a single revision', async ({ page }) => {
  const bundle = legacyBundle('duplicate');
  const [later, earlier, copy] = JSON.parse(bundle['sessions.json']).sessions.ordered;
  await importBundle(page, bundle);
  await openEntries(page);
  await page.locator('#history-list summary').click();
  await button(page, 'Edit session Ordered 2026-11-01').last().click();
  await expect(page.locator('#session-entry-position')).toHaveValue('30');
  await page.locator('#session-entry-position').fill('25');
  await page.locator('#session-entry-save').click();
  await expect(page.locator('#session-entry-dialog')).toBeHidden();
  await expect(page.locator('#history-list summary')).toHaveText('2026-11-01 | pages read: 25 (2 sessions)');
  const saved = await roundTrip(page);
  expect(saved.revision).toBe(4);
  expect(saved.book).toMatchObject({ current_page: 25, pages_read: 25 });
  expect(saved.sessions).toEqual([earlier, ...[later, copy].map(row => ({ ...row, current_page: 25, pages_read: 15 }))]);
  await expectHistory(page, ['p. 10 · +10 pages', 'p. 25 · +15 pages']);
  await openEntries(page);
  await expect(page.locator('#entries-content > p')).toContainText('Current page 25 | 25% | total recorded 25');
});

test('one Entries deletion tombstones both legacy copies in a single revision', async ({ page }) => {
  const bundle = legacyBundle('duplicate');
  const [later, earlier, copy] = JSON.parse(bundle['sessions.json']).sessions.ordered;
  await importBundle(page, bundle);
  await openEntries(page);
  await page.locator('#history-list summary').click();
  await changeEntry(page, button(page, 'Delete session Ordered 2026-11-01').last());
  await expect(page.locator('#history-list summary')).toHaveText('2026-11-01 | pages read: 10');
  const saved = await roundTrip(page);
  expect(saved.revision).toBe(4);
  expect(saved.book).toMatchObject({ current_page: 10, pages_read: 10 });
  expect(saved.sessions).toEqual([earlier, { ...later, deleted: true }, { ...copy, deleted: true }]);
  await expectHistory(page, ['p. 10 · +10 pages']);
  await openEntries(page);
  await expect(page.locator('#entries-content > p')).toContainText('Current page 10 | 10% | total recorded 10');
  await expect(page.locator('#history-list button')).toHaveCount(2);
});

for (const [action, amount] of [['Edit', 15], ['Delete', 30]]) {
  test(`${action} of a legacy pair keeps the next amount-only session at its original page`, async ({ page }) => {
    const bundle = legacyBundle('duplicate');
    const books = JSON.parse(bundle['books.json']), file = JSON.parse(bundle['sessions.json']);
    Object.assign(books.sections[0].books[0], { current_page: 40, pages_read: 40 });
    bundle['books.json'] = Buffer.from(JSON.stringify(books));
    file.sessions.ordered.push({ id: 'next', date: '2026-11-02', pages: 10 });
    await importBundle(page, withSessions(bundle, file));
    await openEntries(page);
    await page.locator('#history-list summary').last().click();
    await changeEntry(page, button(page, `${action} session Ordered 2026-11-01`).last(), action === 'Edit' ? '25' : null);
    const saved = await roundTrip(page);
    expect(saved.book).toMatchObject({ current_page: 40, pages_read: 40 });
    expect(saved.sessions.at(-1)).toMatchObject({ id: 'next', current_page: 40, pages_read: amount });
    await openEntries(page);
    await expect(page.locator('#history-list summary').first()).toHaveText(`2026-11-02 | pages read: ${amount}`);
  });
}

test('adding and correcting neighboring sessions keeps one contribution for a legacy pair', async ({ page }) => {
  await importBundle(page, legacyBundle('duplicate'));
  await button(page, 'Session').click();
  await logPage(page, '40');
  await button(page, 'Entries').click();
  await page.locator('#history-list summary').last().click();
  await changeEntry(page, button(page, 'Edit session Ordered 2026-11-01').first(), '5');
  await expect(page.locator('#entries-content > p')).toContainText('total recorded 40 | last read 2026-11-25');
  await expect(page.locator('#history-list summary')).toHaveText([
    '2026-11-25 | pages read: 10', '2026-11-01 | pages read: 30 (2 sessions)',
  ]);
  const saved = await roundTrip(page);
  expect(saved.sessions.map(row => row.pages_read)).toEqual([5, 25, 25, 10]);
  await expectHistory(page, ['p. 5 · +5 pages', 'p. 30 · +25 pages', 'p. 40 · +10 pages']);
});

test('conflicting legacy copies still fail import without replacing the plan', async ({ page }) => {
  await importBundle(page, legacyBundle('clean'));
  await chooseBundle(page, legacyBundle('conflict'));
  await button(page, 'Import bundle').click();
  await expect(page.getByTestId('bundle-status')).toContainText('conflicting reading session UUID');
  await page.reload();
  await expectHistory(page, ['p. 10 · +10 pages', 'p. 30 · +20 pages']);
});

test('a tombstone on a new copy invalidates an already open edit', async ({ page, context }) => {
  await importBundle(page, legacyBundle('clean'));
  await openEntries(page);
  await page.locator('#history-list summary').click();
  await button(page, 'Edit session Ordered 2026-11-01').first().click();
  await page.locator('#session-entry-position').fill('5');
  const other = await context.newPage();
  await importBundle(other, legacyBundle('stale'));
  await page.locator('#session-entry-save').click();
  await expect(page.locator('#session-entry-status')).toContainText('This session changed');
  await page.reload();
  await expectHistory(page, ['p. 30 · +30 pages']);
});

test('audiobook copies share time, edits and deletion without affecting another book', async ({ page }) => {
  const bundle = fixtureBundle('history-transfer');
  const file = JSON.parse(bundle['sessions.json']);
  const [audio] = file.sessions.audio;
  const [paper] = file.sessions.paper;
  audio.id = ` ${paper.id}`;
  const removed = { ...audio, id: 'deleted', date: '2026-11-02', current_time_seconds: 3600,
    remaining_time_seconds: 0, time_listened_seconds: 600 };
  file.sessions.audio = [audio, { ...audio, id: `${paper.id} ` }, removed, { ...removed, id: 'deleted ', deleted: true }];
  await importBundle(page, withSessions(bundle, file));
  const sheet = page.locator('#entries-dialog');
  const openAudio = async () => {
    await openEntries(page);
    await sheet.getByRole('combobox', { name: 'Book' }).click();
    await sheet.getByRole('option', { name: 'Audiobooks - 1. Audio history' }).click();
  };
  await openAudio();
  await expect(page.locator('#entries-content > p')).toContainText('total recorded 0:50:00 | last read 2026-11-01');
  await changeEntry(page, button(sheet, 'Edit session Audio history 2026-11-01'), '0:15:00');
  await expect(page.locator('#history-list')).toContainText('Started at 0:00:00 | contribution 0:45:00');
  await page.reload();
  await expectHistory(page, ['0:45:00 · +45m'], 'Audio history');
  await openAudio();
  await changeEntry(page, button(sheet, 'Delete session Audio history 2026-11-01'));
  await expect(page.locator('#entries-content > p').first()).toContainText('total recorded 0:00:00 | last read -');
  await expect(page.locator('#history-list')).toBeEmpty();
  await page.reload();
  await expectHistory(page, ['p. 10 · +10 pages', 'p. 30 · +20 pages'], 'Paper history');
});

test('session choices and entries sheet group, edit and delete cross-format history', async ({ page }) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-session-ui-'));
  try {
    writeFixtureBundle('session-history-empty', directory);
    await setFixtureTime(page);
    await page.goto('./');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByLabel('Bundle files').setInputFiles(['plan.json', 'books.json', 'sessions.json', 'manifest.json'].map((name) => path.join(directory, name)));
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Import bundle' }).click();
    await page.getByRole('button', { name: 'Session', exact: true }).click();
    await expect(page.locator('#session-formats button')).toHaveCount(3);
    await expect(page.getByRole('button', { name: 'Choose Physical books' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'Choose book Paper' })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Choose Digital books' }).click();
    await expect(page.locator('#session-books')).toHaveText('Add a book to record a reading session.');
    await expect(page.locator('#session-book')).toHaveValue('');
    await expect(page.getByRole('button', { name: 'Add session' })).toBeDisabled();
    await page.getByRole('button', { name: 'Choose Physical books' }).click();
    await page.locator('#session-position').fill('10');
    await page.getByRole('button', { name: 'Add session' }).click();
    await page.locator('#session-position').fill('20');
    await page.getByRole('button', { name: 'Add session' }).click();
    await page.getByRole('button', { name: 'Entries', exact: true }).click();
    const sheet = page.locator('#entries-dialog');
    await expect(sheet).toBeVisible();
    await sheet.getByRole('combobox', { name: 'Book', exact: true }).click();
    await expect(sheet.getByRole('option')).toHaveText(['Physical books - 1. Paper', 'Audiobooks - 1. Audio']);
    await page.keyboard.press('Escape');
    const geometry = await sheet.evaluate((element) => element.getBoundingClientRect().toJSON());
    expect(geometry.bottom).toBeCloseTo(page.viewportSize().height, 0);
    expect(geometry.height).toBeCloseTo(page.viewportSize().height * .92, 0);
    await expect(sheet.locator('#history-list details')).toHaveCount(1);
    await expect(sheet.locator('#history-list details')).toHaveAttribute('open', '');
    await expect(sheet.getByRole('button', { name: /Edit session Paper/ })).toHaveCount(2);
    await sheet.getByRole('button', { name: /Edit session Paper/ }).first().click();
    await expect(sheet).toBeVisible();
    const editor = page.getByRole('dialog', { name: 'Edit session', exact: true });
    await expect(editor).toBeVisible();
    await editor.getByLabel('Session current page', { exact: true }).fill('21');
    await editor.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByTestId('editor-status')).toBeEmpty();
    await page.waitForFunction(() => typeof bundleWritePending === 'undefined' || !bundleWritePending);
    await expect(sheet.locator('#history-list details')).toHaveAttribute('open', '');
    await sheet.getByRole('combobox', { name: 'Book', exact: true }).click();
    await sheet.getByRole('option', { name: 'Audiobooks - 1. Audio', exact: true }).click();
    await expect(sheet.getByText('No reading entries for this book yet.')).toBeVisible();
    await sheet.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'Choose Audiobooks' }).click();
    await expect(page.locator('#session-position-label')).toHaveText('Time left');
    await page.locator('#session-position').fill('00:30:00');
    await page.getByRole('button', { name: 'Add session' }).click();
    await page.getByRole('button', { name: 'Entries', exact: true }).click();
    await expect(sheet.locator('#history-list')).toContainText('contribution 0:30:00');
    await sheet.getByRole('button', { name: /Delete session Audio/ }).click();
    await page.getByRole('dialog', { name: 'Delete entry?', exact: true }).getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(sheet.getByText('No reading entries for this book yet.')).toBeVisible();
    const handle = await sheet.locator('.entries-handle').boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2 + 150);
    await page.mouse.up();
    await expect(sheet).not.toBeVisible();
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('history dialogs isolate page and audio drafts, validate atomically and reject stale targets', async ({ page }) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-session-dialogs-'));
  try {
    writeFixtureBundle('session-history-grouped', directory);
    await setFixtureTime(page);
    await page.goto('./');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByLabel('Bundle files').setInputFiles(['plan.json', 'books.json', 'sessions.json', 'manifest.json'].map((name) => path.join(directory, name)));
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Import bundle' }).click();
    await expect(page.locator('#source-status')).toHaveText('JSON loaded in this browser. Transfers are manual.');
    await page.getByRole('button', { name: 'Session', exact: true }).click();
    let draftDate = '2026-10-15';
    await page.locator('#session-date').fill(draftDate);
    await page.locator('#session-position').fill('77');
    await page.getByRole('button', { name: 'Entries', exact: true }).click();
    const sheet = page.locator('#entries-dialog');
    const dialog = page.locator('#session-entry-dialog');
    const snapshot = () => page.evaluate(() => localStorage.getItem(bundleKey));
    const expectDraft = async () => {
      await expect(page.locator('#session-book')).toHaveValue('paper');
      await expect(page.locator('#session-date')).toHaveValue(draftDate);
      await expect(page.locator('#session-position')).toHaveValue('77');
    };
    for (const [id, title, initial, invalid, valid] of [
      ['paper', 'Paper', '30', '101', '31'], ['audio', 'Audio', '0:30:00', '00:60:00', '00:29:00'],
    ]) {
      await sheet.getByRole('combobox', { name: 'Book', exact: true }).click();
      await sheet.getByRole('option', { name: `${id === 'audio' ? 'Audiobooks' : 'Physical books'} - 1. ${title}`, exact: true }).click();
      await sheet.locator('#history-list summary').first().click();
      const today = sheet.locator('#history-list details').first();
      const edit = today.getByRole('button', { name: new RegExp(`Edit session ${title}`) }).last();
      const before = await snapshot();
      await edit.click();
      await expect(dialog).toHaveAccessibleName('Edit session');
      await expect(sheet).toBeVisible();
      await expect(dialog.locator('#session-entry-position')).toHaveValue(initial);
      await dialog.locator('#session-entry-position').fill(valid);
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(edit).toBeFocused();
      expect(await snapshot()).toBe(before);
      await edit.click();
      await dialog.locator('#session-entry-position').fill(invalid);
      await dialog.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(dialog).toBeVisible();
      await expect(dialog.locator('#session-entry-status')).not.toBeEmpty();
      await expect(dialog.locator('#session-entry-position')).toHaveValue(invalid);
      expect(await snapshot()).toBe(before);
      await page.keyboard.press('Escape');
      await expect(dialog).not.toBeVisible();
      await expect(sheet).toBeVisible();
      await expect(edit).toBeFocused();
      expect(await snapshot()).toBe(before);
      await edit.click();
      await dialog.locator('#session-entry-position').fill(valid);
      const originalDate = await dialog.locator('#session-entry-date').inputValue();
      const previousDate = await page.evaluate(() => window.ReadingSchedule.iso(window.ReadingSchedule.parseDate(window.ReadingSchedule.today()) - 1));
      await dialog.locator('#session-entry-date').fill(previousDate);
      await dialog.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(dialog).toBeVisible();
      await expect(dialog.locator('#session-entry-date')).toHaveValue(previousDate);
      await expect(dialog.locator('#session-entry-status')).toContainText('advance');
      expect(await snapshot()).toBe(before);
      await dialog.locator('#session-entry-date').fill(originalDate);
      await dialog.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(dialog).not.toBeVisible();
      await expect(sheet.getByRole('combobox', { name: 'Book', exact: true })).toHaveText(`${id === 'audio' ? 'Audiobooks' : 'Physical books'} - 1. ${title}`);
      await expect(sheet.locator('#history-list details').first()).toHaveAttribute('open', '');
      await expectDraft();
      const remove = today.getByRole('button', { name: new RegExp(`Delete session ${title}`) }).last();
      const saved = await snapshot();
      await remove.click();
      await expect(dialog).toHaveAccessibleName('Delete entry?');
      await expect(dialog).toContainText('This session will be removed and progress recalculated.');
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(remove).toBeFocused();
      expect(await snapshot()).toBe(saved);
      await remove.click();
      await page.keyboard.press('Escape');
      expect(await snapshot()).toBe(saved);
      await remove.click();
      await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
      await expect(dialog).not.toBeVisible();
      await expect(sheet.getByRole('combobox', { name: 'Book', exact: true })).toHaveText(`${id === 'audio' ? 'Audiobooks' : 'Physical books'} - 1. ${title}`);
      await expect(sheet.locator('#history-list details').first()).toHaveAttribute('open', '');
      expect(await page.evaluate((bookId) => readBundleFiles().sessions.sessions[bookId].filter((session) => session.deleted).length, id)).toBe(1);
      await expectDraft();
    }
    // A temporarily empty date is also an unsaved main-form draft.
    draftDate = '';
    await sheet.getByRole('button', { name: 'Close', exact: true }).click();
    await page.locator('#session-date').fill(draftDate);
    await page.getByRole('button', { name: 'Entries', exact: true }).click();
    // A target can be deleted or removed after its dialog opens. Never revive it.
    for (const [remove, missing] of [[false, false], [true, false], [false, true], [true, true]]) {
      await sheet.getByRole('button', { name: 'Close', exact: true }).click();
      await page.getByRole('button', { name: 'Entries', exact: true }).click();
      await sheet.getByRole('combobox', { name: 'Book', exact: true }).click();
      await sheet.getByRole('option', { name: missing ? 'Audiobooks - 1. Audio' : 'Physical books - 1. Paper', exact: true }).click();
      await sheet.getByRole('button', { name: new RegExp(`${remove ? 'Delete' : 'Edit'} session`) }).first().click();
      await expect(dialog).toBeVisible();
      await page.evaluate(async (removeBook) => {
        const { bookId, sessionId } = entryTarget;
        const current = readBundleFiles();
        if (removeBook) {
          // Remove the session for Save; remove the book for Delete.
          if (entryTarget.remove) {
            for (const section of current.books.sections) section.books = section.books.filter((book) => book.id !== bookId);
            delete current.sessions.sessions[bookId];
          } else current.sessions.sessions[bookId] = current.sessions.sessions[bookId].filter((session) => session.id !== sessionId);
        } else current.sessions.sessions[bookId].find((session) => session.id === sessionId).deleted = true;
        const section = current.books.sections.find((section) => section.books.some((book) => book.id === bookId));
        if (section) window.recalculateReadingHistory(section.books.find((book) => book.id === bookId), current.sessions.sessions[bookId], section.label);
        await writeBundleFiles({ 'books.json': current.books, 'sessions.json': current.sessions });
      }, missing);
      const changed = await snapshot();
      await dialog.locator('#session-entry-save').click();
      await expect(dialog).toBeVisible();
      await expect(dialog.locator('#session-entry-status')).not.toBeEmpty();
      expect(await snapshot()).toBe(changed);
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expectDraft();
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('book chooser defaults to the reading window and All reveals scheduled books', async ({ page }) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-session-window-'));
  try {
    writeFixtureBundle('session-window', directory);
    await setFixtureTime(page);
    await page.goto('./');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByLabel('Bundle files').setInputFiles(['plan.json', 'books.json', 'sessions.json', 'manifest.json'].map((name) => path.join(directory, name)));
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Import bundle' }).click();
    await page.getByRole('button', { name: 'Session', exact: true }).click();
    const all = page.locator('#session-all');
    await expect(all).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#session-books button')).toHaveText(['1. Active 1', '2. Active 2', '3. Active 3', '4. Active 4']);
    await expect(page.locator('#session-book')).toHaveValue('active-1');
    await all.click();
    await expect(all).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#session-books button')).toHaveText(['1. Active 1', '2. Active 2', '3. Active 3', '4. Active 4', '5. Done', '6. Future']);
    await page.getByRole('button', { name: 'Choose book Future', exact: true }).click();
    await expect(page.locator('#session-book')).toHaveValue('future');
    await all.click();
    await expect(all).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#session-books button')).toHaveCount(4);
    await expect(page.locator('#session-book')).toHaveValue('active-1');
    await expect(page.getByRole('button', { name: 'Add session' })).toBeEnabled();
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
