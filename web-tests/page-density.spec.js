const { test, expect } = require('@playwright/test');
const { fillBook, openBook, saveDetail, startAdding } = require('./books-helper');
const densityPicker = (form) => form.getByRole('combobox', { name: 'Page density', exact: true });
const pickDensity = async (choice, density) => {
  await choice.click();
  await choice.press(density[0]);
  await choice.press('Enter');
};

test('density changes the share of reading days, not the pages or simultaneous group dates', async ({ page }) => {
  await page.goto('./');
  const result = await page.evaluate(() => {
    const api = window.ReadingSchedule;
    const light = { id: 'light', pages: 100, page_density: 'light' };
    const dense = { id: 'dense', pages: 100, page_density: 'dense' };
    const start = '2026-01-01';
    const run = (books, end, { rest = [], groups = [], overrides = false } = {}) => {
      const sections = api.sectionsFromBooksFile({ sections: [{ label: 'Physical books', books, simultaneous_groups: groups }] });
      const baselines = api.calculateBaselines(sections, start, end, rest);
      return overrides ? api.applyPersistedOverrides(sections, baselines, end, start, rest) : baselines;
    };
    return {
      relaxed: run([light, dense], '2026-01-30'),
      tight: run([light, dense], '2026-01-10'),
      uniform: run([light, { ...dense, page_density: 'light' }], '2026-01-10'),
      rest: run([light, dense], '2026-01-12', { rest: [{ start: '2026-01-01', end: '2026-01-02' }] }),
      group: run([dense, { id: 'standard', pages: 50 }, { ...light, pages: 150 }], '2026-01-30', { groups: [['dense', 'standard']] }),
      overrides: run([{ ...light, start_date_override: '2026-01-09' }, { ...dense, deadline_override: '2026-01-08' }],
        '2026-01-10', { overrides: true }),
    };
  });
  expect(result.relaxed.light.deadline).toBe('2026-01-13');
  expect(result.relaxed.dense.dailyTarget).toBeCloseTo(100 / 17);
  expect(result.tight.light.deadline).toBe('2026-01-04');
  expect(result.tight.dense.dailyTarget).toBeCloseTo(100 / 6);
  expect(result.uniform.light.deadline).toBe('2026-01-05');
  expect(result.rest.light.startDate).toBe('2026-01-03');
  expect(result.rest.light.deadline).toBe('2026-01-06');
  expect(result.rest.dense.dailyTarget).toBeCloseTo(100 / 6);
  expect(result.group.dense).toMatchObject({ startDate: '2026-01-01', deadline: '2026-01-18' });
  expect(result.group.standard).toMatchObject({ startDate: '2026-01-01', deadline: '2026-01-18' });
  expect(result.group.dense.dailyTarget).toBeCloseTo(100 / 18);
  expect(result.group.standard.dailyTarget).toBeCloseTo(50 / 18);
  expect(result.overrides.light.startDate).toBe('2026-01-09');
  expect(result.overrides.dense.deadline).toBe('2026-01-08');
});

test('adding or editing physical books replans unread pages without changing sessions or completed schedules', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-01-01T12:00:00'));
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('./');
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await nav.getByRole('button', { name: 'Plan' }).click();
  await page.getByRole('button', { name: 'New plan', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New plan' });
  await dialog.getByLabel('Finish date').fill('2026-01-30');
  for (const [title, pages, density, format] of [
    ['Finished', '20', 'standard'], ['Fast', '100', 'light'], ['Slow', '100', 'standard'], ['Ebook', '50', null, 'Digital books'],
  ]) {
    await dialog.getByRole('button', { name: 'Add a book' }).click();
    const row = dialog.getByRole('group', { name: 'New book' }).last();
    const choice = densityPicker(row);
    await expect(choice).toHaveText('Standard');
    if (format) {
      await row.getByLabel('Book type').selectOption(format);
      await expect(choice).toBeHidden();
    } else await pickDensity(choice, density);
    await row.getByLabel('Book name').fill(title);
    await row.getByLabel('End page').fill(pages);
  }
  await dialog.getByRole('button', { name: 'Create plan' }).click();
  await expect(dialog).toBeHidden();
  await page.evaluate(async () => {
    const bundle = readBundleFiles();
    const section = bundle.books.sections[0];
    for (const [index, position] of [[0, 20], [1, 40]]) {
      const book = section.books[index];
      bundle.sessions.sessions[book.id] = [{ id: crypto.randomUUID(), date: '2026-01-05', current_page: position }];
      window.recalculateReadingHistory(book, bundle.sessions.sessions[book.id], section.label);
    }
    // Simulate an existing book with no stored density.
    delete section.books[2].page_density;
    await writeBundleFiles({ 'books.json': bundle.books, 'sessions.json': bundle.sessions });
  });
  const snapshot = () => page.evaluate(() => readBundleFiles());
  const before = await snapshot();
  await page.clock.setFixedTime(new Date('2026-01-21T12:00:00'));
  await nav.getByRole('button', { name: 'Books' }).click();
  await openBook(page, 'Slow');
  const choice = densityPicker(page.locator('#book-detail'));
  await expect(choice).toHaveText('Standard');
  await pickDensity(choice, 'dense');
  await saveDetail(page);
  const after = await snapshot();
  const [finished, fast, slow] = after.books.sections[0].books;
  expect(finished).toEqual(before.books.sections[0].books[0]);
  expect(fast).toMatchObject({ current_page: 40, pages_read: 40, page_density: 'light',
    baseline_schedule: { start_date: '2026-01-21', deadline: '2026-01-23', daily_target: 20 } });
  expect(slow).toMatchObject({ page_density: 'dense', baseline_schedule: { start_date: '2026-01-24', deadline: '2026-01-30' } });
  expect(slow.baseline_schedule.daily_target).toBeCloseTo(100 / 7);
  expect(after.encoded['sessions.json']).toBe(before.encoded['sessions.json']);
  expect(after.books.sections[1]).toEqual(before.books.sections[1]);
  expect(after.books.sections[1].books[0]).not.toHaveProperty('page_density');

  await startAdding(page, 'Physical books');
  await expect(choice).toHaveText('Standard');
  await pickDensity(choice, 'light');
  await fillBook(page, { title: 'Added', to: '100' });
  await saveDetail(page);
  const added = await snapshot();
  const books = added.books.sections[0].books;
  expect(books[0]).toEqual(finished);
  expect(books[1].baseline_schedule.start_date).toBe('2026-01-21');
  expect(books[3]).toMatchObject({ page_density: 'light', baseline_schedule: { deadline: '2026-01-30' } });
  expect(added.sessions.sessions).toEqual({ ...after.sessions.sessions, [books[3].id]: [] });
  await openBook(page, 'Ebook');
  await expect(choice).toBeHidden();
});

test('sync combines independent density changes and recalculates a matching baseline', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-01-03T12:00:00'));
  await page.goto('./');
  const result = await page.evaluate(async () => {
    const plan = { schema_version: 2, start_date: '2026-01-01', end_date: '2026-01-10', end_label: 'Target finish date' };
    const sections = ReadingQuarter.blankSections();
    sections[0].books = ['First', 'Second'].map((title, index) => ({
      ...ReadingQuarter.newBook(sections[0].label, title, 1, 100), number: index + 1,
    }));
    await writeBundleFiles({
      'plan.json': plan,
      'books.json': withPlanBaselines({ schema_version: 2, sections }, plan),
      'sessions.json': { schema_version: 2, sessions: Object.fromEntries(sections[0].books.map(book => [book.id, []])) },
    });
    const base = readBundleFiles();
    const branch = async (index, density) => {
      const books = structuredClone(base.books);
      books.sections[0].books[index].page_density = density;
      const updated = withPlanBaselines(books, plan, ['Physical books'], { replan: true });
      return { lineage: base.encoded.lineage, ...await encodeBundleChanges(base, { 'books.json': updated }) };
    };
    const { conflicts, snapshot } = await mergeReadingSnapshots(base.encoded,
      await branch(0, 'light'), await branch(1, 'dense'), new Map());
    return { conflicts, books: readBundleFiles(snapshot).books.sections[0].books };
  });
  expect(result.conflicts).toEqual([]);
  expect(result.books[0]).toMatchObject({ page_density: 'light', baseline_schedule: { start_date: '2026-01-03', deadline: '2026-01-05' } });
  expect(result.books[1]).toMatchObject({ page_density: 'dense', baseline_schedule: { start_date: '2026-01-06', deadline: '2026-01-10', daily_target: 20 } });
});
