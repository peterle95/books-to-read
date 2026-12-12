const { test, expect } = require('@playwright/test');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { confirmBundleImport } = require('./bundle-helper');
const { writeFixtureBundle } = require('./fixture-bundle');
const { readBackup } = require('./backup-helper');

test('rejects an incomplete bundle without changing the saved plan', async ({ page }) => {
  const files = ['plan.json', 'books.json', 'sessions.json'].map((name) => ({
    name, mimeType: 'application/json', buffer: Buffer.from(name === 'plan.json'
      ? '{"schema_version":2,"start_date":"2026-01-01","end_date":"2026-03-31"}'
      : '{"schema_version":2}')
  }));
  const hashes = Object.fromEntries(files.map(({ name, buffer }) => [name, createHash('sha256').update(buffer).digest('hex')]));
  files.push({ name: 'manifest.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
    schema_version: 2, revision: 1, last_modified: '2026-01-01', modified_by: 'test', files: hashes
  })) });
  await page.goto('./');
  const stored = await page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'));
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Bundle files').setInputFiles(files);
  await page.getByRole('button', { name: 'Import bundle' }).click();
  await expect(page.getByTestId('bundle-status')).toHaveText(/could not be imported/i);
  await page.reload();
  expect(await page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'))).toBe(stored);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  files[0].buffer = Buffer.from('corrupted');
  await page.getByLabel('Bundle files').setInputFiles(files);
  await page.getByRole('button', { name: 'Import bundle' }).click();
  await expect(page.getByTestId('bundle-status')).toHaveText(/could not be imported/i);
  expect(await page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'))).toBe(stored);
});

test('rejects checksum-valid bundles with invalid plan dates', async ({ page }) => {
  const data = {
    'plan.json': { schema_version: 2, start_date: '2026-02-30', end_date: '2026-03-31', end_label: 'Quarter end' },
    'books.json': { schema_version: 2, sections: [] },
    'sessions.json': { schema_version: 2, sessions: {} }
  };
  const files = Object.entries(data).map(([name, value]) => ({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) }));
  const hashes = Object.fromEntries(files.map(({ name, buffer }) => [name, createHash('sha256').update(buffer).digest('hex')]));
  files.push({ name: 'manifest.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
    schema_version: 2, revision: 1, last_modified: '2026-01-01', modified_by: 'test', files: hashes
  })) });
  await page.goto('./');
  const stored = await page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'));
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Bundle files').setInputFiles(files);
  await page.getByRole('button', { name: 'Import bundle' }).click();
  await expect(page.getByTestId('bundle-status')).toHaveText(/invalid date/i);
  await page.reload();
  expect(await page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'))).toBe(stored);
});

test('desktop bundle survives import, cancellation, offline reload and export', async ({ page, context }) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-bundle-'));
  const names = ['plan.json', 'books.json', 'sessions.json', 'manifest.json'];
  try {
    writeFixtureBundle('desktop-transfer', directory);
    const files = names.map((name) => ({ name, mimeType: 'application/json', buffer: fs.readFileSync(path.join(directory, name)) }));
    await page.goto('./');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByLabel('Bundle files').setInputFiles(files);
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Import bundle' }).click();
    await expect(page.locator('#source-status')).toHaveText('JSON loaded in this browser. Transfers are manual.');
    const stored = await page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'));
    await confirmBundleImport(page, false);
    expect(await page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'))).toBe(stored);
    const corrupt = files.map((file) => ({ ...file }));
    corrupt[1].buffer = Buffer.concat([files[1].buffer, Buffer.from(' ')]);
    await page.getByLabel('Bundle files').setInputFiles(corrupt);
    await page.getByRole('button', { name: 'Import bundle' }).click();
    await expect(page.getByTestId('bundle-status')).toHaveText(/checksum mismatch/i);
    expect(await page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'))).toBe(stored);
    await page.getByLabel('Bundle files').setInputFiles(files.slice(0, 3));
    await page.getByRole('button', { name: 'Import bundle' }).click();
    await expect(page.getByTestId('bundle-status')).toHaveText(/exactly the four/i);
    expect(await page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'))).toBe(stored);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await context.setOffline(true);
    await page.reload();
    expect(await page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'))).toBe(stored);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export bundle ZIP' }).click();
    const saved = await download;
    expect(saved.suggestedFilename()).toBe('reading-plan-bundle.zip');
    const backup = readBackup(await saved.path());
    for (const { name, buffer } of files.slice(0, 3)) expect(Buffer.from(backup[name]), name).toEqual(buffer);
    // Exports add the plan ID to the manifest; everything else is unchanged.
    const { lineage, ...manifest } = JSON.parse(Buffer.from(backup['manifest.json']));
    expect(lineage).toMatch(/^[a-f\d-]{36}$/);
    expect(manifest).toEqual(JSON.parse(files[3].buffer));
    const plan = JSON.parse(Buffer.from(backup['plan.json']));
    const books = JSON.parse(Buffer.from(backup['books.json']));
    const { sessions } = JSON.parse(Buffer.from(backup['sessions.json']));
    expect(plan.rest_days).toHaveLength(1);
    expect(plan.stats_options.page_share).toBe(false);
    expect(books.sections[0].books[0]).toMatchObject({
      id: 'book-stable', title: 'Café 世界', baseline_schedule: { daily_target: 100 / 90 },
    });
    expect(books.sections[1].simultaneous_groups).toEqual([['first', 'companion']]);
    expect(books.planned_quarter.sections[0].books[0].id).toBe('planned-stable');
    expect(sessions['book-stable'][0].id).toBe('session-stable');
    expect(sessions['audio-stable'][0].id).toBe('audio-session');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

for (const legacy of [false, true]) test(`bundle validation matches the desktop reference for lexical integers and semantic edge cases (legacy parser: ${legacy})`, async ({ page }) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-parity-'));
  const names = ['plan.json', 'books.json', 'sessions.json', 'manifest.json'];
  try {
    writeFixtureBundle('lexical-bundle', directory);
    const original = Object.fromEntries(names.map((name) => [name, fs.readFileSync(path.join(directory, name), 'utf8')]));
    const cases = [
      ['baseline', () => {}, true],
      ['nonpadded plan dates', (v) => { const p = JSON.parse(v['plan.json']); p.start_date = '2026-7-1'; p.end_date = '2026-9-30'; v['plan.json'] = JSON.stringify(p); }, true],
      ['nonpadded reversed dates', (v) => { const p = JSON.parse(v['plan.json']); p.start_date = '2026-10-1'; p.end_date = '2026-9-30'; v['plan.json'] = JSON.stringify(p); }, false],
      ['decimal target and marker collision', (v) => { const b = JSON.parse(v['books.json']); b.sections[0].books[0].baseline_schedule = { start_date: '2026-7-1', deadline: '2026-9-30', daily_target: 2.5, __decimal_token__: '1.0' }; v['books.json'] = JSON.stringify(b); }, true],
      ['schema decimal', (v) => { v['plan.json'] = v['plan.json'].replace('"schema_version": 2', '"schema_version": 2.0'); }, false],
      ['revision exponent', (v) => { v['manifest.json'] = v['manifest.json'].replace('"revision": 1', '"revision": 1e0'); }, false],
      ['book progress decimal', (v) => { v['books.json'] = v['books.json'].replace('"pages_read": 0', '"pages_read": 0.0'); }, false],
      ...[false, true].map((decimal) => [decimal ? 'session progress decimal' : 'session progress integer', (v) => {
        const b = JSON.parse(v['books.json']); b.sections[0].books[0].current_page = 1; b.sections[0].books[0].pages_read = 1; v['books.json'] = JSON.stringify(b);
        const s = JSON.parse(v['sessions.json']); s.sessions.b = [{ id: 's', date: '2026-07-02', current_page: 1, pages_read: 1 }];
        v['sessions.json'] = JSON.stringify(s); if (decimal) v['sessions.json'] = v['sessions.json'].replace('"current_page":1', '"current_page":1.0');
      }, !decimal]),
      ...[false, true].map((conflict) => [conflict ? 'trimmed session ID conflict' : 'trimmed identical session IDs', (v) => {
        const b = JSON.parse(v['books.json']); b.sections[0].books[0].current_page = 1; b.sections[0].books[0].pages_read = 1; v['books.json'] = JSON.stringify(b);
        const s = JSON.parse(v['sessions.json']); s.sessions.b = [
          { id: 's', date: '2026-07-02', current_page: 1, pages_read: 1 },
          { id: ' s ', date: conflict ? '2026-07-03' : '2026-07-02', current_page: 1, pages_read: 1 }
        ]; v['sessions.json'] = JSON.stringify(s);
      }, !conflict]),
      ['null duration', (v) => { const b = JSON.parse(v['books.json']); const a = b.sections[2].books[0]; delete a.start_time_seconds; delete a.end_time_seconds; a.duration_seconds = null; v['books.json'] = JSON.stringify(b); }, false],
      ['date newline', (v) => { const b = JSON.parse(v['books.json']); b.sections[0].books[0].deadline_override = '2026-08-01\n'; v['books.json'] = JSON.stringify(b); }, false],
      ['empty array title', (v) => { const b = JSON.parse(v['books.json']); b.sections[0].books[0].title = []; v['books.json'] = JSON.stringify(b); }, true],
      ['blank title', (v) => { const b = JSON.parse(v['books.json']); b.sections[0].books[0].title = ' '; v['books.json'] = JSON.stringify(b); }, false],
      ['reversed baseline', (v) => { const b = JSON.parse(v['books.json']); b.sections[0].books[0].baseline_schedule = { start_date: '2026-09-01', deadline: '2026-08-01', daily_target: 1.0 }; v['books.json'] = JSON.stringify(b); }, true],
    ];
    if (legacy) await page.addInitScript(() => {
      const parse = JSON.parse;
      JSON.parse = (text, reviver) => parse(text, reviver && function (key, value) { return reviver.call(this, key, value); });
    });
    await page.goto('./');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    let stored = null;
    for (const [label, mutate, accepted] of cases) {
      const values = { ...original };
      mutate(values);
      if (label !== 'baseline') expect(values, `${label} must change the raw input`).not.toEqual(original);
      const manifest = JSON.parse(values['manifest.json']);
      for (const name of names.slice(0, 3)) manifest.files[name] = createHash('sha256').update(values[name]).digest('hex');
      // Preserve the raw manifest token under test.
      if (label !== 'revision exponent') values['manifest.json'] = JSON.stringify(manifest);
      await page.getByLabel('Bundle files').setInputFiles(names.map((name) => ({ name, mimeType: 'application/json', buffer: Buffer.from(values[name]) })));
      if (accepted) {
        await confirmBundleImport(page);
      } else {
        await page.getByRole('button', { name: 'Import bundle' }).click();
        await expect(page.getByTestId('bundle-status'), label).toHaveText(/^Bundle could not be imported: .+$/);
      }
      const current = await page.evaluate(() => localStorage.getItem('reading-plan-bundle-v1'));
      if (accepted) {
        expect(JSON.parse(current), label).toEqual({
          ...Object.fromEntries(names.map((name) => [name, Buffer.from(values[name]).toString('base64')])),
          lineage: expect.stringMatching(/^[a-f\d-]{36}$/),
        });
      } else expect(current, label).toBe(stored);
      stored = current;
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
