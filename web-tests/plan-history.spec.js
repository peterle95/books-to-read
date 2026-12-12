const { test, expect } = require('@playwright/test');
const { randomUUID } = require('node:crypto');
const { fixtureBundle, sha256 } = require('./fixture-bundle');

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
    get published() { return published; }, saved, writes, starts, startFailure: null,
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
    const { expected, snapshot, plan_id } = route.request().postDataJSON();
    const reply = json => route.fulfill({ json });
    if (name === 'token') return reply({ access_token: 'synthetic', refresh_token: 'refresh', expires_in: 3600, user: { id: cloud.owner || 'reader' } });
    if (name === 'read_plan') return reply(published);
    if (name === 'list_saved_reading_plans') return reply([...saved.keys()].map(id => ({ id, archived_at: '2026-04-01T12:00:00Z' })));
    if (name === 'read_saved_reading_plan') return reply(saved.get(plan_id) ?? null);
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
  await button(page, 'Plan').click();
  await draft(page, 'Archived paperback');
  await button(page, 'Create plan').click();
  await expect(page.getByRole('dialog', { name: 'New plan' })).toBeHidden();
  await link(page, 'Publish this plan');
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
  for (const title of ['First offline plan', 'Second offline plan']) {
    await draft(page, title);
    await button(page, 'Create plan').click();
    await expect(page.getByRole('dialog', { name: 'New plan' })).toBeHidden();
    if (title === 'First offline plan') {
      await button(page, 'Session').click();
      await page.locator('#session-position').fill('12');
      await button(page, 'Add session').click();
      await expect(page.locator('#session-position')).toHaveValue('');
      await button(page, 'Plan').click();
    }
  }
  await page.reload();
  await button(page, 'Books').click();
  await expect(page.locator('#books-board')).toContainText('Second offline plan');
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
  await draft(page, 'Original owner plan');
  await button(page, 'Create plan').click();
  await expect(page.getByRole('dialog', { name: 'New plan' })).toBeHidden();
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  await button(page, 'Sign out on this device').click();
  await context.setOffline(false);

  cloud.owner = 'different-owner';
  await signIn(page);
  await expect(page.locator('#sync-status')).toContainText('original connection');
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
  await expect(button(page, 'Use this device’s plan')).toBeHidden();
  expect(cloud.published).toEqual(latest);
  await button(page, 'Keep published plan').click();
  await expect(page.locator('#sync-status')).toContainText('Kept the published plan.');
  expect(cloud.published).toEqual(latest);
  expect(cloud.starts).toHaveLength(2);
  expect(cloud.saved.size).toBe(2);
});

for (const choice of ['Keep published plan', 'Use this device’s plan']) {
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
      await context.setOffline(false);
      await expect(page.locator('#sync-status')).toHaveText('Synced');
      const first = cloud.published;
      await other.setOffline(false);
      await expect(peer.locator('#sync-status')).toContainText('Choose which plan to use.');
      await expect(peer.locator('#sync-preview')).toContainText('Second device plan');
      await expect(peer.locator('#sync-preview')).toContainText('First device plan');
      expect(cloud.published).toEqual(first);
      expect(cloud.starts).toHaveLength(1);
      if (choice === 'Keep published plan') {
        await button(peer, choice).click();
        await expect(peer.locator('#sync-status')).toContainText('Your offline plan is in Past reading plans.');
        expect(cloud.published).toEqual(first);
      } else {
        cloud.beforeStart = () => cloud.editPublished('books.json', file => { file.sections[0].books[0].title = 'Later published edit'; });
        await button(peer, choice).click();
        await expect(peer.locator('#sync-preview')).toContainText('Later published edit');
        expect(cloud.starts[1].expected).toBe(first.revision);
        const latest = cloud.published;
        await button(peer, choice).click();
        await expect(peer.locator('#sync-status')).toHaveText('Synced');
        expect(cloud.starts[2].expected).toBe(latest.revision);
        expect(cloud.saved.get(first.snapshot.lineage)).toEqual(latest.snapshot);
      }
      expect(cloud.saved.size).toBe(2);
      await button(peer, 'Books').click();
      await expect(peer.locator('#books-board')).toContainText(choice === 'Keep published plan' ? 'First device plan' : 'Second device plan');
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
