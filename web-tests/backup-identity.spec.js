const { test, expect } = require('@playwright/test');
const { readBackup } = require('./backup-helper');
const { fixtureBundle, setFixtureTime, sha256 } = require('./fixture-bundle');
const { confirmBundleImport } = require('./bundle-helper');

const button = (page, name) => page.getByRole('button', { name, exact: true });
const files = bundle => Object.entries(bundle).map(([name, bytes]) => ({
  name, mimeType: 'application/json', buffer: Buffer.from(bytes),
}));
const json = (bundle, file) => JSON.parse(Buffer.from(bundle[file]));
const id = bundle => json(bundle, 'manifest.json').lineage;
const chooseFiles = (page, bundle) => page.getByLabel('Bundle files').setInputFiles(files(bundle));
const prompt = page => page.getByRole('dialog', { name: 'Import older backup' });
const archives = page => page.getByRole('region', { name: 'Plans archived on this device' });

function change(bundle, name, edit) {
  const file = json(bundle, name), manifest = json(bundle, 'manifest.json');
  edit(file);
  const bytes = Buffer.from(JSON.stringify(file));
  manifest.files[name] = sha256(bytes);
  return { ...bundle, [name]: bytes, 'manifest.json': Buffer.from(JSON.stringify(manifest)) };
}

async function backup(page, from = button(page, 'Export bundle ZIP')) {
  const download = page.waitForEvent('download');
  await from.click();
  return readBackup(await (await download).path());
}

test('a backup restores the same lineage and sessions after a cross-browser round trip', async ({ page, browser, baseURL }) => {
  await setFixtureTime(page);
  await page.goto('./');
  await button(page, 'Settings').click();
  const { planned_quarter: queued } = json(fixtureBundle('queued-quarter'), 'books.json');
  await chooseFiles(page, change(fixtureBundle('history-transfer'), 'books.json', books => { books.planned_quarter = queued; }));
  await confirmBundleImport(page);
  const original = await backup(page);
  expect(id(original)).toMatch(/^[a-f\d-]{36}$/);
  const other = await browser.newContext({ baseURL });
  try {
    const restored = await other.newPage();
    await restored.goto('./');
    await button(restored, 'Settings').click();
    for (let i = 0; i < 2; i++) {
      await chooseFiles(restored, original);
      await confirmBundleImport(restored);
    }
    const result = await backup(restored);
    expect(id(result)).toBe(id(original));
    expect(json(result, 'sessions.json')).toEqual(json(original, 'sessions.json'));
    expect(json(result, 'books.json').planned_quarter).toEqual(queued);
    await button(restored, 'Plan').click();
    await expect(restored.locator('#planned-quarter-summary')).toContainText('The current plan is unchanged.');
    await expect(restored.locator('#plan-period-dates')).toHaveText('Oct 1 – Dec 31');
    await expect(archives(restored)).toBeHidden();
  } finally { await other.close(); }
});

test('an older backup can be canceled or imported separately; restores update the matching archive in place', async ({ page }) => {
  await setFixtureTime(page);
  await page.goto('./');
  await button(page, 'Settings').click();
  const old = fixtureBundle('history-transfer');
  await chooseFiles(page, old);
  await confirmBundleImport(page);
  const original = await backup(page);
  await chooseFiles(page, old);
  await button(page, 'Import bundle').click();
  await expect(button(prompt(page), 'Cancel')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(button(page, 'Import bundle')).toBeEnabled();
  expect(await backup(page)).toEqual(original);
  await expect(archives(page)).toBeHidden();

  // The files have identical dates, books, and session IDs but start a distinct plan by choice.
  await button(page, 'Import bundle').click();
  await button(prompt(page), 'Import as separate plan').click();
  const separate = await backup(page);
  expect(id(separate)).not.toBe(id(original));
  const archivedExport = button(archives(page), 'Export archived plan ZIP');
  expect(await backup(page, archivedExport)).toEqual(original);

  const renamed = change(original, 'books.json', books => { books.sections[0].books[0].title = 'Restored paperback'; });
  await page.reload();
  await button(page, 'Settings').click();
  for (let i = 0; i < 2; i++) {
    await chooseFiles(page, renamed);
    await confirmBundleImport(page);
  }
  expect(await backup(page)).toEqual(separate);
  await expect(archivedExport).toHaveCount(1);
  const archived = await backup(page, archivedExport);
  expect(id(archived)).toBe(id(original));
  expect(json(archived, 'books.json')).toEqual(json(renamed, 'books.json'));
  expect(json(archived, 'sessions.json')).toEqual(json(original, 'sessions.json'));

  await chooseFiles(page, old);
  await button(page, 'Import bundle').click();
  await prompt(page).getByRole('radio').last().check();
  await button(prompt(page), 'Restore selected plan').click();
  await expect(button(page, 'Import bundle')).toBeEnabled();
  expect(await backup(page, archivedExport)).toEqual(original);
  expect(await backup(page)).toEqual(separate);
});
