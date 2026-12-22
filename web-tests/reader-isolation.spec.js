const { test, expect } = require('@playwright/test');
const { randomUUID } = require('node:crypto');
const { fixtureBundle, fixtureSnapshot, setFixtureTime, sha256 } = require('./fixture-bundle');
const { confirmBundleImport, logPage } = require('./bundle-helper');
const { readBackup } = require('./backup-helper');
const { openBook, saveDetail } = require('./books-helper');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { changeFile } = require('./history-sync-helper');

const root = 'https://reader-isolation.supabase.co';
const ids = { a: '11111111-1111-4111-8111-111111111111', b: '22222222-2222-4222-8222-222222222222' };
const button = (page, name) => page.getByRole('button', { name, exact: true });
async function settings(page) {
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  await page.locator('#sync-settings').evaluate(node => { node.open = true; });
}
async function login(page, who) {
  await settings(page);
  if (await button(page, 'Sign out on this device').isVisible()) await button(page, 'Sign out on this device').click();
  await page.getByLabel('Supabase project URL').fill(root);
  await page.getByLabel('Publishable key').fill('sb_publishable_test');
  await page.getByLabel('Owner email').fill(`${who}@example.invalid`);
  await page.getByLabel('Password', { exact: true }).fill('synthetic');
  await button(page, 'Sign in').click();
  await expect(page.locator('#reader-library-status')).toContainText(`${who}@example.invalid`);
}
async function importPlan(page, name = 'history-transfer', options, lineage) {
  await settings(page);
  const files = fixtureBundle(name);
  if (options || lineage) {
    const plan = JSON.parse(files['plan.json']), manifest = JSON.parse(files['manifest.json']);
    if (options) plan.stats_options = options;
    files['plan.json'] = Buffer.from(JSON.stringify(plan));
    manifest.files['plan.json'] = sha256(files['plan.json']);
    if (lineage) manifest.lineage = lineage;
    files['manifest.json'] = Buffer.from(JSON.stringify(manifest));
  }
  await page.getByLabel('Bundle files').setInputFiles(Object.entries(files).map(([name, buffer]) => ({
    name, mimeType: 'application/json', buffer,
  })));
  await confirmBundleImport(page);
  await expect(page.locator('#bundle-status')).toBeEmpty();
}
async function rename(page, old, title) {
  await button(page, 'Books').click();
  await openBook(page, old);
  await page.locator('#book-title').fill(title);
  await saveDetail(page);
}
async function publish(page) {
  await settings(page);
  page.once('dialog', dialog => dialog.accept());
  await button(page, 'Publish this plan').click();
  await expect(page.locator('#sync-status')).toHaveText('Synced');
}
const firstTitle = page => page.evaluate(() => readBundleFiles()?.books.sections[0].books[0]?.title);
async function mock(context) {
  const rows = new Map(), writes = [];
  const cloud = { rows, writes, starts: [], saved: new Map(),
    archives: new Map(['a', 'b'].map(who => [who, new Map()])),
    offers: new Map(['a', 'b'].map(who => [who, new Map()])), resolutions: [] };
  await context.route(`${root}/**`, async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    const body = request.postDataJSON();
    const reply = json => route.fulfill({ json });
    if (path === '/auth/v1/token') {
      const who = body.email?.[0] || cloud.refreshAs || body.refresh_token?.slice(-1);
      return reply({ access_token: `access-${who}`, refresh_token: `refresh-${who}`,
        expires_in: 3600, user: { id: ids[who] } });
    }
    const who = request.headers().authorization?.slice(-1);
    if (!ids[who]) return route.fulfill({ status: 401 });
    if (path.endsWith('/is_original_reading_reader')) {
      if (cloud.beforeProof) {
        const before = cloud.beforeProof; cloud.beforeProof = null;
        await before();
      }
      if (cloud.denyProof) return route.fulfill({ status: 403 });
      return reply(who === 'a');
    }
    if (path.endsWith('/read_plan')) {
      if (cloud.beforeRead) {
        const beforeRead = cloud.beforeRead; cloud.beforeRead = null;
        await beforeRead();
      }
      if (cloud.failApproval === who) return route.fulfill({ status: 403 });
      return reply(rows.get(who) || null);
    }
    if (path.endsWith('/save_reading_plan') || path.endsWith('/start_reading_plan')) {
      writes.push({ who, body });
      if (body.expected !== (rows.get(who)?.revision || null)) return reply(null);
      if (path.endsWith('/start_reading_plan')) {
        cloud.starts.push(who);
        cloud.saved.set(who, rows.get(who).snapshot);
        cloud.archives.get(who).set(rows.get(who).snapshot.lineage, rows.get(who).snapshot);
      }
      const row = { revision: randomUUID(), snapshot: body.snapshot };
      rows.set(who, row);
      if (cloud.loseSave) { cloud.loseSave = false; return route.abort('connectionreset'); }
      return reply(row.revision);
    }
    if (path.endsWith('/read_retained_reading_sessions')) return reply([]);
    const offers = cloud.offers.get(who), archives = cloud.archives.get(who);
    if (path.endsWith('/read_saved_reading_plan')) return reply(archives.get(body.plan_id) ?? null);
    if (path.endsWith('/read_offline_reading_plan')) return reply((body.offer_id ? offers.get(body.offer_id) :
      [...offers.values()].find(offer => offer.use_candidate === null)) ?? null);
    if (path.endsWith('/offer_offline_reading_plan')) {
      if (!offers.has(body.offer_id)) offers.set(body.offer_id, {
        id: body.offer_id, snapshot: body.snapshot, recovery: body.recovery, use_candidate: null,
      });
      return reply(offers.get(body.offer_id));
    }
    if (path.endsWith('/resolve_offline_reading_plan')) {
      const offer = offers.get(body.offer_id), current = rows.get(who);
      if (!offer || (body.use_candidate && offer.recovery)) return reply(null);
      if (offer.use_candidate !== null) return reply(offer.use_candidate === body.use_candidate ? offer.resolved_revision : null);
      if (body.expected !== current.revision) return reply(null);
      if (body.use_candidate) {
        archives.set(current.snapshot.lineage, current.snapshot);
        rows.set(who, { revision: randomUUID(), snapshot: offer.snapshot });
      } else if (!offer.recovery) archives.set(offer.snapshot.lineage, offer.snapshot);
      Object.assign(offer, { use_candidate: body.use_candidate, resolved_revision: rows.get(who).revision });
      cloud.resolutions.push({ who, id: offer.id, use_candidate: body.use_candidate });
      return reply(offer.resolved_revision);
    }
    if (path.endsWith('/archive_offline_reading_plan')) {
      const saved = archives.get(body.snapshot.lineage);
      if (saved) return reply(JSON.stringify(saved) === JSON.stringify(body.snapshot) ? body.snapshot.lineage : null);
      if (body.snapshot.lineage === rows.get(who)?.snapshot.lineage || (body.expected && body.expected !== rows.get(who)?.revision)) return reply(null);
      archives.set(body.snapshot.lineage, body.snapshot);
      return reply(body.snapshot.lineage);
    }
    if (path.endsWith('/list_saved_reading_plans')) return reply([
      ...[...archives.keys()].map(id => ({ id, archived_at: '2027-01-01T12:00:00Z' })),
      ...[...offers.values()].filter(offer => offer.recovery && offer.use_candidate === false)
        .map(({ id }) => ({ id, recovery: true, archived_at: '2027-01-01T12:00:00Z' })),
    ]);
    throw Error(path);
  });
  return cloud;
}

test('ambiguous legacy data is kept local-only, never assigned to either authenticated reader', async ({ page, context }) => {
  const cloud = await mock(context);
  await page.goto('./');
  await importPlan(page);
  const original = await page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'));
  await login(page, 'b');
  await expect(page.locator('#source-status')).toContainText('JSON not loaded');
  await expect(button(page, 'Publish this plan')).toBeHidden();
  await expect(page.locator('#legacy-library')).toBeVisible();
  expect(cloud.writes).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'))).toBe(original);
  await button(page, 'Open local-only recovery library').click();
  await expect(page.locator('#reader-library-status')).toContainText('Local-only');
  await expect(page.locator('#source-status')).toContainText('JSON loaded');
  await login(page, 'a');
  await expect(page.locator('#source-status')).toContainText('JSON not loaded');
  expect(cloud.writes).toEqual([]);
});

test('only the adopting reader remembers a published erasure and forecasts subsequent reading', async ({ page, context }) => {
  const cloud = await mock(context);
  const snapshot = changeFile(fixtureSnapshot('reversed-history'), 'sessions.json', file => {
    // Even later-dated rows in a legacy marked copy lack proof of new reading.
    file.erased_books = { ordered: '2026-10-31', absent: '2026-11-25' };
  });
  cloud.rows.set('a', { revision: randomUUID(), snapshot });
  await setFixtureTime(page);
  await page.goto('./?test-plan-history=1');
  await login(page, 'a');
  await button(page, 'Sign out on this device').click();
  await importPlan(page, 'reversed-history');
  await importPlan(page, 'history-transfer', undefined, randomUUID());
  await login(page, 'a');
  const markers = () => page.evaluate(() => window.erasedReadingBooks());
  await expect(button(page, 'Adopt published plan')).toBeVisible();
  expect(await markers()).toEqual({});
  page.once('dialog', dialog => dialog.accept());
  await button(page, 'Adopt published plan').click();
  await expect(page.locator('#sync-status')).toHaveText('Synced');
  await page.reload();
  expect(await markers()).toEqual({ ordered: '2026-10-31', absent: '2026-11-25' });
  expect(await page.evaluate(() => readBundleFiles().sessions.sessions.ordered)).toEqual([]);
  await settings(page);
  const download = page.waitForEvent('download');
  await button(page, 'Export archived plan ZIP').click();
  const archived = readBackup(await (await download).path());
  expect(JSON.parse(Buffer.from(archived['sessions.json'])).sessions.ordered).toEqual([]);
  await button(page, 'Session').click();
  await logPage(page, '12');
  const forecast = () => page.evaluate(() => window.forecastReadingSessions(readBundleData()));
  const fresh = await forecast();
  expect(fresh).toMatchObject([{ book_id: 'ordered', current_page: 12, pages_read: 12 }]);
  await button(page, 'Books').click();
  await openBook(page, 'Ordered');
  await page.locator('#delete-book').click();
  await button(page, 'Remove from this plan').click();
  await expect(page.locator('#book-detail')).toBeHidden();
  await settings(page);
  await expect(page.locator('#sync-status')).toHaveText('Synced');
  await page.reload();
  expect(await forecast()).toEqual(fresh);
  await login(page, 'b');
  expect(await markers()).toEqual({});
  await button(page, 'Sign out on this device').click();
  await importPlan(page, 'reversed-history');
  expect(await page.evaluate(() => readBundleFiles().books.sections[0].books[0].current_page)).toBe(30);
});

test('two authenticated libraries keep offline edits and backups across switches and offline reload', async ({ page, context }) => {
  const cloud = await mock(context);
  await page.goto('./');
  await login(page, 'a');
  // Restore explicitly into A, not by adopting the old browser's unbound data.
  await button(page, 'Sign out on this device').click();
  await importPlan(page, 'queued-quarter');
  const titleA = await firstTitle(page);
  await login(page, 'a');
  await publish(page);
  await context.setOffline(true);
  await rename(page, titleA, 'A offline edit');
  await settings(page);
  await button(page, 'Export bundle ZIP').click();
  await button(page, 'Sign out on this device').click();
  await context.setOffline(false);
  await login(page, 'b');
  await expect(page.locator('#source-status')).toContainText('JSON not loaded');
  await button(page, 'Sign out on this device').click();
  await importPlan(page, 'queued-quarter');
  const titleB = await firstTitle(page);
  await rename(page, titleB, 'B independent edit');
  await settings(page);
  await login(page, 'b');
  await publish(page);
  const bRevision = cloud.rows.get('b').revision;
  await button(page, 'Sign out on this device').click();
  await login(page, 'a');
  await expect(page.locator('#sync-preview')).toContainText('A offline edit');
  page.once('dialog', dialog => dialog.accept());
  await button(page, 'Resume automatic sync').click();
  await expect(page.locator('#sync-status')).toHaveText('Synced');
  expect(cloud.rows.get('b').revision).toBe(bRevision);
  expect(await firstTitle(page)).toBe('A offline edit');
  await context.setOffline(true);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload(); // Shell offline is covered separately with a service worker.
  await expect(page.locator('#reader-library-status')).toContainText('a@example.invalid');
  await settings(page);
  const downloaded = page.waitForEvent('download');
  await button(page, 'Export bundle ZIP').click();
  const backup = readBackup(await (await downloaded).path());
  expect(JSON.parse(Buffer.from(backup['books.json'])).sections[0].books[0].title).toBe('A offline edit');
  expect(JSON.stringify(backup)).not.toContain('refresh-a');
});

test('a pending lost acknowledgment survives another identity and refresh without uploading to it', async ({ page, context }) => {
  const cloud = await mock(context);
  await page.goto('./');
  await login(page, 'a');
  await button(page, 'Sign out on this device').click();
  await importPlan(page);
  await login(page, 'a');
  await publish(page);
  cloud.loseSave = true;
  await rename(page, 'Paper history', 'A lost reply');
  await settings(page);
  await expect(page.locator('#sync-status')).toContainText('Saved on this device.');
  await expect(button(page, 'Retry now')).toBeVisible();
  const aBefore = structuredClone(cloud.rows.get('a'));
  await login(page, 'b');
  await expect(page.locator('#source-status')).toContainText('JSON not loaded');
  expect(cloud.rows.get('b')).toBeUndefined();
  await page.reload();
  await login(page, 'a');
  await expect(button(page, 'Resume automatic sync')).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await button(page, 'Resume automatic sync').click();
  await expect(page.locator('#sync-status')).toHaveText('Synced');
  expect(cloud.rows.get('a')).toEqual(aBefore);
  await page.clock.setFixedTime(new Date(Date.now() + 7200000));
  await rename(page, 'A lost reply', 'A after refresh');
  await settings(page);
  await expect(page.locator('#sync-status')).toHaveText('Synced');
  expect(cloud.writes.every(write => write.who === 'a')).toBe(true);
  expect(cloud.rows.get('b')).toBeUndefined();
});

test('a stale tab cannot edit or export after another tab switches readers', async ({ page, context }) => {
  await mock(context);
  await page.goto('./');
  await login(page, 'a');
  await button(page, 'Sign out on this device').click();
  await importPlan(page);
  const original = await firstTitle(page);
  const other = await context.newPage();
  await other.goto('./');
  await button(page, 'Books').click();
  await openBook(page, original);
  await page.locator('#book-title').fill('Never committed to B');
  await login(other, 'b');
  const notice = page.getByRole('dialog', { name: 'Library unavailable' });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('Unsaved fields have not been saved');
  await expect(page.locator('#book-detail')).toBeHidden();
  await button(page, 'Reload library').click();
  await expect(page.locator('#reader-library-status')).toContainText('b@example.invalid');
  expect(await firstTitle(page)).toBeUndefined();
  await login(page, 'a');
  expect(await firstTitle(page)).toBe(original);
});

test('failed approval and connection storage failures leave the original library selected', async ({ page, context }) => {
  const cloud = await mock(context);
  await page.goto('./');
  await login(page, 'a');
  await button(page, 'Sign out on this device').click();
  await importPlan(page);
  const title = await firstTitle(page);
  const connectB = async () => {
    await settings(page);
    await page.getByLabel('Owner email').fill('b@example.invalid');
    await page.getByLabel('Password', { exact: true }).fill('synthetic');
    await button(page, 'Sign in').click();
  };
  cloud.failApproval = 'b';
  await connectB();
  await expect(page.locator('#sync-status')).toContainText('configured owner');
  expect(await firstTitle(page)).toBe(title);
  cloud.failApproval = null;
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === 'reading-plan-connection-v2') throw new DOMException('Synthetic quota failure', 'QuotaExceededError');
      return set.call(this, key, value);
    };
  });
  await connectB();
  await expect(page.locator('#sync-status')).toContainText('Synthetic quota failure');
  expect(await firstTitle(page)).toBe(title);
  await page.reload();
  await expect(page.locator('#reader-library-status')).toContainText('a@example.invalid');
  expect(cloud.writes).toEqual([]);
});

test('raw legacy recovery preserves malformed queues byte-for-byte without credentials', async ({ page, context }) => {
  await mock(context);
  await page.goto('./');
  const records = {
    'reading-plan-bundle-v1': '{broken bundle',
    'reading-plan-sync-v1': ' { "scope": "unknown", "attempt": {"captured":"keep me"} } ',
    'reading-plan-offline-starts-v1': '{broken pending queue',
    'reading-plan-backup-archives-v1': ' raw archives ',
    'reading-plan-erased-books-v1': '{"paper":"2026-11-25"}',
    'reading-plan-unknown-v0': 'future recovery bytes',
  };
  await page.evaluate(records => {
    for (const [key, value] of Object.entries(records)) localStorage.setItem(key, value);
    localStorage.setItem('reading-plan-connection-v1', JSON.stringify({
      project: 'https://reader-isolation.supabase.co', key: 'sb_publishable_test',
      email: 'old@example.invalid', owner: 'unverified', access: 'private-access', refresh: 'private-refresh',
    }));
  }, records);
  await page.reload();
  await settings(page);
  await expect(page.locator('#reader-library-status')).toContainText('Local-only');
  const downloaded = page.waitForEvent('download');
  await button(page, 'Download local-only recovery records').click();
  const text = readFileSync(await (await downloaded).path(), 'utf8');
  expect(JSON.parse(text).records).toEqual(records);
  expect(text).not.toContain('private-refresh');
  expect(text).not.toContain('private-access');
  await login(page, 'b');
  expect(await firstTitle(page)).toBeUndefined();
  expect(await page.evaluate(() => localStorage.getItem('reading-plan-offline-starts-v1'))).toBe(records['reading-plan-offline-starts-v1']);
});

test('colliding books keep scheduling, queued quarters, preferences, forecasts, archives and erasure independent', async ({ page, context }) => {
  const cloud = await mock(context);
  await page.clock.setFixedTime(new Date('2026-09-27T12:00:00'));
  await page.goto('./?test-plan-history=1');
  const snapshots = {}, forecasts = {};
  for (const who of ['a', 'b']) {
    await login(page, who);
    await button(page, 'Sign out on this device').click();
    await importPlan(page);
    await rename(page, 'Paper history', `${who} archived book`);
    await importPlan(page, 'queued-quarter', {
      book_counts: who === 'a', page_share: who === 'a', average_pages: false, reading_period: true, pace_driver: false,
    }, '33333333-3333-4333-8333-333333333333');
    await expect(page.locator('#backup-archives')).toContainText(`${who} archived book`);
    await expect(page.locator('#backup-archives')).not.toContainText(`${who === 'a' ? 'b' : 'a'} archived book`);
    await button(page, 'Books').click();
    await openBook(page, 'Paired');
    await page.locator('#book-to').fill(who === 'a' ? '200' : '300');
    await saveDetail(page);
    await button(page, 'Plan').click();
    await button(page, 'Edit next-quarter plan').click();
    await button(page, 'Physical books — Next story').click();
    await page.locator('#quarter-title').fill(`${who} queued book`);
    await button(page, 'Update selected').click();
    await page.locator('#save-quarter').click();
    await expect(page.locator('#quarter-dialog')).toBeHidden();
    await settings(page);
    await login(page, who);
    await publish(page);
    forecasts[who] = await page.evaluate(() => window.forecastReadingSessions(readBundleData()));
    expect(forecasts[who]).toEqual(expect.arrayContaining([expect.objectContaining({ book_id: 'ongoing' })]));
    const downloaded = page.waitForEvent('download');
    await button(page, 'Export bundle ZIP').click();
    const files = readBackup(await (await downloaded).path());
    snapshots[who] = {
      books: JSON.parse(Buffer.from(files['books.json'])),
      plan: JSON.parse(Buffer.from(files['plan.json'])),
    };
    expect(snapshots[who].books.planned_quarter.sections[0].books[0].title).toBe(`${who} queued book`);
    expect(snapshots[who].plan.stats_options.book_counts).toBe(who === 'a');
  }
  const bPublished = structuredClone(cloud.rows.get('b'));
  await login(page, 'a');
  await expect(button(page, 'Resume automatic sync')).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await button(page, 'Resume automatic sync').click();
  await expect(page.locator('#sync-status')).toHaveText('Synced');
  await context.setOffline(true);
  await button(page, 'Books').click();
  await openBook(page, 'Ongoing');
  await page.locator('#delete-book').click();
  await button(page, 'Remove and delete book data').click();
  await button(page, 'Delete from all plans').click();
  await expect(page.locator('#books-board')).not.toContainText('Ongoing');
  await settings(page);
  const recoveryDownload = page.waitForEvent('download');
  await button(page, 'Download this library recovery records').click();
  const recoveryText = readFileSync(await (await recoveryDownload).path(), 'utf8');
  const recovery = JSON.parse(recoveryText);
  expect(JSON.parse(recovery.records['reading-plan-erased-books-v1'])).toHaveProperty('ongoing');
  expect(recoveryText).not.toContain('refresh-a');
  await context.setOffline(false);
  await login(page, 'b');
  expect(cloud.rows.get('b')).toEqual(bPublished);
  expect(await page.evaluate(() => readBundleFiles().books)).toEqual(snapshots.b.books);
  expect(await page.evaluate(() => readBundleFiles().plan.stats_options)).toEqual(snapshots.b.plan.stats_options);
  expect(await page.evaluate(() => window.forecastReadingSessions(readBundleData()))).toEqual(forecasts.b);
  await button(page, 'Books').click();
  await expect(page.locator('#books-board')).toContainText('Ongoing');
  await page.reload();
  expect(await page.evaluate(() => readBundleFiles().books)).toEqual(snapshots.b.books);
});

test('offline login and mismatched refresh cannot change identity or publish another reader’s data', async ({ page, context }) => {
  const cloud = await mock(context);
  await page.goto('./');
  await login(page, 'a');
  await button(page, 'Sign out on this device').click();
  await importPlan(page);
  const title = await firstTitle(page);
  await context.setOffline(true);
  await page.getByLabel('Owner email').fill('b@example.invalid');
  await page.getByLabel('Password', { exact: true }).fill('synthetic');
  await button(page, 'Sign in').click();
  await expect(page.locator('#sync-status')).toContainText('Internet is required');
  expect(await firstTitle(page)).toBe(title);
  await context.setOffline(false);
  await login(page, 'a');
  await publish(page);
  cloud.refreshAs = 'b';
  await page.clock.setFixedTime(new Date(Date.now() + 7200000));
  await rename(page, title, 'A saved despite invalid refresh');
  await settings(page);
  await expect(page.locator('#sync-status')).toContainText('Owner session did not match');
  expect(cloud.rows.get('b')).toBeUndefined();
  expect(cloud.writes.every(write => write.who === 'a')).toBe(true);
  expect(await firstTitle(page)).toBe('A saved despite invalid refresh');
});

test('an interrupted offline plan installation remains recoverable only in its original reader', async ({ page, context }) => {
  const cloud = await mock(context);
  await page.goto('./?test-plan-history=1');
  await login(page, 'a');
  await button(page, 'Sign out on this device').click();
  await importPlan(page);
  await login(page, 'a');
  await publish(page);
  const original = structuredClone(cloud.rows.get('a'));
  await context.setOffline(true);
  await button(page, 'Plan').click();
  await button(page, 'New plan').click();
  await page.locator('#new-plan-add-book').click();
  await page.getByLabel('Book name').fill('A interrupted offline plan');
  await page.locator('#create-plan-dialog').getByLabel('End page', { exact: true }).fill('100');
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === readerStorage.physicalKey('reading-plan-bundle-v1')) throw new DOMException('Interrupted library install', 'QuotaExceededError');
      return set.call(this, key, value);
    };
  });
  await button(page, 'Create plan').click();
  await expect(page.getByRole('alert')).toContainText('Interrupted library install');
  await page.locator('#cancel-new-plan').click();
  await settings(page);
  const download = page.waitForEvent('download');
  await button(page, 'Download this library recovery records').click();
  const recovery = JSON.parse(readFileSync(await (await download).path(), 'utf8'));
  expect(JSON.parse(recovery.records['reading-plan-offline-starts-v1']).install).toBeTruthy();
  await context.setOffline(false);
  await login(page, 'b');
  expect(await firstTitle(page)).toBeUndefined();
  expect(cloud.starts).toEqual([]);
  await page.reload();
  await login(page, 'a');
  await expect(button(page, 'Resume automatic sync')).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await button(page, 'Resume automatic sync').click();
  await expect(page.locator('#sync-status')).toHaveText('Synced');
  expect(await firstTitle(page)).toBe('A interrupted offline plan');
  expect(cloud.starts).toEqual(['a']);
  expect(cloud.saved.get('a')).toEqual(original.snapshot);
  expect(cloud.rows.get('b')).toBeUndefined();
});

test('a malformed connection fails closed without rendering credential bytes and recovers after verified repair', async ({ page, context }) => {
  const cloud = await mock(context);
  await page.goto('./');
  await login(page, 'a');
  await button(page, 'Sign out on this device').click();
  await importPlan(page);
  const title = await firstTitle(page);
  const original = await page.evaluate(() => localStorage.getItem('reading-plan-connection-v2'));
  await page.evaluate(() => localStorage.setItem('reading-plan-connection-v2', 'private-refresh-token'));
  await page.reload();
  const notice = page.getByRole('dialog', { name: 'Library unavailable' });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('Preserve browser data');
  await expect(notice).not.toContainText('private-re');
  expect(cloud.writes).toEqual([]);
  await page.evaluate(original => localStorage.setItem('reading-plan-connection-v2', original), original);
  await button(page, 'Reload library').click();
  await expect(page.locator('#reader-library-status')).toContainText('a@example.invalid');
  expect(await firstTitle(page)).toBe(title);
});

test('a late authenticated response is rejected after a cross-tab identity transition', async ({ page, context }) => {
  const cloud = await mock(context);
  await page.goto('./');
  await login(page, 'a');
  await button(page, 'Sign out on this device').click();
  await importPlan(page);
  await login(page, 'a');
  await publish(page);
  const other = await context.newPage();
  await other.goto('./');
  const arrived = Promise.withResolvers(), release = Promise.withResolvers();
  await settings(other);
  await expect(other.locator('#sync-status')).toHaveText('Synced');
  cloud.beforeRead = async () => { arrived.resolve(); await release.promise; };
  await page.evaluate(() => {
    window.pendingReaderRequest = window.ReadingSyncService.rpc('read_plan').then(() => 'accepted', () => 'rejected');
  });
  await arrived.promise;
  try {
    await login(other, 'b');
    await expect(page.getByRole('dialog', { name: 'Library unavailable' })).toBeVisible();
  } finally { release.resolve(); }
  expect(await page.evaluate(() => window.pendingReaderRequest)).toBe('rejected');
  expect(await firstTitle(other)).toBeUndefined();
  expect(cloud.rows.get('b')).toBeUndefined();
  expect(cloud.writes.every(write => write.who === 'a')).toBe(true);
});

test('malformed authentication replies never render private response bytes or select a reader', async ({ page, context }) => {
  await mock(context);
  await page.route(`${root}/auth/v1/token?grant_type=password`, route => route.fulfill({
    contentType: 'application/json', body: 'private-access-token',
  }));
  await page.goto('./');
  await settings(page);
  await page.getByLabel('Supabase project URL').fill(root);
  await page.getByLabel('Publishable key').fill('sb_publishable_test');
  await page.getByLabel('Owner email').fill('a@example.invalid');
  await page.getByLabel('Password', { exact: true }).fill('synthetic');
  await button(page, 'Sign in').click();
  await expect(page.locator('#sync-status')).toContainText('unreadable response');
  await expect(page.locator('#sync-status')).not.toContainText('private-ac');
  await expect(page.locator('#reader-library-status')).toContainText('Local-only');
});

async function seedReaders(page, fixture = 'queued-quarter') {
  for (const who of ['a', 'b']) {
    await login(page, who);
    await button(page, 'Sign out on this device').click();
    await importPlan(page, fixture, undefined, '33333333-3333-4333-8333-333333333333');
    await rename(page, fixture === 'queued-quarter' ? 'Ongoing' : 'Paper history', `${who} original book`);
    await login(page, who);
    await publish(page);
  }
}
async function resume(page) {
  await expect(button(page, 'Resume automatic sync')).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await button(page, 'Resume automatic sync').click();
  await expect(page.locator('#sync-status')).toHaveText('Synced');
}
const cloudBooks = row => JSON.parse(Buffer.from(row.snapshot['books.json'], 'base64'));

test('both readers activate colliding queued quarters without changing the other library', async ({ page, context }) => {
  const cloud = await mock(context);
  await page.clock.setFixedTime(new Date('2026-12-31T12:00:00'));
  await page.goto('./?test-plan-history=1');
  await seedReaders(page);
  await page.clock.setFixedTime(new Date('2027-01-01T12:00:00'));
  for (const who of ['a', 'b']) {
    const other = who === 'a' ? 'b' : 'a';
    const before = structuredClone(cloud.rows.get(who)), untouched = structuredClone(cloud.rows.get(other));
    await login(page, who);
    await resume(page);
    await button(page, 'Plan').click();
    await button(page, 'Activate queued quarter').click();
    await expect.poll(() => JSON.parse(Buffer.from(cloud.rows.get(who).snapshot['plan.json'], 'base64')).start_date).toBe('2027-01-01');
    await expect(page.locator('#sync-status')).toHaveText('Synced');
    const current = cloud.rows.get(who), books = cloudBooks(current);
    expect(books).not.toHaveProperty('planned_quarter');
    expect(books.sections[0].books.find(book => book.id === 'ongoing')).toMatchObject({
      title: `${who} original book`, current_page: 40, carry_position: 40,
    });
    expect(books.sections[0].books.some(book => book.title === 'Next story')).toBe(true);
    expect(JSON.parse(Buffer.from(current.snapshot['sessions.json'], 'base64')).sessions.ongoing).toEqual([]);
    expect(cloud.saved.get(who)).toEqual(before.snapshot);
    expect(cloud.rows.get(other)).toEqual(untouched);
    await button(page, 'Books').click();
    await expect(page.locator('#books-board')).toContainText(`${who} original book`);
    await expect(page.locator('#books-board')).not.toContainText(`${other} original book`);
  }
});

test('both readers import and export all CSV formats without mixing data or queued quarters', async ({ page, context }) => {
  const cloud = await mock(context);
  await page.goto('./?test-plan-history=1');
  const exports = {};
  for (const who of ['a', 'b']) {
    const other = who === 'a' ? 'b' : 'a', untouched = structuredClone(cloud.rows.get(other));
    await login(page, who);
    await button(page, 'Sign out on this device').click();
    await importPlan(page, 'queued-quarter');
    const input = readFileSync(path.join(__dirname, 'fixtures', 'transfer.csv'), 'utf8')
      .replace('Quoted, ""title""', `${who} Quoted, ""title""`)
      .replace('1,Digital,', `1,${who} Digital,`).replace('1,Audio,', `1,${who} Audio,`);
    await page.getByLabel('CSV plan file').setInputFiles({ name: 'reader.csv', mimeType: 'text/csv', buffer: Buffer.from(input) });
    page.once('dialog', dialog => dialog.accept());
    await button(page, 'Import CSV plan').click();
    await expect(page.locator('#csv-status')).toBeEmpty();
    const downloaded = page.waitForEvent('download');
    await button(page, 'Export CSV plan').click();
    exports[who] = readFileSync(await (await downloaded).path(), 'utf8');
    expect(exports[who].split(/\r?\n/)).toEqual([
      '"Reading plan"', '"Start date","2026-10-01"', '"Quarter end","2026-12-31"', '"Rest days","2026-11-10/2026-11-11"',
      '', '"Physical books"', '"Daily pace",""', '"Simultaneous groups","1,2"',
      '"Book","Title","Start page","End page","Current page","Pages","Read pages"',
      `"1","${who} Quoted, ""title""","5","104","20","100","16"`, '"2","Companion","1","50","","50","0"',
      '', '"Digital books"', '"Daily pace",""', '"Simultaneous groups",""',
      '"Book","Title","Start page","End page","Current page","Pages","Read pages"', `"1","${who} Digital","1","20","","20","0"`,
      '', '"Audiobooks"', '"Daily pace",""', '"Simultaneous groups",""',
      '"Book","Title","Start time","End time","Remaining time","Duration"', `"1","${who} Audio","0:00:00","2:00:30","1:50:30","2:00:30"`,
    ]);
    await login(page, who);
    await publish(page);
    expect(cloudBooks(cloud.rows.get(who)).planned_quarter.sections[0].books[0].title).toBe('Next story');
    expect(cloud.rows.get(other)).toEqual(untouched);
  }
  for (const who of ['a', 'b']) {
    await login(page, who);
    await resume(page);
    const downloaded = page.waitForEvent('download');
    await button(page, 'Export CSV plan').click();
    expect(readFileSync(await (await downloaded).path(), 'utf8')).toBe(exports[who]);
  }
});

for (const choice of ['Keep published plan', 'Use saved offline plan']) {
  test(`both readers resolve an offline offer independently: ${choice}`, async ({ page, context }) => {
    const cloud = await mock(context);
    await page.goto('./?test-plan-history=1');
    await seedReaders(page, 'history-transfer');
    for (const who of ['a', 'b']) {
      const other = who === 'a' ? 'b' : 'a', untouched = structuredClone(cloud.rows.get(other));
      const otherOffers = structuredClone([...cloud.offers.get(other)]), otherArchives = structuredClone([...cloud.archives.get(other)]);
      await login(page, who);
      await resume(page);
      await context.setOffline(true);
      await button(page, 'Plan').click();
      await button(page, 'New plan').click();
      await page.locator('#new-plan-add-book').click();
      await page.getByLabel('Book name').fill(`${who} offline successor`);
      await page.locator('#create-plan-dialog').getByLabel('End page', { exact: true }).fill('100');
      await button(page, 'Create plan').click();
      await expect(page.locator('#create-plan-dialog')).toBeHidden();
      const offline = await page.evaluate(() => readBundleFiles().encoded);
      const published = { revision: randomUUID(), snapshot: {
        ...changeFile(cloud.rows.get(who).snapshot, 'books.json', books => { books.sections[0].books[0].title = `${who} published successor`; }),
        lineage: randomUUID(),
      } };
      cloud.rows.set(who, published);
      await context.setOffline(false);
      await settings(page);
      await expect(page.locator('#sync-preview')).toContainText(`${who} offline successor`);
      await expect(page.locator('#sync-preview')).toContainText(`${who} published successor`);
      await button(page, choice).click();
      const useOffline = choice === 'Use saved offline plan';
      await expect(page.locator('#sync-status')).toHaveText(useOffline ? 'Synced' : 'Kept the published plan. Your offline plan is in Past reading plans.');
      expect(cloud.rows.get(who).snapshot).toEqual(useOffline ? offline : published.snapshot);
      expect(cloud.rows.get(other)).toEqual(untouched);
      expect([...cloud.offers.get(other)]).toEqual(otherOffers);
      expect([...cloud.archives.get(other)]).toEqual(otherArchives);
      expect([...cloud.offers.get(who).values()]).toMatchObject([{ use_candidate: useOffline, recovery: false }]);
      expect(cloud.archives.get(who).get((useOffline ? published.snapshot : offline).lineage)).toEqual(useOffline ? published.snapshot : offline);
      await button(page, 'Books').click();
      await expect(page.locator('#books-board')).toContainText(`${who} ${useOffline ? 'offline' : 'published'} successor`);
      await expect(page.locator('#books-board')).not.toContainText(`${other} original book`);
    }
  });
}

test('both readers keep recovered edits separately and cannot activate a recovery offer', async ({ page, context }) => {
  const cloud = await mock(context);
  await page.goto('./?test-plan-history=1');
  await seedReaders(page, 'history-transfer');
  const offerId = '55555555-5555-4555-8555-555555555555';
  const archivedId = '44444444-4444-4444-8444-444444444444';
  for (const who of ['a', 'b']) {
    const archived = { ...cloud.rows.get(who).snapshot, lineage: archivedId };
    cloud.archives.get(who).set(archivedId, archived);
    cloud.offers.get(who).set(offerId, {
      id: offerId, recovery: true, use_candidate: null,
      snapshot: changeFile(archived, 'books.json', books => { books.sections[0].books[0].title = `${who} recovered edits`; }),
    });
  }
  for (const who of ['a', 'b']) {
    const other = who === 'a' ? 'b' : 'a';
    const original = structuredClone(cloud.rows.get(who)), untouched = structuredClone(cloud.rows.get(other));
    const otherOffers = structuredClone([...cloud.offers.get(other)]), otherArchives = structuredClone([...cloud.archives.get(other)]);
    await login(page, who);
    await expect(button(page, 'Resume automatic sync')).toBeVisible();
    page.once('dialog', dialog => dialog.accept());
    await button(page, 'Resume automatic sync').click();
    await expect(page.locator('#sync-preview')).toContainText(`${who} recovered edits`);
    await expect(page.locator('#sync-preview')).not.toContainText(`${other} recovered edits`);
    await expect(button(page, 'Use saved offline plan')).toBeHidden();
    await button(page, 'Keep published plan').click();
    await expect(page.locator('#sync-status')).toHaveText('Kept the published plan. Your edits are in Past reading plans.');
    expect(cloud.rows.get(who)).toEqual(original);
    expect(cloud.rows.get(other)).toEqual(untouched);
    expect([...cloud.offers.get(other)]).toEqual(otherOffers);
    expect([...cloud.archives.get(other)]).toEqual(otherArchives);
    expect(cloud.offers.get(who).get(offerId).use_candidate).toBe(false);
    await button(page, 'Plan').click();
    await button(page, 'Historical data').click();
    const past = page.locator('#saved-plan-detail');
    const recovery = past.locator('.b-past-card').filter({ hasText: 'Recovered edits' });
    await expect(recovery).toHaveCount(1);
    await recovery.locator('summary').first().click();
    await expect(recovery).toContainText(`${who} recovered edits`);
    await expect(recovery).not.toContainText(`${other} recovered edits`);
  }
});

async function legacyPending(page, cloud, queue = false, marker = null) {
  const base = { revision: randomUUID(), snapshot: { lineage: '33333333-3333-4333-8333-333333333333',
    ...Object.fromEntries(Object.entries(fixtureBundle('history-transfer')).map(([name, bytes]) => [name, bytes.toString('base64')])) } };
  let pending = changeFile(base.snapshot, 'books.json', books => { books.sections[0].books[0].title = 'Original captured pending edits'; });
  pending = changeFile(pending, 'sessions.json', sessions => {
    sessions.erased_books = { retired: '2026-11-25' };
    if (marker) {
      sessions.erasure_versions = { retired: marker.version };
      sessions.erasure_tokens = { retired: marker.token };
      sessions.erasure_ancestors = { retired: marker.ancestors };
    }
    sessions.retained = { tombstone: { id: 'tombstone', book_id: 'retired', format: 'Physical books',
      plan_id: base.snapshot.lineage, date: '2026-11-25', start_position: 0, position: 0, deleted: true } };
  });
  if (queue) pending.lineage = '44444444-4444-4444-8444-444444444444';
  cloud.rows.set('a', base);
  cloud.rows.set('b', { revision: randomUUID(), snapshot: changeFile(base.snapshot, 'books.json',
    books => { books.sections[0].books[0].title = 'Second reader unchanged'; }) });
  const scope = `${root}/${ids.a}`;
  const records = {
    'reading-plan-bundle-v1': JSON.stringify(queue ? base.snapshot : pending, null, 2),
    'reading-plan-sync-v1': JSON.stringify({ scope, base, ...(!queue && {
      attempt: { expected: base.revision, captured: pending, candidate: pending, review: false },
    }) }, null, 2),
    'reading-plan-erased-books-v1': queue && !marker ? '{}' : JSON.stringify({ retired: marker || '2026-11-25' }),
    'reading-plan-backup-archives-v1': 'ambiguous archives remain quarantined',
  };
  if (queue) records['reading-plan-offline-starts-v1'] = JSON.stringify({
    scope, expected: base.revision, lineage: pending.lineage, older: [],
    install: { from: records['reading-plan-bundle-v1'], to: JSON.stringify(pending) },
  }, null, 2);
  await page.evaluate(records => { for (const [key, value] of Object.entries(records)) localStorage.setItem(key, value); }, records);
  return { records, pending, base };
}
async function recover(page) {
  page.once('dialog', dialog => dialog.accept());
  await button(page, 'Recover verified legacy pending work').click();
}
for (const queue of [false, true]) {
  test(`verified original-reader recovery preserves ${queue ? 'an interrupted queue' : 'a pending write'} and syncs only as original`, async ({ page, context }) => {
    const cloud = await mock(context);
    await page.goto('./?test-plan-history=1');
    const { records, pending } = await legacyPending(page, cloud, queue);
    const second = structuredClone(cloud.rows.get('b'));
    await login(page, 'a');
    await recover(page);
    await expect(button(page, 'Resume automatic sync')).toBeVisible();
    expect(await firstTitle(page)).toBe('Original captured pending edits');
    expect(cloud.writes).toEqual([]);
    expect(await page.evaluate(records => Object.fromEntries(Object.keys(records).map(key => [key, localStorage.getItem(key)])), records)).toEqual(records);
    const download = page.waitForEvent('download');
    await button(page, 'Download this library recovery records').click();
    const raw = JSON.parse(readFileSync(await (await download).path(), 'utf8'));
    const receipt = JSON.parse(raw.records['reading-plan-recovered-library-v1']);
    expect(receipt.source['reading-plan-sync-v1']).toBe(records['reading-plan-sync-v1']);
    expect(receipt.source['reading-plan-offline-starts-v1']).toBe(records['reading-plan-offline-starts-v1'] ?? null);
    expect(receipt.source['reading-plan-erased-books-v1']).toBe(records['reading-plan-erased-books-v1']);
    expect(raw.records['reading-plan-backup-archives-v1']).toBeUndefined();
    await recover(page); // Same captured source is idempotent, not a second import.
    await expect(button(page, 'Resume automatic sync')).toBeVisible();
    await login(page, 'b');
    expect(await firstTitle(page)).toBeUndefined();
    expect(cloud.rows.get('b')).toEqual(second);
    await login(page, 'a');
    await resume(page);
    expect(cloud.rows.get('a').snapshot).toEqual(pending);
    expect(cloud.rows.get('b')).toEqual(second);
    expect(cloud.writes.every(write => write.who === 'a')).toBe(true);
    expect(await page.evaluate(records => Object.fromEntries(Object.keys(records).map(key => [key, localStorage.getItem(key)])), records)).toEqual(records);
  });
}

for (const queue of [false, true]) test(`legacy recovery requires an exact match for a captured versioned deletion in ${queue ? 'an interrupted queue' : 'a pending write'}`, async ({ page, context }) => {
  const cloud = await mock(context);
  await page.goto('./?test-plan-history=1');
  const marker = { day: '2026-11-25', version: 2, token: randomUUID(), ancestors: [randomUUID()] };
  await legacyPending(page, cloud, queue, marker);
  const key = 'reading-plan-erased-books-v1';
  const save = retired => page.evaluate(({ key, retired }) => localStorage.setItem(key, JSON.stringify({ retired })), { key, retired });
  await login(page, 'a');
  for (const mismatch of [{ ...marker, token: randomUUID() }, { ...marker, ancestors: [] }, marker.day]) {
    await save(mismatch);
    const recoverButton = button(page, 'Recover verified legacy pending work');
    await recoverButton.click();
    await expect(recoverButton).toBeEnabled();
    await expect(page.locator('#legacy-recovery-status')).toContainText('quarantined');
    expect(await page.evaluate(() => readerStorage.getItem('reading-plan-recovered-library-v1'))).toBeNull();
    expect(await firstTitle(page)).toBeUndefined();
  }
  await save(marker);
  await recover(page);
  await expect(button(page, 'Resume automatic sync')).toBeVisible();
  expect(await firstTitle(page)).toBe('Original captured pending edits');
  expect(await page.evaluate(key => JSON.parse(readerStorage.getItem(key)), key)).toEqual({ retired: marker });
  expect(cloud.writes).toEqual([]);
});

test('legacy recovery denies second/unapproved readers and forged or unbound provenance without writes', async ({ page, context }) => {
  const cloud = await mock(context);
  await page.goto('./?test-plan-history=1');
  const { records } = await legacyPending(page, cloud);
  await login(page, 'b');
  await button(page, 'Recover verified legacy pending work').click();
  await expect(page.locator('#legacy-recovery-status')).toContainText('original reader');
  expect(await firstTitle(page)).toBeUndefined();
  await login(page, 'a');
  cloud.denyProof = true;
  await button(page, 'Recover verified legacy pending work').click();
  await expect(page.locator('#legacy-recovery-status')).toContainText('configured owner');
  cloud.denyProof = false;
  for (const corruption of ['project', 'reader', 'base', 'captured', 'unbound', 'markers', 'queue']) {
    await page.evaluate(({ records, corruption }) => {
      for (const [key, value] of Object.entries(records)) localStorage.setItem(key, value);
      const state = JSON.parse(records['reading-plan-sync-v1']);
      if (corruption === 'project') state.scope = 'https://foreign.supabase.co/original';
      if (corruption === 'reader') state.scope = 'https://reader-isolation.supabase.co/22222222-2222-4222-8222-222222222222';
      if (corruption === 'base') state.base.revision = '99999999-9999-4999-8999-999999999999';
      if (corruption === 'captured') state.attempt.captured = state.base.snapshot;
      if (corruption === 'unbound') delete state.scope;
      if (corruption === 'markers') localStorage.setItem('reading-plan-erased-books-v1', '{"foreign":"2026-11-25"}');
      if (corruption === 'queue') localStorage.setItem('reading-plan-offline-starts-v1', 'false');
      localStorage.setItem('reading-plan-sync-v1', JSON.stringify(state));
    }, { records, corruption });
    await button(page, 'Recover verified legacy pending work').click();
    await expect(page.locator('#legacy-recovery-status')).toContainText('quarantined');
    expect(await firstTitle(page)).toBeUndefined();
  }
  expect(cloud.writes).toEqual([]);
});

test('an interrupted atomic recovery commit preserves source bytes and safely retries after reload', async ({ page, context }) => {
  const cloud = await mock(context);
  await page.goto('./?test-plan-history=1');
  const { records } = await legacyPending(page, cloud);
  await login(page, 'a');
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === readerStorage.physicalKey('reading-plan-recovered-library-v1')) throw new DOMException('Recovery quota interruption', 'QuotaExceededError');
      return set.call(this, key, value);
    };
  });
  await recover(page);
  await expect(page.locator('#legacy-recovery-status')).toContainText('Recovery quota interruption');
  expect(await firstTitle(page)).toBeUndefined();
  expect(cloud.writes).toEqual([]);
  await page.reload();
  await settings(page);
  await recover(page);
  await expect(button(page, 'Resume automatic sync')).toBeVisible();
  await resume(page);
  expect(await page.evaluate(records => Object.fromEntries(Object.keys(records).map(key => [key, localStorage.getItem(key)])), records)).toEqual(records);
  expect(cloud.writes.every(write => write.who === 'a')).toBe(true);
});

test('installing recovered work blocks another same-reader tab opened on the empty destination', async ({ page, context }) => {
  const cloud = await mock(context);
  await page.goto('./?test-plan-history=1');
  await legacyPending(page, cloud);
  await login(page, 'a');
  const other = await context.newPage();
  await other.goto('./?test-plan-history=1');
  await button(other, 'Plan').click();
  await button(other, 'New plan').click();
  await recover(page);
  await expect(button(page, 'Resume automatic sync')).toBeVisible();
  await expect(other.getByRole('dialog', { name: 'Library unavailable' })).toBeVisible();
  await expect(other.locator('#create-plan-dialog')).toBeHidden();
  expect(cloud.writes).toEqual([]);
});

test('a late original-reader proof cannot install after a cross-tab account change', async ({ page, context }) => {
  const cloud = await mock(context);
  await page.goto('./?test-plan-history=1');
  const { records } = await legacyPending(page, cloud);
  await login(page, 'a');
  const other = await context.newPage();
  await other.goto('./?test-plan-history=1');
  const arrived = Promise.withResolvers(), release = Promise.withResolvers();
  cloud.beforeProof = async () => { arrived.resolve(); await release.promise; };
  await button(page, 'Recover verified legacy pending work').click();
  await arrived.promise;
  try { await login(other, 'b'); } finally { release.resolve(); }
  await expect(page.getByRole('dialog', { name: 'Library unavailable' })).toBeVisible();
  expect(await firstTitle(other)).toBeUndefined();
  expect(cloud.writes).toEqual([]);
  expect(await other.evaluate(records => Object.fromEntries(Object.keys(records).map(key => [key, localStorage.getItem(key)])), records)).toEqual(records);
  await login(other, 'a');
  expect(await firstTitle(other)).toBeUndefined();
});

test('recovery refuses a nonempty destination without overwriting either copy', async ({ page, context }) => {
  const cloud = await mock(context);
  await page.goto('./?test-plan-history=1');
  const { records } = await legacyPending(page, cloud);
  await login(page, 'a');
  await button(page, 'Sign out on this device').click();
  await importPlan(page, 'queued-quarter');
  await login(page, 'a');
  const before = await page.evaluate(() => readBundleFiles().encoded);
  await recover(page);
  await expect(page.locator('#legacy-recovery-status')).toContainText('empty reader library');
  expect(await page.evaluate(() => readBundleFiles().encoded)).toEqual(before);
  expect(await page.evaluate(records => Object.fromEntries(Object.keys(records).map(key => [key, localStorage.getItem(key)])), records)).toEqual(records);
  expect(cloud.writes).toEqual([]);
});

for (const fault of ['invalid values', 'conflicting key']) {
  test(`a recovered library fails closed on ${fault} without losing legacy bytes`, async ({ page, context }) => {
    const cloud = await mock(context);
    await page.goto('./?test-plan-history=1');
    const { records } = await legacyPending(page, cloud);
    await login(page, 'a');
    await recover(page);
    await expect(button(page, 'Resume automatic sync')).toBeVisible();
    const intact = await page.evaluate(fault => {
      const key = readerStorage.physicalKey(readerStorage.recoveryKey), raw = localStorage.getItem(key);
      if (fault === 'invalid values') {
        const broken = JSON.parse(raw); broken.values = 42; localStorage.setItem(key, JSON.stringify(broken));
      } else localStorage.setItem(readerStorage.physicalKey('reading-plan-bundle-v1'), 'conflicting target bytes');
      return raw;
    }, fault);
    await page.reload();
    await expect(page.getByRole('dialog', { name: 'Library unavailable' })).toContainText('Conflicting or unreadable recovered library');
    expect(cloud.writes).toEqual([]);
    expect(await page.evaluate(records => Object.fromEntries(Object.keys(records).map(key => [key, localStorage.getItem(key)])), records)).toEqual(records);
    // Restore only the known fault injected by this test, not application data.
    await page.evaluate(({ intact, fault }) => {
      if (fault === 'invalid values') localStorage.setItem(readerStorage.physicalKey(readerStorage.recoveryKey), intact);
      else localStorage.removeItem(readerStorage.physicalKey('reading-plan-bundle-v1'));
    }, { intact, fault });
    await button(page, 'Reload library').click();
    await settings(page);
    await resume(page);
    expect(cloud.writes.every(write => write.who === 'a')).toBe(true);
  });
}
