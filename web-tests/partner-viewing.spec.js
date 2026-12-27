const { test, expect } = require('@playwright/test');
const { fixtureBundle, sha256, setFixtureTime } = require('./fixture-bundle');
const { chooseChartBook } = require('./chart-menu-helpers');
const root = 'https://partner-viewing.supabase.co';
const owner = '10000000-0000-4000-8000-000000000001';
const partner = '10000000-0000-4000-8000-000000000002';
const lineage = '30000000-0000-4000-8000-000000000001';
const scope = `${root}/${owner}`;
const prefix = `reading-plan-reader-v1:${encodeURIComponent(scope)}:`;
const snapshot = () => ({ lineage, ...Object.fromEntries(Object.entries(fixtureBundle('history-transfer'))
  .map(([name, bytes]) => [name, bytes.toString('base64')])) });
function changed(source, name, change) {
  const result = { ...source }, file = JSON.parse(Buffer.from(source[name], 'base64'));
  change(file);
  const bytes = Buffer.from(JSON.stringify(file));
  result[name] = bytes.toString('base64');
  const manifest = JSON.parse(Buffer.from(source['manifest.json'], 'base64'));
  manifest.files[name] = sha256(bytes);
  result['manifest.json'] = Buffer.from(JSON.stringify(manifest)).toString('base64');
  return result;
}

async function setup(page) {
  const data = snapshot(), requests = [], control = {};
  const library = { reader_id: partner, current: { revision: owner, snapshot: data },
    saved: [{ id: lineage, archived_at: '2026-11-25T12:00:00Z', recovery: false, snapshot: data },
      { id: owner, archived_at: '2026-11-24T12:00:00Z', recovery: true, snapshot: data }], retained: [] };
  await page.addInitScript(({ root, owner, scope, prefix, data }) => {
    if (localStorage.getItem('seeded')) return;
    localStorage.setItem('seeded', 'true');
    localStorage.setItem('reading-plan-connection-v2', JSON.stringify({
      project: root, key: 'sb_publishable_test', owner, email: 'own@example.invalid',
      access: 'own-access', refresh: 'own-refresh', expires: Date.now() + 3600000, epoch: 'test',
    }));
    localStorage.setItem(`${prefix}reading-plan-bundle-v1`, JSON.stringify(data));
    localStorage.setItem(`${prefix}reading-plan-sync-v1`, JSON.stringify({ scope, recovery: true,
      recoveryReason: 'Pending own work remains quarantined.' }));
    const book = JSON.parse(atob(data['books.json'])).sections.flatMap(s => s.books)[0];
    localStorage.setItem(`${prefix}reading-plan-erased-books-v1`, JSON.stringify({ [book.id]: '2026-11-25' }));
  }, { root, owner, scope, prefix, data });
  await page.route(`${root}/**`, async route => {
    const name = new URL(route.request().url()).pathname.split('/').at(-1);
    requests.push(name);
    if (name === 'read_partner_reading_library') {
      if (control.wait) await control.wait;
      if (control.abort) return route.abort('failed');
      if (control.status) return route.fulfill({ status: control.status, json: {} });
      return route.fulfill({ json: library });
    }
    if (name === 'read_plan') return route.fulfill({ json: { revision: owner, snapshot: data } });
    if (name === 'read_offline_reading_plan') return route.fulfill({ json: null });
    return route.fulfill({ json: [] });
  });
  await page.goto('./?test-plan-history=1');
  await expect(page.locator('#sync-status')).toContainText('Back up and choose');
  return { requests, control, library };
}
const ownRecords = page => page.evaluate(prefix => Object.fromEntries(Object.entries(localStorage)
  .filter(([key]) => key.startsWith(prefix))), prefix);
async function open(page) {
  if (!await page.getByRole('button', { name: 'View reading partner', exact: true }).isVisible()) {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
  }
  await page.getByRole('button', { name: 'View reading partner', exact: true }).click();
}
async function choosePlan(page, choice) {
  await page.getByRole('combobox', { name: 'Partner reading plan', exact: true }).click();
  await page.getByRole('option', { name: choice === 'saved:0' ? /^Saved reading plan/ : /^Recovered edits/ }).click();
}

test('partner uses every reading view without actions, own erasures, credentials or own-storage writes', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { requests } = await setup(page);
  const before = await ownRecords(page);
  await open(page);
  const modal = page.getByRole('dialog', { name: 'Reading partner library', exact: true });
  await expect(modal).toBeVisible();
  await expect(modal).toContainText(partner);
  await expect(page.locator('#partner-reading-plan')).toBeHidden();
  await expect(modal.getByRole('combobox', { name: 'Partner reading plan', exact: true })).toHaveCount(1);
  await expect(page.locator('select:not([hidden]):not(.visually-hidden)')).toHaveCount(0);
  const frame = page.frameLocator('#partner-library-frame');
  await expect(frame.locator('#session-formats')).toBeVisible();
  await frame.getByRole('button', { name: 'All', exact: true }).click();
  await frame.getByRole('button', { name: 'Entries', exact: true }).click();
  await expect(frame.locator('#history-list')).toContainText('2026-');
  await expect(frame.getByRole('button', { name: /Edit session|Delete session|Add session/ })).toHaveCount(0);
  await frame.getByRole('button', { name: 'Close', exact: true }).click();
  await frame.getByRole('button', { name: 'Books', exact: true }).click();
  await expect(frame.locator('.books-card').first()).toBeVisible();
  await frame.locator('.books-card').first().click();
  await expect(frame.locator('#book-title')).toBeDisabled();
  await expect(frame.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
  await frame.getByRole('button', { name: 'Close', exact: true }).click();
  await frame.getByRole('button', { name: 'Plan', exact: true }).last().click();
  await frame.getByRole('button', { name: 'Reading schedule', exact: true }).click();
  await expect(frame.locator('#schedule-rows')).not.toBeEmpty();
  await frame.getByRole('button', { name: 'Historical data', exact: true }).click();
  await expect(frame.locator('#current-schedule-revisions')).toContainText('Schedule revisions');
  await expect(frame.locator('#history-board .b-book-grid')).toContainText('Paper history');
  await frame.getByRole('button', { name: 'Charts', exact: true }).click();
  await frame.locator('#chart-book-toggle').click();
  await frame.getByRole('button', { name: 'Reading Now', exact: true }).click();
  await expect(frame.locator('#charts svg').first()).toBeVisible();
  const explore = frame.locator('#chart-explore');
  const chart = frame.locator('#charts > figure > svg');
  await frame.locator('#chart-book-toggle').click();
  await chart.locator('.chart-explore-surface').first().hover();
  await expect(chart.locator('.chart-crosshair')).toBeVisible();
  const dates = () => chart.evaluate(svg => [Number(svg.dataset.firstDay), Number(svg.dataset.lastDay)]);
  const fullDates = await dates();
  await expect(explore).toHaveAttribute('aria-pressed', 'true');
  await chart.focus();
  await chart.press('+');
  await expect.poll(async () => { const [a, b] = await dates(); return b - a; }).toBeLessThan(fullDates[1] - fullDates[0]);
  await frame.locator('#chart-menu-toggle').click();
  await frame.getByRole('button', { name: 'Reset view', exact: true }).click();
  expect(await dates()).toEqual(fullDates);
  await expect(explore).toHaveAttribute('aria-pressed', 'true');
  await explore.click();
  await expect(explore).toHaveAttribute('aria-pressed', 'false');
  expect(await dates()).toEqual(fullDates);
  await explore.click();
  await expect(explore).toHaveAttribute('aria-pressed', 'true');
  const actual = frame.getByRole('button', { name: 'Actual', exact: true });
  await frame.locator('.chart-line-picker summary').click();
  await actual.click();
  await expect(actual).toHaveAttribute('aria-pressed', 'false');
  await expect(frame.locator('[data-series="actual"]')).toHaveCount(0);
  await frame.getByRole('button', { name: 'Chart menu', exact: true }).click();
  await frame.getByRole('button', { name: 'Metrics', exact: true }).click();
  await frame.getByRole('tab', { name: 'Forecast', exact: true }).first().click();
  await expect(frame.locator('#metrics-page-view .forecast-ledger')).toBeVisible();
  await frame.getByRole('button', { name: 'Back to charts', exact: true }).click();
  await frame.getByRole('button', { name: 'Session', exact: true }).click();
  await frame.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(frame.getByText('Reading preferences', { exact: true })).toBeVisible();
  await expect(frame.getByRole('button', { name: /Import|Export|Download|Copy|Publish|Sign in|Sign out/ })).toHaveCount(0);
  await choosePlan(page, 'saved:0');
  await expect(frame.locator('#history-list')).toBeAttached();
  await frame.getByRole('button', { name: 'Entries', exact: true }).click();
  await expect(frame.locator('#history-list')).toContainText('2026-');
  await page.getByRole('button', { name: 'Return to my library', exact: true }).click();
  await expect(modal).not.toBeVisible();
  expect(await ownRecords(page)).toEqual(before);
  expect(requests.filter(name => /save|start|archive|offer|resolve/.test(name))).toEqual([]);
  await expect(page.locator('#sync-status')).toContainText('Pending own work');
});

test('offline and authorization failures discard partner content; late reads cannot reopen it', async ({ page, context }) => {
  const { control } = await setup(page);
  const before = await ownRecords(page);
  await open(page);
  await expect(page.locator('#partner-library-frame')).toBeVisible();
  await context.setOffline(true);
  await expect(page.locator('#partner-library-frame')).toHaveCount(0);
  await expect(page.locator('#partner-library-status')).toContainText('Internet');
  await page.getByRole('button', { name: 'Return to my library', exact: true }).click();
  await open(page);
  await expect(page.locator('#partner-library-frame')).toHaveCount(0);
  await context.setOffline(false);
  await page.getByRole('button', { name: 'Return to my library', exact: true }).click();
  control.status = 403;
  await open(page);
  await expect(page.locator('#partner-library-status')).toContainText('unavailable');
  await expect(page.locator('#partner-library-frame')).toHaveCount(0);
  await page.getByRole('button', { name: 'Return to my library', exact: true }).click();
  control.status = null;
  let release;
  control.wait = new Promise(resolve => { release = resolve; });
  await open(page);
  await page.getByRole('button', { name: 'Return to my library', exact: true }).click();
  const reply = page.waitForResponse(response => response.url().endsWith('/read_partner_reading_library'));
  release(); await reply;
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await expect(page.locator('#partner-library-frame')).toHaveCount(0);
  expect(await ownRecords(page)).toEqual(before);
});

test('desktop browsing includes queued quarters, all formats, preferences and recovered plans, with no writable backing', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { library } = await setup(page);
  let data = changed(snapshot(), 'books.json', books => {
    books.sections[0].books[0].notes = 'Partner note <script>literal text</script>';
    books.sections[0].books[0].rating = 4;
    books.planned_quarter = { start_date: '2027-01-01', sections: books.sections.map(section => ({
      ...section, books: section.books.map(book => ({ ...book, id: `next-${book.id}`, current_page: null,
        pages_read: 0, current_time_seconds: null, time_listened_seconds: 0, remaining_time_seconds: null,
        baseline_schedule: null })), simultaneous_groups: [],
    })) };
  });
  data = changed(data, 'plan.json', plan => { plan.stats_options.page_share = false; });
  library.current.snapshot = data;
  library.saved[1].snapshot = data;
  // An unsaved own field must survive entering and returning from partner mode.
  await page.locator('#session-position').fill('42');
  const before = await ownRecords(page);
  await open(page);
  const frame = page.frameLocator('#partner-library-frame');
  await expect(frame.locator('#session-formats')).toBeVisible();
  const isolation = await frame.locator('body').evaluate(() => {
    const denied = callback => { try { callback(); return false; } catch { return true; } };
    return {
      storageDenied: denied(() => localStorage.getItem('anything')),
      writesDenied: denied(() => readerStorage.setItem('reading-plan-bundle-v1', '{}')),
      noSyncService: window.ReadingSyncService === undefined,
      noCredentials: !document.documentElement.outerHTML.includes('own-access')
        && !document.documentElement.outerHTML.includes('own-refresh'),
      tokens: Object.keys(window.ReadingPartnerFrame),
    };
  });
  expect(isolation).toEqual({ storageDenied: true, writesDenied: true, noSyncService: true,
    noCredentials: true, tokens: ['snapshot', 'current', 'retained'] });
  for (const [format, title] of [['Physical books', 'Paper history'], ['Digital books', 'Digital history'], ['Audiobooks', 'Audio history']]) {
    await frame.getByRole('button', { name: `Choose ${format}`, exact: true }).click();
    await frame.getByRole('button', { name: 'All', exact: true }).evaluate(button => {
      if (button.getAttribute('aria-pressed') !== 'true') button.click();
    });
    await expect(frame.locator('#session-books')).toContainText(title);
  }
  await frame.getByRole('button', { name: 'Plan', exact: true }).last().click();
  await frame.getByRole('button', { name: 'View next quarter', exact: true }).click();
  await expect(frame.locator('#quarter-list')).toContainText('Paper history');
  await expect(frame.getByRole('button', { name: /Save plan|Add|Update selected|Remove selected/ })).toHaveCount(0);
  await frame.getByRole('button', { name: 'Cancel', exact: true }).click();
  await frame.getByRole('button', { name: 'Charts', exact: true }).click();
  await frame.getByRole('tab', { name: 'Forecast', exact: true }).click();
  await expect(frame.locator('.forecast-ledger')).toBeVisible();
  await expect(frame.locator('.forecast-ledger input[type="number"]')).toBeDisabled();
  await expect(frame.getByRole('button', { name: 'Back to my pace' })).toHaveCount(0);
  await frame.getByRole('tab', { name: 'Timeline', exact: true }).click();
  await expect(frame.locator('.metrics-gantt')).toBeVisible();
  await frame.getByRole('button', { name: 'Session', exact: true }).click();
  await frame.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(frame.locator('.partner-preferences')).toContainText('"page_share": false');
  await frame.getByText('Plan, book and reading-history details (read-only)', { exact: true }).click();
  await expect(frame.locator('.partner-preferences')).toContainText('Partner note <script>literal text</script>');
  await expect(frame.locator('.partner-preferences')).toContainText('"rating": 4');
  await choosePlan(page, 'saved:1');
  await expect(frame.locator('#session-formats')).toBeVisible();
  await page.getByRole('button', { name: 'Return to my library', exact: true }).click();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.locator('#session-position')).toHaveValue('42');
  expect(await ownRecords(page)).toEqual(before);
});

test('a reader can open each of their partner’s queued quarters without write controls', async ({ page }) => {
  const { library, requests } = await setup(page);
  library.current.snapshot = changed(snapshot(), 'books.json', books => {
    books.planned_quarter = [['2027-01-01', 'Winter draft'], ['2027-07-01', 'Summer draft']].map(([start_date, title]) => ({
      start_date, sections: books.sections.map(({ label }) => ({ label, books: label === 'Physical books'
        ? [{ id: title, title, start_page: 1, end_page: 30 }] : [] })),
    }));
  });
  const before = await ownRecords(page);
  await open(page);
  const frame = page.frameLocator('#partner-library-frame');
  await frame.getByRole('button', { name: 'Plan', exact: true }).last().click();
  const view = frame.getByRole('button', { name: 'View queued quarter', exact: true });
  await expect(view).toHaveCount(2);
  for (const [index, title] of ['Winter draft', 'Summer draft'].entries()) {
    await view.nth(index).click();
    await expect(frame.getByRole('list', { name: 'Next-quarter books' })).toContainText(title);
    await frame.getByRole('button', { name: 'Cancel', exact: true }).click();
  }
  await expect(frame.getByRole('button', { name: /Add queued|Edit queued|Delete queued|Activate queued/ })).toHaveCount(0);
  expect(await ownRecords(page)).toEqual(before);
  expect(requests.filter(name => /save|start|archive|offer|resolve/.test(name))).toEqual([]);
});

test('a saved partner-plan chart shows actual page numbers without writes', async ({ page }) => {
  await setFixtureTime(page);
  const { library, requests } = await setup(page);
  const archived = changed(library.saved[0].snapshot, 'books.json', books => {
    Object.assign(books.sections[1].books[0], { start_page: 41, end_page: 160, current_page: 60 });
  });
  library.saved[0].snapshot = changed(archived, 'sessions.json', file => {
    file.sessions.digital[0].current_page = 60;
  });
  const before = await ownRecords(page);
  await open(page);
  await choosePlan(page, 'saved:0');
  const frame = page.frameLocator('#partner-library-frame');
  await frame.getByRole('button', { name: 'Charts', exact: true }).click();
  await chooseChartBook(frame, 'Digital books', '1. Digital history');
  const chart = frame.locator('#charts svg');
  const ticks = chart.locator('.chart-left-tick');
  await expect(ticks.first()).toHaveText('40');
  await expect(ticks.last()).toHaveText('160');
  const todayX = await chart.locator('line[stroke="#9f3a2b"]').first().getAttribute('x1');
  await chart.click({ position: { x: Number(todayX), y: 100 } });
  await expect(chart.locator('.chart-day-readout text').filter({ hasText: /\bRead 60$/ })).toBeVisible();
  await page.getByRole('button', { name: 'Return to my library', exact: true }).click();
  expect(await ownRecords(page)).toEqual(before);
  expect(requests.filter(name => /save|start|archive|offer|resolve/.test(name))).toEqual([]);
});

test('partner deletion markers and retained tombstones apply to saved plans, not viewer-local deletion state', async ({ page }) => {
  const { library } = await setup(page);
  library.current.snapshot = changed(snapshot(), 'sessions.json', file => { file.erased_books = { digital: '2026-11-25' }; });
  const entries = JSON.parse(Buffer.from(snapshot()['sessions.json'], 'base64')).sessions;
  library.retained = [{ id: entries.paper[1].id, book_id: 'paper', plan_id: lineage,
    format: 'Physical books', date: entries.paper[1].date, position: 30, start_position: 0, deleted: true }];
  const before = await ownRecords(page);
  await open(page);
  await choosePlan(page, 'saved:0');
  const frame = page.frameLocator('#partner-library-frame');
  await expect(frame.locator('#session-formats')).toBeVisible();
  const state = await frame.locator('body').evaluate(() => {
    const bundle = readBundleFiles();
    return {
      paper: bundle.books.sections[0].books[0].current_page,
      digital: bundle.books.sections[1].books[0].current_page,
      digitalSessions: bundle.sessions.sessions.digital,
      forecast: window.forecastReadingSessions(readBundleData()),
    };
  });
  expect(state.paper).toBe(10); // own reader erased "paper", which must not leak.
  expect(state.digital).toBeNull();
  expect(state.digitalSessions).toEqual([]);
  expect(state.forecast.some(row => row.book_id === 'digital' || row.id === entries.paper[1].id)).toBe(false);
  expect(state.forecast.some(row => row.id === entries.paper[0].id)).toBe(true);
  await page.getByRole('button', { name: 'Return to my library', exact: true }).click();
  expect(await ownRecords(page)).toEqual(before);
});

for (const failure of ['authorization', 'network']) {
  test(`online access heartbeat fails closed on ${failure} loss`, async ({ page }) => {
    await page.clock.install();
    const { control } = await setup(page);
    await open(page);
    await expect(page.frameLocator('#partner-library-frame').locator('#session-formats')).toBeVisible();
    const before = await ownRecords(page);
    if (failure === 'authorization') control.status = 403;
    else control.abort = true;
    await page.clock.fastForward(30001);
    await expect(page.locator('#partner-library-frame')).toHaveCount(0);
    await expect(page.locator('#partner-library-status')).toContainText('unavailable');
    expect(await ownRecords(page)).toEqual(before);
  });
}

test('empty and invalid libraries fail safely; offline restart contains no cached partner library', async ({ page, context }) => {
  const { library } = await setup(page);
  library.current = null; library.saved = [];
  await open(page);
  await expect(page.locator('#partner-library-status')).toContainText('no published reading plan');
  await expect(page.locator('#partner-library-frame')).toHaveCount(0);
  await page.getByRole('button', { name: 'Return to my library', exact: true }).click();
  library.current = { revision: owner, snapshot: snapshot() };
  library.current.snapshot['books.json'] = Buffer.from('{}').toString('base64');
  await open(page);
  await expect(page.locator('#partner-library-status')).toContainText('unavailable');
  await expect(page.locator('#partner-library-frame')).toHaveCount(0);
  await page.getByRole('button', { name: 'Return to my library', exact: true }).click();
  library.current.snapshot = snapshot();
  await open(page);
  await expect(page.frameLocator('#partner-library-frame').locator('#session-formats')).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready);
  const cachedPartner = await page.evaluate(async () => {
    const cachesHere = await Promise.all((await caches.keys()).map(key => caches.open(key)));
    for (const cache of cachesHere) for (const request of await cache.keys()) {
      if (request.method !== 'GET' || /read_partner|own-access|own-refresh/.test(request.url)) return true;
      if ((await (await cache.match(request)).text()).includes('Paper history')) return true;
    }
    return false;
  });
  expect(cachedPartner).toBe(false);
  await context.setOffline(true);
  await expect(page.locator('#partner-library-frame')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('#partner-library')).not.toBeVisible();
  await open(page);
  await expect(page.locator('#partner-library-frame')).toHaveCount(0);
});

test('a same-browser account change discards the frame and leaves original pending records scoped to their reader', async ({ page, context }) => {
  await setup(page);
  const before = await ownRecords(page);
  await open(page);
  await expect(page.frameLocator('#partner-library-frame').locator('#session-formats')).toBeVisible();
  const otherTab = await context.newPage();
  await otherTab.goto('./');
  await otherTab.evaluate(() => {
    const key = 'reading-plan-connection-v2', connection = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify({ ...connection,
      owner: '10000000-0000-4000-8000-000000000003', epoch: 'other-reader' }));
  });
  await expect(page.locator('#partner-library-frame')).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Library unavailable', exact: true })).toBeVisible();
  expect(await ownRecords(page)).toEqual(before);
});

// Hold exactly one public HTTP exchange; subsequent requests use the normal
// fixture. Await both receipt and completion rather than sleeping for a race.
async function holdNext(page, path) {
  let arrived, reply;
  const request = new Promise(resolve => { arrived = resolve; });
  const response = new Promise(resolve => { reply = resolve; });
  let held = false;
  await page.route(`${root}${path}`, async route => {
    if (held) return route.fallback();
    held = true; arrived(route.request());
    await route.fulfill(await response);
  });
  return {
    request,
    release: async (json, status = 200) => {
      const pending = await request;
      reply({ json, status });
      await (await pending.response()).finished();
      // These cases use empty snapshots / HTTP failures, so no outstanding
      // checksum work remains after the response and next browser frame.
      await page.evaluate(() => new Promise(requestAnimationFrame));
    },
  };
}

for (const status of [200, 403]) {
  test(`a stale heartbeat ${status} completion cannot discard a reopened partner viewer`, async ({ page }) => {
    await page.clock.install();
    const { requests } = await setup(page);
    await open(page);
    await expect(page.frameLocator('#partner-library-frame').locator('#session-formats')).toBeVisible();
    const before = await ownRecords(page);
    const pending = await holdNext(page, '/rest/v1/rpc/read_partner_reading_library');
    await page.clock.fastForward(30001);
    await pending.request;
    await page.getByRole('button', { name: 'Return to my library', exact: true }).click();
    await open(page);
    await expect(page.frameLocator('#partner-library-frame').locator('#session-formats')).toBeVisible();
    const reopened = await page.locator('#partner-library-frame').elementHandle();
    await pending.release({ reader_id: partner, current: null, saved: [], retained: [] }, status);
    await expect(page.locator('#partner-library-status')).toContainText('online, read-only');
    expect(await reopened.evaluate(node => node.isConnected)).toBe(true);
    // The new viewer's heartbeat must also survive the obsolete completion.
    await page.clock.fastForward(30001);
    await expect.poll(() => requests.filter(name => name === 'read_partner_reading_library').length).toBe(3);
    await expect(page.locator('#partner-library-frame')).toBeVisible();
    expect(await ownRecords(page)).toEqual(before);
  });
}

for (const event of ['hidden', 'pagehide']) {
  test(`${event} discards partner data and does not restore it on visibility/pageshow`, async ({ page }) => {
    await setup(page);
    const before = await ownRecords(page);
    await open(page);
    await expect(page.frameLocator('#partner-library-frame').locator('#session-formats')).toBeVisible();
    await page.evaluate(event => {
      if (event === 'hidden') {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        document.dispatchEvent(new Event('visibilitychange'));
        delete document.hidden;
        document.dispatchEvent(new Event('visibilitychange'));
      } else {
        dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
        dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      }
    }, event);
    await expect(page.locator('#partner-library-frame')).toHaveCount(0);
    await expect(page.locator('#partner-reading-plan option')).toHaveCount(0);
    await page.getByRole('button', { name: 'Return to my library', exact: true }).click();
    await open(page);
    await expect(page.frameLocator('#partner-library-frame').locator('#session-formats')).toBeVisible();
    expect(await ownRecords(page)).toEqual(before);
  });
}

test('a changed-library heartbeat discards the old snapshot until an explicit fresh open', async ({ page }) => {
  await page.clock.install();
  const { library } = await setup(page);
  await open(page);
  await expect(page.frameLocator('#partner-library-frame').locator('#session-formats')).toBeVisible();
  const before = await ownRecords(page);
  library.current.snapshot = changed(snapshot(), 'books.json', books => { books.sections[0].books[0].title = 'New partner title'; });
  await page.clock.fastForward(30001);
  await expect(page.locator('#partner-library-status')).toContainText('Partner library changed');
  await expect(page.locator('#partner-library-frame')).toHaveCount(0);
  await expect(page.locator('#partner-reading-plan option')).toHaveCount(0);
  await page.getByRole('button', { name: 'Return to my library', exact: true }).click();
  await open(page);
  await expect(page.frameLocator('#partner-library-frame').locator('#session-books')).toContainText('New partner title');
  expect(await ownRecords(page)).toEqual(before);
});

for (const revoked of [false, true]) {
  test(`partner opening during token refresh ${revoked ? 'fails closed on revocation' : 'keeps the refreshed own credentials outside the frame'}`, async ({ page }) => {
    await page.clock.install();
    const { requests } = await setup(page);
    const before = await ownRecords(page);
    await page.evaluate(() => {
      const key = 'reading-plan-connection-v2', connection = JSON.parse(localStorage.getItem(key));
      localStorage.setItem(key, JSON.stringify({ ...connection, expires: Date.now() }));
    });
    const pending = await holdNext(page, '/auth/v1/token?grant_type=refresh_token');
    await open(page);
    const refresh = await pending.request;
    expect(refresh.postDataJSON()).toEqual({ refresh_token: 'own-refresh' });
    await expect(page.locator('#partner-library-frame')).toHaveCount(0);
    const partnerRead = revoked ? null : page.waitForRequest(request => request.url().endsWith('/read_partner_reading_library'));
    await pending.release(revoked ? { error: 'refresh token revoked' } : {
      access_token: 'refreshed-own-access', refresh_token: 'refreshed-own-refresh',
      expires_in: 3600, user: { id: owner },
    }, revoked ? 400 : 200);
    if (revoked) {
      await expect(page.locator('#partner-library-status')).toContainText('unavailable');
      await expect(page.locator('#partner-library-frame')).toHaveCount(0);
      expect(requests.filter(name => name === 'read_partner_reading_library')).toEqual([]);
    } else {
      expect((await partnerRead).headers().authorization).toBe('Bearer refreshed-own-access');
      const frame = page.frameLocator('#partner-library-frame');
      await expect(frame.locator('#session-formats')).toBeVisible();
      expect(await frame.locator('html').evaluate(node => /refreshed-own-(access|refresh)/.test(node.outerHTML))).toBe(false);
    }
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('reading-plan-connection-v2')).owner)).toBe(owner);
    expect(await ownRecords(page)).toEqual(before);
  });
}

test('an account change while the initial partner read is pending rejects its late reply', async ({ page, context }) => {
  const { library } = await setup(page);
  const before = await ownRecords(page);
  const pending = await holdNext(page, '/rest/v1/rpc/read_partner_reading_library');
  await open(page);
  await pending.request;
  const otherTab = await context.newPage();
  await otherTab.goto('./');
  await otherTab.evaluate(() => {
    const key = 'reading-plan-connection-v2', connection = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify({ ...connection,
      owner: '10000000-0000-4000-8000-000000000003', epoch: 'changed-during-partner-read' }));
  });
  await expect(page.getByRole('dialog', { name: 'Library unavailable', exact: true })).toBeVisible();
  await pending.release(library);
  await expect(page.locator('#partner-library-frame')).toHaveCount(0);
  await expect(page.locator('#partner-reading-plan option')).toHaveCount(0);
  await expect(page.locator('#partner-library')).not.toBeVisible();
  expect(await ownRecords(page)).toEqual(before);
});
