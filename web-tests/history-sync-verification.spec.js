// Issue #102: synthetic, mocked-Supabase verification of the integrated
// history release. No live or isolated Supabase project is contacted.
const { test, expect } = require('@playwright/test');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { fixtureBundle } = require('./fixture-bundle');
const { chooseDate } = require('./calendar-helper');
const { openBook, saveDetail } = require('./books-helper');
const { confirmBundleImport } = require('./bundle-helper');
const { extractBackup } = require('./backup-helper');
const { button, setup, link, draft } = require('./history-sync-helper');

const decode = (cloud, name) => JSON.parse(Buffer.from(cloud.published.snapshot[name], 'base64'));

async function addSession(page, position) {
  await button(page, 'Session').click();
  await page.locator('#session-position').fill(String(position));
  await button(page, 'Add session').click();
  await expect(page.locator('#session-position')).toHaveValue('');
}

async function openSettings(page) {
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
}

async function exportZip(page, info, name) {
  const saved = page.waitForEvent('download');
  await button(page, 'Export bundle ZIP').click();
  const archive = info.outputPath(`${name}.zip`), folder = info.outputPath(name);
  await (await saved).saveAs(archive);
  extractBackup(archive, folder);
  return folder;
}

async function peerOf(cloud, browser, baseURL) {
  const other = await browser.newContext({ baseURL });
  await cloud.connect(other);
  const peer = await other.newPage();
  await peer.goto('./?test-plan-history=1');
  await link(peer, 'Adopt published plan');
  return { other, peer };
}

test('backfill: adopting a pre-history plan writes nothing and invents no past plans', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2026-01-20T12:00:00'));
  const existing = { lineage: randomUUID(), ...Object.fromEntries(
    Object.entries(fixtureBundle('schedule-baselines')).map(([name, bytes]) => [name, bytes.toString('base64')])) };
  const cloud = await setup({ page, context, existing });
  expect(cloud.writes).toEqual([]);
  expect(cloud.published.snapshot).toEqual(existing);
  const history = page.locator('#saved-plans');
  await button(page, 'Historical data').click();
  await page.getByText('Past reading plans', { exact: true }).press('Enter');
  await expect(history.getByRole('status')).toHaveText('No past reading plans.');
  const revisions = page.locator('#current-schedule-revisions');
  await revisions.getByText('Current plan schedule revisions').press('Enter');
  await expect(revisions.locator('summary').filter({ hasText: 'Surviving baseline (date unknown)' })).toBeVisible();
});

test('schedule revisions are published, appended and survive reload', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2026-11-25T12:00:00'));
  const cloud = await setup({ page, context, finish: '2026-12-04' });
  const initial = decode(cloud, 'plan.json').schedule_revisions;
  expect(initial).toMatchObject([{ kind: 'initial' }]);
  await button(page, 'Rest days').click();
  const rest = page.getByRole('dialog', { name: 'Rest days' });
  await chooseDate(page, rest.getByLabel('Rest-day start'), '2026-11-27');
  await chooseDate(page, rest.getByLabel('Rest-day end'), '2026-11-27');
  await button(page, 'Add rest-day range').click();
  await page.locator('#close-rest-days').click();
  await openSettings(page);
  await expect(page.locator('#sync-status')).toHaveText('Synced');
  const published = decode(cloud, 'plan.json').schedule_revisions;
  expect(published).toHaveLength(2);
  expect(published[0]).toEqual(initial[0]);
  await page.reload();
  await button(page, 'Plan').click();
  const revisions = page.locator('#current-schedule-revisions');
  await button(page, 'Historical data').click();
  await revisions.getByText('Current plan schedule revisions').press('Enter');
  await expect(revisions.locator('details')).toHaveCount(2);
});

test('offline rollover on two devices goes to conflict review and keeps both plans', async ({ page, context, browser, baseURL }) => {
  const cloud = await setup({ page, context });
  const { other, peer } = await peerOf(cloud, browser, baseURL);
  try {
    await button(peer, 'Plan').click();
    await context.setOffline(true);
    await other.setOffline(true);
    for (const [device, title] of [[page, 'First device plan'], [peer, 'Second device plan']]) {
      await draft(device, title);
      await button(device, 'Create plan').click();
      await expect(device.getByRole('dialog', { name: 'New plan' })).toBeHidden();
      await openSettings(device);
    }
    await context.setOffline(false);
    await expect(page.locator('#sync-status')).toHaveText('Synced');
    const first = cloud.published;
    await other.setOffline(false);
    await button(peer, 'Retry now').click({ timeout: 3000 }).catch(() => {}); // online may already retry
    await expect(peer.locator('#sync-status')).toContainText('Choose which plan to use.');
    await expect(peer.locator('#sync-preview')).toContainText('Second device plan');
    expect(cloud.published).toEqual(first);
    await button(peer, 'Keep published plan').click();
    await expect(peer.locator('#sync-status')).toContainText('Kept the published plan.');
    expect(cloud.published.snapshot.lineage).toBe(first.snapshot.lineage);
    expect(cloud.saved.size).toBe(2);
  } finally { await other.close().catch(() => {}); }
});

test('sessions deduplicate by ID between snapshot and retained history in the forecast', async ({ page, context }) => {
  await page.clock.setFixedTime(new Date('2026-04-04T12:00:00'));
  const cloud = await setup({ page, context });
  await addSession(page, 12);
  await button(page, 'Settings').click();
  await expect(page.getByRole('status').filter({ hasText: /^Synced$/ })).toBeVisible();
  const book = decode(cloud, 'books.json').sections[0].books[0];
  const [session] = decode(cloud, 'sessions.json').sessions[book.id];
  const row = { id: session.id, date: session.date, position: 12, start_position: 0, deleted: false,
    book_id: book.id, plan_id: cloud.published.snapshot.lineage, format: 'Physical books' };
  cloud.retained = [row, { ...row }];
  await page.reload();
  const sessions = await page.evaluate(() => window.forecastReadingSessions(readBundleData()));
  expect(sessions.filter(entry => entry.id === session.id)).toHaveLength(1);
  expect(sessions.reduce((sum, entry) => sum + (entry.pages_read ?? 0), 0)).toBe(12);
});

test('restore: a signed-out ZIP restore replaces local data without uploading', async ({ page, context }, info) => {
  const cloud = await setup({ page, context });
  await addSession(page, 12);
  await button(page, 'Settings').click();
  await expect(page.getByRole('status').filter({ hasText: /^Synced$/ })).toBeVisible();
  const folder = await exportZip(page, info, 'restore');
  await addSession(page, 30);
  await button(page, 'Settings').click();
  await expect(page.getByRole('status').filter({ hasText: /^Synced$/ })).toBeVisible();
  const published = cloud.published, writes = cloud.writes.length;
  if (!await page.locator('#sync-signout').isVisible()) await page.getByText('Connection and recovery', { exact: true }).click();
  await button(page, 'Sign out on this device').click();
  await page.getByLabel('Bundle files').setInputFiles(['plan.json', 'books.json', 'sessions.json', 'manifest.json']
    .map(name => path.join(folder, name)));
  await confirmBundleImport(page);
  const restored = await page.evaluate(() => readBundleFiles());
  const [id] = Object.keys(restored.sessions.sessions);
  expect(restored.sessions.sessions[id].map(entry => entry.current_page)).toEqual([12]);
  expect(cloud.published).toEqual(published);
  expect(cloud.writes).toHaveLength(writes);
});

test('a deleted book is not resurrected by a stale peer', async ({ page, context, browser, baseURL }) => {
  const cloud = await setup({ page, context });
  const book = decode(cloud, 'books.json').sections[0].books[0];
  const { other, peer } = await peerOf(cloud, browser, baseURL);
  try {
    await button(page, 'Books').click();
    await openBook(page, book.title);
    await page.locator('#delete-book').click();
    await button(page, 'Remove and delete book data').click();
    await button(page, 'Delete from all plans').click();
    await expect(page.locator('#books-board')).not.toContainText(book.title);
    await expect.poll(() => decode(cloud, 'sessions.json').erased_books?.[book.id]).toBeTruthy();
    await peer.reload();
    await button(peer, 'Settings').click();
    await expect(peer.locator('#sync-status')).toHaveText('Synced');
    await button(peer, 'Books').click();
    await expect(peer.locator('#books-board')).not.toContainText(book.title);
    expect(decode(cloud, 'books.json').sections.flatMap(section => section.books).map(item => item.id)).not.toContain(book.id);
    expect(decode(cloud, 'sessions.json').erased_books[book.id]).toBeTruthy();
  } finally { await other.close().catch(() => {}); }
});

test('a stale write is rejected and refetched; the winning edit survives the merge', async ({ page, context }) => {
  const cloud = await setup({ page, context });
  await context.setOffline(true);
  await addSession(page, 12);
  cloud.editPublished('books.json', file => { file.sections[0].books[0].title = 'Winning edit'; });
  const winner = cloud.published.revision;
  await context.setOffline(false);
  await button(page, 'Settings').click();
  await expect(page.locator('#sync-status')).toHaveText('Synced');
  expect(cloud.published.revision).not.toBe(winner);
  const book = decode(cloud, 'books.json').sections[0].books[0];
  expect(book.title).toBe('Winning edit');
  expect(decode(cloud, 'sessions.json').sessions[book.id].map(entry => entry.current_page)).toEqual([12]);
});

test('cutover: a cached build cannot write to the cloud but keeps local work and backup export', async ({ page, context }, info) => {
  // A cached pre-history build loads without the history flag and only knows save_plan,
  // which reading-plan-legacy-block.sql revokes from authenticated (allowed here until `blocked`).
  await context.route('**/sync.js', async route => {
    const response = await route.fetch();
    const body = (await response.text()).replaceAll("'save_reading_plan'", "'save_plan'");
    await route.fulfill({ response, body });
  });
  const cloud = await setup({ page, context, url: './' });
  const published = cloud.published;
  cloud.blocked = ['save_plan', 'start_reading_plan'];
  await addSession(page, 12);
  await button(page, 'Settings').click();
  await expect(page.locator('#sync-status')).not.toHaveText('Synced');
  expect(cloud.writes).toContain('blocked:save_plan');
  expect(cloud.writes).not.toContain('save_reading_plan');
  expect(cloud.published).toEqual(published);
  await page.reload();
  const local = await page.evaluate(() => readBundleFiles());
  const [id] = Object.keys(local.sessions.sessions);
  expect(local.sessions.sessions[id].map(entry => entry.current_page)).toEqual([12]);
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  const folder = await exportZip(page, info, 'cached-build');
  expect(JSON.parse(readFileSync(path.join(folder, 'sessions.json'))).sessions[id].map(entry => entry.current_page)).toEqual([12]);
  expect(cloud.published).toEqual(published);
});
