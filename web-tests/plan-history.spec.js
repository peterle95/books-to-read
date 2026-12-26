const { test, expect } = require('@playwright/test');
const { randomUUID } = require('node:crypto');
const { fixtureSnapshot, sha256 } = require('./fixture-bundle');
const { chooseDate } = require('./calendar-helper');
const { openBook, saveDetail } = require('./books-helper');
const { confirmBundleImport, logPage } = require('./bundle-helper');
const { extractBackup } = require('./backup-helper');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const { root, button, changeFile, setup, link, signIn, draft } = require('./history-sync-helper');

test('history browsing works without the test flag and never changes the current plan', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2026-11-25T12:00:00'));
  const existing = fixtureSnapshot('schedule-baselines');
  const cloud = await setup({ page, context, existing, url: './' });
  const archived = fixtureSnapshot('reversed-history');
  cloud.saved.set(archived.lineage, archived);
  const before = await page.evaluate(() => readerStorage.getItem('reading-plan-bundle-v1'));
  await button(page, 'Historical data').click();
  const past = page.locator('#saved-plan-detail');
  await expect(past.locator('.b-past-card')).toHaveCount(1);
  await past.locator('.b-past-card > summary').click();
  await expect(past).toContainText('Ordered');
  const book = past.locator('details.plain').filter({ has: page.locator('summary b', { hasText: 'Ordered' }) });
  await book.locator('summary').click();
  await expect(book.locator('.b-session-line .r')).toHaveText(['p. 10 · +10 pages', 'p. 30 · +20 pages']);
  expect(await page.evaluate(() => readerStorage.getItem('reading-plan-bundle-v1'))).toBe(before);
  expect(cloud.published.snapshot).toEqual(existing);
  expect(cloud.writes).toEqual([]);
});

test('history withholds saved sessions when deletion information is unavailable', async ({ page, context }) => {
  const cloud = await setup({ page, context });
  const archived = fixtureSnapshot('reversed-history');
  cloud.saved.set(archived.lineage, archived);
  await context.route(`${root}/rest/v1/rpc/read_retained_reading_sessions`, route => route.fulfill({ status: 503 }));
  await button(page, 'Historical data').click();
  await expect(page.locator('#saved-plans-status')).toContainText('unavailable');
  await expect(page.locator('#saved-plan-detail')).toBeEmpty();
});

test('historical audio sessions stay separate and offline hides past plans', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2026-11-25T12:00:00'));
  const cloud = await setup({ page, context });
  let archived = fixtureSnapshot('history-transfer');
  archived = changeFile(archived, 'sessions.json', file => {
    file.sessions.audio = [
      { id: randomUUID(), date: '2026-11-01', current_time_seconds: 600, remaining_time_seconds: 3000, time_listened_seconds: 600 },
      { id: randomUUID(), date: '2026-11-02', current_time_seconds: 3000, remaining_time_seconds: 600, time_listened_seconds: 2400 },
      { id: randomUUID(), date: '2026-12-01', current_time_seconds: 3600, remaining_time_seconds: 0, time_listened_seconds: 600 },
    ];
  });
  archived = changeFile(archived, 'books.json', file => {
    Object.assign(file.sections[2].books[0], { current_time_seconds: 3600, time_listened_seconds: 3600, remaining_time_seconds: 0 });
  });
  cloud.saved.set(archived.lineage, archived);
  await button(page, 'Historical data').click();
  const past = page.locator('#saved-plan-detail');
  await expect(past.locator('.b-past-card')).toHaveCount(1);
  await past.locator('.b-past-card > summary').click();
  const audio = past.locator('details.plain').filter({ has: page.locator('summary b', { hasText: 'Audio history' }) });
  await audio.locator('summary').click();
  await expect(audio.locator('.b-session-line .r')).toHaveText([
    '0:10:00 · +10m',
    '0:50:00 · +40m',
    '1:00:00 · +10m',
  ]);
  await context.setOffline(true);
  await expect(past).toBeEmpty();
  await expect(page.locator('#saved-plans-status')).toContainText('unavailable offline');
});

test('historical data uses the book range and keeps unfinished books reading in current and saved plans', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2026-11-25T12:00:00'));
  let existing = fixtureSnapshot('history-transfer');
  existing = changeFile(existing, 'books.json', file => {
    Object.assign(file.sections[0].books[1], { end_page: 200, pages: 200, current_page: 199, pages_read: 199 });
    Object.assign(file.sections[2].books[0], {
      start_time_seconds: 600, end_time_seconds: 1800, duration_seconds: 1200, carry_position: 900,
      current_time_seconds: 1200, time_listened_seconds: 600, remaining_time_seconds: 600,
    });
  });
  existing = changeFile(existing, 'sessions.json', file => {
    file.sessions.audio = [{ id: randomUUID(), date: '2026-11-02', current_time_seconds: 1200, time_listened_seconds: 300 }];
    file.retained = { earlier: { id: 'earlier', book_id: 'removed', format: 'Physical books',
      date: '2026-11-01', position: 15, start_position: 5, deleted: false } };
  });
  const cloud = await setup({ page, context, existing });
  const archived = changeFile({ ...existing, lineage: randomUUID() }, 'sessions.json', file => {
    // Older snapshots can store only the time left, not the session's contribution.
    file.sessions.audio = [{ id: randomUUID(), date: '2026-11-02', remaining_time_seconds: 600 }];
  });
  cloud.saved.set(archived.lineage, archived);
  const before = await page.evaluate(() => readerStorage.getItem('reading-plan-bundle-v1'));
  await button(page, 'Historical data').click();
  const past = page.locator('#saved-plan-detail');
  await past.locator('.b-past-card > summary').click();
  const audio = page.locator('.b-book').filter({ hasText: 'Audio history' });
  const paper = page.locator('.b-book').filter({ hasText: 'Paper companion' });
  await expect(audio).toContainText('0:10:00 of 0:20:00 · 50%');
  await expect(audio).toContainText('10m left');
  await expect(paper).toContainText('p. 199 of 200 · 99%');
  await expect(paper.getByText('reading', { exact: true })).toBeVisible();
  const savedAudio = past.locator('details.plain').filter({ has: page.locator('summary b', { hasText: 'Audio history' }) });
  await expect(savedAudio.locator('summary')).toContainText('0:10:00 of 0:20:00 · 50%');
  await expect(past.locator('summary').filter({ hasText: 'Paper companion' })).toContainText('p. 199 of 200 · 99%');
  await audio.getByRole('button', { name: 'Show 1 session' }).click();
  await savedAudio.locator('summary').click();
  for (const card of [audio, savedAudio]) {
    await expect(card.locator('.b-session-line .r')).toHaveText(['0:20:00 · +5m']);
  }
  await button(page, 'Open snapshot JSON').click();
  await page.locator('[data-field="b-json-source"]').selectOption({ label: 'Saved plan' });
  await page.locator('[data-field="b-json-file"]').selectOption('sessions.json');
  expect(JSON.parse(await page.locator('#b-json-pre').textContent())['sessions.json'])
    .toEqual(JSON.parse(Buffer.from(archived['sessions.json'], 'base64')));
  await button(page, 'Close').click();

  await context.setOffline(true);
  await expect(past).toBeEmpty();
  await button(page, 'Open snapshot JSON').click();
  await page.locator('[data-field="b-json-file"]').selectOption('retained_session');
  const rows = JSON.parse(await page.locator('#b-json-pre').textContent());
  expect(rows.filter(row => row.book_id === 'audio')).toMatchObject([
    { plan_id: existing.lineage, start_position: 900, position: 1200, deleted: false },
  ]);
  expect(rows.find(row => row.book_id === 'removed')).toMatchObject({ start_position: 5, position: 15 });
  expect(await page.evaluate(() => readerStorage.getItem('reading-plan-bundle-v1'))).toBe(before);
  expect(cloud.writes).toEqual([]);
});

test('the forecast uses retained work from removed books without charging audio as pages', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2026-04-04T12:00:00'));
  const cloud = await setup({ page, context });
  const origin = cloud.published.snapshot.lineage;
  const book = JSON.parse(Buffer.from(cloud.published.snapshot['books.json'], 'base64')).sections[0].books[0];
  const entry = { plan_id: origin, format: 'Physical books', book_id: book.id, start_position: 0 };
  cloud.retained = [
    { ...entry, id: 'one', date: '2026-04-01', position: 15, deleted: false },
    { ...entry, id: 'two', date: '2026-04-02', position: 40, deleted: true },
    { ...entry, id: 'three', date: '2026-04-03', position: 30, deleted: false },
    { ...entry, id: 'audio', book_id: 'audiobook', format: 'Audiobooks', date: '2026-04-03', position: 2400, deleted: false },
  ];
  await draft(page, 'New paperback');
  await button(page, 'Create plan').click();
  await expect(page.getByRole('dialog', { name: 'New plan' })).toBeHidden();
  await page.setViewportSize({ width: 1200, height: 900 });
  await button(page, 'Charts').click();
  const metrics = page.locator('#metrics-panel');
  await metrics.getByRole('tab', { name: 'Forecast' }).click();
  await expect(metrics.getByRole('spinbutton', { name: /Physical books pace/ })).toHaveValue('8');
  await expect(metrics.locator('.forecast-observed')).toContainText('7.6 pages / reading day');
  await expect(metrics.locator('.forecast-observed')).toContainText('Not enough history (2/7 completed observation days)');
  await expect(metrics.getByRole('button', { name: 'Audiobooks' })).toHaveCount(0);
});

test('activating a queued quarter keeps the same book and projects from its surviving sessions', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2026-03-29T12:00:00'));
  const cloud = await setup({ page, context, finish: '2026-03-31' });
  const origin = cloud.published.snapshot.lineage;
  await button(page, 'Session').click();
  await page.locator('#session-position').fill('10');
  await button(page, 'Add session').click();
  await expect(page.locator('#session-position')).toHaveValue('');
  await page.clock.setFixedTime(new Date('2026-03-30T12:00:00'));
  await page.locator('#session-date').fill('2026-03-30');
  await page.locator('#session-position').fill('30');
  await button(page, 'Add session').click();
  await expect(page.locator('#session-position')).toHaveValue('');
  await button(page, 'Plan').click();
  await button(page, 'Plan next quarter').click();
  await button(page, 'Save plan').click();
  const files = name => JSON.parse(Buffer.from(cloud.published.snapshot[name], 'base64'));
  await expect.poll(() => files('books.json').planned_quarter?.start_date).toBe('2026-04-01');
  const book = files('books.json').sections[0].books[0];
  cloud.retained = files('sessions.json').sessions[book.id].map(({ id, date, current_page }) => ({
    id, date, position: current_page, start_position: 0, deleted: false, book_id: book.id, plan_id: origin, format: 'Physical books',
  }));
  await page.clock.setFixedTime(new Date('2026-04-01T12:00:00'));
  await page.reload();
  await button(page, 'Plan').click();
  await expect(page.locator('#sync-status')).toHaveText('Synced');
  await button(page, 'Activate queued quarter').click();
  await expect.poll(() => files('plan.json').start_date).toBe('2026-04-01');
  expect(files('plan.json').schedule_revisions).toMatchObject([{ kind: 'initial', start_date: '2026-04-01' }]);
  expect(files('sessions.json').sessions[book.id]).toEqual([]);
  expect(files('books.json').sections[0].books[0]).toMatchObject({ id: book.id, current_page: 30, carry_position: 30 });
  await button(page, 'Historical data').click();
  await expect(page.locator('#saved-plan-detail')).toContainText('Archived paperback');
});

test('only the earliest due draft activates and later drafts survive offline rollover and sync', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2026-12-01T12:00:00'));
  const cloud = await setup({ page, context, existing: fixtureSnapshot('queued-quarter') });
  const readPublished = name => JSON.parse(Buffer.from(cloud.published.snapshot[name], 'base64'));
  const previous = cloud.published.snapshot;
  await button(page, 'Add queued quarter').click();
  await page.getByText('Change dates', { exact: true }).click();
  await page.getByLabel('Queued start date').fill('2027-04-04');
  await page.getByLabel('Queued end date').fill('2027-05-04');
  await page.getByRole('textbox', { name: 'Title', exact: true }).fill('Later after rollover');
  await page.getByLabel('End page/time').fill('20');
  await button(page, 'Add').click();
  await button(page, 'Save plan').click();
  await expect.poll(() => readPublished('books.json').queued_quarters?.length).toBe(1);
  const [later] = readPublished('books.json').queued_quarters;
  await expect(button(page, 'Activate queued quarter')).toBeHidden();

  await page.clock.setFixedTime(new Date('2027-04-05T12:00:00'));
  await page.reload();
  await button(page, 'Plan').click();
  await expect(page.locator('#sync-status')).toHaveText('Synced');
  const activate = button(page, 'Activate queued quarter');
  await expect(activate).toHaveAccessibleDescription(/2027-01-01 to 2027-03-31/);
  await context.setOffline(true);
  await activate.click();
  await expect(page.locator('#planned-quarter-summary')).toContainText('2027-04-04 to 2027-05-04');
  await page.reload();
  await button(page, 'Plan').click();
  await expect(activate).toHaveAccessibleDescription(/2027-04-04 to 2027-05-04/);
  expect(cloud.published.snapshot.lineage).toBe(previous.lineage);
  await context.setOffline(false);
  await expect.poll(() => readPublished('plan.json')).toMatchObject({ start_date: '2027-01-01', end_date: '2027-03-31' });
  const { id, ...planned } = later;
  expect(readPublished('books.json').planned_quarter).toEqual(planned);
  expect(readPublished('books.json').planned_quarter_id).toBe(id);
  expect(readPublished('books.json').sections[0].books.map(book => book.id)).toEqual(['ongoing', 'paired', 'next-story']);
  expect(readPublished('books.json').sections[0].books[0]).toMatchObject({ id: 'ongoing', carry_position: 40 });
  expect(readPublished('sessions.json').sessions.ongoing).toEqual([]);
  expect(cloud.saved.has(previous.lineage)).toBe(true);
});

test('ordinary activation uses normal sync and archives the prior plan without enabling history writes', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2027-04-05T12:00:00'));
  const existing = changeFile(fixtureSnapshot('queued-quarter'), 'books.json', books => {
    books.queued_quarters = [{ id: 'later', start_date: '2027-04-04', end_date: '2027-05-04',
      sections: books.sections.map(({ label }) => ({ label, books: [] })) }];
  });
  const cloud = await setup({ page, context, existing, url: './' });
  const activate = button(page, 'Activate queued quarter');
  await expect(activate).toHaveAccessibleDescription(/2027-01-01 to 2027-03-31/);
  await activate.click();
  const readPublished = name => JSON.parse(Buffer.from(cloud.published.snapshot[name], 'base64'));
  await expect.poll(() => readPublished('plan.json')).toMatchObject({ start_date: '2027-01-01', end_date: '2027-03-31' });
  expect(cloud.writes).toEqual(['save_reading_plan']);
  expect(cloud.published.snapshot.lineage).not.toBe(existing.lineage);
  expect(readPublished('books.json').sections[0].books[0]).toMatchObject({ id: 'ongoing', carry_position: 40 });
  expect(readPublished('sessions.json').sessions.ongoing).toEqual([]);
  expect(readPublished('books.json').planned_quarter).toMatchObject({ start_date: '2027-04-04', end_date: '2027-05-04' });
  await expect(activate).toHaveAccessibleDescription(/2027-04-04 to 2027-05-04/);
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  await expect(page.locator('#backup-archives')).toContainText('2026-07-03 to 2026-09-30');
});

test('a custom queued quarter activates on its saved dates and carries progress through sync repair', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2026-11-25T12:00:00'));
  const existing = changeFile(fixtureSnapshot('reversed-history'), 'sessions.json', file => {
    file.erased_books = { ordered: '2026-11-25' };
  });
  const cloud = await setup({ page, context, existing });
  const published = name => JSON.parse(Buffer.from(cloud.published.snapshot[name], 'base64'));
  await button(page, 'Session').click();
  await logPage(page, '12');
  await button(page, 'Plan').click();
  await button(page, 'Plan next quarter').click();
  await page.getByText('Change dates', { exact: true }).click();
  await page.getByLabel('Queued start date').fill('2027-01-12');
  await page.getByLabel('Queued end date').fill('2027-02-20');
  await button(page, 'Save plan').click();
  await expect.poll(() => published('books.json').planned_quarter).toMatchObject({
    start_date: '2027-01-12', end_date: '2027-02-20',
  });
  await expect(button(page, 'Activate queued quarter')).toBeHidden();
  await page.clock.setFixedTime(new Date('2027-01-15T12:00:00'));
  await page.reload();
  await button(page, 'Plan').click();
  await expect(page.locator('#sync-status')).toHaveText('Synced');
  await button(page, 'Activate queued quarter').click();
  await expect.poll(() => published('plan.json')).toMatchObject({
    start_date: '2027-01-12', end_date: '2027-02-20', end_label: 'Target finish date',
  });
  await button(page, 'Session').click();
  await page.locator('#session-position').fill('15');
  await button(page, 'Add session').click();
  await expect.poll(() => published('sessions.json').sessions.ordered[0]?.current_page).toBe(15);
  expect(published('sessions.json').sessions.ordered[0].pages_read).toBe(3);
  expect(published('books.json').sections[0].books[0]).toMatchObject({ current_page: 15, carry_position: 12 });
  await button(page, 'Plan').click();
  await button(page, 'Historical data').click();
  await expect(page.locator('#saved-plan-detail .b-session-line')).toHaveCount(1);
});

test('a legacy single queued draft activates on the quarter containing today', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2027-07-15T12:00:00'));
  let existing = fixtureSnapshot('queued-quarter');
  existing = changeFile(existing, 'plan.json', file => { file.end_date = '2027-05-15'; });
  existing = changeFile(existing, 'books.json', file => {
    file.planned_quarter = { start_date: '2027-04-01', sections: file.planned_quarter.sections };
  });
  const cloud = await setup({ page, context, existing });
  const published = name => JSON.parse(Buffer.from(cloud.published.snapshot[name], 'base64'));
  const rule = await page.evaluate(() => {
    const current = (planned, tail = []) => ({ plan: { end_date: '2027-05-15' }, books: { planned_quarter: planned, queued_quarters: tail } });
    const legacy = { startDate: '2027-04-01', endDate: null };
    return {
      legacyRolled: quarterIsDue(current({ start_date: '2027-04-01' }), legacy, '2027-07-15'),
      legacyFuture: quarterIsDue(current(null), { startDate: '2027-10-01', endDate: null }, '2027-07-15'),
      multiSaved: quarterIsDue(current({ start_date: '2027-04-01' }, [{ id: 'later', start_date: '2027-07-01' }]),
        legacy, '2027-07-15'),
      explicitSaved: quarterIsDue(current({ start_date: '2027-04-01', end_date: '2027-06-30' }),
        { startDate: '2027-04-01', endDate: '2027-06-30' }, '2027-07-15'),
      explicitDue: quarterIsDue(current({ start_date: '2027-06-01', end_date: '2027-07-01' }),
        { startDate: '2027-06-01', endDate: '2027-07-01' }, '2027-07-15'),
    };
  });
  expect(rule).toEqual({ legacyRolled: true, legacyFuture: false, multiSaved: false, explicitSaved: false, explicitDue: true });
  const activate = button(page, 'Activate queued quarter');
  await expect(activate).toBeVisible();
  await activate.click();
  await expect.poll(() => published('plan.json')).toMatchObject({
    start_date: '2027-07-01', end_date: '2027-09-30', end_label: 'Quarter end',
  });
});

test('removing a book before its latest session syncs preserves that session for upload', async ({ page, context }) => {
  const cloud = await setup({ page, context });
  const book = JSON.parse(Buffer.from(cloud.published.snapshot['books.json'], 'base64')).sections[0].books[0];
  await context.setOffline(true);
  await button(page, 'Session').click();
  await page.locator('#session-position').fill('12');
  await button(page, 'Add session').click();
  await expect(page.locator('#session-position')).toHaveValue('');
  await button(page, 'Books').click();
  await openBook(page, book.title);
  await page.locator('#delete-book').click();
  await expect(page.locator('#book-delete-question')).toContainText('Its reading sessions will be kept.');
  await page.locator('#confirm-delete-book').click();
  await expect(page.locator('#books-board')).not.toContainText(book.title);
  await context.setOffline(false);
  const sessionsFile = () => JSON.parse(Buffer.from(cloud.published.snapshot['sessions.json'], 'base64'));
  await expect.poll(() => Object.values(sessionsFile().retained || {})).toMatchObject([
    { book_id: book.id, format: 'Physical books', position: 12, start_position: 0, deleted: false },
  ]);
  expect(sessionsFile().sessions).toEqual({});
});

test('an explicit rollover keeps the prior plan browsable without making it current', async ({ page, context }) => {
  const cloud = await setup({ page, context });
  const history = page.locator('#saved-plans');
  await button(page, 'Session').click();
  await page.locator('#session-position').fill('12');
  await button(page, 'Add session').click();
  await expect(page.locator('#session-position')).toHaveValue('');
  await button(page, 'Settings').click();
  await expect(page.getByRole('status').filter({ hasText: /^Synced$/ })).toBeVisible();
  await button(page, 'Plan').click();
  await button(page, 'Historical data').click();
  await expect(history.locator('#saved-plans-status')).toHaveText('No past reading plans.');
  await page.locator('[data-plan-section="setup"]').click();
  await draft(page, 'Current ebook');
  await expect(page.getByText('The published plan will be saved in Past reading plans.')).toBeVisible();
  await button(page, 'Create plan').click();
  await expect(page.getByRole('dialog', { name: 'New plan' })).toBeHidden();
  await button(page, 'Historical data').click();
  const pastCard = history.locator('.b-past-card');
  await expect(pastCard).toHaveCount(1);
  await pastCard.locator('summary').first().click();
  await expect(history).toContainText('Archived paperback');
  const pastBook = pastCard.locator('details.plain').filter({ has: page.locator('summary b', { hasText: 'Archived paperback' }) });
  await pastBook.locator('summary').click();
  await expect(pastBook.locator('.b-session-line .r')).toHaveText(['p. 12 · +12 pages']);
  await expect(history).not.toContainText('Current ebook');
  await button(page, 'Books').click();
  await expect(page.locator('#books-board')).toContainText('Current ebook');
  await expect(page.locator('#books-board')).not.toContainText('Archived paperback');
  expect(cloud.writes).toEqual(['save_reading_plan', 'save_reading_plan', 'start_reading_plan']);
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  await button(page, 'Sign out on this device').click();
  await button(page, 'Plan').click();
  await button(page, 'Historical data').click();
  await expect(history).toBeVisible();
  await expect(history).not.toContainText('Archived paperback');
});

test('a stale or failed start leaves the current plan in place', async ({ page, context }) => {
  const cloud = await setup({ page, context });
  const original = cloud.published;
  await draft(page, 'Never published');
  for (const [failure, message] of [
    ['stale', 'The published plan changed. Check sync before starting a new plan.'],
    ['unavailable', 'Could not confirm the new plan. Check sync before trying again.'],
  ]) {
    cloud.startFailure = failure;
    await button(page, 'Create plan').click();
    await expect(page.getByRole('dialog', { name: 'New plan' }).getByRole('alert')).toHaveText(message);
    expect(cloud.published).toEqual(original);
  }
  await button(page, 'Cancel').click();
  await button(page, 'Books').click();
  await expect(page.locator('#books-board')).toContainText('Archived paperback');
  await expect(page.locator('#books-board')).not.toContainText('Never published');
});

test('two offline starts survive restart and publish once after lost replies', async ({ page, context }) => {
  const cloud = await setup({ page, context });
  const initial = cloud.published;
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  const forecast = () => page.evaluate(() => window.forecastReadingSessions(readBundleData()));
  let earlierSession;
  for (const title of ['First offline plan', 'Second offline plan']) {
    await draft(page, title);
    await button(page, 'Create plan').click();
    await expect(page.getByRole('dialog', { name: 'New plan' })).toBeHidden();
    if (title === 'First offline plan') {
      await button(page, 'Session').click();
      await page.locator('#session-position').fill('12');
      await button(page, 'Add session').click();
      await expect(page.locator('#session-position')).toHaveValue('');
      [earlierSession] = await forecast();
      expect(earlierSession).toMatchObject({ current_page: 12, pages_read: 12 });
      await button(page, 'Plan').click();
    }
  }
  await page.reload();
  await button(page, 'Books').click();
  await expect(page.locator('#books-board')).toContainText('Second offline plan');
  expect(await forecast()).toEqual([earlierSession]);
  expect(cloud.published).toEqual(initial);
  cloud.archiveFailure = 'lost reply';
  cloud.startFailure = 'lost reply';
  await context.setOffline(false);
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  await page.getByText('Connection and recovery', { exact: true }).click();
  await expect.poll(() => cloud.saved.size).toBe(1);
  await expect(button(page, 'Retry now')).toBeVisible();
  expect(cloud.published).toEqual(initial);
  cloud.archiveFailure = null;
  const { current_page, pages_read, ...retained } = earlierSession;
  cloud.retained = [retained];
  await button(page, 'Retry now').click();
  await expect.poll(() => cloud.published.revision).not.toBe(initial.revision);
  await expect(button(page, 'Retry now')).toBeVisible();
  const committed = cloud.published;
  expect(committed.revision).not.toBe(initial.revision);
  await page.reload();
  await button(page, 'Settings').click();
  await expect(page.locator('#sync-status')).toHaveText('Synced');
  expect(cloud.published).toEqual(committed);
  expect(cloud.saved.size).toBe(2);
  expect(cloud.saved.get(initial.snapshot.lineage)).toEqual(initial.snapshot);
  expect(cloud.starts).toHaveLength(2);
  expect(cloud.starts[1]).toEqual(cloud.starts[0]);
  const titles = snapshot => JSON.parse(Buffer.from(snapshot['books.json'], 'base64')).sections.flatMap(s => s.books.map(b => b.title));
  const first = [...cloud.saved.values()].find(snapshot => titles(snapshot).includes('First offline plan'));
  expect(first).toBeDefined();
  const sessions = JSON.parse(Buffer.from(first['sessions.json'], 'base64')).sessions;
  expect(Object.values(sessions).flat()).toMatchObject([{ current_page: 12 }]);
  expect(titles(committed.snapshot)).toEqual(['Second offline plan']);
  await expect.poll(forecast).toEqual([earlierSession]);
});

test('an interrupted local install resumes offline on restart', async ({ page, context }) => {
  const cloud = await setup({ page, context });
  const initial = cloud.published;
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await draft(page, 'Interrupted install');
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === readerStorage.physicalKey('reading-plan-bundle-v1')) throw new DOMException('Simulated interrupted save', 'QuotaExceededError');
      return setItem.call(this, key, value);
    };
  });
  await button(page, 'Create plan').click();
  await expect(page.getByRole('alert')).toContainText('Simulated interrupted save');
  expect(cloud.published).toEqual(initial);
  await page.reload();
  await button(page, 'Books').click();
  await expect(page.locator('#books-board')).toContainText('Interrupted install');
  await context.setOffline(false);
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  await expect(page.locator('#sync-status')).toHaveText('Synced');
  expect(cloud.starts).toHaveLength(1);
  expect(cloud.saved.get(initial.snapshot.lineage)).toEqual(initial.snapshot);
});

test('a different connection cannot upload or consume pending plans', async ({ page, context }) => {
  const cloud = await setup({ page, context });
  const initial = cloud.published;
  await context.setOffline(true);
  await draft(page, 'Original owner earlier plan');
  await button(page, 'Create plan').click();
  await expect(page.getByRole('dialog', { name: 'New plan' })).toBeHidden();
  await button(page, 'Session').click();
  await page.locator('#session-position').fill('12');
  await button(page, 'Add session').click();
  await expect(page.locator('#session-position')).toHaveValue('');
  await button(page, 'Plan').click();
  await draft(page, 'Original owner plan');
  await button(page, 'Create plan').click();
  await expect(page.getByRole('dialog', { name: 'New plan' })).toBeHidden();
  const forecast = () => page.evaluate(() => {
    const bundle = readBundleData();
    return bundle ? window.forecastReadingSessions(bundle) : null;
  });
  expect(await forecast()).toMatchObject([{ pages_read: 12 }]);
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  await button(page, 'Sign out on this device').click();
  await context.setOffline(false);

  cloud.owner = 'different-owner';
  await signIn(page);
  await expect(page.locator('#source-status')).toContainText('JSON not loaded');
  expect(await forecast()).toBeNull();
  expect(cloud.published).toEqual(initial);
  expect(cloud.writes).toEqual(['save_reading_plan']);
  await button(page, 'Sign out on this device').click();
  cloud.owner = 'reader';
  await signIn(page);
  page.once('dialog', dialog => dialog.accept());
  await button(page, 'Resume automatic sync').click();
  await expect(page.locator('#sync-status')).toHaveText('Synced');
  expect(cloud.starts).toHaveLength(1);
  expect(cloud.saved.get(initial.snapshot.lineage)).toEqual(initial.snapshot);
  await button(page, 'Books').click();
  await expect(page.locator('#books-board')).toContainText('Original owner plan');
});

test('a late acknowledgment does not offer to reactivate an archived plan', async ({ page, context }) => {
  const cloud = await setup({ page, context });
  await context.setOffline(true);
  await draft(page, 'Offline successor');
  await button(page, 'Create plan').click();
  await expect(page.getByRole('dialog', { name: 'New plan' })).toBeHidden();
  cloud.startFailure = 'lost reply';
  await context.setOffline(false);
  await expect.poll(() => cloud.starts.length).toBe(1);
  cloud.replacePublished('Later published plan');
  const latest = cloud.published;
  await page.reload();
  await button(page, 'Settings').click();
  await page.getByText('Connection and recovery', { exact: true }).click();
  await expect(page.locator('#sync-preview')).toContainText('already published and later archived');
  await expect(button(page, 'Use saved offline plan')).toBeHidden();
  expect(cloud.published).toEqual(latest);
  await button(page, 'Keep published plan').click();
  await expect(page.locator('#sync-status')).toContainText('Kept the published plan.');
  expect(cloud.published).toEqual(latest);
  expect(cloud.starts).toHaveLength(2);
  expect(cloud.saved.size).toBe(2);
});

test('a late rollover receipt preserves newer edits as a recovery ZIP without blocking another start', async ({ page, context, browser, baseURL }) => {
  const cloud = await setup({ page, context });
  await context.setOffline(true);
  await draft(page, 'Offline successor');
  await button(page, 'Create plan').click();
  await expect(page.getByRole('dialog', { name: 'New plan' })).toBeHidden();
  cloud.startFailure = 'lost reply';
  await context.setOffline(false);
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  await expect(button(page, 'Retry now')).toBeVisible();
  const committed = cloud.published;
  await context.setOffline(true);
  await button(page, 'Books').click();
  await openBook(page, 'Offline successor');
  await page.locator('#book-title').fill('Later unsynced edit');
  await saveDetail(page);
  cloud.startFailure = null;

  const other = await browser.newContext({ baseURL });
  try {
    await cloud.connect(other);
    const peer = await other.newPage();
    await peer.goto('./?test-plan-history=1');
    await link(peer, 'Adopt published plan');
    await button(peer, 'Books').click();
    await openBook(peer, 'Offline successor');
    await peer.locator('#book-title').fill('Peer edit before archive');
    await saveDetail(peer);
    await expect.poll(() => cloud.published.revision).not.toBe(committed.revision);
    const finalArchived = cloud.published.snapshot;
    await button(peer, 'Plan').click();
    await draft(peer, 'Peer rollover');
    await button(peer, 'Create plan').click();
    await expect(peer.getByRole('dialog', { name: 'New plan' })).toBeHidden();
    cloud.editPublished('books.json', file => { file.sections[0].books[0].title = 'Peer rollover with newer edit'; });
    const newest = cloud.published;

    await context.setOffline(false);
    await button(page, 'Session').click();
    await button(page, 'Settings').click();
    await expect(page.locator('#sync-preview')).toContainText('Later unsynced edit');
    await expect(page.locator('#sync-preview')).toContainText('Peer rollover with newer edit');
    await expect(button(page, 'Use saved offline plan')).toHaveCount(0);
    expect(cloud.published).toEqual(newest);
    await button(page, 'Keep published plan').click();
    await expect(page.locator('#sync-status')).toContainText('Your edits are in Past reading plans.');
    expect(cloud.published).toEqual(newest);
    expect(cloud.saved.get(committed.snapshot.lineage)).toEqual(finalArchived);
    await button(page, 'Plan').click();
    await button(page, 'Historical data').click();
    const past = page.locator('#saved-plan-detail');
    const recovery = past.locator('.b-past-card').filter({ hasText: 'Recovered edits' });
    await expect(recovery).toHaveCount(1);
    await recovery.locator('summary').first().click();
    await expect(recovery).toContainText('Later unsynced edit');
    const download = page.waitForEvent('download');
    await recovery.getByRole('button', { name: 'Download recovered plan ZIP', exact: true }).click();
    expect((await download).suggestedFilename()).toBe('recovered-reading-plan.zip');
    await page.locator('[data-plan-section="setup"]').click();
    await draft(page, 'New start after recovery');
    await button(page, 'Create plan').click();
    await expect(page.getByRole('dialog', { name: 'New plan' })).toBeHidden();
    expect(cloud.saved.get(newest.snapshot.lineage)).toEqual(newest.snapshot);
  } finally { await other.close(); }
});

for (const scenario of ['pending offline start', 'interrupted choice on another device']) {
  test(`keeping the published plan applies local deletions and syncs the repair: ${scenario}`, async ({ page, context }) => {
    const cloud = await setup({ page, context, existing: fixtureSnapshot('history-transfer') });
    await context.setOffline(true);
    if (scenario === 'pending offline start') {
      await draft(page, 'Offline successor');
      await button(page, 'Create plan').click();
      await expect(page.getByRole('dialog', { name: 'New plan' })).toBeHidden();
    } else {
      const id = randomUUID();
      cloud.offers.set(id, { id, snapshot: fixtureSnapshot('schedule-baselines'), recovery: false, use_candidate: null });
    }
    cloud.replacePublished('Published successor');
    const published = cloud.published;
    await page.evaluate(() => window.rememberReadingErasures({ erased_books: { paper: '2026-11-25' } }));
    await button(page, 'Session').click();
    await button(page, 'Settings').click();
    await context.setOffline(false);
    await expect(page.locator('#sync-preview')).toContainText('Published successor');
    if (scenario === 'interrupted choice on another device') {
      await page.evaluate(() => {
        const setItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function(key, value) {
          if (key === readerStorage.physicalKey('reading-plan-bundle-v1')) throw Error('Interrupted choice');
          return setItem.call(this, key, value);
        };
      });
    }
    await button(page, 'Keep published plan').click();
    if (scenario === 'interrupted choice on another device') {
      await expect(page.locator('#sync-status')).toContainText('Interrupted choice');
      expect(cloud.published).toEqual(published);
      await page.reload();
    }
    await expect.poll(() => page.evaluate(() => readBundleFiles().encoded.lineage)).toBe(published.snapshot.lineage);
    const installed = await page.evaluate(() => readBundleFiles());
    expect(installed.books.sections[0].books[0]).toMatchObject({ title: 'Published successor', current_page: null, pages_read: 0 });
    expect(installed.sessions.sessions.paper).toEqual([]);
    expect(installed.sessions.erased_books).toEqual({ paper: '2026-11-25' });
    await expect.poll(() => cloud.published.revision).not.toBe(published.revision);
    expect(cloud.published.snapshot).toEqual(installed.encoded);
    expect(cloud.writes).toEqual(['save_reading_plan']);
  });
}

for (const choice of ['Keep published plan', 'Use saved offline plan']) {
  test(`offline activations on two devices require a choice: ${choice}`, async ({ page, context, browser, baseURL }) => {
    const cloud = await setup({ page, context });
    const other = await browser.newContext({ baseURL });
    try {
      await cloud.connect(other);
      const peer = await other.newPage();
      await peer.goto('./?test-plan-history=1');
      await link(peer, 'Adopt published plan');
      await button(peer, 'Plan').click();
      await context.setOffline(true);
      await other.setOffline(true);
      for (const [device, title] of [[page, 'First device plan'], [peer, 'Second device plan']]) {
        await draft(device, title);
        await button(device, 'Create plan').click();
        await expect(device.getByRole('dialog', { name: 'New plan' })).toBeHidden();
        await button(device, 'Session').click();
        await button(device, 'Settings').click();
      }
      await button(peer, 'Books').click();
      await openBook(peer, 'Second device plan');
      await peer.locator('#book-title').fill('Latest offline edits');
      await saveDetail(peer);
      await button(peer, 'Session').click();
      await button(peer, 'Settings').click();
      await context.setOffline(false);
      await expect(page.locator('#sync-status')).toHaveText('Synced');
      const first = cloud.published;
      cloud.loseOfferReply = true;
      await other.setOffline(false);
      await expect(button(peer, 'Retry now')).toBeVisible();
      await button(peer, 'Retry now').click();
      await expect(peer.locator('#sync-status')).toContainText('Choose which plan to use.');
      await expect(peer.locator('#sync-preview')).toContainText('Latest offline edits');
      await expect(peer.locator('#sync-preview')).toContainText('First device plan');
      expect(cloud.published).toEqual(first);
      expect(cloud.starts).toHaveLength(1);
      expect(cloud.offers.size).toBe(1);
      await other.close();
      await page.reload();
      await button(page, 'Settings').click();
      await expect(page.locator('#sync-preview')).toContainText('Latest offline edits');
      cloud.beforeChoice = () => cloud.editPublished('books.json', file => { file.sections[0].books[0].title = 'Later published edit'; });
      await button(page, choice).click();
      await expect(page.locator('#sync-preview')).toContainText('Later published edit');
      const latest = cloud.published;
      expect(latest.snapshot.lineage).toBe(first.snapshot.lineage);
      cloud.loseChoiceReply = true;
      await button(page, choice).click();
      await expect(button(page, 'Retry now')).toBeVisible();
      await page.reload();
      await button(page, 'Settings').click();
      await expect(page.locator('#sync-status')).toHaveText('Synced');
      const [offer] = cloud.offers.values();
      expect(offer.use_candidate).toBe(choice !== 'Keep published plan');
      if (choice === 'Keep published plan') expect(cloud.published).toEqual(latest);
      else expect(cloud.saved.get(first.snapshot.lineage)).toEqual(latest.snapshot);
      expect(cloud.saved.size).toBe(2);
      await button(page, 'Books').click();
      await expect(page.locator('#books-board')).toContainText(choice === 'Keep published plan' ? 'Later published edit' : 'Latest offline edits');
    } finally { await other.close(); }
  });
}

test('after a lost committed reply, reconnect retries the exact rollover and installs the current successor', async ({ page, context }) => {
  const cloud = await setup({ page, context });
  const original = cloud.published;
  cloud.startFailure = 'lost reply';
  await draft(page, 'Recovered successor');
  await button(page, 'Create plan').click();
  await expect(page.getByRole('dialog', { name: 'New plan' }).getByRole('alert')).toContainText('Could not confirm');
  await button(page, 'Cancel').click();
  await button(page, 'Books').click();
  await expect(page.locator('#books-board')).toContainText('Archived paperback');
  const committed = cloud.published;
  expect(committed.revision).not.toBe(original.revision);

  await page.reload();
  await button(page, 'Settings').click();
  await expect(page.locator('#sync-status')).toHaveText('Synced');
  await button(page, 'Books').click();
  await expect(page.locator('#books-board')).toContainText('Recovered successor');
  expect(cloud.starts).toHaveLength(2);
  expect(cloud.starts[1]).toEqual(cloud.starts[0]);
  expect(cloud.published).toEqual(committed);
  expect([...cloud.saved.values()]).toEqual([original.snapshot]);
});

test('if the old plan is still current, reconnect waits for an explicit rollover retry', async ({ page, context }) => {
  const cloud = await setup({ page, context });
  cloud.startFailure = 'unavailable';
  await draft(page, 'Pending successor');
  await button(page, 'Create plan').click();
  await expect(page.getByRole('dialog', { name: 'New plan' }).getByRole('alert')).toContainText('Could not confirm');
  const original = cloud.published;
  cloud.startFailure = null;
  await page.reload();
  await button(page, 'Settings').click();
  await page.getByText('Connection and recovery', { exact: true }).click();
  const retry = button(page, 'Retry pending rollover');
  await expect(retry).toBeVisible();
  expect(cloud.published).toEqual(original);
  expect(cloud.starts).toHaveLength(1);
  await retry.click();
  await expect(page.locator('#sync-status')).toHaveText('Synced');
  expect(cloud.starts).toHaveLength(2);
  expect(cloud.starts[1]).toEqual(cloud.starts[0]);
});

for (const edited of ['published', 'local']) {
  test(`reconnecting after a lost rollover reply preserves ${edited} edits`, async ({ page, context }) => {
    const cloud = await setup({ page, context });
    cloud.startFailure = 'lost reply';
    await draft(page, 'Unconfirmed successor');
    await button(page, 'Create plan').click();
    await expect(page.getByRole('dialog', { name: 'New plan' }).getByRole('alert')).toContainText('Could not confirm');
    await button(page, 'Cancel').click();
    if (edited === 'published') {
      cloud.editPublished('books.json', file => { file.sections[0].books[0].title = 'Remotely edited successor'; });
    } else {
      await context.setOffline(true);
      await button(page, 'Session').click();
      await page.locator('#session-position').fill('12');
      await button(page, 'Add session').click();
      await expect(page.locator('#session-position')).toHaveValue('');
      await context.setOffline(false);
    }
    const latest = cloud.published;
    await page.reload();
    await button(page, 'Settings').click();
    await expect(page.locator('#sync-status')).toContainText('Back up and choose which whole plan to use.');
    await button(page, 'Books').click();
    await expect(page.locator('#books-board')).toContainText('Archived paperback');
    if (edited === 'local') await expect(page.locator('#books-board')).toContainText('p. 12 / 100');
    expect(cloud.published).toEqual(latest);
    expect(cloud.writes).toEqual(['save_reading_plan', 'start_reading_plan']);
  });
}

test('a saved plan shows same-day sessions by position, not file or ID order', async ({ page, context }) => {
  const original = changeFile(fixtureSnapshot('reversed-history'), 'sessions.json', file => {
    const [later, earlier] = file.sessions.ordered;
    later.date = earlier.date;
    later.pages_read = 1;
    const removed = { id: 'deleted', date: earlier.date, current_page: 20, pages_read: 10 };
    file.sessions.ordered = [later, removed, earlier, { ...removed, id: 'deleted ', deleted: true }, { ...later, id: ` ${later.id}` }];
  });
  const cloud = await setup({ page, context, existing: { ...original, lineage: randomUUID() } });
  // Repair preserves both legacy copies; the untouched archive displays their contribution once.
  const repaired = JSON.parse(Buffer.from(cloud.published.snapshot['sessions.json'], 'base64'));
  expect(repaired.sessions.ordered.map(row => [row.current_page, row.pages_read])).toEqual([
    [10, 10], [20, 10], [20, 10], [30, 20], [30, 20],
  ]);
  cloud.saved.set(original.lineage, original);

  const history = page.locator('#saved-plans');
  await button(page, 'Historical data').click();
  const card = history.locator('.b-past-card');
  await expect(card).toHaveCount(1);
  await card.locator('summary').first().click();
  const book = card.locator('details.plain').filter({ has: page.locator('summary b', { hasText: 'Ordered' }) });
  await book.locator('summary').click();
  await expect(book.locator('.b-session-line .r')).toHaveText(['p. 10 · +10 pages', 'p. 30 · +20 pages']);
});

test('after reconnect, a device without a deletion marker hides tombstoned sessions in saved plans', async ({ page, context }) => {
  const cloud = await setup({ page, context });
  const snapshot = fixtureSnapshot('reversed-history');
  cloud.saved.set(snapshot.lineage, snapshot);
  const history = page.locator('#saved-plans');
  await button(page, 'Historical data').click();
  const card = history.locator('.b-past-card');
  await expect(card).toHaveCount(1);
  await expect(card.locator('.b-session-line')).toHaveCount(2);
  // Another device erased the book; only the server's tombstones arrive here.
  const sessions = JSON.parse(Buffer.from(snapshot['sessions.json'], 'base64')).sessions.ordered;
  cloud.retained = sessions.map(({ id, date }) => ({ id, plan_id: snapshot.lineage, book_id: 'ordered',
    format: 'Physical books', date, position: 0, start_position: 0, deleted: true }));
  await context.setOffline(true);
  await context.setOffline(false);
  await expect.poll(() => page.evaluate(() => JSON.parse(readerStorage.getItem('reading-plan-erased-books-v1')))).toBeNull();
  await expect.poll(() => page.evaluate(() => window.ReadingPlanHistory.retainedSessions()?.length)).toBe(2);
  await expect(card.locator('.b-session-line')).toHaveCount(0);
  await expect(history).toContainText('Ordered');
});

test('explicit schedule revisions retain the targets before progress, rest days and a deadline override', async ({ page, context }) => {
  const created = new Date('2026-11-25T12:00:00');
  await page.clock.setFixedTime(created);
  const cloud = await setup({ page, context, finish: '2026-12-04' });
  const revisions = page.locator('#current-schedule-revisions');
  await button(page, 'Historical data').click();
  await expect(revisions.locator('.b-step')).toHaveCount(1);
  await expect(revisions.locator('.b-step')).toContainText('Initial schedule');
  await expect(revisions.locator('.b-step')).toContainText(/25 Nov 2026, \d{2}:\d{2}/);

  await button(page, 'Session').click();
  await page.locator('#session-position').fill('12');
  await button(page, 'Add session').click();
  await expect(page.locator('#session-position')).toHaveValue('');
  await button(page, 'Plan').click();
  await expect(revisions.locator('.b-step')).toHaveCount(1);

  await button(page, 'Rest days').click();
  const rest = page.getByRole('dialog', { name: 'Rest days' });
  await chooseDate(page, rest.getByLabel('Rest-day start'), '2026-11-26');
  await chooseDate(page, rest.getByLabel('Rest-day end'), '2026-11-26');
  await button(page, 'Add rest-day range').click();
  await expect(rest.locator('li')).toHaveCount(1);
  await page.locator('#close-rest-days').click();

  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  await expect(page.locator('#sync-status')).toHaveText('Synced');
  cloud.loseNextSave = true;
  await button(page, 'Books').click();
  await openBook(page, 'Archived paperback');
  await chooseDate(page, page.getByLabel('Deadline override', { exact: true }), '2026-11-30');
  await saveDetail(page);
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  await button(page, 'Retry now').click();
  await expect(page.locator('#sync-status')).toHaveText('Synced');
  await button(page, 'Plan').click();
  await button(page, 'Historical data').click();
  await expect(revisions.locator('.b-step')).toHaveCount(3);
  for (const kind of ['Initial schedule', 'Baseline recalculation', 'Deadline override']) {
    await expect(revisions.locator('.b-step').filter({ hasText: kind })).toHaveCount(1);
  }
  await expect(revisions.locator('.b-diff')).toContainText('17.60 pages/day');
  await expect(revisions.locator('.b-diff')).toContainText('30 Nov 2026');

  const beforeRefresh = cloud.published;
  await page.clock.setFixedTime(new Date('2026-11-27T12:00:00'));
  await page.reload();
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  await expect(page.locator('#sync-status')).toHaveText('Synced');
  await button(page, 'Plan').click();
  await button(page, 'Historical data').click();
  await expect(revisions.locator('.b-step')).toHaveCount(3);
  expect(cloud.published).toEqual(beforeRefresh);

  await page.locator('[data-plan-section="setup"]').click();
  await draft(page, 'Successor');
  await button(page, 'Create plan').click();
  await expect(page.getByRole('dialog', { name: 'New plan' })).toBeHidden();
  expect(cloud.saved.size).toBe(1);
  await button(page, 'Historical data').click();
  const past = page.locator('#saved-plan-detail');
  const card = past.locator('.b-past-card');
  await expect(card).toHaveCount(1);
  await card.locator('summary').first().click();
  const revDetails = card.locator('.b-past-rev details.plain');
  await expect(revDetails).toHaveCount(3);
  const initial = revDetails.filter({ has: page.locator('summary', { hasText: 'Initial schedule' }) });
  await initial.locator('summary').click();
  await expect(initial).toContainText('10.00 pages/day');
  const recalculation = revDetails.filter({ has: page.locator('summary', { hasText: 'Baseline recalculation' }) });
  await recalculation.locator('summary').click();
  await expect(recalculation).toContainText(`${(88 / 9).toFixed(2)} pages/day`);
  await expect(recalculation).toContainText('26 Nov 2026');
  const override = revDetails.filter({ has: page.locator('summary', { hasText: 'Deadline override' }) });
  await override.locator('summary').click();
  await expect(override).toContainText('17.60 pages/day');
  await expect(override).toContainText('30 Nov 2026');
});

test('a pre-existing plan shows only its undated surviving baseline until the first schedule change', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2026-01-20T12:00:00'));
  const existing = fixtureSnapshot('schedule-baselines');
  const cloud = await setup({ page, context, existing });
  const revisions = page.locator('#current-schedule-revisions');
  await button(page, 'Historical data').click();
  await expect(revisions.locator('.b-step')).toHaveCount(1);
  const surviving = revisions.locator('.b-step').filter({ hasText: 'Surviving baseline (date unknown)' });
  await expect(surviving).toContainText('date unknown · 3 books');
  expect(cloud.published.snapshot).toEqual(existing);
  expect(cloud.writes).toEqual([]);

  await page.locator('[data-plan-section="setup"]').click();
  await button(page, 'Rest days').click();
  const rest = page.getByRole('dialog', { name: 'Rest days' });
  await chooseDate(page, rest.getByLabel('Rest-day start'), '2026-02-01');
  await chooseDate(page, rest.getByLabel('Rest-day end'), '2026-02-02');
  await button(page, 'Add rest-day range').click();
  await expect(rest.locator('li')).toHaveCount(1);
  await page.locator('#close-rest-days').click();
  await button(page, 'Historical data').click();
  await expect(revisions.locator('.b-step')).toHaveCount(2);
  await expect(revisions.locator('.b-step').filter({ hasText: 'Surviving baseline (date unknown)' })).toContainText('date unknown');
  await expect(revisions.locator('.b-step').filter({ hasText: 'Baseline recalculation' })).toContainText('20 Jan 2026');
  await expect(revisions.locator('.b-diff')).toContainText('1 Feb – 2 Feb 2026');
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  await expect(page.locator('#sync-status')).toHaveText('Synced');

  await page.reload();
  await button(page, 'Plan').click();
  await button(page, 'Historical data').click();
  await expect(revisions.locator('.b-step')).toHaveCount(2);
  await expect(revisions.locator('.b-step').filter({ hasText: 'Surviving baseline (date unknown)' })).toBeVisible();
  await expect(revisions.locator('.b-step').filter({ hasText: 'Baseline recalculation' })).toBeVisible();
});

test('offline revision history joins the other device’s revisions without a conflict or a new recalculation', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2026-11-25T12:00:00'));
  const cloud = await setup({ page, context, finish: '2026-12-04' });
  await context.setOffline(true);
  await button(page, 'Books').click();
  await openBook(page, 'Archived paperback');
  await chooseDate(page, page.getByLabel('Deadline override', { exact: true }), '2026-11-30');
  await saveDetail(page);
  const localRevisions = await page.evaluate(() => readBundleFiles().plan.schedule_revisions);
  cloud.editPublished('plan.json', plan => {
    const [initial] = plan.schedule_revisions;
    // Another device explicitly recalculated the same baseline without changing its targets.
    plan.schedule_revisions.push({ ...initial, id: randomUUID(), kind: 'baseline',
      at: new Date('2026-11-25T13:00:00').toISOString() });
  });
  const cloudRevisions = JSON.parse(Buffer.from(cloud.published.snapshot['plan.json'], 'base64')).schedule_revisions;
  await context.setOffline(false);
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  await expect(page.locator('#sync-status')).toHaveText('Synced');
  const merged = JSON.parse(Buffer.from(cloud.published.snapshot['plan.json'], 'base64')).schedule_revisions;
  expect(merged).toHaveLength(3);
  for (const revision of [...localRevisions, ...cloudRevisions]) {
    expect(merged.find(entry => entry.id === revision.id)).toEqual(revision);
  }
  await button(page, 'Plan').click();
  const revisions = page.locator('#current-schedule-revisions');
  await button(page, 'Historical data').click();
  await expect(revisions.locator('.b-step')).toHaveCount(3);
  for (const kind of ['Initial schedule', 'Baseline recalculation', 'Deadline override']) {
    await expect(revisions.locator('.b-step').filter({ hasText: kind })).toHaveCount(1);
  }
});

test('deleting book data erases it across plans, sync and old backups while keeping targets', async ({ page, context }, info) => {
  const cloud = await setup({ page, context });
  const decode = name => JSON.parse(Buffer.from(cloud.published.snapshot[name], 'base64'));
  const book = decode('books.json').sections[0].books[0];
  cloud.retained = [{ id: 'old-plan-session', plan_id: randomUUID(), format: 'Physical books', book_id: book.id,
    date: '2026-01-02', position: 40, start_position: 0, deleted: false }];
  await button(page, 'Session').click();
  await page.locator('#session-position').fill('12');
  await button(page, 'Add session').click();
  await expect(page.locator('#session-position')).toHaveValue('');
  await button(page, 'Settings').click();
  await expect(page.getByRole('status').filter({ hasText: /^Synced$/ })).toBeVisible();
  const saved = page.waitForEvent('download');
  await button(page, 'Export bundle ZIP').click();
  const archive = info.outputPath('before-erase.zip'), folder = info.outputPath('before-erase');
  await (await saved).saveAs(archive);
  extractBackup(archive, folder);
  expect(JSON.parse(readFileSync(path.join(folder, 'sessions.json'))).sessions[book.id]).toHaveLength(1);
  await context.setOffline(true);
  await button(page, 'Books').click();
  await openBook(page, book.title);
  await page.locator('#delete-book').click();
  await button(page, 'Keep').click();
  await expect(page.locator('#book-delete-confirm')).toBeHidden();
  await page.locator('#delete-book').click();
  await button(page, 'Remove and delete book data').click();
  await expect(page.locator('#book-delete-question')).toContainText('from every saved plan');
  await expect(page.locator('#book-delete-question')).toContainText('Backup files you already downloaded are not changed.');
  await expect(button(page, 'Remove from this plan')).toBeHidden();
  await button(page, 'Delete from all plans').click();
  await expect(page.locator('#books-board')).not.toContainText(book.title);
  await context.setOffline(false);
  await expect.poll(() => decode('sessions.json').erased_books?.[book.id]).toBeTruthy();
  const published = decode('sessions.json');
  expect(published.sessions).toEqual({});
  expect(Object.values(published.retained)).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'old-plan-session', book_id: book.id, position: 0, deleted: true }),
  ]));
  expect(Object.values(published.retained).every(row => row.deleted && row.position === 0)).toBe(true);
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  if (!await page.locator('#sync-signout').isVisible()) await page.getByText('Connection and recovery', { exact: true }).click();
  await button(page, 'Sign out on this device').click();
  await page.getByLabel('Bundle files').setInputFiles(['plan.json', 'books.json', 'sessions.json', 'manifest.json']
    .map(name => path.join(folder, name)));
  await confirmBundleImport(page);
  const restored = await page.evaluate(() => readBundleFiles());
  const again = restored.books.sections[0].books.find(item => item.id === book.id);
  expect(again).toMatchObject({ end_page: book.end_page, deadline_override: book.deadline_override ?? null });
  expect(again.current_page ?? null).toBeNull();
  expect(restored.sessions.sessions[book.id]).toEqual([]);
  expect(restored.sessions.erased_books[book.id]).toBeTruthy();
});
