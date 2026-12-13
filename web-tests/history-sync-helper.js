const { expect } = require('@playwright/test');
const { randomUUID } = require('node:crypto');
const { sha256 } = require('./fixture-bundle');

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

async function setup({ page, context, finish, existing, url = './?test-plan-history=1' }) {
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
    if (cloud.blocked?.includes(name)) { writes.push(`blocked:${name}`); return route.fulfill({ status: 403, json: { code: '42501', message: 'permission denied' } }); }
    if (name === 'save_reading_plan' || name === 'save_plan' || name === 'start_reading_plan') {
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
      if (name === 'save_reading_plan' && cloud.loseNextSave) {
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
  await page.goto(url);
  await button(page, 'Settings').click();
  await page.getByText('Connection and recovery', { exact: true }).click();
  await signIn(page);
  await expect(page.locator('#reader-library-status')).toContainText('reader@example.invalid');
  await button(page, 'Sign out on this device').click();
  await expect(button(page, 'Sign in')).toBeVisible();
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
  await page.locator('#sync-settings').evaluate(node => { node.open = true; });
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

module.exports = { root, button, changeFile, setup, link, signIn, draft };
