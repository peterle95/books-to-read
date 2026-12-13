const { test, expect } = require('@playwright/test');
const { randomUUID } = require('node:crypto');
const { fixtureBundle, sha256 } = require('./fixture-bundle');
const { confirmBundleImport } = require('./bundle-helper');
const { readBackup } = require('./backup-helper');
const { openBook, saveDetail } = require('./books-helper');
const { readFileSync } = require('node:fs');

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
  const cloud = { rows, writes, starts: [], saved: new Map() };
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
      }
      const row = { revision: randomUUID(), snapshot: body.snapshot };
      rows.set(who, row);
      if (cloud.loseSave) { cloud.loseSave = false; return route.abort('connectionreset'); }
      return reply(row.revision);
    }
    if (path.endsWith('/read_retained_reading_sessions')) return reply([]);
    if (path.endsWith('/read_offline_reading_plan')) return reply(null);
    if (path.endsWith('/list_saved_reading_plans')) return reply([]);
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
