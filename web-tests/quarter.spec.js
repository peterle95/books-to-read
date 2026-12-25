const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { writeFixtureBundle, setFixtureTime } = require('./fixture-bundle');
const { rollover } = require('./fixtures/desktop-oracles.json');

const section = (label, books, groups = []) => ({ label, baseline_needs_recalculation: false, simultaneous_groups: groups, books });
const page = (id, title, start, end, current) => ({
  id, number: 1, title, baseline_schedule: null, deadline_override: null, start_date_override: null, target_completed_date: null,
  start_page: start, end_page: end, current_page: current, pages: end - start + 1,
  pages_read: current == null ? 0 : current - start + 1,
});
const audio = (id, title, duration, current) => ({
  id, number: 1, title, baseline_schedule: null, deadline_override: null, start_date_override: null, target_completed_date: null,
  start_time_seconds: 0, end_time_seconds: duration, current_time_seconds: current,
  duration_seconds: duration, time_listened_seconds: current, remaining_time_seconds: duration - current,
});
const plannedBook = (id, title, start, end) => page(id, title, start, end, null);
const plannedAudio = (id, title, duration) => ({
  ...audio(id, title, duration, null),
  current_time_seconds: null,
  time_listened_seconds: 0,
  remaining_time_seconds: null,
});
const bundle = (sections, planned) => ({ schema_version: 2, sections, planned_quarter: planned });
const plannedQuarter = (start, sections) => ({ start_date: start, sections });

const activationCases = [
  {
    name: 'unfinished books carry forward, finished books leave, groups shrink',
    today: '2026-10-01', restDays: [],
    books: bundle([
      section('Physical books', [
        page('finished', 'Finished', 1, 20, 20),
        page('ongoing', 'Ongoing', 1, 100, 40),
        page('companion', 'Companion', 1, 60, null),
      ], [['finished', 'ongoing']]),
      section('Digital books', []),
      section('Audiobooks', [audio('audio', 'Audio', 3600, 1200)]),
    ], plannedQuarter('2026-10-01', [
      section('Physical books', [plannedBook('next-story', 'Next story', 1, 80)]),
      section('Digital books', [plannedBook('next-digital', 'Next digital', 1, 40)]),
      section('Audiobooks', [plannedAudio('next-audio', 'Next audio', 600)]),
    ])),
  },
  {
    name: 'late launch activates the quarter containing today',
    today: '2027-02-12', restDays: [],
    books: bundle([
      section('Physical books', [page('done', 'Done', 1, 20, 20)]),
      section('Digital books', [page('left', 'Left', 1, 50, 10)]),
      section('Audiobooks', []),
    ], plannedQuarter('2026-10-01', [
      section('Physical books', [plannedBook('next', 'Next', 1, 100)]),
      section('Digital books', []),
      section('Audiobooks', []),
    ])),
  },
  {
    name: 'the quarter has not started yet',
    today: '2026-09-30', restDays: [],
    books: bundle([
      section('Physical books', [page('ongoing', 'Ongoing', 1, 100, 40)]),
      section('Digital books', []),
      section('Audiobooks', []),
    ], plannedQuarter('2026-10-01', [
      section('Physical books', [plannedBook('next', 'Next', 1, 100)]),
      section('Digital books', []),
      section('Audiobooks', []),
    ])),
  },
  {
    name: 'rest days reduce the recalculated baseline without moving its dates',
    today: '2028-01-01', restDays: [{ start_date: '2028-02-01', end_date: '2028-02-05' }],
    books: bundle([
      section('Physical books', [page('ongoing', 'Ongoing', 1, 100, 25)]),
      section('Digital books', []),
      section('Audiobooks', [audio('audio', 'Audio', 7200, 0)]),
    ], plannedQuarter('2028-01-01', [
      section('Physical books', [plannedBook('next', 'Next', 1, 80)]),
      section('Digital books', []),
      section('Audiobooks', []),
    ])),
  },
  {
    name: 'a plan with only finished work keeps the planned books',
    today: '2026-07-01', restDays: [],
    books: bundle([
      section('Physical books', [page('done', 'Done', 1, 10, 10)]),
      section('Digital books', []),
      section('Audiobooks', []),
    ], plannedQuarter('2026-07-01', [
      section('Physical books', [plannedBook('one', 'One', 1, 30), plannedBook('two', 'Two', 1, 30)]),
      section('Digital books', []),
      section('Audiobooks', []),
    ])),
  },
];

test('retained quarter activation carries position without copying sessions or counting carried work', async ({ page }) => {
  await page.goto('./?test-plan-history=1');
  const actual = await page.evaluate(({ books, today }) => {
    books.sections[0].books.find(book => book.id === 'ongoing').page_density = 'light';
    books.planned_quarter.sections[0].books[0].page_density = 'dense';
    const next = window.ReadingQuarter.activate(books, today, { retainHistory: true });
    const paper = next.sections[0].books[0], sound = next.sections[2].books[0];
    const queued = next.sections[0].books.find(book => book.id === 'next-story');
    const activated = [paper, queued].map(({ page_density, current_page, pages_read }) => ({ page_density, current_page, pages_read }));
    const paperSessions = next.sessions[paper.id], audioSessions = next.sessions[sound.id];
    const paperStart = paperSessions.length, audioStart = audioSessions.length;
    paperSessions.push({ id: 'later-page', date: today, current_page: 45 });
    audioSessions.push({ id: 'later-audio', date: today, remaining_time_seconds: 2100 });
    window.recalculateReadingHistory(paper, paperSessions, 'Physical books');
    window.recalculateReadingHistory(sound, audioSessions, 'Audiobooks');
    const amounts = [paperSessions[0].pages_read, audioSessions[0].time_listened_seconds];
    paperSessions[0].deleted = audioSessions[0].deleted = true;
    window.recalculateReadingHistory(paper, paperSessions, 'Physical books');
    window.recalculateReadingHistory(sound, audioSessions, 'Audiobooks');
    return { activated, paperStart, audioStart, amounts, positions: [paper.current_page, sound.current_time_seconds] };
  }, activationCases[0]);
  expect(actual).toEqual({
    activated: [
      { page_density: 'light', current_page: 40, pages_read: 40 },
      { page_density: 'dense', current_page: null, pages_read: 0 },
    ],
    paperStart: 0, audioStart: 0, amounts: [5, 300], positions: [40, 1200],
  });
});

test('quarter rollover agrees with the desktop calculation model', async ({ page }) => {
  await page.goto('./');
  for (const item of activationCases) {
    const actual = await page.evaluate((payload) => {
      const result = window.ReadingQuarter.activate(payload.books, payload.today);
      if (!result) return null;
      const sections = window.ReadingSchedule.sectionsFromBooksFile({ sections: result.sections });
      const baselines = window.ReadingSchedule.calculateBaselines(sections, result.start, result.end, payload.restDays, true);
      return {
        start: result.start,
        end: result.end,
        sections: sections.map((section) => ({
          label: section.label,
          groups: section.groups.map((group) => group.map(
            (number) => section.books.find((book) => book.number === number).id,
          )),
          books: section.books.map((book) => ({
            id: book.id,
            number: book.number,
            title: book.title,
            remaining: book.remaining,
            baseline: baselines[book.id]
              ? { startDate: baselines[book.id].startDate, deadline: baselines[book.id].deadline, dailyTarget: baselines[book.id].dailyTarget }
              : null,
          })),
        })),
      };
    }, item);
    expect(actual, item.name).toEqual(rollover[item.name]);
  }
});

const readFiles = (directory) => ['plan.json', 'books.json', 'sessions.json', 'manifest.json']
  .map((name) => ({ name, mimeType: 'application/json', buffer: fs.readFileSync(path.join(directory, name)) }));

test('the next quarter can be planned, inspected, changed and removed before it starts', async ({ page }) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-quarter-future-'));
  try {
    const dates = { future: '2027-01-01', futureEnd: '2027-03-31' };
    writeFixtureBundle('queued-quarter', directory);
    const files = readFiles(directory);

    await setFixtureTime(page);
    await page.goto('./');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByLabel('Bundle files').setInputFiles(files);
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Import bundle' }).click();
    await expect(page.locator('#source-status')).toHaveText('JSON loaded in this browser. Transfers are manual.');
    await page.getByRole('button', { name: 'Plan', exact: true }).click();
    await expect(page.locator('#planned-quarter-summary')).toContainText(`Queued: ${dates.future} to ${dates.futureEnd} — 2 books.`);
    await page.getByRole('button', { name: 'Edit next-quarter plan' }).click();
    await expect(page.locator('#quarter-dialog-heading')).toHaveText(`Next quarter — ${dates.future} to ${dates.futureEnd}`);
    await expect(page.getByLabel('Next-quarter books').locator('li')).toHaveText([
      'Physical books — Next story', 'Audiobooks — Next audio',
    ]);

    await page.locator('#quarter-dialog').getByRole('combobox', { name: 'Format', exact: true }).click();
    await page.getByRole('option', { name: 'Digital books', exact: true }).click();
    await page.locator('#quarter-title').fill('Future read');
    await page.getByLabel('Start page/time (audio: HH:MM or HH:MM:SS)').fill('1');
    await page.getByLabel('End page/time').fill('30');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByLabel('Next-quarter books').locator('li')).toHaveCount(3);

    await page.getByRole('button', { name: 'Audiobooks — Next audio', exact: true }).click();
    await page.getByRole('button', { name: 'Remove selected', exact: true }).click();
    await page.locator('#save-quarter').click();
    await expect(page.locator('#quarter-dialog')).not.toBeVisible();

    await page.reload();
    await page.getByRole('button', { name: 'Plan', exact: true }).click();
    await page.getByRole('button', { name: 'Edit next-quarter plan' }).click();
    await expect(page.locator('#quarter-dialog-heading')).toHaveText(`Next quarter — ${dates.future} to ${dates.futureEnd}`);
    await expect(page.getByLabel('Next-quarter books').locator('li')).toHaveText([
      'Physical books — Next story',
      'Digital books — Future read',
    ]);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.locator('#plan-period-dates')).not.toContainText(dates.future);

    // Queued books are stored separately from progress and reading history.
    const { plan, books, encoded } = await page.evaluate(() => readBundleFiles());
    const planned = books.planned_quarter[0];
    expect(planned.start_date).toBe(dates.future);
    expect(planned.sections.map(({ books }) => books.map(({ title }) => title))).toEqual([['Next story'], ['Future read'], []]);
    expect(planned.sections[1].books[0].current_page).toBeNull();
    expect(planned.sections[0].books[0].pages).toBe(80);
    expect(plan.rest_days).toHaveLength(1);
    expect(Buffer.from(encoded['sessions.json'], 'base64')).toEqual(files.find(({ name }) => name === 'sessions.json').buffer);

    await page.getByRole('button', { name: 'Edit next-quarter plan' }).click();
    await page.getByText('Change dates', { exact: true }).click();
    const start = page.getByLabel('Queued start date');
    const end = page.getByLabel('Queued end date');
    await page.getByRole('button', { name: 'Move to next calendar quarter' }).click();
    await expect(start).toHaveValue('2027-04-01');
    await expect(end).toHaveValue('2027-06-30');

    await start.fill('2026-09-30');
    await page.locator('#save-quarter').click();
    await expect(page.locator('#quarter-date-status')).toContainText('after the current plan ends');
    await expect(start).toBeFocused();
    await start.fill('2027-05-12');
    await end.fill('2027-05-11');
    await page.locator('#save-quarter').click();
    await expect(page.locator('#quarter-date-status')).toContainText('on or after the start date');
    expect(await page.evaluate(() => readBundleFiles().encoded)).toEqual(encoded);

    await end.fill('2027-06-09');
    await page.locator('#save-quarter').click();
    await expect(page.locator('#planned-quarter-summary')).toContainText('Queued: 2027-05-12 to 2027-06-09 — 2 books.');
    await page.reload();
    await page.getByRole('button', { name: 'Plan', exact: true }).click();
    await page.getByRole('button', { name: 'Edit next-quarter plan' }).click();
    await expect(page.locator('#quarter-dialog-heading')).toHaveText('Next quarter — 2027-05-12 to 2027-06-09');
    expect(await page.evaluate(() => readBundleFiles().books.planned_quarter)).toEqual([{
      ...planned, start_date: '2027-05-12', end_date: '2027-06-09',
    }]);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('button', { name: 'Delete queued quarter' }).click();
    await expect(page.locator('#planned-quarter-summary')).toBeHidden();
    const deleted = await page.evaluate(() => readBundleFiles().encoded);
    for (const { name, buffer } of files.filter(({ name }) => ['plan.json', 'sessions.json'].includes(name))) {
      expect(Buffer.from(deleted[name], 'base64')).toEqual(buffer);
    }
    expect(JSON.parse(Buffer.from(deleted['books.json'], 'base64')).planned_quarter).toBeNull();
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
