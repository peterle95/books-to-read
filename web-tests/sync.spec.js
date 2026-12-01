const { test, expect } = require('@playwright/test');
const { randomUUID } = require('node:crypto');
const { openBook, saveDetail } = require('./books-helper');
const root = 'https://reader-test.supabase.co';
const button = (page, name) => page.getByRole('button', { name, exact: true });

function service() {
  let row = null;
  const cloud = {
    get row() { return row; },
    clear() { row = null; },
    async attach(context) {
      await context.route(`${root}/**`, async (route) => {
        const path = new URL(route.request().url()).pathname;
        const reply = (json) => route.fulfill({ json });
        if (path === '/auth/v1/token') return reply({ access_token: 'synthetic', refresh_token: 'refresh', expires_in: 3600, user: { id: 'reader' } });
        if (path.endsWith('/read_plan')) return reply(row);
        if (path.endsWith('/save_plan')) {
          const { expected, snapshot } = route.request().postDataJSON();
          if (cloud.beforeSave && await cloud.beforeSave(route)) return;
          if (expected !== (row?.revision ?? null)) return reply(null);
          row = { revision: randomUUID(), snapshot };
          if (cloud.afterSave && await cloud.afterSave(route)) return;
          return reply(row.revision);
        }
        throw Error(path);
      });
    },
  };
  return cloud;
}
async function open(page) {
  await page.goto('./');
  await button(page, 'Settings').click();
}
async function signIn(page) {
  await page.getByText('Connection and recovery', { exact: true }).click();
  await page.getByLabel('Supabase project URL').fill(root);
  await page.getByLabel('Publishable key').fill('sb_publishable_test');
  await page.getByLabel('Owner email').fill('reader@example.invalid');
  await page.getByLabel('Password', { exact: true }).fill('synthetic');
  await button(page, 'Sign in').click();
}
async function newPlan(page, title) {
  await button(page, 'Plan').click();
  page.once('dialog', (dialog) => dialog.accept());
  await button(page, 'New plan').click();
  // Only an existing plan prompts. Don't leave a listener for the link dialog.
  page.removeAllListeners('dialog');
  await page.locator('#new-plan-add-book').click();
  await page.getByLabel('Book name').fill(title);
  await page.locator('#create-plan-dialog').getByLabel('End page', { exact: true }).fill('200');
  await button(page, 'Create plan').click();
  await expect(page.locator('#create-plan-dialog')).not.toBeVisible();
  await button(page, 'Settings').click();
}
async function accept(page, name) {
  page.once('dialog', (dialog) => dialog.accept());
  await button(page, name).click();
}
test('sign-in alone never publishes or replaces; Windows previews and adopts the phone plan', async ({ browser, baseURL }) => {
  const cloud = service();
  const contexts = await Promise.all([0, 1].map(() => browser.newContext({ baseURL, serviceWorkers: 'block' })));
  try {
    const [phone, pc] = await Promise.all(contexts.map(async context => {
      await cloud.attach(context);
      const page = await context.newPage();
      await open(page);
      return page;
    }));
    await newPlan(phone, 'Galaxy paperback');
    await newPlan(pc, 'Windows draft');
    await signIn(phone);
    await expect(button(phone, 'Publish this plan')).toBeVisible();
    expect(cloud.row).toBeNull();
    await accept(phone, 'Publish this plan');
    await expect(phone.locator('#sync-status')).toHaveText('Synced');
    await signIn(pc);
    await expect(pc.locator('#sync-preview')).toContainText('Galaxy paperback');
    await button(pc, 'Books').click();
    await expect(pc.locator('#screen-books')).toContainText('Windows draft');
    await button(pc, 'Settings').click();
    await accept(pc, 'Adopt published plan');
    await expect(pc.locator('#sync-status')).toHaveText('Synced');
    await pc.reload();
    await button(pc, 'Books').click();
    await expect(pc.locator('#screen-books')).toContainText('Galaxy paperback');
  } finally { await Promise.all(contexts.map(context => context.close())); }
});

async function linked(browser, baseURL, run) {
  const cloud = service();
  const contexts = await Promise.all([0, 1].map(() => browser.newContext({ baseURL, serviceWorkers: 'block' })));
  try {
    const [phone, pc] = await Promise.all(contexts.map(async context => {
      await cloud.attach(context);
      const page = await context.newPage(); await open(page); return page;
    }));
    await newPlan(phone, 'Test paperback');
    await signIn(phone); await accept(phone, 'Publish this plan');
    await expect(phone.locator('#sync-status')).toHaveText('Synced');
    await signIn(pc); await accept(pc, 'Adopt published plan');
    await expect(pc.locator('#sync-status')).toHaveText('Synced');
    await run(phone, pc, cloud);
  } finally { await Promise.all(contexts.map(c => c.close())); }
}
async function log(page, position, date) {
  await button(page, 'Session').click();
  await page.locator('#session-date').fill(date);
  await page.locator('#session-position').fill(String(position));
  await button(page, 'Add session').click();
  await expect(page.locator('#session-position')).toHaveValue('');
  await button(page, 'Settings').click();
}
async function rename(page, old, title) {
  await button(page, 'Books').click(); await openBook(page, old);
  await page.locator('#book-title').fill(title); await saveDetail(page);
  await button(page, 'Settings').click();
}
test('compatible offline sessions converge in canonical order and preserve an independent title edit', async ({ browser, baseURL }) => {
  await linked(browser, baseURL, async (phone, pc) => {
    await pc.context().setOffline(true);
    await log(pc, 35, '2026-11-02');
    await rename(phone, 'Test paperback', 'Revised paperback');
    await log(phone, 20, '2026-11-01');
    await expect(phone.locator('#sync-status')).toHaveText('Synced');
    await pc.context().setOffline(false);
    await expect(pc.locator('#sync-status')).toHaveText('Synced');
    await button(pc, 'Session').click(); await button(pc, 'Entries').click();
    await expect(pc.locator('#history-list')).toContainText('contribution 15');
    await expect(pc.locator('#history-list')).toContainText('contribution 20');
    await expect(pc.locator('#entries-book option:checked')).toContainText('Revised paperback');
  });
});

test('a conflict holds the entire upload; a changed published preview needs another confirmation', async ({ browser, baseURL }) => {
  await linked(browser, baseURL, async (phone, pc, cloud) => {
    await pc.context().setOffline(true);
    await rename(pc,'Test paperback','PC title');
    await log(pc,12,'2026-11-02');
    await rename(phone,'Test paperback','Phone title');
    await expect(phone.locator('#sync-status')).toHaveText('Synced');
    const revision = cloud.row.revision;
    await pc.context().setOffline(false);
    const options = pc.locator('#sync-preview select');
    await expect(options).toHaveValue('published');
    expect(cloud.row.revision).toBe(revision);
    await options.selectOption('device');
    await rename(phone,'Phone title','Latest title');
    await expect(phone.locator('#sync-status')).toHaveText('Synced');
    await button(pc,'Confirm reviewed changes').click();
    await expect(options).toContainText('Latest title');
    await options.selectOption('device');
    await button(pc,'Confirm reviewed changes').click();
    await expect(pc.locator('#sync-status')).toHaveText('Synced');
    await open(phone);
    await expect(phone.locator('#sync-status')).toHaveText('Synced');
    await button(phone,'Books').click(); await expect(phone.locator('#books-board')).toContainText('PC title');
    await button(phone,'Session').click(); await button(phone,'Entries').click();
    await expect(phone.locator('#history-list')).toContainText('contribution 12');
  });
});
for (const outcome of ['not committed','committed','superseded']) {
  test(`lost reply (${outcome}) reconciles after reload`, async ({ browser, baseURL }) => {
    await linked(browser, baseURL, async (phone, pc, cloud) => {
      const hook = outcome === 'not committed' ? 'beforeSave' : 'afterSave';
      cloud[hook] = async route => { delete cloud[hook]; await route.abort(); return true; };
      await rename(pc,'Test paperback','Unconfirmed');
      await expect(button(pc,'Retry now')).toBeVisible();
      if (outcome === 'superseded') {
        await open(phone);
        await expect(phone.locator('#sync-status')).toHaveText('Synced');
        await rename(phone,'Unconfirmed','Newer');
        await expect(phone.locator('#sync-status')).toHaveText('Synced');
      }
      const revision = cloud.row.revision;
      await open(pc);
      if (outcome === 'superseded') {
        await expect(pc.locator('#sync-preview')).toContainText('Newer');
        await expect(pc.locator('#sync-preview')).toContainText('Unconfirmed');
        expect(cloud.row.revision).toBe(revision);
      } else {
        await expect(pc.locator('#sync-status')).toHaveText('Synced');
        if (outcome === 'committed') expect(cloud.row.revision).toBe(revision);
        await open(phone); await expect(phone.locator('#sync-status')).toHaveText('Synced');
        await button(phone,'Books').click(); await expect(phone.locator('#books-board')).toContainText('Unconfirmed');
      }
    });
  });
}
test('a save during an upload stays local until a second acknowledgement', async ({ browser, baseURL }) => {
  await linked(browser, baseURL, async (phone, pc, cloud) => {
    const release = Promise.withResolvers(), arrived = Promise.withResolvers();
    cloud.afterSave = async () => { delete cloud.afterSave; arrived.resolve(); await release.promise; };
    await rename(pc,'Test paperback','First edit');
    await arrived.promise;
    await log(pc,18,'2026-11-02');
    await expect(pc.locator('#sync-status')).not.toHaveText('Synced');
    release.resolve();
    await expect(pc.locator('#sync-status')).toHaveText('Synced');
    await open(phone); await expect(phone.locator('#sync-status')).toHaveText('Synced');
    await button(phone,'Session').click(); await button(phone,'Entries').click();
    await expect(phone.locator('#history-list')).toContainText('contribution 18');
  });
});
test('missing or invalid published state never overwrites or silently reseeds a plan', async ({ browser, baseURL }) => {
  await linked(browser, baseURL, async (phone, pc, cloud) => {
    cloud.row.snapshot['books.json'] = 'e30=';
    await open(pc); await expect(button(pc,'Retry now')).toBeVisible();
    await button(pc,'Books').click(); await expect(pc.locator('#books-board')).toContainText('Test paperback');
    cloud.clear();
    await open(pc); await expect(button(pc,'Publish this plan')).toBeVisible();
    await log(pc,22,'2026-11-01');
    await expect(button(pc,'Publish this plan')).toBeVisible();
    expect(cloud.row).toBeNull();
    await accept(pc,'Publish this plan'); await expect(pc.locator('#sync-status')).toHaveText('Synced');
  });
});

test('a stale conditional save refetches instead of losing the winning edit', async ({ browser, baseURL }) => {
  await linked(browser, baseURL, async (phone, pc, cloud) => {
    const release = Promise.withResolvers(), arrived = Promise.withResolvers();
    cloud.beforeSave = async () => { delete cloud.beforeSave; arrived.resolve(); await release.promise; };
    await log(pc,30,'2026-11-02');
    await arrived.promise;
    await rename(phone,'Test paperback','Won the race');
    await expect(phone.locator('#sync-status')).toHaveText('Synced');
    release.resolve();
    await expect(pc.locator('#sync-status')).toHaveText('Synced');
    await button(pc,'Books').click(); await expect(pc.locator('#books-board')).toContainText('Won the race');
    await open(phone); await expect(phone.locator('#sync-status')).toHaveText('Synced');
    await button(phone,'Session').click(); await button(phone,'Entries').click();
    await expect(phone.locator('#history-list')).toContainText('contribution 30');
  });
});
test('a replaced quarter competing with offline reading requires a whole-plan choice', async ({ browser, baseURL }) => {
  await linked(browser, baseURL, async (phone, pc) => {
    await pc.context().setOffline(true); await log(pc,25,'2026-11-03');
    await newPlan(phone,'Next quarter');
    await expect(phone.locator('#sync-status')).toHaveText('Synced');
    await pc.context().setOffline(false);
    await expect(pc.locator('#sync-preview')).toContainText('Replaced reading plan');
    await button(pc,'Confirm reviewed changes').click();
    await expect(pc.locator('#sync-status')).toHaveText('Synced');
    await button(pc,'Books').click(); await expect(pc.locator('#books-board')).toContainText('Next quarter');
    await button(pc,'Session').click(); await button(pc,'Entries').click();
    await expect(pc.locator('#history-list')).toBeEmpty();
  });
});
test('equal session positions are reviewed without dropping a compatible later session', async ({ browser, baseURL }) => {
  await linked(browser, baseURL, async (phone, pc) => {
    await pc.context().setOffline(true); await log(pc,25,'2026-11-01'); await log(pc,40,'2026-11-03');
    await log(phone,25,'2026-11-02'); await expect(phone.locator('#sync-status')).toHaveText('Synced');
    await pc.context().setOffline(false);
    await expect(pc.locator('#sync-preview')).toContainText('sessions that cannot both advance');
    await button(pc,'Confirm reviewed changes').click();
    await expect(pc.locator('#sync-status')).toHaveText('Synced');
    await button(pc,'Session').click(); await button(pc,'Entries').click();
    await expect(pc.locator('#history-list')).toContainText('2026-11-02');
    await expect(pc.locator('#history-list')).toContainText('contribution 15');
  });
});
test('a corrected session is proposed over its competing deletion', async ({ browser, baseURL }) => {
  await linked(browser, baseURL, async (phone, pc) => {
    await log(phone,25,'2026-11-01'); await expect(phone.locator('#sync-status')).toHaveText('Synced');
    await open(pc); await expect(pc.locator('#sync-status')).toHaveText('Synced');
    await pc.context().setOffline(true);
    for (const [page,kind] of [[pc,'Edit'],[phone,'Delete']]) {
      await button(page,'Session').click(); await button(page,'Entries').click();
      await button(page,`${kind} session Test paperback 2026-11-01`).click();
      if (kind === 'Edit') await page.locator('#session-entry-position').fill('32');
      await page.locator('#session-entry-dialog').getByRole('button', { name: kind === 'Edit' ? 'Save' : 'Delete', exact: true }).click();
      await expect(page.locator('#session-entry-dialog')).toBeHidden();
      await page.locator('#close-entries').click(); await button(page,'Settings').click();
    }
    await expect(phone.locator('#sync-status')).toHaveText('Synced');
    await pc.context().setOffline(false);
    await expect(pc.locator('#sync-preview select')).toHaveValue('device');
    await button(pc,'Confirm reviewed changes').click(); await expect(pc.locator('#sync-status')).toHaveText('Synced');
    await button(pc,'Session').click(); await button(pc,'Entries').click();
    await expect(pc.locator('#history-list')).toContainText('contribution 32');
  });
});
