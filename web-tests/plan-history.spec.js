const { test, expect } = require('@playwright/test');
const { randomUUID } = require('node:crypto');
const { fixtureBundle, sha256 } = require('./fixture-bundle');
const { openBook } = require('./books-helper');

const root = 'https://reading-history-test.supabase.co';
const button = (page, name) => page.getByRole('button', { name, exact: true });

function changeFile(snapshot, name, edit) {
  const file = JSON.parse(Buffer.from(snapshot[name], 'base64'));
  const manifest = JSON.parse(Buffer.from(snapshot['manifest.json'], 'base64'));
  edit(file);
  const bytes = Buffer.from(JSON.stringify(file));
  manifest.files[name] = sha256(bytes);
  return { ...snapshot, [name]: bytes.toString('base64'),
    'manifest.json': Buffer.from(JSON.stringify(manifest)).toString('base64') };
}

async function setup({ page, context }) {
  let published = null;
  const saved = new Map(), writes = [], starts = [], receipts = new Map();
  const cloud = {
    get published() { return published; }, saved, writes, starts, startFailure: null, retained: [],
    editPublished(name, edit) {
      published = { revision: randomUUID(), snapshot: changeFile(published.snapshot, name, edit) };
    },
  };
  await context.route(`${root}/**`, async (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop();
    const { expected, snapshot, plan_id } = route.request().postDataJSON();
    const reply = json => route.fulfill({ json });
    if (name === 'token') return reply({ access_token: 'synthetic', refresh_token: 'refresh', expires_in: 3600, user: { id: 'reader' } });
    if (name === 'read_plan') return reply(published);
    if (name === 'read_retained_reading_sessions') return reply(cloud.retained);
    if (name === 'list_saved_reading_plans') return reply([...saved.keys()].map(id => ({ id, archived_at: '2026-04-01T12:00:00Z' })));
    if (name === 'read_saved_reading_plan') return reply(saved.get(plan_id) ?? null);
    if (name === 'save_plan' || name === 'start_reading_plan') {
      writes.push(name);
      const request = JSON.stringify({ expected, snapshot });
      if (name === 'start_reading_plan') {
        starts.push({ expected, snapshot });
        if (receipts.has(request)) return reply(receipts.get(request));
      }
      if (expected !== (published?.revision ?? null)) return reply(null);
      if (name === 'start_reading_plan') {
        if (cloud.startFailure === 'stale') return reply(null);
        if (cloud.startFailure === 'unavailable') return route.fulfill({ status: 503 });
        saved.set(published.snapshot.lineage, published.snapshot);
      }
      published = { revision: randomUUID(), snapshot };
      if (name === 'start_reading_plan') {
        receipts.set(request, published.revision);
        if (cloud.startFailure === 'lost reply') return route.abort('connectionreset');
      }
      return reply(published.revision);
    }
    throw Error(`Unexpected RPC: ${name}`);
  });
  await page.goto('./?test-plan-history=1');
  await button(page, 'Plan').click();
  await draft(page, 'Archived paperback');
  await button(page, 'Create plan').click();
  await expect(page.getByRole('dialog', { name: 'New plan' })).toBeHidden();
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  await page.getByText('Connection and recovery', { exact: true }).click();
  await page.getByLabel('Supabase project URL').fill(root);
  await page.getByLabel('Publishable key').fill('sb_publishable_test');
  await page.getByLabel('Owner email').fill('reader@example.invalid');
  await page.getByLabel('Password', { exact: true }).fill('synthetic');
  await button(page, 'Sign in').click();
  page.once('dialog', dialog => dialog.accept());
  await button(page, 'Publish this plan').click();
  await expect(page.getByRole('status').filter({ hasText: /^Synced$/ })).toBeVisible();
  await button(page, 'Plan').click();
  return cloud;
}

async function draft(page, title) {
  await button(page, 'New plan').click();
  await button(page, 'Add a book').click();
  await page.getByLabel('Book name').fill(title);
  await page.getByRole('dialog', { name: 'New plan' }).getByLabel('End page', { exact: true }).fill('100');
}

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
  await expect(metrics.getByRole('slider', { name: 'Physical books daily pace' })).toHaveAttribute('aria-valuetext', '2.7 p');
  await expect(metrics.getByRole('slider', { name: 'Audiobooks daily pace' })).toHaveCount(0);
});

test('activating a queued quarter keeps the same book and projects from its surviving sessions', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2026-03-29T12:00:00'));
  const cloud = await setup({ page, context });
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
  expect(files('sessions.json').sessions[book.id]).toEqual([]);
  expect(files('books.json').sections[0].books[0]).toMatchObject({ id: book.id, current_page: 30, carry_position: 30 });
  await button(page, 'Reading projections').click();
  await expect(page.locator('#projection-rows').getByRole('row', { name: /Archived paperback/ })).toContainText('08/04');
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
  await page.getByText('Past reading plans', { exact: true }).press('Enter');
  await expect(history.getByRole('status')).toHaveText('No past reading plans.');
  await draft(page, 'Current ebook');
  await expect(page.getByText('The published plan will be saved in Past reading plans.')).toBeVisible();
  await button(page, 'Create plan').click();
  await expect(page.getByRole('dialog', { name: 'New plan' })).toBeHidden();
  await expect(history).not.toHaveAttribute('open', '');
  await page.getByText('Past reading plans', { exact: true }).press('Enter');
  await history.getByRole('button', { name: /^View plan saved/ }).click();
  const past = history.getByRole('heading', { name: 'Saved plan (read-only)' });
  await expect(past).toBeFocused();
  await expect(history).toContainText('Archived paperback');
  await expect(history.getByText(/Read to page 12$/)).toBeVisible();
  await expect(history).not.toContainText('Current ebook');
  await button(page, 'Books').click();
  await expect(page.locator('#books-board')).toContainText('Current ebook');
  await expect(page.locator('#books-board')).not.toContainText('Archived paperback');
  expect(cloud.writes).toEqual(['save_plan', 'save_plan', 'start_reading_plan']);
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  await button(page, 'Sign out on this device').click();
  await button(page, 'Plan').click();
  await expect(history).toBeHidden();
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
    expect(cloud.writes).toEqual(['save_plan', 'start_reading_plan']);
  });
}

test('a saved plan shows same-day sessions by position, not file or ID order', async ({ page, context }) => {
  const cloud = await setup({ page, context });
  const files = fixtureBundle('reversed-history');
  const lineage = randomUUID();
  const original = { lineage, ...Object.fromEntries(
    Object.entries(files).map(([name, bytes]) => [name, bytes.toString('base64')])
  ) };
  cloud.saved.set(lineage, changeFile(original, 'sessions.json', file => {
    const [later, earlier] = file.sessions.ordered;
    later.date = earlier.date;
    const removed = { id: 'deleted', date: earlier.date, current_page: 20, pages_read: 10 };
    file.sessions.ordered = [later, removed, earlier, { ...removed, id: 'deleted ', deleted: true }];
  }));

  const history = page.locator('#saved-plans');
  await page.getByText('Past reading plans', { exact: true }).press('Enter');
  await history.getByRole('button', { name: /^View plan saved/ }).click();
  await expect(history.getByText(/Read to page/)).toHaveText([
    '2026-11-01 — Read to page 10',
    '2026-11-01 — Read to page 30',
  ]);
});
