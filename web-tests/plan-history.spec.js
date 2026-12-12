const { test, expect } = require('@playwright/test');
const { randomUUID } = require('node:crypto');

const root = 'https://reading-history-test.supabase.co';
const button = (page, name) => page.getByRole('button', { name, exact: true });

async function setup({ page, context }) {
  let published = null;
  const saved = new Map(), writes = [];
  const cloud = { get published() { return published; }, writes, startFailure: null };
  await context.route(`${root}/**`, async (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop();
    const { expected, snapshot, plan_id } = route.request().postDataJSON();
    const reply = json => route.fulfill({ json });
    if (name === 'token') return reply({ access_token: 'synthetic', refresh_token: 'refresh', expires_in: 3600, user: { id: 'reader' } });
    if (name === 'read_plan') return reply(published);
    if (name === 'list_saved_reading_plans') return reply([...saved.keys()].map(id => ({ id, archived_at: '2026-04-01T12:00:00Z' })));
    if (name === 'read_saved_reading_plan') return reply(saved.get(plan_id) ?? null);
    if (name === 'save_plan' || name === 'start_reading_plan') {
      writes.push(name);
      if (expected !== (published?.revision ?? null)) return reply(null);
      if (name === 'start_reading_plan') {
        if (cloud.startFailure === 'stale') return reply(null);
        if (cloud.startFailure === 'unavailable') return route.fulfill({ status: 503 });
        saved.set(published.snapshot.lineage, published.snapshot);
      }
      published = { revision: randomUUID(), snapshot };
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
