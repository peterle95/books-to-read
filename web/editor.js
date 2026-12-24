// Structured edits always commit a validated bundle, never a second copy of its progress.
const BOOK_FORMATS = ['Physical books', 'Digital books', 'Audiobooks'];
const BOOK_FORMAT_NAMES = { 'Physical books': 'Physical', 'Digital books': 'Digital', Audiobooks: 'Audio' };
const GROUP_COLORS = ['#3d6b4f', '#b56b3c', '#6a5a9c', '#2f6f86', '#9c4f6a'];
const bookDetail = document.querySelector('#book-detail');
const bookForm = document.querySelector('#book-form');
const bookTitle = document.querySelector('#book-title');
const bookFrom = document.querySelector('#book-from');
const bookTo = document.querySelector('#book-to');
const bookDensity = mountPageDensity(bookForm);
const bookDates = {
  start: { input: document.querySelector('#book-start-override'), calendar: {}, field: 'start_date_override', auto: 'startDate' },
  deadline: { input: document.querySelector('#book-deadline-override'), calendar: {}, field: 'deadline_override', auto: 'deadline' },
};
// The calendar keeps a reference to these options, so an empty field opens on the automatic date.
for (const date of Object.values(bookDates)) window.ReadingCalendar.attach(date.input, date.calendar);
const editorStatus = document.querySelector('#editor-status');
const detailStatus = document.querySelector('#book-detail-status');
const booksBoard = document.querySelector('#books-board');
let booksFormat = BOOK_FORMATS[0];
let arranging = null;
const openFinished = new Set();
let detail = null;
let renderTokens = {};

const isAudioFormat = (label) => String(label).trim() === 'Audiobooks';
const findSection = (current, label) => current?.books.sections.find((item) => item.label.trim() === String(label).trim());
const shortDate = (iso) => {
  if (!iso) return '';
  // parseDate returns a UTC day number.
  try { return new Date(window.ReadingSchedule.parseDate(iso) * 86400000).toLocaleDateString('en', { month: 'short', day: 'numeric', timeZone: 'UTC' }); }
  catch { return iso; }
};
const element = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'style') node.setAttribute('style', value);
    else if (key.startsWith('data-') || key.startsWith('aria-') || key === 'role') node.setAttribute(key, value);
    else node[key] = value;
  }
  node.append(...children);
  return node;
};
const bookTargets = (current, label) => {
  try { return { targets: window.ReadingSchedule.todayReading(current.plan, current.books, label) }; }
  catch (error) { return { targets: {}, error: error.message }; }
};
const bookProgress = (book, label) => window.readingBookProgress(book, isAudioFormat(label));

// Progress and title-only edits do not change what was originally scheduled.
const scheduleInputs = (section) => JSON.stringify([
  section.simultaneous_groups,
  section.books.map((book) => [book.id, book.start_page, book.end_page, book.start_time_seconds, book.end_time_seconds, book.page_density ?? 'standard']),
]);

const editorAction = async (change, status = editorStatus, { replan = false } = {}) => {
  status.textContent = '';
  editorStatus.textContent = '';
  try {
    const current = readBundleFiles();
    if (!current) throw new Error('Import a bundle first.');
    const originalSessions = JSON.stringify(current.sessions);
    const legacy = readerStorage.getItem(scheduleKey);
    // Merge legacy settings in memory; rejected edits must not migrate storage.
    if (legacy) {
      const state = scheduleState || loadSchedule(readBundleData());
      const sections = sectionsForState(readBundleData(), state);
      current.plan = { ...current.plan, start_date: state.startDate, end_date: state.endDate,
        rest_days: state.restDays.map((range) => ({ start_date: range.start, end_date: range.end })) };
      current.books.sections = current.books.sections.map((section, index) => ({
        ...section,
        baseline_needs_recalculation: state.needsRecalculation,
        simultaneous_groups: sections[index].groups.map((group) => group.map((number) => section.books[number - 1].id)),
        books: section.books.map((book) => {
          const id = String(book.id).trim(), baseline = state.baselines[id];
          return { ...book, deadline_override: state.overrides[id] || null,
            start_date_override: state.startOverrides?.[id] || null,
            baseline_schedule: baseline ? { start_date: baseline.startDate, deadline: baseline.deadline, daily_target: baseline.dailyTarget } : null };
        }),
      }));
    }
    const previousScheduleInputs = new Map(current.books.sections.map((section) => [section.label, scheduleInputs(section)]));
    change(current);
    const changedLabels = current.books.sections
      .filter((section) => scheduleInputs(section) !== previousScheduleInputs.get(section.label))
      .map((section) => section.label);
    if (changedLabels.length) current.books = withPlanBaselines(current.books, current.plan, changedLabels, { replan });
    await writeBundleFiles({ ...(legacy ? { 'plan.json': current.plan } : {}), 'books.json': current.books,
      ...(JSON.stringify(current.sessions) !== originalSessions ? { 'sessions.json': current.sessions } : {}) },
      false, undefined, changedLabels.length ? 'baseline' : null);
    if (legacy) readerStorage.removeItem(scheduleKey);
    scheduleState = null;
  } catch (error) {
    editorStatus.textContent = error.message;
    status.textContent = error.message;
    return false;
  }
  try {
    renderSchedule();
    renderQuarter();
  } catch (error) {
    editorStatus.textContent = `Unable to refresh the display: ${error.message}. Reload to view the saved change.`;
  }
  return true;
};

const normalizeBookOrder = (section) => {
  // Convert legacy numeric groups before any insertion/removal changes their meaning.
  const ids = new Set(section.books.map((book) => book.id));
  const positions = new Map(section.books.map((book, index) => [book.id, index]));
  section.simultaneous_groups = (section.simultaneous_groups || []).filter((group) =>
    group.length > 1 && group.every((id, index) => ids.has(id) && (!index || positions.get(id) === positions.get(group[index - 1]) + 1)));
  section.books.forEach((book, index) => { book.number = index + 1; });
  section.baseline_needs_recalculation = true;
};
const groupIds = (section) => {
  section.simultaneous_groups = (section.simultaneous_groups || []).map((group) => group.map((item) =>
    section.books.some((book) => book.id === item) ? item : section.books[Number(item) - 1]?.id));
};
// Unmigrated local schedule settings still decide which books are read together.
const displayGroups = (section) => {
  if (readerStorage.getItem(scheduleKey)) {
    try {
      const bundle = readBundleData();
      const saved = sectionsForState(bundle, loadSchedule(bundle)).find((item) => item.label === section.label);
      if (saved) return saved.groups.map((group) => group.map((number) => section.books[number - 1]?.id));
    } catch { /* Fall back to the bundle's groups. */ }
  }
  groupIds(section);
  return section.simultaneous_groups;
};

// Books uses Android's field syntax, not the session editor's seconds shorthand.
const parseBookField = (raw, audio) => {
  const parts = raw.trim().split(':');
  if (audio && parts.length !== 2 && parts.length !== 3) throw new Error('Time must be HH:MM or HH:MM:SS.');
  if ((!audio && parts.length !== 1) || parts.some((part) => !/^[+-]?\d+$/.test(part) || Number(part) < -2147483648 || Number(part) > 2147483647)) throw new Error(audio ? 'Start time and end time must be HH:MM or HH:MM:SS.' : 'Start page and end page must be whole numbers.');
  const [first, minutes, seconds = 0] = parts.map(Number);
  if (audio && parts.some((part) => Number(part) < 0)) throw new Error('Time cannot be negative.');
  if (audio && (minutes >= 60 || seconds >= 60)) throw new Error('Minutes and seconds must be below 60.');
  return audio ? first * 3600 + minutes * 60 + seconds : first;
};
// The planned-quarter editor reads the same fields, so it shares this parser.
window.parseBookField = parseBookField;

// Adds (at the end or before another book) or replaces one book; returns its ID.
const saveBook = (current, { label, bookId, beforeId, title: rawTitle, from: rawFrom, to: rawTo, density }) => {
  const section = findSection(current, label);
  if (!section) throw new Error('Import a bundle first.');
  groupIds(section);
  const indexOf = (id) => section.books.findIndex((item) => item.id === id);
  const existing = bookId ? section.books[indexOf(bookId)] : null;
  if (bookId && !existing) throw new Error('This book changed. Close it and choose it again.');
  const insertAt = !existing && beforeId ? indexOf(beforeId) : null;
  if (insertAt != null && insertAt < 0) throw new Error('This book changed. Close it and choose it again.');
  if (insertAt != null && section.simultaneous_groups.some((group) => group.includes(beforeId) && group[0] !== beforeId)) throw new Error('Insert before or after the simultaneous group instead.');
  const audio = isAudioFormat(section.label);
  const title = rawTitle.trim() || (existing ? existing.title : `Book ${insertAt != null ? insertAt + 1 : section.books.length + 1}`);
  const from = rawFrom.trim() ? parseBookField(rawFrom, audio) : existing ? Number(audio ? existing.start_time_seconds : existing.start_page) : audio ? 0 : 1;
  const to = !rawTo.trim() && existing ? Number(audio ? existing.end_time_seconds : existing.end_page) : parseBookField(rawTo, audio);
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from) throw new Error('Set a valid whole-number range.');
  const book = existing || window.ReadingQuarter.newBook(section.label, title, from, to, density);
  const units = window.ReadingSchedule.units(book, audio);
  const originalFrom = Number(audio ? book.start_time_seconds ?? 0 : book.start_page ?? 1);
  const originalTo = originalFrom + units.total - (audio ? 0 : 1);
  const rangeChanged = existing && (from !== originalFrom || to !== originalTo);
  if (label === BOOK_FORMATS[0] && density !== (book.page_density ?? 'standard')) {
    book.page_density = density;
    if (existing && !rangeChanged) {
      book.title = title;
      return book.id;
    }
  }
  const completed = units.completed;
  let currentPosition = completed > 0 ? originalFrom + completed - (audio ? 0 : 1)
    : (audio ? book.current_time_seconds : book.current_page) ?? null;
  const position = existing ? indexOf(existing.id) + 1 : insertAt != null ? insertAt + 1 : section.books.length + 1;
  if (!existing && section.simultaneous_groups.some((group) => {
    const positions = group.map((id) => indexOf(id) + 1);
    return position > Math.min(...positions) && position <= Math.max(...positions);
  })) throw new Error('Insert before or after the simultaneous group instead.');
  Object.assign(book, { title }, audio
    ? { start_time_seconds: from, end_time_seconds: to, duration_seconds: to - from }
    : { start_page: from, end_page: to, pages: to - from + 1 });
  if (currentPosition != null && (currentPosition < from || currentPosition > to)) currentPosition = null;
  if (audio) {
    book.current_time_seconds = currentPosition;
    book.time_listened_seconds = currentPosition == null ? 0 : currentPosition - from;
    book.remaining_time_seconds = currentPosition == null ? null : to - currentPosition;
  } else {
    book.current_page = currentPosition;
    book.pages_read = currentPosition == null ? 0 : currentPosition - from + 1;
  }
  section.books = section.books.filter((item) => item.id !== book.id);
  section.books.splice(position - 1, 0, book);
  // Android replacement drops history on either endpoint change, but keeps
  // an in-range position and target_completed_date independently of history.
  if (rangeChanged) {
    if (currentPosition != null) window.preserveReadingProgress(current.sessions, book);
    delete book.carry_position;
    current.sessions.sessions[book.id] = [];
  }
  current.sessions.sessions[book.id] ||= [];
  if (audio) {
    for (const session of current.sessions.sessions[book.id]) {
      if (session.current_time_seconds != null) session.remaining_time_seconds = to - session.current_time_seconds;
    }
  }
  window.recalculateReadingHistory(book, current.sessions.sessions[book.id], section.label);
  if (!existing || rangeChanged) normalizeBookOrder(section);
  return book.id;
};

const editorButton = (text, label, action) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = text;
  button.setAttribute('aria-label', label);
  button.addEventListener('click', action);
  return button;
};

// Lane actions were offered for the books on screen; refuse them if storage moved on.
const laneAction = async (label, change, focusKey) => {
  const saved = await editorAction((current) => {
    if (readerStorage.getItem(bundleKey) !== renderTokens.bundle || readerStorage.getItem(scheduleKey) !== renderTokens.legacy) {
      throw new Error('The plan changed. Check the list and try again.');
    }
    const section = findSection(current, label);
    if (!section) throw new Error('Import a bundle first.');
    groupIds(section);
    change(section, current);
  });
  if (!saved) window.renderEditor();
  if (focusKey) booksBoard.querySelector(`[data-focus-key="${CSS.escape(focusKey)}"]:not(:disabled)`)?.focus();
  return saved;
};
const moveBook = (label, bookId, offset) => laneAction(label, (section) => {
  const index = section.books.findIndex((book) => book.id === bookId);
  if (index < 0) throw new Error('This book changed. Check the list and try again.');
  const block = (at) => {
    const group = section.simultaneous_groups.find((ids) => ids.includes(section.books[at].id));
    return group ? [section.books.findIndex((book) => book.id === group[0]), section.books.findIndex((book) => book.id === group.at(-1))] : [at, at];
  };
  const [start, end] = block(index);
  if (offset < 0 && start === 0 || offset > 0 && end === section.books.length - 1) return;
  const [otherStart, otherEnd] = block(offset < 0 ? start - 1 : end + 1);
  const from = Math.min(start, otherStart), to = Math.max(end, otherEnd);
  const moving = section.books.slice(start, end + 1), adjacent = section.books.slice(otherStart, otherEnd + 1);
  section.books.splice(from, to - from + 1, ...(offset < 0 ? [...moving, ...adjacent] : [...adjacent, ...moving]));
  normalizeBookOrder(section);
}, `move:${bookId}:${offset}`);
// Linking joins two neighbours (and their groups); unlinking splits the group between them.
const linkBooks = (label, firstId, secondId, linked) => laneAction(label, (section) => {
  const indexOf = (id) => section.books.findIndex((book) => book.id === id);
  if (indexOf(firstId) < 0 || indexOf(secondId) !== indexOf(firstId) + 1) throw new Error('These books changed. Check the list and try again.');
  const groups = section.simultaneous_groups.map((group) => [...group]);
  const first = groups.find((group) => group.includes(firstId)), second = groups.find((group) => group.includes(secondId));
  let next;
  if (linked) {
    if (!first || first !== second) throw new Error('These books changed. Check the list and try again.');
    const at = first.indexOf(secondId);
    next = groups.flatMap((group) => group === first ? [group.slice(0, at), group.slice(at)] : [group]).filter((group) => group.length > 1);
  } else if (first && second) next = groups.filter((group) => group !== second).map((group) => group === first ? [...first, ...second] : group);
  else if (first) next = groups.map((group) => group === first ? [...group, secondId] : group);
  else if (second) next = groups.map((group) => group === second ? [firstId, ...group] : group);
  else next = [...groups, [firstId, secondId]];
  const validated = window.ReadingSchedule.validateGroups(section.books, next.map((group) => group.map((id) => indexOf(id) + 1)));
  section.simultaneous_groups = validated.map((group) => group.map((number) => section.books[number - 1].id));
  section.baseline_needs_recalculation = true;
}, `link:${firstId}`);
const clearGroups = (label) => laneAction(label, (section) => {
  section.simultaneous_groups = [];
  section.baseline_needs_recalculation = true;
}, `arrange:${label}`);

const progressRing = (percent) => {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 80 80');
  svg.setAttribute('class', 'today-ring');
  svg.setAttribute('aria-hidden', 'true');
  for (const arc of [false, true]) {
    if (arc && !percent) continue;
    const circle = document.createElementNS(ns, 'circle');
    for (const [key, value] of Object.entries({ cx: 40, cy: 40, r: 36, fill: 'none', stroke: arc ? 'currentColor' : '#a8917f88', 'stroke-width': 5.6 })) circle.setAttribute(key, value);
    if (arc) {
      circle.setAttribute('pathLength', '100');
      circle.setAttribute('stroke-dasharray', `${percent} 100`);
      circle.setAttribute('stroke-linecap', 'round');
      circle.setAttribute('transform', 'rotate(-90 40 40)');
    }
    svg.append(circle);
  }
  return svg;
};
const todayAmount = (value, audio) => audio ? value : `${value} ${value === '1' ? 'page' : 'pages'}`;
const todayGraphic = (id, className, viewBox) => {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', `#today-${id}`);
  svg.append(use);
  return svg;
};

const renderToday = (current) => {
  const today = window.ReadingSchedule.today();
  const tiles = [];
  for (const label of BOOK_FORMATS) {
    const section = findSection(current, label);
    if (!section) continue;
    const { targets } = bookTargets(current, label);
    for (const book of section.books) {
      const target = targets[book.id], progress = bookProgress(book, label);
      if (!target?.dueToday || !progress.units.remaining) continue;
      const physical = BOOK_FORMAT_NAMES[label] === 'Physical';
      const format = physical ? 'physical' : progress.audio ? 'audio' : 'digital';
      const tile = element('button', { type: 'button', class: `books-tile today-${format}`, 'data-book-id': book.id,
        'aria-label': `${book.title}: ${todayAmount(target.value, progress.audio)} today, ${BOOK_FORMAT_NAMES[label]}` },
      progressRing(progress.percent),
      element('span', { class: 'today-pages' }, element('strong', {}, target.value),
        ...(progress.audio ? [] : [element('span', {}, target.value === '1' ? 'page' : 'pages')])),
      element('span', { class: 'today-format' }, todayGraphic(physical ? 'book' : progress.audio ? 'headphones' : 'tablet', 'today-icon', '0 0 24 24'), BOOK_FORMAT_NAMES[label]),
      element('span', { class: 't' }, book.title),
      todayGraphic(physical ? 'copper' : 'teal', 'today-art today-ribbon', '0 0 280 122'));
      tile.addEventListener('click', () => openBookDetail({ label, bookId: book.id }, tile));
      tiles.push(tile);
    }
  }
  document.querySelector('#books-today-summary').textContent = `${shortDate(today)} · ${tiles.length} ${tiles.length === 1 ? 'book' : 'books'}`;
  const container = document.querySelector('#books-today-tiles');
  if (tiles.length) container.replaceChildren(...tiles);
  else container.replaceChildren(element('p', { class: 'books-today-empty' }, 'Nothing to read today.'));
};

const bookCard = (book, label, target) => {
  const { audio, units, percent } = bookProgress(book, label);
  const amount = audio ? `${window.formatReadingTime(units.remaining)} left`
    : units.completed > 0 ? `p. ${book.current_page} / ${book.end_page}` : `${units.total} ${units.total === 1 ? 'page' : 'pages'}`;
  const date = book.deadline_override
    ? element('span', { class: 'books-due' }, `due ${shortDate(book.deadline_override)}`)
    : target ? `ends ${shortDate(target.deadline)}` : '';
  const card = element('button', { type: 'button', class: 'books-card', 'data-book-id': book.id },
    element('span', { class: 't' }, book.title),
    element('span', { class: 'books-bar', 'aria-hidden': 'true' }, element('i', { style: `width:${percent}%` })),
    element('small', {}, amount, date ? ' · ' : '', date));
  card.addEventListener('click', () => openBookDetail({ label, bookId: book.id }, card));
  return card;
};

const renderTimeline = (section, label, groups, targets) => {
  const today = window.ReadingSchedule.today();
  const groupOf = (id) => groups.find((group) => group.includes(id));
  const active = section.books.filter((book) => bookProgress(book, label).units.remaining > 0);
  const blocks = [];
  for (const book of active) {
    const last = blocks.at(-1), group = groupOf(book.id);
    if (last && group && last.group === group) last.books.push(book);
    else blocks.push({ group, books: [book] });
  }
  const list = element('ol', { class: 'books-timeline' }, ...blocks.map(({ group, books }) => {
    const start = targets[books[0].id]?.startDate;
    const now = !!start && start <= today;
    const multi = books.length > 1;
    return element('li', { class: `books-node${now ? ' now' : ''}${multi ? ' multi' : ''}`,
      style: group ? `--g:${GROUP_COLORS[groups.indexOf(group) % GROUP_COLORS.length]}` : null },
    element('div', { class: 'books-when' }, now ? 'Now' : shortDate(start)),
    element('div', { class: 'books-cards' }, ...(multi ? [element('span', { class: 'books-together' }, 'Read together')] : []),
      ...books.map((book) => bookCard(book, label, targets[book.id]))));
  }));
  const add = element('button', { type: 'button', class: 'books-add', 'aria-label': `Add book to ${label}` }, '+ Add book');
  add.addEventListener('click', () => openBookDetail({ label }, add));
  const parts = [active.length ? list : element('p', { class: 'books-lane-empty' }, section.books.length ? 'Every book is finished.' : 'No books in this format yet.')];
  const finished = section.books.filter((book) => !bookProgress(book, label).units.remaining);
  if (finished.length) {
    const open = openFinished.has(label);
    const toggle = element('button', { type: 'button', class: 'book-link', 'aria-expanded': String(open) }, `${finished.length} finished`);
    toggle.addEventListener('click', () => {
      if (open) openFinished.delete(label); else openFinished.add(label);
      renderBooks(readBundleFiles());
      booksBoard.querySelector(`.books-lane[data-format="${label}"] .books-finished > button`)?.focus();
    });
    const items = open ? [element('ul', {}, ...finished.map((book) => {
      const button = element('button', { type: 'button', class: 'book-link', 'data-book-id': book.id }, `✓ ${book.title}`);
      button.addEventListener('click', () => openBookDetail({ label, bookId: book.id }, button));
      return element('li', {}, button);
    }))] : [];
    parts.push(element('div', { class: 'books-finished' }, toggle, ...items));
  }
  return { add, body: parts };
};

const renderArrange = (section, label, groups) => {
  const groupOf = (id) => groups.find((group) => group.includes(id));
  const color = (id) => groupOf(id) ? `--g:${GROUP_COLORS[groups.indexOf(groupOf(id)) % GROUP_COLORS.length]}` : null;
  const insert = (text, before) => {
    const button = element('button', { type: 'button', 'aria-label': before ? `Insert before ${before.title}` : `Add book to ${label}` }, text);
    button.addEventListener('click', () => openBookDetail({ label, beforeId: before?.id ?? null }, button));
    return button;
  };
  const clear = element('button', { type: 'button', disabled: !groups.length, 'data-focus-key': `arrange:${label}` }, 'Clear groups');
  clear.addEventListener('click', () => clearGroups(label));
  const rows = [];
  section.books.forEach((book, index) => {
    const next = section.books[index + 1];
    const group = groupOf(book.id);
    const blockStart = group ? section.books.findIndex((item) => item.id === group[0]) : index;
    const blockEnd = group ? section.books.findIndex((item) => item.id === group.at(-1)) : index;
    if (!index) rows.push(element('li', { class: 'books-between' }, insert('+ Insert here', book)));
    const done = !bookProgress(book, label).units.remaining;
    const moves = [['↑', 'up', -1, blockStart === 0], ['↓', 'down', 1, blockEnd === section.books.length - 1]].map(([text, word, offset, edge]) => {
      const button = element('button', { type: 'button', class: 'books-move', disabled: edge,
        'aria-label': `Move ${book.title} ${word}`, 'data-focus-key': `move:${book.id}:${offset}` }, text);
      button.addEventListener('click', () => moveBook(label, book.id, offset));
      return button;
    });
    rows.push(element('li', { class: `books-arrange-row${done ? ' done' : ''}`, style: color(book.id) },
      element('span', { class: 't' }, done ? `✓ ${book.title}` : book.title), ...moves));
    if (next) {
      const linked = !!group && group.includes(next.id);
      const link = element('button', { type: 'button', class: 'books-link', 'aria-pressed': String(linked),
        'aria-label': `Read ${book.title} and ${next.title} together`, 'data-focus-key': `link:${book.id}` }, linked ? '⛓ Read together' : '⛓ Read together?');
      link.addEventListener('click', () => linkBooks(label, book.id, next.id, linked));
      rows.push(element('li', { class: 'books-between', style: linked ? color(book.id) : null }, ...(linked ? [] : [insert('+ Insert', next)]), link));
    }
  });
  rows.push(element('li', { class: 'books-between' }, insert('+ Add at the end', null)));
  return { body: [element('div', { class: 'books-arrange-tools' }, clear), element('ol', { class: 'books-arrange' }, ...rows)] };
};

const renderBooks = (current) => {
  const formats = document.querySelector('#books-formats');
  const lanes = [], buttons = [];
  for (const label of BOOK_FORMATS) {
    const section = findSection(current, label);
    if (!section) continue;
    const active = section.books.filter((book) => bookProgress(book, label).units.remaining > 0).length;
    const choose = element('button', { type: 'button', 'aria-pressed': String(booksFormat === label), 'aria-label': `Show ${label}` },
      BOOK_FORMAT_NAMES[label], element('span', { class: 'books-count' }, String(active)));
    choose.addEventListener('click', () => {
      booksFormat = label;
      renderBooks(readBundleFiles());
      formats.querySelector('[aria-pressed="true"]')?.focus();
    });
    buttons.push(choose);
    const groups = displayGroups(section);
    const { targets, error } = bookTargets(current, label);
    const arrangingLane = arranging === label;
    const toggle = element('button', { type: 'button', class: 'books-arrange-toggle', 'aria-pressed': String(arrangingLane),
      'aria-label': arrangingLane ? `Done arranging ${label}` : `Arrange ${label}`, 'data-focus-key': `toggle:${label}` }, arrangingLane ? 'Done' : 'Arrange');
    toggle.addEventListener('click', () => {
      arranging = arrangingLane ? null : label;
      renderBooks(readBundleFiles());
      booksBoard.querySelector(`[data-focus-key="toggle:${label}"]`)?.focus();
    });
    const content = arrangingLane ? renderArrange(section, label, groups) : renderTimeline(section, label, groups, targets);
    lanes.push(element('section', { class: `books-lane${booksFormat === label ? ' current' : ''}`, 'data-format': label, 'aria-label': label },
      element('header', {}, element('h3', {}, label), toggle),
      ...(error ? [element('p', { class: 'books-lane-error' }, error)] : []),
      element('div', { class: 'books-lane-scroll' }, ...content.body),
      ...(content.add ? [content.add] : [])));
  }
  formats.replaceChildren(...buttons);
  booksBoard.replaceChildren(...lanes);
  renderToday(current);
};

// Book detail: every field, including the dates, applies only on Save.
const detailBook = (current) => {
  const section = findSection(current, detail.label);
  return { section, book: detail.bookId ? section?.books.find((item) => item.id === detail.bookId) : null };
};
const updateDateHints = () => {
  for (const date of Object.values(bookDates)) {
    const hint = date.input.parentElement.querySelector('.book-date-hint');
    const clear = date.input.parentElement.querySelector('.book-link');
    const filled = !!date.input.value.trim();
    hint.hidden = filled;
    clear.hidden = !filled;
    hint.textContent = date.calendar.initialDate ? `Automatic · ${shortDate(date.calendar.initialDate)}` : 'Automatic';
  }
};
const updateBookDetail = (current) => {
  if (!detail) return;
  const { section, book } = detailBook(current);
  const audio = isAudioFormat(detail.label);
  document.querySelector('#book-detail-format').textContent = detail.label;
  document.querySelector('#book-detail-title').textContent = book ? book.title : 'New book';
  document.querySelector('#book-from-label').textContent = audio ? 'Start time' : 'Start page';
  document.querySelector('#book-to-label').textContent = audio ? 'End time' : 'End page';
  bookFrom.inputMode = bookTo.inputMode = audio ? 'text' : 'numeric';
  const note = document.querySelector('#book-detail-note');
  const before = detail.beforeId && section?.books.find((item) => item.id === detail.beforeId);
  note.hidden = !!detail.bookId;
  note.textContent = before ? `Will be inserted before “${before.title}”.` : `Will be added at the end of ${detail.label}.`;
  const stats = document.querySelector('#book-detail-stats');
  const target = book && bookTargets(current, detail.label).targets[book.id];
  for (const date of Object.values(bookDates)) date.calendar.initialDate = target?.[date.auto] || undefined;
  updateDateHints();
  if (detail.bookId && !book) detailStatus.textContent = 'This book changed. Close it and choose it again.';
  if (book) {
    const progress = bookProgress(book, detail.label);
    const finished = !progress.units.remaining;
    const stat = (name, value) => element('div', {}, element('dt', {}, name), element('dd', {}, value));
    stats.replaceChildren(stat('Progress', `${progress.percent}%`),
      stat('Today', target && /[1-9]/.test(target.value) ? todayAmount(target.value, audio) : '—'),
      finished ? stat('Status', 'Finished') : stat(book.deadline_override ? 'Deadline' : 'Planned finish', shortDate(book.deadline_override || target?.deadline) || '—'));
  } else stats.replaceChildren();
  stats.hidden = !book;
  document.querySelector('#complete-book').hidden = !book || !bookProgress(book, detail.label).units.remaining;
  document.querySelector('#cancel-book').hidden = !!detail.bookId;
  document.querySelector('#save-book').textContent = detail.bookId ? 'Save' : 'Add book';
  document.querySelector('#book-delete-area').hidden = !book;
};
const showDeleteConfirm = (show, erase = false) => {
  document.querySelector('#delete-book').hidden = show;
  document.querySelector('#book-delete-confirm').hidden = !show;
  document.querySelector('#confirm-delete-book').hidden = document.querySelector('#erase-book').hidden = erase;
  document.querySelector('#confirm-erase-book').hidden = !erase;
};
const openBookDetail = ({ label, bookId = null, beforeId = null }, trigger) => {
  const current = readBundleFiles();
  const section = findSection(current, label);
  const book = bookId ? section?.books.find((item) => item.id === bookId) : null;
  if (!section || bookId && !book) { editorStatus.textContent = 'This book changed. Choose it again.'; return; }
  detail = { label: section.label.trim(), bookId, beforeId, trigger, region: trigger?.closest('#books-today-tiles') ? '#books-today-tiles' : '#books-board' };
  detailStatus.textContent = '';
  showDeleteConfirm(false);
  const audio = isAudioFormat(label);
  bookDensity.parentElement.hidden = detail.label !== BOOK_FORMATS[0];
  bookDensity.value = book?.page_density ?? 'standard';
  window.AndroidControls.syncSelect(bookDensity);
  if (book) {
    const from = Number(audio ? book.start_time_seconds ?? 0 : book.start_page ?? 1);
    const to = from + window.ReadingSchedule.units(book, audio).total - (audio ? 0 : 1);
    bookTitle.value = book.title;
    bookFrom.value = audio ? window.formatReadingTime(from) : from;
    bookTo.value = audio ? window.formatReadingTime(to) : to;
  } else {
    bookTitle.value = '';
    bookFrom.value = audio ? '0:00' : '1';
    bookTo.value = '';
  }
  for (const date of Object.values(bookDates)) window.AndroidControls.sync(date.input, book?.[date.field] || '');
  detail.initial = { title: bookTitle.value, from: String(bookFrom.value), to: String(bookTo.value), density: bookDensity.value };
  updateBookDetail(current);
  bookDetail.showModal();
  if (!book) bookTitle.focus();
};
for (const id of ['#book-detail-back', '#book-detail-close', '#cancel-book']) {
  document.querySelector(id).addEventListener('click', () => bookDetail.close());
}
bookDetail.addEventListener('close', () => {
  const closed = detail;
  detail = null;
  if (!closed) return;
  // Detail errors were mirrored to the page status; they belong to the closed dialog.
  editorStatus.textContent = '';
  const replacement = closed.bookId && document.querySelector(`${closed.region} [data-book-id="${CSS.escape(closed.bookId)}"]`);
  const visible = (node) => node?.isConnected && node.getClientRects().length;
  (visible(closed.trigger) ? closed.trigger : visible(replacement) ? replacement
    : booksBoard.querySelector('.books-lane.current .books-add') || document.querySelector('#books-today-heading'))?.focus?.();
});
// Plan replacements (CSV import, new plan) discard any open book detail and arrange mode.
const resetBook = () => {
  arranging = null;
  if (bookDetail.open) bookDetail.close();
  detailStatus.textContent = '';
};
for (const date of Object.values(bookDates)) {
  date.input.addEventListener('input', updateDateHints);
  date.input.addEventListener('change', updateDateHints);
  date.input.parentElement.querySelector('.book-link').addEventListener('click', () => {
    window.AndroidControls.sync(date.input, '');
    updateDateHints();
    date.input.focus();
  });
}
bookForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!detail) return;
  detailStatus.textContent = '';
  const values = Object.fromEntries(Object.entries(bookDates).map(([kind, date]) => [kind, date.input.value.trim()]));
  try {
    for (const value of Object.values(values)) if (value) window.AndroidControls.parseDate(value);
  } catch (error) { detailStatus.textContent = error.message; return; }
  let savedId = detail.bookId;
  const { label, bookId, beforeId } = detail;
  const editable = { title: bookTitle.value, from: bookFrom.value, to: bookTo.value, density: bookDensity.value };
  const fields = { label, bookId, beforeId, ...editable };
  // Only the dates changed: leave books.json alone so a rejected date writes nothing.
  const bookChanged = !bookId || Object.keys(editable).some((key) => editable[key] !== detail.initial[key]);
  const replan = label === BOOK_FORMATS[0] && (!bookId || editable.density !== detail.initial.density);
  if (bookChanged) {
    if (!await editorAction((current) => { savedId = saveBook(current, fields); }, detailStatus, { replan })) return;
    // A new book now exists; a second Save after a date error must not add it again.
    Object.assign(detail, { bookId: savedId, beforeId: null, initial: editable });
  } else if (!detailBook(readBundleFiles()).book) { detailStatus.textContent = 'This book changed. Close it and choose it again.'; return; }
  const saved = () => readBundleFiles()?.books.sections.flatMap((section) => section.books).find((book) => book.id === savedId);
  let pending = Object.keys(bookDates).filter((kind) => (saved()?.[bookDates[kind].field] || '') !== values[kind]);
  // One date can depend on the other, so a failed date gets a second try after the rest.
  for (let attempt = 0; attempt < 2 && pending.length; attempt++) {
    const failed = [];
    for (const kind of pending) {
      if (!await (kind === 'start' ? setStartOverride : setOverride)(savedId, values[kind], detailStatus)) failed.push(kind);
    }
    if (failed.length) {
      const message = detailStatus.textContent;
      pending = failed;
      if (attempt) detailStatus.textContent = message;
    } else pending = [];
  }
  if (pending.length) {
    const message = detailStatus.textContent;
    updateBookDetail(readBundleFiles());
    detailStatus.textContent = bookChanged ? `Book details saved. ${message}` : message;
    return;
  }
  bookDetail.close();
});
document.querySelector('#complete-book').addEventListener('click', async () => {
  const { label, bookId } = detail;
  if (await editorAction((current) => {
    const section = findSection(current, label);
    const book = section?.books.find((item) => item.id === bookId);
    if (!book) throw new Error('This book changed. Close it and choose it again.');
    const audio = isAudioFormat(section.label);
    if (!window.ReadingSchedule.units(book, audio).remaining) throw new Error('Book is already complete.');
    const end = Number(audio ? book.end_time_seconds : book.end_page);
    current.sessions.sessions[book.id] ||= [];
    current.sessions.sessions[book.id].push({ id: window.newReadingSessionId(current.sessions, book.id), date: window.ReadingSchedule.today(), ...(audio
      ? { current_time_seconds: end, remaining_time_seconds: 0 } : { current_page: end }) });
    window.recalculateReadingHistory(book, current.sessions.sessions[book.id], section.label);
  }, detailStatus)) document.querySelector('#save-book').focus();
});
const deleteTitle = () => bookTitle.defaultValue || detailBook(readBundleFiles()).book?.title;
document.querySelector('#delete-book').addEventListener('click', () => {
  document.querySelector('#book-delete-question').textContent = window.ReadingPlanHistory
    ? `Remove "${deleteTitle()}" from the current plan? Its reading sessions will be kept.`
    : `Remove "${deleteTitle()}" and its reading sessions from the current plan?`;
  showDeleteConfirm(true);
  document.querySelector('#keep-book').focus();
});
document.querySelector('#erase-book').addEventListener('click', () => {
  document.querySelector('#book-delete-question').textContent = `Delete all reading sessions and progress for "${deleteTitle()}" from every saved plan, on this device and in sync? Its baseline schedule and deadline override are kept. Backup files you already downloaded are not changed.`;
  showDeleteConfirm(true, true);
  document.querySelector('#keep-book').focus();
});
document.querySelector('#keep-book').addEventListener('click', () => {
  showDeleteConfirm(false);
  document.querySelector('#delete-book').focus();
});
// Both choices drop the book from this plan; prepare decides what happens to its data.
const removeBookWith = async (prepare) => {
  const { label, bookId } = detail;
  let markers = null;
  if (await editorAction((current) => {
    const section = findSection(current, label);
    const book = section?.books.find((item) => item.id === bookId);
    if (!book) throw new Error('This book changed. Close it and choose it again.');
    markers = prepare(current, book, section.label);
    groupIds(section);
    section.books = section.books.filter((entry) => entry.id !== book.id);
    section.simultaneous_groups = section.simultaneous_groups.map((group) => group.filter((id) => id !== book.id));
    delete current.sessions.sessions[book.id];
    normalizeBookOrder(section);
  }, detailStatus)) {
    try {
      if (markers) {
        window.rememberReadingErasures(markers);
        await window.eraseArchivedReadingBooks();
      }
    } catch (error) {
      editorStatus.textContent = `Book data could not be deleted from archived plans: ${error.message}`;
    }
    detail.bookId = null;
    bookDetail.close();
  }
};
const removeBookFromPlan = () => removeBookWith(window.retainRemovedReadingBook);
const removeBookAndData = () => removeBookWith(window.eraseRemovedReadingBook);
document.querySelector('#confirm-delete-book').addEventListener('click', removeBookFromPlan);
document.querySelector('#confirm-erase-book').addEventListener('click', removeBookAndData);

window.renderEditor = () => {
  const current = readBundleFiles();
  renderTokens = { bundle: readerStorage.getItem(bundleKey), legacy: readerStorage.getItem(scheduleKey) };
  document.querySelector('#books-empty').hidden = !!current;
  document.querySelector('#books-content').hidden = !current;
  if (current) renderBooks(current);
  else booksBoard.replaceChildren();
  if (detail && bookDetail.open) {
    if (current) updateBookDetail(current);
    else bookDetail.close();
  }
  renderHistory(current);
};

const sessionForm = document.querySelector('#session-form');
const sessionBook = document.querySelector('#session-book');
const sessionDate = document.querySelector('#session-date');
window.AndroidControls.date(sessionDate, { mode: 'text' });
window.AndroidControls.sync(sessionDate, window.ReadingSchedule.today());
const sessionPosition = document.querySelector('#session-position');
const saveSession = document.querySelector('#save-session');
const sessionMetrics = document.createElement('div');
sessionMetrics.className = 'session-metrics';
const targetLabel = document.createElement('span');
const paceLabel = document.createElement('span');
const targetCaption = document.createElement('small'), targetValue = document.createElement('strong');
const paceCaption = document.createElement('small'), paceValue = document.createElement('strong');
targetLabel.append(targetCaption, targetValue);
paceLabel.append(paceCaption, paceValue);
sessionMetrics.append(targetLabel, paceLabel, saveSession);
sessionPosition.closest('.session-field-row').after(sessionMetrics);
const isRestDay = (plan, date) => window.ReadingSchedule.availableDayCount(date, date, plan.rest_days) === 0;
const updateSessionTarget = () => {
  const current = readBundleFiles();
  const section = current?.books.sections.find((item) => item.books.some((book) => book.id === sessionBook.value));
  const book = section?.books.find((item) => item.id === sessionBook.value);
  const audio = sessionFormat === 'Audiobooks';
  const date = sessionDate.value;
  const { sessionTarget, today } = window.ReadingSchedule;
  // Android's metricColumn captions carry no punctuation.
  targetCaption.textContent = audio ? 'Target time left' : 'Target page';
  paceCaption.textContent = audio ? 'Time per day' : 'Pages per day';
  targetValue.textContent = paceValue.textContent = '-';
  let restDay = false;
  try {
    if (current && window.AndroidControls.sync(sessionDate) && date) {
      restDay = isRestDay(current.plan, date);
      if (restDay) {
        targetValue.textContent = 'Rest day';
      } else if (book) {
        const target = sessionTarget(current.plan, current.books, section.label, book.id, date, undefined, current.sessions.sessions);
        targetValue.textContent = target.value;
        paceValue.textContent = target.dailyPace;
      }
    }
  } catch { /* An invalid or unavailable date has no target. */ }
  targetCaption.hidden = paceLabel.hidden = restDay;
  sessionMetrics.dataset.completed = String(!restDay && !!book && date === today() && book.target_completed_date === date);
};
sessionBook.addEventListener('change', updateSessionTarget);
sessionDate.addEventListener('input', updateSessionTarget);
sessionDate.addEventListener('change', updateSessionTarget);
let sessionFormat = 'Physical books';
const entriesDialog = document.querySelector('#entries-dialog');
const entriesBook = document.querySelector('#entries-book');
window.AndroidControls.select(entriesBook);
const sessionFormats = document.querySelector('#session-formats');
const sessionBooks = document.querySelector('#session-books');
const sessionAll = document.querySelector('#session-all');
const positionLabel = document.querySelector('#session-position-label');
const selectSessionBook = (id) => {
  sessionBook.value = id;
  entriesBook.value = id;
  sessionFormat = readBundleFiles()?.books.sections.find((section) => section.books.some((book) => book.id === id))?.label.trim() || sessionFormat;
  renderHistory(readBundleFiles());
};
const resetSession = () => {
  window.AndroidControls.sync(sessionDate, window.ReadingSchedule.today());
  sessionPosition.value = '';
  updateSessionTarget();
};
document.querySelector('#open-entries').addEventListener('click', () => {
  entriesBook.value = sessionBook.value;
  renderHistory(readBundleFiles());
  entriesDialog.showModal();
});
document.querySelector('#close-entries').addEventListener('click', () => entriesDialog.close());
entriesBook.addEventListener('change', () => renderHistory(readBundleFiles()));
const entriesHandle = document.querySelector('.entries-handle');
let dragStart = null;
entriesHandle.addEventListener('pointerdown', (event) => { dragStart = event.clientY; entriesHandle.setPointerCapture(event.pointerId); });
entriesHandle.addEventListener('pointermove', (event) => {
  if (dragStart !== null) entriesDialog.style.transform = `translateY(${Math.max(0, event.clientY - dragStart)}px)`;
});
const endEntriesDrag = (event) => {
  if (dragStart === null) return;
  const distance = event.clientY - dragStart;
  dragStart = null;
  entriesDialog.style.transform = '';
  if (event.type === 'pointerup' && distance > 120) entriesDialog.close();
};
entriesHandle.addEventListener('pointerup', endEntriesDrag);
entriesHandle.addEventListener('pointercancel', endEntriesDrag);

// Both add and history edit resolve stable IDs against the current bundle.
const resolveSession = (current, bookId, sessionId = null) => {
  const section = current?.books.sections.find((item) => item.books.some((book) => book.id === bookId));
  if (!section) throw new Error(sessionId ? 'This book changed. Cancel and choose it again.' : 'Choose a book.');
  const book = section.books.find((item) => item.id === bookId);
  const sessions = current.sessions.sessions[book.id.trim()] ||= [];
  const chain = sessionId && window.readingSessionDetails(book, sessions, section.label);
  const existing = chain && chain.find(({ session }) => session.id.trim() === sessionId.trim());
  if (sessionId && (!existing || existing.deleted)) throw new Error('This session changed. Cancel and choose it again.');
  const audio = isAudioFormat(section.label);
  // Resolve legacy amount-only positions before editing or deleting their predecessor.
  if (existing) for (const { copies, position } of chain) {
    for (const copy of copies) copy[audio ? 'current_time_seconds' : 'current_page'] ??= position;
  }
  const end = audio ? Number(book.end_time_seconds ?? book.duration_seconds ?? book.pages) : Number(book.end_page ?? book.pages);
  return { section, book, sessions, existing, audio, end };
};
const saveReadingSession = (current, bookId, dateValue, positionValue, sessionId = null) => {
  const { section, book, sessions, existing, audio, end } = resolveSession(current, bookId, sessionId);
  window.AndroidControls.parseDate(dateValue);
  const date = dateValue;
  const position = window.parseReadingUnits(positionValue, audio);
  const today = window.ReadingSchedule.today();
  const target = !existing && date === today && !isRestDay(current.plan, date)
    ? window.ReadingSchedule.sessionTarget(current.plan, current.books, section.label, book.id, date, today, current.sessions.sessions) : null;
  const reachesTarget = target && target.units > target.completed &&
    (audio ? end - position - Number(book.start_time_seconds ?? 0) : position - Number(book.start_page ?? 1) + 1) >= target.units;
  // An import or range edit can leave progress without a session chain.
  // Carry that position forward rather than charging it to the first session.
  if (!sessions.length) {
    const { completed, remaining } = window.ReadingSchedule.units(book, audio);
    if (completed) book.carry_position = end - remaining;
  }
  const update = audio
    ? { date, current_time_seconds: end - position, remaining_time_seconds: position }
    : { date, current_page: position };
  if (existing) {
    for (const session of existing.copies) Object.assign(session, update);
  } else sessions.push({ id: window.newReadingSessionId(current.sessions, book.id), ...update });
  window.recalculateReadingHistory(book, sessions, section.label);
  if (reachesTarget) book.target_completed_date = today;
  if (existing) window.clearReadingTargetCompletion(current.plan, current.books, section.label, book, today, current.sessions.sessions);
};
sessionForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (await editorAction((current) => saveReadingSession(current, sessionBook.value, sessionDate.value, sessionPosition.value))) resetSession();
});

const entryDialog = document.querySelector('#session-entry-dialog');
const entryDate = document.querySelector('#session-entry-date');
const entryDay = session => window.ReadingSchedule.iso(window.ReadingSchedule.parseDate(session.date));
window.AndroidControls.date(entryDate, { mode: 'text' });
const entryPosition = document.querySelector('#session-entry-position');
let entryTarget = null;
const openSessionEntry = (bookId, sessionId, remove, trigger) => {
  try {
    const { existing, audio, end } = resolveSession(readBundleFiles(), bookId, sessionId);
    entryTarget = { bookId, sessionId, remove, trigger };
    document.querySelector('#session-entry-heading').textContent = remove ? 'Delete entry?' : 'Edit session';
    document.querySelector('#session-entry-fields').hidden = remove;
    document.querySelector('#session-entry-delete').hidden = !remove;
    document.querySelector('#session-entry-save').textContent = remove ? 'Delete' : 'Save';
    entryDate.disabled = entryPosition.disabled = remove;
    window.AndroidControls.sync(entryDate, entryDay(existing.session));
    entryPosition.value = audio ? window.formatReadingTime(end - existing.position) : existing.position;
    entryPosition.inputMode = audio ? 'text' : 'numeric';
    document.querySelector('#session-entry-position-label').textContent = audio ? 'Session time left' : 'Session current page';
    document.querySelector('#session-entry-status').textContent = '';
    entryDialog.showModal();
  } catch (error) { editorStatus.textContent = error.message; }
};
document.querySelector('#session-entry-cancel').addEventListener('click', () => entryDialog.close());
entryDialog.addEventListener('close', () => {
  const { trigger, sessionId, remove } = entryTarget || {};
  const replacement = [...document.querySelectorAll('#history-list button')].find((button) => button.dataset.sessionId === sessionId && button.dataset.action === (remove ? 'delete' : 'edit'));
  (trigger?.isConnected ? trigger : replacement || window.AndroidControls.syncSelect(entriesBook)).focus();
  entryTarget = null;
});
document.querySelector('#session-entry-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const { bookId, sessionId, remove } = entryTarget;
  const saved = await editorAction((current) => {
    if (!remove) return saveReadingSession(current, bookId, entryDate.value, entryPosition.value, sessionId);
    const { section, book, sessions, existing } = resolveSession(current, bookId, sessionId);
    for (const session of existing.copies) session.deleted = true;
    window.recalculateReadingHistory(book, sessions, section.label);
    window.clearReadingTargetCompletion(current.plan, current.books, section.label, book, window.ReadingSchedule.today(), current.sessions.sessions);
  }, document.querySelector('#session-entry-status'));
  if (saved) entryDialog.close();
});

const renderHistory = (current) => {
  const chosen = sessionBook.value;
  const historyBook = entriesBook.value;
  const books = (current?.books.sections || []).flatMap((section) => section.books.map((book) => ({ section, book })));
  sessionForm.hidden = false;
  sessionBook.replaceChildren(...books.map(({ section, book }) => {
    const option = document.createElement('option');
    option.value = book.id;
    option.textContent = `${section.label}: ${book.title}`;
    return option;
  }));
  if (books.some(({ book }) => book.id === chosen)) sessionBook.value = chosen;
  else if (chosen === '' && books.length && sessionFormat !== books[0].section.label.trim()) sessionBook.value = '';
  entriesBook.replaceChildren(...books.map(({ section, book }) => new Option(`${section.label} - ${book.number}. ${book.title}`, book.id)));
  entriesBook.value = books.some(({ book }) => book.id === historyBook) ? historyBook : sessionBook.value;
  window.AndroidControls.syncSelect(entriesBook);
  const format = sessionFormat;
  sessionFormats.replaceChildren(...['Physical books', 'Digital books', 'Audiobooks'].map((label, index) => {
    const button = editorButton(['Physical', 'Digital', 'Audiobooks'][index], `Choose ${label}`, () => {
      sessionFormat = label;
      sessionBook.value = '';
      renderHistory(current);
    });
    button.setAttribute('aria-pressed', String(format === label));
    return button;
  }));
  const formatBooks = books.filter(({ section }) => section.label.trim() === format);
  const showAll = sessionAll.getAttribute('aria-pressed') === 'true';
  const { readingNow, targetBaselines, today, todayReading } = window.ReadingSchedule;
  const day = today();
  let windows = {}, error;
  if (!showAll && formatBooks.length) {
    try {
      // The live plan starts on the next reading day. On a rest day, use the
      // same target windows as Charts so resting doesn't hide active books.
      windows = isRestDay(current.plan, day)
        ? targetBaselines(current.plan, formatBooks[0].section, day, current.sessions.sessions)
        : todayReading(current.plan, current.books, format, day, current.sessions.sessions);
    } catch (cause) { error = cause.message; }
  }
  const matching = formatBooks.filter(({ book }) => {
    if (showAll) return true;
    const id = book.id.trim();
    return readingNow(book, current.sessions.sessions[id], format, windows[id], day);
  });
  // Prefer a visible book; if none is in the window, keep the current metrics target.
  if (matching.length && !matching.some(({ book }) => book.id === sessionBook.value)) sessionBook.value = matching[0].book.id;
  sessionBooks.replaceChildren(...matching.map(({ book }) => {
    const button = editorButton(`${book.number}. ${book.title}`, `Choose book ${book.title}`, () => {
      selectSessionBook(book.id);
    });
    button.setAttribute('aria-pressed', String(sessionBook.value === book.id));
    return button;
  }));
  if (!formatBooks.length) sessionBooks.textContent = 'Add a book to record a reading session.';
  else if (!matching.length) sessionBooks.textContent = error || 'No books are currently in the reading window.';
  saveSession.disabled = !matching.some(({ book }) => book.id === sessionBook.value);
  positionLabel.textContent = format === 'Audiobooks' ? 'Time left' : 'Current page';
  sessionPosition.inputMode = format === 'Audiobooks' ? 'text' : 'numeric';
  updateSessionTarget();
  const history = books.find(({ book }) => book.id === entriesBook.value);
  const content = document.querySelector('#entries-content');
  if (!history) {
    const empty = document.createElement('p'); empty.textContent = 'Add a book to record reading history.';
    const list = document.querySelector('#history-list');
    list.replaceChildren();
    content.replaceChildren(empty, list);
    return;
  }
  const { section, book } = history;
  const { audio, units, percent } = bookProgress(book, section.label);
  // Keep the most recent day at the top, but show each day's chain in
  // canonical order, as in Historical data.
  const events = window.readingSessionDetails(book, current.sessions.sessions[book.id.trim()] || [], section.label)
    .filter((event) => !event.deleted);
  const recorded = (rows) => {
    const total = rows.reduce((sum, { amount }) => sum + amount, 0);
    return audio ? window.formatReadingTime(total) : total;
  };
  const summary = document.createElement('p');
  summary.textContent = `${audio ? 'Time left ' + window.formatReadingTime(units.remaining) : 'Current page ' + (book.current_page ?? book.start_page)} | ${percent}% | total recorded ${recorded(events)} | last read ${events.length ? entryDay(events.at(-1).session) : '-'}`;
  const heading = document.createElement('h3');
  heading.textContent = book.title;
  const groups = new Map();
  for (const event of events) {
    const date = entryDay(event.session);
    if (!groups.has(date)) groups.set(date, []);
    groups.get(date).push(event);
  }
  const items = [...groups].reverse().map(([date, day]) => {
    const item = document.createElement('li');
    const details = document.createElement('details');
    const previous = [...document.querySelectorAll('#history-list details')].find((entry) => entry.dataset.day === date);
    details.open = day.length === 1 || content.dataset.bookId === book.id && !!previous?.open;
    details.dataset.day = date;
    const title = document.createElement('summary');
    title.textContent = `${date} | pages read: ${recorded(day)}${day.length > 1 ? ` (${day.length} sessions)` : ''}`;
    details.append(title);
    for (const { session, position, amount } of day) {
      const row = document.createElement('div');
      const start = position - amount + (audio ? 0 : 1);
      row.append(`${audio ? 'Started at ' + window.formatReadingTime(start) : 'Started at page ' + start} | contribution ${audio ? window.formatReadingTime(amount) : amount} `);
      const actions = document.createElement('div');
      actions.className = 'history-actions';
      for (const remove of [false, true]) {
        const action = remove ? 'Delete' : 'Edit';
        const button = editorButton(action, `${action} session ${book.title} ${date}`, () => openSessionEntry(book.id, session.id, remove, button));
        button.dataset.sessionId = session.id;
        button.dataset.action = action.toLowerCase();
        actions.append(button);
      }
      row.append(actions);
      details.append(row);
    }
    item.append(details);
    return item;
  });
  if (!items.length) {
    const empty = document.createElement('p'); empty.textContent = 'No reading entries for this book yet.';
    content.replaceChildren(heading, summary, empty, document.querySelector('#history-list'));
  } else content.replaceChildren(heading, summary, document.querySelector('#history-list'));
  document.querySelector('#history-list').replaceChildren(...items);
  content.dataset.bookId = book.id;
};
sessionAll.addEventListener('click', () => {
  sessionAll.setAttribute('aria-pressed', String(sessionAll.getAttribute('aria-pressed') !== 'true'));
  renderHistory(readBundleFiles());
});

window.renderEditor();
