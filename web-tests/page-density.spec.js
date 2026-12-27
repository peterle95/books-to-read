const { test, expect } = require('@playwright/test');
const { addBook, fillBook, openBook, saveDetail, startAdding } = require('./books-helper');
const { logPage } = require('./bundle-helper');
const { chooseDate } = require('./calendar-helper');
const { toggleChartAll } = require('./chart-menu-helpers');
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

test('physical baselines allocate only reading days, with or without mixed densities', async ({ page }) => {
  await page.goto('./');
  const result = await page.evaluate(() => {
    const api = window.ReadingSchedule;
    const standard = { id: 'first', pages: 100, page_density: 'standard' };
    const second = { id: 'second', pages: 100, page_density: 'standard' };
    const run = (books) => {
      const sections = api.sectionsFromBooksFile({ sections: [{ label: 'Physical books', books }] });
      return api.calculateBaselines(sections, '2026-01-01', '2026-01-10', [{ start: '2026-01-07', end: '2026-01-10' }]);
    };
    return {
      standard: run([standard, second]),
      missing: run([{ id: 'first', pages: 100 }, second]),
      mixed: run([{ ...standard, page_density: 'dense' }, second]),
    };
  });
  const uniform = {
    first: { startDate: '2026-01-01', deadline: '2026-01-03', dailyTarget: 100 / 3 },
    second: { startDate: '2026-01-04', deadline: '2026-01-06', dailyTarget: 100 / 3 },
  };
  expect(result.standard).toEqual(uniform);
  expect(result.missing).toEqual(uniform);
  expect(result.mixed).toEqual({
    first: { startDate: '2026-01-01', deadline: '2026-01-04', dailyTarget: 25 },
    second: { startDate: '2026-01-05', deadline: '2026-01-06', dailyTarget: 50 },
  });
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

async function installPaperPlan(page, { from = 1, to = 100, position, positionDate = '2026-01-20', future, end = '2026-01-30', rest = [] }) {
  await page.clock.setFixedTime(new Date('2026-01-21T12:00:00'));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./');
  await page.evaluate(async ({ from, to, position, positionDate, future, end, rest }) => {
    const plan = { schema_version: 2, start_date: '2026-01-01', end_date: end, end_label: 'Target finish date', rest_days: rest };
    const sections = ReadingQuarter.blankSections();
    const book = { ...ReadingQuarter.newBook(sections[0].label, 'Paper', from, to), id: 'paper' };
    sections[0].books = [book];
    const history = position == null ? [] : [{ id: 'before', date: positionDate, current_page: position }];
    if (future) history.push({ id: 'future', date: '2026-01-22', current_page: future });
    recalculateReadingHistory(book, history, sections[0].label);
    await writeBundleFiles({
      'plan.json': plan,
      'books.json': withPlanBaselines({ schema_version: 2, sections }, plan),
      'sessions.json': { schema_version: 2, sessions: { paper: history } },
    });
  }, { from, to, position, positionDate, future, end, rest });
  await page.reload();
}

test('adding a physical book replans unread pages without counting future sessions', async ({ page }) => {
  await installPaperPlan(page, { position: 30, positionDate: '2026-01-21', future: 100 });
  const snapshot = () => page.evaluate(() => readBundleFiles());
  const before = await snapshot();
  await page.getByRole('button', { name: 'Books', exact: true }).click();
  await addBook(page, 'Physical books', { title: 'Added', to: '70' });
  const after = await snapshot();
  expect(after.books.sections[0].books.map(book => book.baseline_schedule)).toMatchObject([
    { start_date: '2026-01-21', deadline: '2026-01-25', daily_target: 14 },
    { start_date: '2026-01-26', deadline: '2026-01-30', daily_target: 14 },
  ]);
  expect(after.books.sections[0].books[0]).toMatchObject({ current_page: 100, pages_read: 100 });
  expect(after.sessions.sessions.paper).toEqual(before.sessions.sessions.paper);
});

test('combined density replans keep the completed book baseline in either sync direction', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-01-21T12:00:00'));
  await page.goto('./');
  const result = await page.evaluate(async () => {
    const plan = { schema_version: 2, start_date: '2026-01-01', end_date: '2026-01-30', end_label: 'Target finish date' };
    const sections = ReadingQuarter.blankSections();
    sections[0].books = ['A', 'B', 'C'].map((id, index) => ({
      ...ReadingQuarter.newBook(sections[0].label, id, 1, 100), id, number: index + 1,
    }));
    const history = { schema_version: 2, sessions: {
      A: [{ id: 'A-first', date: '2026-01-20', current_page: 30 }],
      B: [{ id: 'B-first', date: '2026-01-21', current_page: 20 }], C: [],
    } };
    for (const book of sections[0].books) recalculateReadingHistory(book, history.sessions[book.id], sections[0].label);
    await writeBundleFiles({ 'plan.json': plan,
      'books.json': withPlanBaselines({ schema_version: 2, sections }, plan), 'sessions.json': history });
    const base = readBundleFiles();
    const branch = async (changed, density, finished, date, { deadline, start, source = base } = {}) => {
      const { books, sessions } = structuredClone(source);
      const section = books.sections[0];
      if (changed) section.books.find(book => book.id === changed).page_density = density;
      if (deadline) section.books[0].deadline_override = deadline;
      if (finished) {
        const rows = sessions.sessions[finished];
        rows.push({ id: `${finished}-last`, date, current_page: 100 });
        recalculateReadingHistory(section.books.find(book => book.id === finished), rows, section.label);
      }
      const updated = changed ? withPlanBaselines(books, plan, ['Physical books'], { replan: true, sessionsByBook: sessions.sessions }) : books;
      if (start) {
        const a = updated.sections[0].books[0];
        a.start_date_override = start;
        Object.assign(a.baseline_schedule, { start_date: start, daily_target: 0 });
      }
      if (deadline === null) {
        const api = window.ReadingSchedule;
        const [physical] = api.sectionsFromBooksFile(updated);
        const baselines = api.stateFromBundle(plan, updated).baselines;
        const a = updated.sections[0].books[0];
        api.applyDeadlineOverride(physical, baselines, physical.books[0], null, plan.end_date, api.today(), []);
        a.deadline_override = null;
        a.baseline_schedule = api.serializeBaseline(baselines.A);
      }
      return { lineage: source.encoded.lineage, ...await encodeBundleChanges(source, { 'books.json': updated, 'sessions.json': sessions }) };
    };
    const completed = await branch('B', 'light', 'A', '2026-01-21');
    const unfinished = await branch('C', 'dense', 'B', '2026-01-22');
    const overridden = await branch('C', 'dense', 'B', '2026-01-22', { deadline: '2026-01-26' });
    const pinned = await branch('B', 'light', 'A', '2026-01-21', { start: '2026-01-06' });
    const densityOnly = await branch('B', 'light', 'B', '2026-01-22');
    const completionOnly = await branch(null, null, 'A', '2026-01-21');
    const completedBase = readBundleFiles(completionOnly);
    const densityAfterCompletion = await branch('B', 'light', null, null, { source: completedBase });
    const recalculatedBooks = structuredClone(completedBase.books);
    recalculatedBooks.sections[0].books[0].baseline_schedule = { start_date: '2026-01-21', deadline: '2026-01-30', daily_target: 10 };
    const recalculated = { lineage: completionOnly.lineage, ...await encodeBundleChanges(completedBase, { 'books.json': recalculatedBooks }) };
    const manualBooks = structuredClone(base.books);
    manualBooks.sections[0].books[0].deadline_override = '2026-01-25';
    const manualBase = readBundleFiles({ lineage: base.encoded.lineage, ...await encodeBundleChanges(base, {
      'books.json': withPlanBaselines(manualBooks, plan),
    }) });
    const completedWithManual = await branch('B', 'light', 'A', '2026-01-21', { source: manualBase });
    const cleared = await branch('C', 'dense', 'B', '2026-01-22', { deadline: null, source: manualBase });
    const results = { ordinary: [], manual: [], combined: [], matching: [], cleared: [], recalculated: [] };
    for (const [key, left, right, origin = base.encoded] of [
      ['ordinary', completed, unfinished], ['manual', completed, overridden], ['combined', pinned, overridden],
      ['matching', completionOnly, densityOnly], ['cleared', completedWithManual, cleared, manualBase.encoded],
      ['recalculated', densityAfterCompletion, recalculated, completionOnly],
    ]) {
      for (const branches of [[left, right], [right, left]]) {
        const { conflicts, snapshot } = await mergeReadingSnapshots(origin, ...branches, new Map());
        const merged = readBundleFiles(snapshot);
        results[key].push({ conflicts, books: merged.books.sections[0].books, sessions: merged.sessions.sessions });
      }
    }
    return results;
  });
  for (const { books, sessions, conflicts } of result.ordinary) {
    expect(conflicts).toEqual([]);
    expect.soft(books[0]).toMatchObject({ current_page: 100, baseline_schedule: { start_date: '2026-01-01', deadline: '2026-01-10', daily_target: 10 } });
    expect.soft(books[1]).toMatchObject({ current_page: 100, page_density: 'light',
      baseline_schedule: { start_date: '2026-01-21', deadline: '2026-01-24', daily_target: 20 } });
    expect.soft(books[2]).toMatchObject({ page_density: 'dense', baseline_schedule: { start_date: '2026-01-25', deadline: '2026-01-30' } });
    expect(sessions.B.at(-1)).toMatchObject({ date: '2026-01-22', current_page: 100, pages_read: 80 });
  }
  for (const { books, conflicts } of result.manual) {
    expect(conflicts).toEqual([]);
    expect(books[0]).toMatchObject({ current_page: 100, deadline_override: '2026-01-26',
      baseline_schedule: { deadline: '2026-01-26' } });
  }
  for (const { books, conflicts } of result.combined) {
    expect(conflicts).toEqual([]);
    expect(books[0]).toMatchObject({ current_page: 100, start_date_override: '2026-01-06', deadline_override: '2026-01-26',
      baseline_schedule: { start_date: '2026-01-06', deadline: '2026-01-26' } });
  }
  for (const { books, conflicts } of result.matching) {
    expect(conflicts).toEqual([]);
    expect.soft(books[0]).toMatchObject({ current_page: 100, baseline_schedule: { start_date: '2026-01-01', deadline: '2026-01-10', daily_target: 10 } });
    expect(books[1].baseline_schedule).toMatchObject({ start_date: '2026-01-25', deadline: '2026-01-26', daily_target: 40 });
    expect(books[2].baseline_schedule).toMatchObject({ start_date: '2026-01-27', deadline: '2026-01-30', daily_target: 25 });
  }
  for (const { books, conflicts } of result.cleared) {
    expect(conflicts).toEqual([]);
    expect.soft(books[0]).toMatchObject({ current_page: 100, deadline_override: null, baseline_schedule: { deadline: '2026-01-30' } });
  }
  for (const { books, conflicts } of result.recalculated) {
    expect(conflicts).toEqual([]);
    expect(books[0].baseline_schedule).toEqual({ start_date: '2026-01-21', deadline: '2026-01-30', daily_target: 10 });
  }
});

test('a pinned rest-day start extends an earlier automatic deadline to a reading day only within the plan', async ({ page }) => {
  await page.goto('./');
  const result = await page.evaluate(() => {
    const api = window.ReadingSchedule, today = '2026-01-21', pinned = '2026-01-26';
    const run = (restEnd, manual) => {
      const [section] = api.sectionsFromBooksFile({ sections: [{ label: 'Physical books', books: [
        { id: 'pinned', start_page: 1, end_page: 20, page_density: 'light', start_date_override: pinned, deadline_override: manual },
        { id: 'next', start_page: 1, end_page: 200, page_density: 'dense' },
      ] }] });
      const end = '2026-01-30', rest = [{ start: pinned, end: restEnd }];
      const baselines = api.calculateBaselines([section], today, end, rest, true);
      return api.applyPersistedOverrides([section], baselines, end, today, rest).pinned;
    };
    return [run(pinned), run('2026-01-30'), run(pinned, pinned)];
  });
  expect(result).toEqual([
    { startDate: '2026-01-26', deadline: '2026-01-27', dailyTarget: 20 },
    { startDate: '2026-01-26', deadline: '2026-01-26', dailyTarget: 0 },
    { startDate: '2026-01-26', deadline: '2026-01-26', dailyTarget: 0 },
  ]);
});

async function showOriginalLine(page) {
  await page.locator('.chart-line-picker summary').click();
  await page.getByRole('button', { name: 'Original plan', exact: true }).click();
  await page.keyboard.press('Escape');
}

test('Original plan starts at the frozen replan position and holds it across rest and later reading', async ({ page }) => {
  await installPaperPlan(page, { from: 8, to: 107, position: 67, end: '2026-01-31',
    rest: [{ start_date: '2026-01-22', end_date: '2026-01-22' }] });
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await nav.getByRole('button', { name: 'Books', exact: true }).click();
  await openBook(page, 'Paper');
  await pickDensity(densityPicker(page.locator('#book-detail')), 'dense');
  await saveDetail(page);
  const baseline = () => page.evaluate(() => readBundleFiles().books.sections[0].books[0].baseline_schedule);
  const saved = await baseline();
  expect(saved).toMatchObject({ start_date: '2026-01-21', deadline: '2026-01-31', daily_target: 4 });

  const svg = page.locator('#charts svg'), readout = svg.locator('.chart-day-readout');
  const inspect = async (day) => {
    const x = await svg.locator('[data-series="actual"]').evaluate((line, index) => line.points[index].x, day - 20);
    await svg.click({ position: { x, y: 100 } });
  };
  const showOriginal = async () => {
    await nav.getByRole('button', { name: 'Charts', exact: true }).click();
    await showOriginalLine(page);
  };
  await showOriginal();
  await inspect(21);
  await expect(readout).toContainText('Plan 71');
  await inspect(22);
  await expect(readout).toContainText('Plan 71');
  await inspect(20);
  await expect(readout).toContainText('Jan 20');
  await expect(readout).not.toContainText('Plan');
  expect(saved.opening_pages).toBe(60);

  await page.clock.setFixedTime(new Date('2026-01-23T12:00:00'));
  await nav.getByRole('button', { name: 'Session', exact: true }).click();
  await page.locator('#session-date').fill('2026-01-23');
  await logPage(page, '75');
  await nav.getByRole('button', { name: 'Books', exact: true }).click();
  await openBook(page, 'Paper');
  await fillBook(page, { title: 'Renamed' });
  await saveDetail(page);
  expect(await baseline()).toEqual(saved);
  await page.reload();
  await showOriginal();
  await inspect(21);
  await expect(readout).toContainText('Plan 71');
  await inspect(23);
  await expect(readout).toContainText('Plan 75');
});

for (const kind of ['Deadline', 'Start date']) {
  test(`${kind} override refreshes the Original plan opening after a density replan`, async ({ page }) => {
    await installPaperPlan(page, { from: 8, to: 107, position: 67, end: '2026-01-31' });
    const nav = page.getByRole('navigation', { name: 'Main navigation' });
    await nav.getByRole('button', { name: 'Books', exact: true }).click();
    await openBook(page, 'Paper');
    await pickDensity(densityPicker(page.locator('#book-detail')), 'dense');
    await saveDetail(page);
    if (kind === 'Start date') {
      await page.clock.setFixedTime(new Date('2026-01-22T12:00:00'));
      await nav.getByRole('button', { name: 'Session', exact: true }).click();
      await page.locator('#session-date').fill('2026-01-22');
      await logPage(page, '75');
      await nav.getByRole('button', { name: 'Books', exact: true }).click();
    }
    await openBook(page, 'Paper');
    await chooseDate(page, page.getByLabel(`${kind} override`, { exact: true }), kind === 'Deadline' ? '2026-01-25' : '2026-01-23');
    await saveDetail(page);
    await nav.getByRole('button', { name: 'Charts', exact: true }).click();
    if (kind === 'Start date') {
      await toggleChartAll(page);
      await page.keyboard.press('Escape');
    }
    await showOriginalLine(page);
    const svg = page.locator('#charts svg');
    const x = await svg.locator('[data-series="actual"]').evaluate((line, index) => line.points[index].x, kind === 'Deadline' ? 1 : 3);
    await svg.click({ position: { x, y: 100 } });
    await expect(svg.locator('.chart-day-readout')).toContainText(kind === 'Deadline' ? 'Plan 75' : 'Plan 79');
    const opening = await page.evaluate(() => readBundleFiles().books.sections[0].books[0].baseline_schedule.opening_pages);
    expect(opening).toBe(kind === 'Deadline' ? 60 : 68);
  });
}

test('a deadline override refreshes a zero opening from an unread density replan', async ({ page }) => {
  await installPaperPlan(page, {});
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  const baseline = () => page.evaluate(() => readBundleFiles().books.sections[0].books[0].baseline_schedule);
  expect(await baseline()).not.toHaveProperty('opening_pages');
  await nav.getByRole('button', { name: 'Books', exact: true }).click();
  await openBook(page, 'Paper');
  await pickDensity(densityPicker(page.locator('#book-detail')), 'dense');
  await saveDetail(page);
  expect.soft(await baseline()).toHaveProperty('opening_pages', 0);

  await page.clock.setFixedTime(new Date('2026-01-22T12:00:00'));
  await nav.getByRole('button', { name: 'Session', exact: true }).click();
  await page.locator('#session-date').fill('2026-01-22');
  await logPage(page, '20');
  await nav.getByRole('button', { name: 'Books', exact: true }).click();
  await openBook(page, 'Paper');
  await chooseDate(page, page.getByLabel('Deadline override', { exact: true }), '2026-01-25');
  await saveDetail(page);
  expect.soft(await baseline()).toMatchObject({
    start_date: '2026-01-22', deadline: '2026-01-25', daily_target: 20, opening_pages: 20,
  });

  await nav.getByRole('button', { name: 'Charts', exact: true }).click();
  await showOriginalLine(page);
  const svg = page.locator('#charts svg');
  const x = await svg.locator('[data-series="actual"]').evaluate(line => line.points[3].x);
  await svg.click({ position: { x, y: 100 } });
  await expect(svg.locator('.chart-day-readout')).toContainText('Plan 100', { timeout: 2000 });
});

test('a deadline override refreshes only the anchored baselines it recalculates in a group', async ({ page }) => {
  await page.goto('./');
  const baselines = await page.evaluate(() => {
    const schedule = window.ReadingSchedule;
    const baseline = { start_date: '2026-01-16', deadline: '2026-01-31', daily_target: 4 };
    const file = { sections: [{ label: 'Physical books', simultaneous_groups: [['a', 'b', 'c']], books: [
      { id: 'a', pages: 100, current_page: 40, baseline_schedule: { ...baseline, opening_pages: 20 } },
      { id: 'b', pages: 100, current_page: 50, baseline_schedule: { ...baseline, opening_pages: 30 } },
      { id: 'c', pages: 100, current_page: 25, baseline_schedule: baseline },
      { id: 'd', pages: 100, current_page: 60, baseline_schedule: { ...baseline, opening_pages: 45 } },
    ] }] };
    const [section] = schedule.sectionsFromBooksFile(file);
    const state = schedule.stateFromBundle({ start_date: '2026-01-16', end_date: '2026-01-31' }, file);
    schedule.applyDeadlineOverride(section, state.baselines, section.books[0], '2026-01-25', state.endDate, '2026-01-21', []);
    return state.baselines;
  });
  expect(baselines.a).toMatchObject({ deadline: '2026-01-25', dailyTarget: 12, openingPages: 40 });
  expect(baselines.b).toMatchObject({ startDate: '2026-01-21', deadline: '2026-01-31', openingPages: 50 });
  expect(baselines.c).not.toHaveProperty('openingPages');
  expect(baselines.d).toMatchObject({ startDate: '2026-01-16', dailyTarget: 4, openingPages: 45 });
});
