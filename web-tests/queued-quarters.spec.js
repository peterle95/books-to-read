const { test, expect } = require('@playwright/test');
const { fixtureBundle, setFixtureTime, sha256 } = require('./fixture-bundle');
const { confirmBundleImport } = require('./bundle-helper');
const { readBackup } = require('./backup-helper');

const button = (page, name) => page.getByRole('button', { name, exact: true });

async function openLegacyQueue(page, files = fixtureBundle('queued-quarter')) {
  await setFixtureTime(page);
  await page.goto('./');
  await button(page, 'Settings').click();
  await importFiles(page, files);
  await button(page, 'Plan').click();
}

async function importFiles(page, files) {
  await page.getByLabel('Bundle files').setInputFiles(Object.entries(files).map(([name, bytes]) => ({
    name, buffer: Buffer.from(bytes), mimeType: 'application/json',
  })));
  await confirmBundleImport(page);
}

async function setDates(page, start, end) {
  await page.getByText('Change dates', { exact: true }).click();
  await page.getByLabel('Queued start date').fill(start);
  await page.getByLabel('Queued end date').fill(end);
}

test('adds, reorders and deletes independent drafts without replacing legacy books', async ({ page }) => {
  await openLegacyQueue(page);
  await button(page, 'Add queued quarter').click();
  await setDates(page, '2027-07-01', '2027-09-30');
  await page.getByRole('textbox', { name: 'Title', exact: true }).fill('Later story');
  await page.getByLabel('End page/time').fill('40');
  await button(page, 'Add').click();
  await button(page, 'Save plan').click();

  const rows = page.getByRole('list', { name: 'Queued quarters' }).getByRole('listitem');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('2027-01-01 to 2027-03-31');
  await expect(rows.nth(1)).toContainText('2027-07-01 to 2027-09-30');
  await rows.nth(1).getByRole('button', { name: 'Edit queued quarter' }).click();
  await expect(page.getByLabel('Next-quarter books').getByRole('listitem')).toHaveText('Physical books — Later story');
  await setDates(page, '2026-11-12', '2026-12-10');
  await button(page, 'Save plan').click();
  await page.reload();
  await button(page, 'Plan').click();
  await expect(rows.nth(0)).toContainText('2026-11-12 to 2026-12-10');
  await expect(rows.nth(1)).toContainText('2027-01-01 to 2027-03-31');
  await rows.nth(0).getByRole('button', { name: 'Delete queued quarter' }).click();
  await expect(rows).toHaveCount(1);
  await button(page, 'Edit next-quarter plan').click();
  await expect(page.getByLabel('Next-quarter books').getByRole('listitem')).toHaveText([
    'Physical books — Next story', 'Audiobooks — Next audio',
  ]);
});

test('rejects shared boundary days without losing the open draft', async ({ page }) => {
  await openLegacyQueue(page);
  await button(page, 'Add queued quarter').click();
  await expect(page.getByLabel('Queued start date')).toHaveValue('2027-04-01');
  await setDates(page, '2026-09-30', '2026-10-10');
  const start = page.getByLabel('Queued start date'), end = page.getByLabel('Queued end date');
  const error = page.getByRole('status').filter({ hasText: /after the current plan ends|overlaps/ });
  await button(page, 'Save plan').click();
  await expect(error).toContainText('after the current plan ends (2026-09-30)');
  await expect(start).toBeFocused();

  await start.fill('2026-12-01');
  await end.fill('2027-01-01');
  await button(page, 'Save plan').click();
  await expect(error).toContainText('overlaps 2027-01-01 to 2027-03-31');
  await expect(end).toBeFocused();
  await expect(end).toHaveAttribute('aria-invalid', 'true');
  await expect(start).not.toHaveAttribute('aria-invalid');

  await start.fill('2027-03-31');
  await end.fill('2027-04-04');
  await button(page, 'Save plan').click();
  await expect(error).toContainText('overlaps 2027-01-01 to 2027-03-31');
  await expect(start).toBeFocused();
  await start.fill('2027-04-01');
  await button(page, 'Save plan').click();
  await expect(page.getByRole('list', { name: 'Queued quarters' }).getByRole('listitem')).toHaveCount(2);
});

test('a checksummed ZIP restores both drafts, including the unedited legacy dates and books', async ({ page, browser, baseURL }) => {
  const legacy = fixtureBundle('queued-quarter');
  await openLegacyQueue(page);
  await button(page, 'Add queued quarter').click();
  await setDates(page, '2027-05-07', '2027-05-07');
  await page.getByRole('textbox', { name: 'Title', exact: true }).fill('One day story');
  await page.getByLabel('End page/time').fill('40');
  await button(page, 'Add').click();
  await button(page, 'Save plan').click();
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  const download = page.waitForEvent('download');
  await button(page, 'Export bundle ZIP').click();
  const files = readBackup(await (await download).path());
  expect(Buffer.from(files['plan.json'])).toEqual(legacy['plan.json']);
  expect(Buffer.from(files['sessions.json'])).toEqual(legacy['sessions.json']);
  const books = JSON.parse(Buffer.from(files['books.json']));
  expect(books.planned_quarter).toEqual(JSON.parse(legacy['books.json']).planned_quarter);
  expect(books.queued_quarters).toMatchObject([{ start_date: '2027-05-07', end_date: '2027-05-07' }]);

  const restored = await browser.newPage({ baseURL });
  try {
    await setFixtureTime(restored);
    await restored.goto('./');
    await button(restored, 'Settings').click();
    await importFiles(restored, files);
    await button(restored, 'Plan').click();
    const later = restored.getByRole('listitem').filter({ hasText: '2027-05-07 to 2027-05-07' });
    await later.getByRole('button', { name: 'Edit queued quarter' }).click();
    await expect(restored.getByLabel('Next-quarter books')).toContainText('One day story');
  } finally { await restored.close(); }
});

test('import rejects overlapping ranges even when the file is in reverse date order', async ({ page }) => {
  await openLegacyQueue(page);
  const files = fixtureBundle('queued-quarter');
  const books = JSON.parse(files['books.json']), manifest = JSON.parse(files['manifest.json']);
  const first = books.planned_quarter;
  const sections = first.sections.map(section => ({ ...section, books: [] }));
  books.planned_quarter = [{ start_date: '2027-03-31', end_date: '2027-04-04', sections }, first];
  files['books.json'] = Buffer.from(JSON.stringify(books));
  manifest.files['books.json'] = sha256(files['books.json']);
  files['manifest.json'] = Buffer.from(JSON.stringify(manifest));
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  await page.getByLabel('Bundle files').setInputFiles(Object.entries(files).map(([name, buffer]) => ({
    name, buffer, mimeType: 'application/json',
  })));
  await button(page, 'Import bundle').click();
  await expect(page.getByTestId('bundle-status')).toContainText('queued date ranges must not overlap');
  await button(page, 'Plan').click();
  await expect(page.getByRole('list', { name: 'Queued quarters' }).getByRole('listitem')).toHaveText(/2027-01-01 to 2027-03-31/);
});

test('a stale Plan screen does not delete a newly queued draft', async ({ page, context, baseURL }) => {
  await openLegacyQueue(page);
  const other = await context.newPage();
  try {
    await setFixtureTime(other);
    await other.goto(baseURL);
    await button(other, 'Plan').click();
    await button(other, 'Add queued quarter').click();
    await setDates(other, '2026-11-26', '2026-12-10');
    await button(other, 'Save plan').click();
    await expect(other.getByRole('list', { name: 'Queued quarters' }).getByRole('listitem')).toHaveCount(2);
    await button(page, 'Delete queued quarter').click();
    await expect(page.getByTestId('quarter-status')).toContainText('The plan changed.');
    await page.reload();
    await button(page, 'Plan').click();
    await expect(page.getByRole('list', { name: 'Queued quarters' }).getByRole('listitem')).toHaveCount(2);
  } finally { await other.close(); }
});

test('a concurrent write at the start of deletion preserves the other writer’s bundle', async ({ page }) => {
  await openLegacyQueue(page);
  const replacement = await page.evaluate(() => {
    const key = 'reading-plan-bundle-v1';
    const snapshot = JSON.parse(localStorage.getItem(key));
    const replacement = JSON.stringify({ ...snapshot, lineage: crypto.randomUUID() });
    const descriptor = Object.getOwnPropertyDescriptor(HTMLButtonElement.prototype, 'disabled');
    Object.defineProperty(HTMLButtonElement.prototype, 'disabled', {
      ...descriptor,
      set(value) {
        Object.defineProperty(HTMLButtonElement.prototype, 'disabled', descriptor);
        localStorage.setItem(key, replacement);
        descriptor.set.call(this, value);
      },
    });
    return replacement;
  });
  await button(page, 'Delete queued quarter').click();
  await expect(page.getByTestId('quarter-status')).toContainText('The plan changed');
  expect(await page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'))).toBe(replacement);
});

test('a legacy calendar draft that conflicts with the current plan remains editable but blocks adding drafts', async ({ page }) => {
  const files = fixtureBundle('queued-quarter');
  const plan = JSON.parse(files['plan.json']), manifest = JSON.parse(files['manifest.json']);
  plan.end_date = '2027-01-01';
  files['plan.json'] = Buffer.from(JSON.stringify(plan));
  manifest.files['plan.json'] = sha256(files['plan.json']);
  files['manifest.json'] = Buffer.from(JSON.stringify(manifest));
  await openLegacyQueue(page, files);
  await expect(page.getByTestId('quarter-status')).toContainText('Edit or delete the queued quarter starting 2027-01-01');
  await expect(button(page, 'Add queued quarter')).toBeDisabled();
  await button(page, 'Edit next-quarter plan').click();
  await expect(page.getByLabel('Next-quarter books')).toContainText('Next story');
  await setDates(page, '2027-01-02', '2027-03-31');
  await button(page, 'Save plan').click();
  await expect(button(page, 'Add queued quarter')).toBeEnabled();
});

test('CSV replacement cannot extend a plan into a retained calendar draft', async ({ page }) => {
  await openLegacyQueue(page);
  const before = await page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'));
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  await page.getByLabel('CSV plan file').setInputFiles({
    name: 'overlapping.csv', mimeType: 'text/csv',
    buffer: Buffer.from(['Start date,2026-10-01', 'Target finish date,2027-01-01', 'Physical books',
      'Book,Title,Start page,End page', '1,Replacement,1,20'].join('\n')),
  });
  page.once('dialog', dialog => dialog.accept());
  await button(page, 'Import CSV plan').click();
  await expect(page.getByTestId('csv-status')).toContainText('overlap a queued quarter');
  expect(await page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'))).toBe(before);
});

test('ordinary local activation archives an untouched legacy singleton and uses the calendar quarter containing today', async ({ page }) => {
  await openLegacyQueue(page);
  await page.clock.setFixedTime(new Date('2027-04-09T12:00:00'));
  await page.reload();
  await button(page, 'Plan').click();
  await button(page, 'Activate queued quarter').click();
  await expect(page.locator('#plan-period-dates')).toHaveText('Apr 1 – Jun 30');
  expect(await page.evaluate(() => readBundleFiles().plan)).toMatchObject({ start_date: '2027-04-01', end_date: '2027-06-30' });
  await expect(page.getByRole('list', { name: 'Queued quarters' })).toBeHidden();
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  const archived = page.locator('#backup-archives');
  await expect(archived).toContainText('2026-07-03 to 2026-09-30');
  const download = page.waitForEvent('download');
  await archived.getByRole('button', { name: 'Export archived plan ZIP' }).click();
  const files = readBackup(await (await download).path());
  expect(JSON.parse(Buffer.from(files['books.json'])).planned_quarter)
    .toEqual(JSON.parse(fixtureBundle('queued-quarter')['books.json']).planned_quarter);
});

test('ordinary activation leaves the current plan intact if publishing the local replacement fails', async ({ page }) => {
  await openLegacyQueue(page);
  await page.clock.setFixedTime(new Date('2027-01-02T12:00:00'));
  await page.reload();
  await button(page, 'Plan').click();
  const before = await page.evaluate(() => {
    const key = 'reading-plan-bundle-v1', write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key) throw new DOMException('No storage space for the new plan.', 'QuotaExceededError');
      return write.call(this, name, value);
    };
    return localStorage.getItem(key);
  });
  await button(page, 'Activate queued quarter').click();
  await expect(page.getByTestId('quarter-status')).toContainText('No storage space');
  expect(await page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'))).toBe(before);
  await expect(page.getByRole('list', { name: 'Queued quarters' })).toContainText('2027-01-01 to 2027-03-31');
  await button(page, 'Session').click();
  await button(page, 'Settings').click();
  await expect(page.locator('#backup-archives')).toBeHidden();
});
