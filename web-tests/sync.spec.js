const { test, expect } = require('@playwright/test');
const { createHash, randomUUID } = require('node:crypto');
const { addBook, arrange, openBook, saveDetail, settle } = require('./books-helper');
const { confirmBundleImport } = require('./bundle-helper');
const { extractBackup } = require('./backup-helper');
const { fixtureSnapshot } = require('./fixture-bundle');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const root = 'https://reader-test.supabase.co';
const button = (page, name) => page.getByRole('button', { name, exact: true });

function service(row = null) {
  const cloud = {
    get row() { return row; },
    clear() { row = null; },
    async attach(context) {
      await context.route(`${root}/**`, async (route) => {
        const path = new URL(route.request().url()).pathname;
        const reply = (json) => route.fulfill({ json });
        if (path === '/auth/v1/token') return reply({ access_token: 'synthetic', refresh_token: 'refresh', expires_in: 3600, user: { id: 'reader' } });
        if (path.endsWith('/read_plan')) return reply(row);
        if (path.endsWith('/save_reading_plan')) {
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
  // Establish identity before creating local data: unbound legacy libraries
  // are intentionally not assigned by a later login.
  if (!await page.evaluate(() => readerStorage.scope)) {
    await signIn(page);
    await expect(page.locator('#reader-library-status')).toContainText('reader@example.invalid');
    await button(page, 'Sign out on this device').click();
    await expect(button(page, 'Sign in')).toBeVisible();
  }
}
async function signIn(page) {
  if (!await page.getByLabel('Supabase project URL').isVisible()) await page.getByText('Connection and recovery', { exact: true }).click();
  await page.getByLabel('Supabase project URL').fill(root);
  await page.getByLabel('Publishable key').fill('sb_publishable_test');
  await page.getByLabel('Owner email').fill('reader@example.invalid');
  await page.getByLabel('Password', { exact: true }).fill('synthetic');
  await button(page, 'Sign in').click();
}
async function newPlan(page, title) {
  await button(page, 'Plan').click();
  const replace = dialog => dialog.accept();
  page.once('dialog', replace);
  await button(page, 'New plan').click();
  // Only an existing plan prompts. Don't leave a listener for the link dialog.
  page.off('dialog', replace);
  await page.locator('#new-plan-add-book').click();
  await page.getByLabel('Book name').fill(title);
  await page.locator('#create-plan-dialog').getByLabel('End page', { exact: true }).fill('200');
  await button(page, 'Create plan').click();
  await expect(page.locator('#create-plan-dialog')).not.toBeVisible();
  await button(page, 'Session').click();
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
    await button(pc, 'Session').click();
    await button(pc, 'Settings').click();
    await accept(pc, 'Adopt published plan');
    await expect(pc.locator('#sync-status')).toHaveText('Synced');
    await pc.reload();
    await button(pc, 'Books').click();
    await expect(pc.locator('#screen-books')).toContainText('Galaxy paperback');
  } finally { await Promise.all(contexts.map(context => context.close())); }
});

async function linked(browser, baseURL, run, { pausePCClock = false } = {}) {
  const cloud = service();
  const contexts = await Promise.all([0, 1].map(() => browser.newContext({ baseURL, serviceWorkers: 'block' })));
  try {
    const [phone, pc] = await Promise.all(contexts.map(async (context, index) => {
      await cloud.attach(context);
      const page = await context.newPage();
      if (pausePCClock && index === 1) {
        await page.clock.install({ time: new Date('2026-11-01T12:00:00Z') });
        await page.clock.pauseAt(new Date('2026-11-01T12:01:00Z'));
      }
      await open(page); return page;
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
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
}
test('an idle PC receives the published title on its timer after the Galaxy closes', async ({ browser, baseURL }) => {
  await linked(browser, baseURL, async (phone, pc) => {
    await button(pc,'Books').click();
    const board = pc.locator('#books-board');
    await expect(board).toContainText('Test paperback');
    await rename(phone,'Test paperback','Published on Galaxy');
    await expect(phone.locator('#sync-status')).toHaveText('Synced');
    await phone.close();
    await expect(board).toContainText('Test paperback');
    await pc.clock.fastForward('00:30');
    await expect(board).toContainText('Published on Galaxy');
  }, { pausePCClock: true });
});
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

async function addQueuedDraft(page, title, start, end) {
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Plan', exact: true }).click();
  const add = button(page, 'Add queued quarter');
  await (await add.isVisible() ? add : button(page, 'Plan next quarter')).click();
  await page.getByText('Change dates', { exact: true }).click();
  await page.getByLabel('Queued start date').fill(start);
  await page.getByLabel('Queued end date').fill(end);
  await page.getByRole('textbox', { name: 'Title', exact: true }).fill(title);
  await page.getByLabel('End page/time').fill('40');
  await button(page, 'Add').click();
  await button(page, 'Save plan').click();
  await expect(page.locator('#quarter-dialog')).toBeHidden();
}

function publishedDrafts(cloud) {
  const { planned_quarter, queued_quarters = [] } = JSON.parse(Buffer.from(cloud.row.snapshot['books.json'], 'base64'));
  return [planned_quarter, ...queued_quarters].filter(Boolean)
    .map(draft => [draft.start_date, draft.sections[0].books[0].title]);
}

test('independent queued additions and date edits converge without replacing another draft', async ({ browser, baseURL }) => {
  await linked(browser, baseURL, async (phone, pc, cloud) => {
    await addQueuedDraft(phone, 'First draft', '2031-01-01', '2031-01-10');
    await addQueuedDraft(phone, 'Shared draft', '2031-04-01', '2031-04-10');
    await expect(phone.locator('#sync-status')).toHaveText('Synced');
    const movedId = JSON.parse(Buffer.from(cloud.row.snapshot['books.json'], 'base64')).queued_quarters[0].id;
    await pc.reload();
    await expect(pc.locator('#sync-status')).toHaveText('Synced');
    await pc.context().setOffline(true);
    await addQueuedDraft(pc, 'Device summer', '2031-07-01', '2031-07-10');
    await addQueuedDraft(phone, 'Published autumn', '2031-10-01', '2031-10-10');
    await phone.getByRole('listitem').filter({ hasText: '2031-04-01 to 2031-04-10' })
      .getByRole('button', { name: 'Edit queued quarter' }).click();
    await phone.getByText('Change dates', { exact: true }).click();
    await phone.getByLabel('Queued start date').fill('2030-09-01');
    await phone.getByLabel('Queued end date').fill('2030-09-10');
    await button(phone, 'Save plan').click();
    await expect(phone.locator('#sync-status')).toHaveText('Synced');
    await pc.context().setOffline(false);
    await expect(pc.locator('#sync-status')).toHaveText('Synced');
    expect(publishedDrafts(cloud)).toEqual([
      ['2030-09-01', 'Shared draft'], ['2031-01-01', 'First draft'],
      ['2031-07-01', 'Device summer'], ['2031-10-01', 'Published autumn'],
    ]);
    expect(JSON.parse(Buffer.from(cloud.row.snapshot['books.json'], 'base64')).planned_quarter_id).toBe(movedId);
  });
});

test('reviewing overlapping queued additions keeps feasible drafts from both devices', async ({ browser, baseURL }) => {
  await linked(browser, baseURL, async (phone, pc, cloud) => {
    await pc.context().setOffline(true);
    await addQueuedDraft(pc, 'Device overlap', '2031-02-01', '2031-03-15');
    await addQueuedDraft(pc, 'Device summer', '2031-07-01', '2031-07-10');
    await addQueuedDraft(phone, 'Published overlap', '2031-03-15', '2031-05-01');
    await addQueuedDraft(phone, 'Published autumn', '2031-10-01', '2031-10-10');
    await expect(phone.locator('#sync-status')).toHaveText('Synced');
    const revision = cloud.row.revision;
    await pc.context().setOffline(false);
    await button(pc, 'Review changes').click();
    const choices = pc.locator('#sync-preview select');
    await expect(choices).toHaveCount(1);
    await expect(pc.locator('#sync-preview')).toContainText('Overlapping queued quarters');
    expect(cloud.row.revision).toBe(revision);
    await choices.selectOption('device');
    await button(pc, 'Confirm reviewed changes').click();
    await expect(pc.locator('#sync-status')).toHaveText('Synced');
    expect(publishedDrafts(cloud)).toEqual([
      ['2031-02-01', 'Device overlap'], ['2031-07-01', 'Device summer'], ['2031-10-01', 'Published autumn'],
    ]);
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
    await button(pc,'Books').click();
    await pc.context().setOffline(false);
    const review = button(pc,'Review changes');
    await expect(review).toBeVisible();
    await expect(pc.locator('#screen-books')).toBeVisible();
    await review.click();
    const options = pc.locator('#sync-preview select');
    await expect(options).toBeVisible();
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
    await button(pc,'Books').click();
    await expect(review).toBeHidden();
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
test('a later local save during a merged upload keeps the inbound edit through the second acknowledgement', async ({ browser, baseURL }) => {
  await linked(browser, baseURL, async (phone, pc, cloud) => {
    await pc.context().setOffline(true);
    await log(pc,10,'2026-11-01');
    await rename(phone,'Test paperback','Inbound title');
    await expect(phone.locator('#sync-status')).toHaveText('Synced');
    const release = Promise.withResolvers(), arrived = Promise.withResolvers();
    cloud.afterSave = async () => { delete cloud.afterSave; arrived.resolve(); await release.promise; };
    await pc.context().setOffline(false);
    await arrived.promise;
    const second = Promise.withResolvers(), acknowledge = Promise.withResolvers();
    try {
      await log(pc,18,'2026-11-02');
      await expect(pc.locator('#sync-status')).not.toHaveText('Synced');
      cloud.afterSave = async () => { delete cloud.afterSave; second.resolve(); await acknowledge.promise; };
    } finally { release.resolve(); }
    await second.promise;
    try { await expect(pc.locator('#sync-status')).not.toHaveText('Synced'); }
    finally { acknowledge.resolve(); }
    await expect(pc.locator('#sync-status')).toHaveText('Synced');
    await open(phone); await expect(phone.locator('#sync-status')).toHaveText('Synced');
    await button(phone,'Session').click(); await button(phone,'Entries').click();
    await expect(phone.locator('#entries-book option:checked')).toContainText('Inbound title');
    await expect(phone.locator('#history-list')).toContainText('contribution 10');
    await expect(phone.locator('#history-list')).toContainText('contribution 8');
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
test('a stale reviewed POST offers the original device title again', async ({ browser, baseURL }) => {
  await linked(browser, baseURL, async (phone, pc, cloud) => {
    await pc.context().setOffline(true);
    await rename(pc,'Test paperback','Original device title');
    await log(pc,12,'2026-11-02'); // The published title choice still needs a POST.
    await rename(phone,'Test paperback','First published title');
    await expect(phone.locator('#sync-status')).toHaveText('Synced');
    await pc.context().setOffline(false);
    const options = pc.locator('#sync-preview select');
    await expect(options).toHaveValue('published');
    const release = Promise.withResolvers(), arrived = Promise.withResolvers();
    cloud.beforeSave = async () => { delete cloud.beforeSave; arrived.resolve(); await release.promise; };
    await button(pc,'Confirm reviewed changes').click();
    await arrived.promise;
    let revision;
    try {
      await rename(phone,'First published title','Latest published title');
      await expect(phone.locator('#sync-status')).toHaveText('Synced');
      revision = cloud.row.revision;
    } finally { release.resolve(); }
    await expect(options.locator('option[value=published]')).toContainText('Latest published title');
    await expect(options.locator('option[value=device]')).toContainText('Original device title');
    expect(cloud.row.revision).toBe(revision);
    await options.selectOption('device');
    await button(pc,'Confirm reviewed changes').click();
    await expect(pc.locator('#sync-status')).toHaveText('Synced');
    await open(phone); await expect(phone.locator('#sync-status')).toHaveText('Synced');
    await button(phone,'Session').click(); await button(phone,'Entries').click();
    await expect(phone.locator('#entries-book option:checked')).toContainText('Original device title');
    await expect(phone.locator('#history-list')).toContainText('contribution 12');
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

async function exportFiles(page, info) {
  const saved = page.waitForEvent('download'); await button(page,'Export bundle ZIP').click();
  const archive = info.outputPath('sync-backup.zip'), folder = info.outputPath('extracted');
  await (await saved).saveAs(archive);
  extractBackup(archive, folder);
  return folder;
}
async function restoreFiles(page, folder) {
  await page.getByLabel('Bundle files').setInputFiles(['plan.json','books.json','sessions.json','manifest.json'].map(n => path.join(folder,n)));
  await confirmBundleImport(page);
}
test('quota failure, reload and signed-out ZIP restore retain unsynced reading', async ({ browser, baseURL }, info) => {
  await linked(browser, baseURL, async (phone, pc, cloud) => {
    const revision = cloud.row.revision;
    cloud.beforeSave = async route => { await route.fulfill({ status: 429, json: {} }); return true; };
    await log(pc,45,'2026-11-04');
    await expect(pc.locator('#sync-status')).toContainText('quota');
    await open(pc);
    await expect(pc.locator('#sync-status')).toContainText('quota');
    await pc.getByText('Connection and recovery', { exact: true }).click();
    await button(pc,'Sign out on this device').click();
    const folder = await exportFiles(pc,info);
    const book = JSON.parse(readFileSync(path.join(folder, 'books.json'))).sections[0].books[0];
    const { sessions } = JSON.parse(readFileSync(path.join(folder, 'sessions.json')));
    expect(book.current_page).toBe(45);
    expect(sessions[book.id][0].pages_read).toBe(45);
    await pc.context().setOffline(true);
    await restoreFiles(pc,folder);
    delete cloud.beforeSave;
    await pc.context().setOffline(false); await signIn(pc);
    await expect(button(pc,'Resume automatic sync')).toBeVisible();
    expect(cloud.row.revision).toBe(revision);
    await accept(pc,'Resume automatic sync'); await expect(pc.locator('#sync-status')).toHaveText('Synced');
    await open(phone); await expect(phone.locator('#sync-status')).toHaveText('Synced');
    await button(phone,'Session').click(); await button(phone,'Entries').click();
    await expect(phone.locator('#history-list')).toContainText('contribution 45');
  });
});
test('after token expiry a restored ZIP stays local until explicit resume', async ({ browser, baseURL }, info) => {
  await linked(browser, baseURL, async (phone, pc, cloud) => {
    const revision = cloud.row.revision;
    await pc.route(`${root}/auth/v1/token?grant_type=refresh_token`, route => route.fulfill({ status: 400, json: { error: 'invalid_grant' } }));
    await pc.clock.setFixedTime(new Date(Date.now() + 7200000));
    await log(pc,55,'2026-11-04');
    await expect(button(pc,'Sign in')).toBeVisible();
    const folder = await exportFiles(pc,info);
    await restoreFiles(pc,folder);
    await open(pc); await signIn(pc);
    await expect(button(pc,'Resume automatic sync')).toBeVisible();
    expect(cloud.row.revision).toBe(revision);
    await accept(pc,'Resume automatic sync'); await expect(pc.locator('#sync-status')).toHaveText('Synced');
    await open(phone); await expect(phone.locator('#sync-status')).toHaveText('Synced');
    await button(phone,'Session').click(); await button(phone,'Entries').click();
    await expect(phone.locator('#history-list')).toContainText('contribution 55');
  });
});
test('book deletion versus new reading proposes keeping the book and its session', async ({ browser, baseURL }) => {
  await linked(browser, baseURL, async (phone, pc) => {
    await pc.context().setOffline(true); await log(pc,33,'2026-11-05');
    await button(phone,'Books').click(); await openBook(phone,'Test paperback');
    await phone.locator('#delete-book').click(); await phone.locator('#confirm-delete-book').click();
    await button(phone,'Session').click();
    await button(phone,'Settings').click(); await expect(phone.locator('#sync-status')).toHaveText('Synced');
    await pc.context().setOffline(false);
    await expect(pc.locator('#sync-preview select')).toHaveValue('device');
    await button(pc,'Confirm reviewed changes').click();
    await expect(pc.locator('#sync-status')).toHaveText('Synced');
    await button(pc,'Session').click(); await button(pc,'Entries').click();
    await expect(pc.locator('#history-list')).toContainText('contribution 33');
  });
});

test('reviewing incompatible grouping and order keeps unrelated reading history', async ({ browser, baseURL }) => {
  await linked(browser, baseURL, async (phone, pc, cloud) => {
    await button(phone,'Books').click();
    for (const title of ['Second','Third']) await addBook(phone,'Physical books',{ title, from: '1', to: '200' });
    await button(phone,'Session').click();
    await button(phone,'Settings').click(); await expect(phone.locator('#sync-status')).toHaveText('Synced');
    await open(pc); await expect(pc.locator('#sync-status')).toHaveText('Synced');
    await pc.context().setOffline(true);
    await log(pc,26,'2026-11-03');
    await button(pc,'Books').click();
    await (await arrange(pc,'Physical books')).getByRole('button',{ name: 'Move Second down', exact: true }).click();
    await settle(pc); await button(pc,'Session').click(); await button(pc,'Settings').click();
    await button(phone,'Books').click();
    await (await arrange(phone,'Physical books')).getByRole('button',{ name: 'Read Test paperback and Second together', exact: true }).click();
    await settle(phone); await button(phone,'Session').click(); await button(phone,'Settings').click();
    await expect(phone.locator('#sync-status')).toHaveText('Synced');
    const revision = cloud.row.revision;
    await pc.context().setOffline(false);
    await expect(button(pc,'Confirm reviewed changes')).toBeVisible();
    expect(cloud.row.revision).toBe(revision);
    await button(pc,'Confirm reviewed changes').click();
    await expect(pc.locator('#sync-status')).toHaveText('Synced');
    await open(phone); await expect(phone.locator('#sync-status')).toHaveText('Synced');
    const section = await phone.evaluate(() => readBundleFiles().books.sections[0]);
    expect(section.books.map(b => b.title)).toEqual(['Test paperback','Second','Third']);
    expect(section.simultaneous_groups).toEqual([section.books.slice(0,2).map(b => b.id)]);
    await button(phone,'Session').click(); await button(phone,'Entries').click();
    await expect(phone.locator('#history-list')).toContainText('contribution 26');
  });
});

test('choosing a shorter range over incompatible history preserves the independent rename in the ZIP', async ({ browser, baseURL }, info) => {
  await linked(browser, baseURL, async (phone, pc, cloud) => {
    const planBytes = cloud.row.snapshot['plan.json'];
    await pc.context().setOffline(true);
    await rename(pc,'Test paperback','Renamed offline');
    await log(pc,95,'2026-11-04');
    await button(phone,'Books').click(); await openBook(phone,'Test paperback');
    await phone.locator('#book-to').fill('60'); await saveDetail(phone);
    await button(phone,'Session').click();
    await button(phone,'Settings').click(); await expect(phone.locator('#sync-status')).toHaveText('Synced');
    const baseline = await phone.evaluate(() => readBundleFiles().books.sections[0].books[0].baseline_schedule);
    expect(baseline).not.toBeNull();
    await pc.context().setOffline(false);
    const range = pc.locator('#sync-preview label').filter({ hasText: /range/i }).locator('select');
    await range.selectOption('published'); await button(pc,'Confirm reviewed changes').click();
    await expect(pc.locator('#sync-status')).toHaveText('Synced');
    await open(phone); await expect(phone.locator('#sync-status')).toHaveText('Synced');
    const folder = await exportFiles(phone,info);
    const book = JSON.parse(readFileSync(path.join(folder,'books.json'))).sections[0].books[0];
    expect(book).toMatchObject({ title: 'Renamed offline', end_page: 60, baseline_schedule: baseline, current_page: null });
    expect(JSON.parse(readFileSync(path.join(folder,'sessions.json'))).sessions[book.id]).toEqual([]);
    expect(readFileSync(path.join(folder,'plan.json')).toString('base64')).toBe(planBytes);
  });
});

function replacePublishedFile(cloud, name, data) {
  const snapshot = cloud.row.snapshot;
  const bytes = Buffer.from(JSON.stringify(data));
  const manifest = JSON.parse(Buffer.from(snapshot['manifest.json'],'base64'));
  manifest.files[name] = createHash('sha256').update(bytes).digest('hex');
  manifest.revision++;
  snapshot[name] = bytes.toString('base64');
  snapshot['manifest.json'] = Buffer.from(JSON.stringify(manifest)).toString('base64');
  return cloud.row.revision = randomUUID();
}

test('individually valid plans with a shared active and planned book ID require explicit recovery', async ({ browser, baseURL }) => {
  await linked(browser, baseURL, async (phone, pc, cloud) => {
    await phone.close();
    await pc.context().setOffline(true);
    await button(pc,'Books').click();
    await addBook(pc,'Physical books',{ title: 'Local addition', from: '1', to: '100' });
    const id = await pc.locator('#books-board [data-book-id]').filter({ hasText: 'Local addition' }).getAttribute('data-book-id');
    await button(pc,'Session').click();
    await button(pc,'Settings').click();

    // Both bundles are valid on their own; only combining them reuses the active book's ID.
    const books = JSON.parse(Buffer.from(cloud.row.snapshot['books.json'],'base64'));
    books.planned_quarter = { start_date: '2027-04-01', sections: books.sections.map(({ label }) => ({ label,
      books: label === 'Digital books' ? [{ id, title: 'Planned addition', start_page: 1, end_page: 100 }] : [] })) };
    const revision = replacePublishedFile(cloud,'books.json',books);
    await pc.context().setOffline(false);
    await expect(pc.locator('#sync-status')).toContainText('planned books must have unique IDs');
    await expect(pc.locator('#sync-preview')).toContainText('Local addition');
    await open(pc);
    await expect(pc.locator('#sync-status')).toContainText('Back up and choose which whole plan to use');
    await expect(pc.locator('#sync-preview')).toContainText('Local addition');
    expect(cloud.row.revision).toBe(revision);
    await accept(pc,'Adopt published plan'); await expect(pc.locator('#sync-status')).toHaveText('Synced');
    expect(cloud.row.revision).toBe(revision);
    await button(pc,'Books').click();
    await expect(pc.locator('#books-board')).toContainText('Test paperback');
    await expect(pc.locator('#books-board')).not.toContainText('Local addition');
  });
});

test('a clean peer repairs downloaded history and republishes against the downloaded revision', async ({ browser, baseURL }, info) => {
  await linked(browser, baseURL, async (phone, pc, cloud) => {
    await log(phone,21,'2026-11-01'); await log(phone,34,'2026-11-02');
    await expect(phone.locator('#sync-status')).toHaveText('Synced');
    await phone.close();
    const snapshot = cloud.row.snapshot;
    const history = JSON.parse(Buffer.from(snapshot['sessions.json'],'base64'));
    const events = Object.values(history.sessions)[0];
    events.reverse();
    events[0].pages_read = 1;
    const revision = replacePublishedFile(cloud,'sessions.json',history);
    const expected = [];
    cloud.beforeSave = async route => { expected.push(route.request().postDataJSON().expected); };

    await open(pc); await expect(pc.locator('#sync-status')).toHaveText('Synced');
    expect(expected).toEqual([revision]);
    expect(cloud.row.revision).not.toBe(revision);
    const folder = await exportFiles(pc,info);
    for (const name of ['plan.json','books.json']) expect(readFileSync(path.join(folder,name)).toString('base64')).toBe(snapshot[name]);
    const repaired = readFileSync(path.join(folder,'sessions.json'));
    expect(cloud.row.snapshot['sessions.json']).toBe(repaired.toString('base64'));
    expect(Object.values(JSON.parse(repaired).sessions)[0]).toMatchObject([
      { date: '2026-11-01', current_page: 21, pages_read: 21 },
      { date: '2026-11-02', current_page: 34, pages_read: 13 },
    ]);
    expect(JSON.parse(readFileSync(path.join(folder,'manifest.json'))).files['sessions.json']).toBe(createHash('sha256').update(repaired).digest('hex'));
    await button(pc,'Session').click(); await button(pc,'Entries').click();
    await expect(pc.locator('#history-list')).toContainText('contribution 13');
  });
});

test('adopting a published plan honors the reader’s deletion after reload without changing the baseline schedule', async ({ page, context }, info) => {
  const snapshot = fixtureSnapshot('history-transfer');
  const original = name => Buffer.from(snapshot[name], 'base64');
  const cloud = service({ revision: randomUUID(), snapshot });
  await cloud.attach(context);
  await open(page);
  await page.evaluate(() => window.rememberReadingErasures({ erased_books: { paper: '2026-11-25' } }));
  await signIn(page);
  await accept(page, 'Adopt published plan');
  await expect(page.locator('#sync-status')).toHaveText('Synced');

  await page.reload();
  await button(page, 'Settings').click();
  await expect(page.locator('#sync-status')).toHaveText('Synced');
  const folder = await exportFiles(page, info); // Also verifies all three checksums.
  const read = name => readFileSync(path.join(folder, name));
  const { lineage, ...manifest } = JSON.parse(read('manifest.json'));
  expect(lineage).toBe(snapshot.lineage);
  expect(manifest.revision).toBe(JSON.parse(original('manifest.json')).revision + 1);
  expect(read('plan.json')).toEqual(original('plan.json'));
  const paper = JSON.parse(original('books.json')).sections[0].books[0];
  expect(JSON.parse(read('books.json')).sections[0].books[0]).toEqual({ ...paper, current_page: null, pages_read: 0 });
  const history = JSON.parse(read('sessions.json'));
  expect(history.erased_books).toEqual({ paper: '2026-11-25' });
  expect(history.sessions).toEqual({ ...JSON.parse(original('sessions.json')).sessions, paper: [] });
  expect(cloud.row.snapshot.lineage).toBe(lineage);
  expect(JSON.parse(Buffer.from(cloud.row.snapshot['manifest.json'], 'base64'))).toEqual(manifest);
  for (const name of Object.keys(manifest.files)) expect(cloud.row.snapshot[name]).toBe(read(name).toString('base64'));
});

test('erasing retained reading sessions for a removed book preserves the original books file', async ({ page, context }, info) => {
  const snapshot = fixtureSnapshot('history-transfer');
  const cloud = service({ revision: randomUUID(), snapshot });
  const history = JSON.parse(Buffer.from(snapshot['sessions.json'], 'base64'));
  history.retained = { earlier: { id: 'earlier', book_id: 'removed', format: 'Physical books',
    date: '2026-11-01', position: 15, start_position: 5, deleted: false } };
  replacePublishedFile(cloud, 'sessions.json', history);
  await cloud.attach(context);
  await open(page);
  await page.evaluate(() => window.rememberReadingErasures({ erased_books: { removed: '2026-11-25' } }));
  await signIn(page);
  await accept(page, 'Adopt published plan');
  await expect(page.locator('#sync-status')).toHaveText('Synced');

  const folder = await exportFiles(page, info);
  const repaired = JSON.parse(readFileSync(path.join(folder, 'sessions.json')));
  expect(repaired.erased_books).toEqual({ removed: '2026-11-25' });
  expect(repaired.retained.earlier).toMatchObject({ deleted: true, position: 0, start_position: 0 });
  expect(readFileSync(path.join(folder, 'books.json')).toString('base64')).toBe(snapshot['books.json']);
  expect(cloud.row.snapshot['books.json']).toBe(snapshot['books.json']);
});

test('a failed sync erasure write leaves the old plan and retries with both deletion records', async ({ page, context }) => {
  const cloud = service({ revision: randomUUID(), snapshot: fixtureSnapshot('history-transfer') });
  const previous = service({ revision: randomUUID(), snapshot: fixtureSnapshot('history-transfer') });
  for (const [source, id] of [[previous, 'only-local'], [cloud, 'only-published']]) {
    const history = JSON.parse(Buffer.from(source.row.snapshot['sessions.json'], 'base64'));
    history.erased_books = { [id]: '2026-11-25' };
    replacePublishedFile(source, 'sessions.json', history);
  }
  await cloud.attach(context);
  await open(page);
  const prior = JSON.stringify(previous.row.snapshot);
  const records = () => page.evaluate(() => ({
    bundle: readerStorage.getItem('reading-plan-bundle-v1'),
    markers: readerStorage.getItem('reading-plan-erased-books-v1'),
  }));
  await page.evaluate(prior => {
    readerStorage.setItem('reading-plan-bundle-v1', prior);
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.endsWith(':reading-plan-erased-books-v1') && window.failErasureWrite) {
        throw new DOMException('Simulated erasure write failure', 'QuotaExceededError');
      }
      return write.call(this, key, value);
    };
    window.failErasureWrite = true;
  }, prior);
  await signIn(page);
  await accept(page, 'Adopt published plan');
  await expect(page.locator('#sync-status')).toContainText('Simulated erasure write failure');
  const failed = await records();
  expect(failed.bundle === prior).toBe(true);
  expect(failed.markers).toBeNull();
  await page.evaluate(() => { window.failErasureWrite = false; });
  await button(page, 'Retry now').click();
  await expect(page.locator('#sync-status')).toHaveText('Synced');
  expect(JSON.parse((await records()).markers)).toEqual({
    'only-local': '2026-11-25', 'only-published': '2026-11-25',
  });
});

for (const corrupt of [false, true]) test(`sync journal ${corrupt ? 'rejects unverified' : 'retains verified outgoing'} deletion records after reload`, async ({ page, context }) => {
  const snapshot = fixtureSnapshot('history-transfer');
  const cloud = service({ revision: randomUUID(), snapshot });
  const previous = service({ revision: randomUUID(), snapshot: structuredClone(snapshot) });
  const history = JSON.parse(Buffer.from(snapshot['sessions.json'], 'base64'));
  history.erased_books = { retired: '2026-11-25' };
  if (corrupt) previous.row.snapshot['sessions.json'] = Buffer.from(JSON.stringify(history)).toString('base64');
  else replacePublishedFile(previous, 'sessions.json', history);
  await cloud.attach(context);
  await open(page);
  await signIn(page);
  await expect(button(page, 'Adopt published plan')).toBeVisible();
  await page.evaluate(({ before, row }) => {
    const to = JSON.stringify(row.snapshot);
    readerStorage.setItem('reading-plan-bundle-v1', to);
    const service = window.ReadingSyncService;
    readerStorage.setItem('reading-plan-sync-v1', JSON.stringify({
      scope: service.scope(service.load()), base: row, apply: { from: JSON.stringify(before), to },
    }));
  }, { before: previous.row.snapshot, row: cloud.row });
  await page.reload();
  await button(page, 'Settings').click();
  await expect(page.locator('#sync-status')).toContainText(corrupt ? 'Checksum mismatch for sessions.json' : 'Synced');
  const saved = await page.evaluate(() => JSON.parse(readerStorage.getItem('reading-plan-erased-books-v1')));
  expect(saved).toEqual(corrupt ? null : { retired: '2026-11-25' });
});

test('queued date ranges merge as a pair and resolve only incompatible dates', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-25T12:00:00'));
  await page.goto('./');
  const result = await page.evaluate(async () => {
    const sections = ReadingQuarter.blankSections();
    const queuedSections = ReadingQuarter.blankSections();
    queuedSections[0].books = [{ ...ReadingQuarter.newBook(queuedSections[0].label, 'Queued', 1, 50), id: 'queued', number: 1 }];
    await writeBundleFiles({
      'plan.json': { schema_version: 2, start_date: '2026-01-01', end_date: '2026-12-31', end_label: 'Target finish date' },
      'books.json': ReadingQuarter.withQueue({ schema_version: 2, sections }, [
        ReadingQuarter.plannedToJson({ startDate: '2027-07-01', endDate: '2027-09-30', sections: queuedSections }),
      ]),
      'sessions.json': { schema_version: 2, sessions: {} },
    });
    const base = readBundleFiles();
    const branch = async edit => {
      const books = structuredClone(base.books);
      const drafts = ReadingQuarter.queueEntries(books);
      edit(drafts[0]);
      return { lineage: base.encoded.lineage, ...await encodeBundleChanges(base, {
        'books.json': ReadingQuarter.withQueue(books, drafts),
      }) };
    };
    const device = await branch(draft => { draft.start_date = '2027-09-01'; });
    const published = await branch(draft => { draft.end_date = '2027-08-31'; });
    const merged = await mergeReadingSnapshots(base.encoded, device, published, new Map());
    const chosen = await mergeReadingSnapshots(base.encoded, device, published, new Map([['Quarter / queued dates', 'device']]));
    const oneSided = await mergeReadingSnapshots(base.encoded,
      await branch(draft => { draft.start_date = '2027-08-01'; }), base.encoded, new Map());
    const read = snapshot => readBundleFiles(snapshot).books.planned_quarter;
    return {
      conflicts: merged.conflicts,
      merged: read(merged.snapshot),
      chosenConflicts: chosen.conflicts.map(conflict => conflict.label),
      chosen: read(chosen.snapshot),
      oneSidedConflicts: oneSided.conflicts,
      oneSided: read(oneSided.snapshot),
    };
  });
  expect(result.conflicts).toEqual([{
    label: 'Quarter / queued dates', local: '2027-09-01 to 2027-09-30', remote: '2027-07-01 to 2027-08-31', prefer: 'published',
  }]);
  expect(result.merged).toMatchObject({ start_date: '2027-07-01', end_date: '2027-08-31' });
  expect(result.chosenConflicts).toEqual(['Quarter / queued dates']);
  expect(result.chosen).toMatchObject({ start_date: '2027-09-01', end_date: '2027-09-30' });
  expect(result.oneSidedConflicts).toEqual([]);
  expect(result.oneSided).toMatchObject({ start_date: '2027-08-01', end_date: '2027-09-30' });
});

test('concurrent queued and current book edits still merge cleanly', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-25T12:00:00'));
  await page.goto('./');
  const result = await page.evaluate(async () => {
    const sections = ReadingQuarter.blankSections();
    sections[0].books = [{ ...ReadingQuarter.newBook(sections[0].label, 'Current', 1, 100), id: 'current', number: 1 }];
    const queuedSections = ReadingQuarter.blankSections();
    queuedSections[0].books = [{ ...ReadingQuarter.newBook(queuedSections[0].label, 'Queued', 1, 50), id: 'queued', number: 1 }];
    await writeBundleFiles({
      'plan.json': { schema_version: 2, start_date: '2026-01-01', end_date: '2026-12-31', end_label: 'Target finish date' },
      'books.json': ReadingQuarter.withQueue({ schema_version: 2, sections }, [
        ReadingQuarter.plannedToJson({ startDate: '2027-07-01', endDate: '2027-09-30', sections: queuedSections }),
      ]),
      'sessions.json': { schema_version: 2, sessions: { current: [] } },
    });
    const base = readBundleFiles();
    const branch = async edit => {
      const books = structuredClone(base.books);
      edit(books);
      return { lineage: base.encoded.lineage, ...await encodeBundleChanges(base, { 'books.json': books }) };
    };
    const device = await branch(books => { books.planned_quarter.sections[0].books[0].title = 'Queued edited'; });
    const published = await branch(books => { books.sections[0].books[0].title = 'Current edited'; });
    const { conflicts, snapshot } = await mergeReadingSnapshots(base.encoded, device, published, new Map());
    const merged = readBundleFiles(snapshot).books;
    return {
      conflicts,
      current: merged.sections[0].books[0].title,
      queued: merged.planned_quarter.sections[0].books[0].title,
      range: { start_date: merged.planned_quarter.start_date, end_date: merged.planned_quarter.end_date },
    };
  });
  expect(result).toEqual({
    conflicts: [], current: 'Current edited', queued: 'Queued edited',
    range: { start_date: '2027-07-01', end_date: '2027-09-30' },
  });
});
