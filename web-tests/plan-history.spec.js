const { test, expect } = require('@playwright/test');
const { randomUUID } = require('node:crypto');
const { fixtureBundle, sha256 } = require('./fixture-bundle');
const { chooseDate } = require('./calendar-helper');
const { openBook, saveDetail } = require('./books-helper');
const { confirmBundleImport } = require('./bundle-helper');
const { extractBackup } = require('./backup-helper');
const { readFileSync } = require('node:fs');
const path = require('node:path');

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

async function setup({ page, context, finish, existing }) {
  let published = existing ? { revision: randomUUID(), snapshot: existing } : null;
  const saved = new Map(), writes = [], starts = [], receipts = new Map(), offers = new Map();
  const cloud = {
    loseNextSave: false,
    get published() { return published; }, saved, writes, starts, offers, startFailure: null, retained: [],
    editPublished(name, edit) {
      published = { revision: randomUUID(), snapshot: changeFile(published.snapshot, name, edit) };
    },
    replacePublished(title) {
      saved.set(published.snapshot.lineage, published.snapshot);
      published = { revision: randomUUID(), snapshot: { ...changeFile(published.snapshot, 'books.json',
        file => { file.sections[0].books[0].title = title; }), lineage: randomUUID() } };
    },
  };
  cloud.connect = context => context.route(`${root}/**`, async (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop();
    const { expected, snapshot, plan_id, offer_id, recovery, use_candidate } = route.request().postDataJSON();
    const reply = json => route.fulfill({ json });
    if (name === 'token') return reply({ access_token: 'synthetic', refresh_token: 'refresh', expires_in: 3600, user: { id: cloud.owner || 'reader' } });
    if (name === 'read_plan') return reply(published);
    if (name === 'read_retained_reading_sessions') return reply(cloud.retained);
    if (name === 'list_saved_reading_plans') return reply([
      ...[...saved.keys()].map(id => ({ id, archived_at: '2026-04-01T12:00:00Z' })),
      ...[...offers.values()].filter(offer => offer.recovery && offer.use_candidate === false)
        .map(({ id }) => ({ id, recovery: true, archived_at: '2026-04-01T12:00:00Z' })),
    ]);
    if (name === 'read_saved_reading_plan') return reply(saved.get(plan_id) ?? null);
    if (name === 'read_offline_reading_plan') return reply((offer_id ? offers.get(offer_id) :
      [...offers.values()].find(offer => offer.use_candidate === null)) ?? null);
    if (name === 'offer_offline_reading_plan') {
      if (!offers.has(offer_id)) offers.set(offer_id, { id: offer_id, snapshot, recovery, use_candidate: null });
      if (cloud.loseOfferReply) {
        cloud.loseOfferReply = false;
        return route.abort('connectionreset');
      }
      return reply(offers.get(offer_id));
    }
    if (name === 'resolve_offline_reading_plan') {
      const offer = offers.get(offer_id);
      if (cloud.beforeChoice) {
        const change = cloud.beforeChoice;
        cloud.beforeChoice = null;
        change();
      }
      if (!offer || (use_candidate && offer.recovery)) return reply(null);
      if (offer.use_candidate !== null) return reply(offer.use_candidate === use_candidate ? offer.resolved_revision : null);
      if (expected !== published.revision) return reply(null);
      if (use_candidate) {
        saved.set(published.snapshot.lineage, published.snapshot);
        published = { revision: randomUUID(), snapshot: offer.snapshot };
      } else if (!offer.recovery) saved.set(offer.snapshot.lineage, offer.snapshot);
      Object.assign(offer, { use_candidate, resolved_revision: published.revision });
      if (cloud.loseChoiceReply) {
        cloud.loseChoiceReply = false;
        return route.abort('connectionreset');
      }
      return reply(offer.resolved_revision);
    }
    if (name === 'archive_offline_reading_plan') {
      writes.push(name);
      if (saved.has(snapshot.lineage)) return reply(
        JSON.stringify(saved.get(snapshot.lineage)) === JSON.stringify(snapshot) ? snapshot.lineage : null);
      if (snapshot.lineage === published?.snapshot.lineage || (expected && expected !== published?.revision)) return reply(null);
      saved.set(snapshot.lineage, snapshot);
      if (cloud.archiveFailure === 'lost reply') return route.abort('connectionreset');
      return reply(snapshot.lineage);
    }
    if (name === 'save_plan' || name === 'start_reading_plan') {
      writes.push(name);
      const request = JSON.stringify({ expected, snapshot });
      if (name === 'start_reading_plan') {
        starts.push({ expected, snapshot });
        if (receipts.has(request)) return reply(receipts.get(request));
        if (cloud.beforeStart) {
          const change = cloud.beforeStart;
          cloud.beforeStart = null;
          change();
        }
      }
      if (expected !== (published?.revision ?? null)) return reply(null);
      if (name === 'start_reading_plan') {
        if (cloud.startFailure === 'stale') return reply(null);
        if (cloud.startFailure === 'unavailable') return route.fulfill({ status: 503 });
        if (saved.has(snapshot.lineage)) return route.fulfill({ status: 400 });
        saved.set(published.snapshot.lineage, published.snapshot);
      }
      published = { revision: randomUUID(), snapshot };
      if (name === 'save_plan' && cloud.loseNextSave) {
        cloud.loseNextSave = false;
        return route.abort('connectionreset');
      }
      if (name === 'start_reading_plan') {
        receipts.set(request, published.revision);
        if (cloud.startFailure === 'lost reply') return route.abort('connectionreset');
      }
      return reply(published.revision);
    }
    throw Error(`Unexpected RPC: ${name}`);
  });
  await cloud.connect(context);
  await page.goto('./?test-plan-history=1');
  if (!existing) {
    await button(page, 'Plan').click();
    await draft(page, 'Archived paperback');
    if (finish) await page.getByLabel('Finish date').fill(finish);
    await button(page, 'Create plan').click();
    await expect(page.getByRole('dialog', { name: 'New plan' })).toBeHidden();
  }
  await link(page, existing ? 'Adopt published plan' : 'Publish this plan');
  await button(page, 'Plan').click();
  return cloud;
}

async function link(page, choice) {
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  await page.getByText('Connection and recovery', { exact: true }).click();
  await signIn(page);
  page.once('dialog', dialog => dialog.accept());
  await button(page, choice).click();
  await expect(page.getByRole('status').filter({ hasText: /^Synced$/ })).toBeVisible();
}

async function signIn(page) {
  await page.getByLabel('Supabase project URL').fill(root);
  await page.getByLabel('Publishable key').fill('sb_publishable_test');
  await page.getByLabel('Owner email').fill('reader@example.invalid');
  await page.getByLabel('Password', { exact: true }).fill('synthetic');
  await button(page, 'Sign in').click();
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
  expect(files('plan.json').schedule_revisions).toMatchObject([{ kind: 'initial', start_date: '2026-04-01' }]);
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
      if (key === 'reading-plan-bundle-v1') throw new DOMException('Simulated interrupted save', 'QuotaExceededError');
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
  const forecast = () => page.evaluate(() => window.forecastReadingSessions(readBundleData()));
  expect(await forecast()).toMatchObject([{ pages_read: 12 }]);
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  await button(page, 'Sign out on this device').click();
  await context.setOffline(false);

  cloud.owner = 'different-owner';
  await signIn(page);
  await expect(page.locator('#sync-status')).toContainText('original connection');
  expect(await forecast()).toBeNull();
  expect(cloud.published).toEqual(initial);
  expect(cloud.writes).toEqual(['save_plan']);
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
    await page.getByText('Past reading plans', { exact: true }).press('Enter');
    await page.getByRole('button', { name: /View recovered edits saved/ }).click();
    await expect(page.locator('#saved-plan-detail')).toContainText('Later unsynced edit');
    const download = page.waitForEvent('download');
    await button(page, 'Download recovered plan ZIP').click();
    expect((await download).suggestedFilename()).toBe('recovered-reading-plan.zip');
    await draft(page, 'New start after recovery');
    await button(page, 'Create plan').click();
    await expect(page.getByRole('dialog', { name: 'New plan' })).toBeHidden();
    expect(cloud.saved.get(newest.snapshot.lineage)).toEqual(newest.snapshot);
  } finally { await other.close(); }
});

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

test('after reconnect, a device without a deletion marker hides tombstoned sessions in saved plans', async ({ page, context }) => {
  const cloud = await setup({ page, context });
  const files = fixtureBundle('reversed-history');
  const lineage = randomUUID();
  cloud.saved.set(lineage, { lineage, ...Object.fromEntries(
    Object.entries(files).map(([name, bytes]) => [name, bytes.toString('base64')])
  ) });
  const history = page.locator('#saved-plans');
  const view = async () => {
    await page.getByText('Past reading plans', { exact: true }).press('Enter');
    await history.getByRole('button', { name: /^View plan saved/ }).click();
  };
  await view();
  await expect(history.getByText(/Read to page/)).toHaveCount(2);
  await page.getByText('Past reading plans', { exact: true }).press('Enter');
  // Another device erased the book; only the server's tombstones arrive here.
  const sessions = JSON.parse(files['sessions.json']).sessions.ordered;
  cloud.retained = sessions.map(({ id, date }) => ({ id, plan_id: lineage, book_id: 'ordered',
    format: 'Physical books', date, position: 0, start_position: 0, deleted: true }));
  await context.setOffline(true);
  await context.setOffline(false);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('reading-plan-erased-books-v1')))).toBeNull();
  await expect.poll(() => page.evaluate(() => window.ReadingPlanHistory.retainedSessions()?.length)).toBe(2);
  await view();
  await expect(history.getByText('Ordered', { exact: false }).first()).toBeVisible();
  await expect(history.getByText(/Read to page/)).toHaveCount(0);
});

test('explicit schedule revisions retain the targets before progress, rest days and a deadline override', async ({ page, context }) => {
  const created = new Date('2026-11-25T12:00:00');
  await page.clock.setFixedTime(created);
  const cloud = await setup({ page, context, finish: '2026-12-04' });
  const revisions = page.locator('#current-schedule-revisions');
  await revisions.locator('summary').first().press('Enter');
  const initial = revisions.locator('details').filter({ has: page.getByText('Initial schedule', { exact: true }) });
  await initial.locator('summary').press('Enter');
  await expect(initial.locator('time')).toHaveAttribute('datetime', created.toISOString());
  await expect(initial).toContainText('10 pages/day');

  await button(page, 'Session').click();
  await page.locator('#session-position').fill('12');
  await button(page, 'Add session').click();
  await expect(page.locator('#session-position')).toHaveValue('');
  await button(page, 'Plan').click();
  await expect(revisions.locator('details')).toHaveCount(1);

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
  await expect(revisions.locator('details')).toHaveCount(3);
  await expect(initial.getByText(/10 pages\/day/)).toBeVisible();
  const recalculation = revisions.locator('details').filter({ has: page.getByText('Baseline recalculation', { exact: true }) });
  await recalculation.locator('summary').press('Enter');
  await expect(recalculation.getByText(/11\.11 pages\/day/)).toBeVisible();
  await expect(recalculation).toContainText('Rest days: 2026-11-26');
  const override = revisions.locator('details').filter({ has: page.getByText('Deadline override', { exact: true }) });
  await override.locator('summary').press('Enter');
  await expect(override.getByText(/2026-11-30; 17\.6 pages\/day/)).toBeVisible();
  await expect(override).toContainText('Rest days: 2026-11-26');

  const beforeRefresh = cloud.published;
  await page.clock.setFixedTime(new Date('2026-11-27T12:00:00'));
  await page.reload();
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  await expect(page.locator('#sync-status')).toHaveText('Synced');
  await button(page, 'Plan').click();
  await revisions.locator('summary').first().press('Enter');
  await expect(revisions.locator('details')).toHaveCount(3);
  expect(cloud.published).toEqual(beforeRefresh);

  await draft(page, 'Successor');
  await button(page, 'Create plan').click();
  await expect(page.getByRole('dialog', { name: 'New plan' })).toBeHidden();
  expect(cloud.saved.size).toBe(1);
  await page.getByText('Past reading plans', { exact: true }).press('Enter');
  const past = page.locator('#saved-plan-detail');
  await page.getByRole('button', { name: /^View plan saved/ }).click();
  await expect(past.locator('summary')).toHaveText([
    'Schedule revisions', /Initial schedule/, /Baseline recalculation/, /Deadline override/,
  ]);
  await past.getByText('Schedule revisions', { exact: true }).press('Enter');
  await past.locator('summary').filter({ hasText: 'Initial schedule' }).press('Enter');
  await expect(past.getByText(/10 pages\/day/)).toBeVisible();
});

test('a pre-existing plan shows only its undated surviving baseline until the first schedule change', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2026-01-20T12:00:00'));
  const existing = { lineage: randomUUID(), ...Object.fromEntries(
    Object.entries(fixtureBundle('schedule-baselines')).map(([name, bytes]) => [name, bytes.toString('base64')])
  ) };
  const cloud = await setup({ page, context, existing });
  const revisions = page.locator('#current-schedule-revisions');
  await revisions.getByText('Current plan schedule revisions').press('Enter');
  const surviving = revisions.locator('summary').filter({ hasText: 'Surviving baseline (date unknown)' });
  await surviving.press('Enter');
  await expect(revisions.locator('details')).toHaveCount(1);
  await expect(revisions.locator('time')).toHaveCount(0);
  const survivingTarget = revisions.locator('li').filter({ hasText: /^First .*0\.44 pages\/day$/ });
  await expect(survivingTarget).toBeVisible();
  expect(cloud.published.snapshot).toEqual(existing);
  expect(cloud.writes).toEqual([]);

  await button(page, 'Rest days').click();
  const rest = page.getByRole('dialog', { name: 'Rest days' });
  await chooseDate(page, rest.getByLabel('Rest-day start'), '2026-02-01');
  await chooseDate(page, rest.getByLabel('Rest-day end'), '2026-02-02');
  await button(page, 'Add rest-day range').click();
  await expect(rest.locator('li')).toHaveCount(1);
  await page.locator('#close-rest-days').click();
  await expect(revisions.locator('details')).toHaveCount(2);
  await expect(revisions.locator('time')).toHaveCount(1);
  await expect(survivingTarget).toBeVisible();
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  await expect(page.locator('#sync-status')).toHaveText('Synced');

  await page.reload();
  await button(page, 'Plan').click();
  await revisions.getByText('Current plan schedule revisions').press('Enter');
  await expect(revisions.locator('summary')).toHaveText([
    'Current plan schedule revisions', 'Surviving baseline (date unknown)', /Baseline recalculation/,
  ]);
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
  await revisions.getByText('Current plan schedule revisions').press('Enter');
  await expect(revisions.locator('details')).toHaveCount(3);
  for (const kind of ['Initial schedule', 'Baseline recalculation', 'Deadline override']) {
    await expect(revisions.getByText(kind, { exact: true })).toBeVisible();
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
