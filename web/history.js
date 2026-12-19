// Canonical session-chain math shared by imports and offline history edits.
window.parseReadingUnits = (text, audio) => {
  const value = String(text).trim();
  let number;
  if (/^\d+$/.test(value)) number = Number(value);
  else if (audio && /^\d+:\d{2}(?::\d{2})?$/.test(value)) {
    const [hours, minutes, seconds = 0] = value.split(':').map(Number);
    if (minutes >= 60 || seconds >= 60) throw new Error('Use HH:MM or HH:MM:SS with minutes and seconds below 60.');
    number = hours * 3600 + minutes * 60 + seconds;
  }
  if (!Number.isSafeInteger(number) || number < 0) throw new Error(audio ? 'Use whole seconds, HH:MM or HH:MM:SS.' : 'Use whole page numbers.');
  return number;
};
window.formatReadingTime = (value) => {
  const seconds = Math.max(0, Math.round(value));
  return `${Math.floor(seconds / 3600)}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
};
window.readingBookProgress = (book, audio) => {
  const units = window.ReadingSchedule.units(book, audio);
  return { audio, units, percent: Math.floor(units.completed * 100 / Math.max(1, units.total)) };
};
window.compareReadingSessions = (a, b, aPosition, bPosition) => {
  const left = a.id.trim(), right = b.id.trim();
  return window.ReadingSchedule.parseDate(a.date) - window.ReadingSchedule.parseDate(b.date)
    || aPosition - bPosition || (left < right ? -1 : left > right ? 1 : 0);
};
function readingSessionChain(book, sessions, label) {
  const audio = label.trim() === 'Audiobooks';
  const start = Number(audio ? book.start_time_seconds ?? 0 : book.start_page ?? 1);
  const end = Number(audio ? book.end_time_seconds ?? book.duration_seconds ?? book.pages : book.end_page ?? book.pages);
  const currentKey = audio ? 'current_time_seconds' : 'current_page';
  const amountKey = audio ? 'time_listened_seconds' : 'pages_read';
  const baseline = book.carry_position ?? start - (audio ? 0 : 1);
  let previousPosition = baseline;
  const positions = new Map();
  for (const session of sessions) {
    let current = audio && session.remaining_time_seconds != null ? end - session.remaining_time_seconds : session[currentKey];
    if (current == null) current = previousPosition + Number(session[amountKey] ?? session.pages ?? session.pages_read);
    positions.set(session, Number(current));
    if (!session.deleted) previousPosition = Math.max(previousPosition, Number(current));
  }
  const ordered = sessions.toSorted((a, b) => window.compareReadingSessions(a, b, positions.get(a), positions.get(b)));
  const deleted = new Set(sessions.filter((session) => session.deleted === true).map((session) => session.id.trim()));
  return { audio, start, end, baseline, currentKey, amountKey, ordered, positions, deleted };
}
// Saved snapshots can omit contributions. Derive them without repairing the snapshot.
window.readingSessionDetails = (book, sessions, label) => {
  const { ordered, positions, deleted, baseline, amountKey } = readingSessionChain(book, sessions, label);
  const seen = new Set();
  let previous = baseline;
  return ordered.flatMap((session) => {
    const id = session.id.trim();
    if (seen.has(id)) return [];
    seen.add(id); // Ignore duplicate legacy copies of the same session.
    const position = positions.get(session), removed = deleted.has(id);
    const amount = removed ? session[amountKey] ?? 0 : position - previous;
    if (!removed) previous = position;
    return [{ session, position, amount, deleted: removed }];
  });
};
window.visibleReadingSessions = (book, sessions, label) => window.readingSessionDetails(book, sessions, label)
  .filter(row => !row.deleted).map(({ session, position }) => ({ session, position }));
window.recalculateReadingHistory = (book, sessions, label, sort = true) => {
  const { audio, start, end, baseline, currentKey, amountKey, ordered, positions, deleted } = readingSessionChain(book, sessions, label);
  let previous = baseline, changed = ordered.some((session, index) => session !== sessions[index]);
  const seen = new Map();
  for (const session of ordered) {
    if (deleted.has(session.id.trim())) continue;
    const current = positions.get(session);
    const amount = seen.get(session.id.trim()) ?? current - previous;
    if (!Number.isSafeInteger(current) || current < start || current > end || amount <= 0) throw new Error('Reading sessions must advance in date order within the book range.');
    if (session[amountKey] !== amount) { session[amountKey] = amount; changed = true; }
    if (sort) {
      session[currentKey] = current;
      if (audio) session.remaining_time_seconds = end - current;
    }
    seen.set(session.id.trim(), amount);
    previous = current;
  }
  if (sort || changed) sessions.splice(0, sessions.length, ...ordered);
  // An imported book may have progress without any recorded history.
  if (sort && sessions.length) {
    const current = seen.size ? previous : book.carry_position ?? null;
    book[currentKey] = current;
    book[amountKey] = current == null ? 0 : current - start + (audio ? 0 : 1);
    if (audio) book.remaining_time_seconds = current == null ? null : end - current;
  }
  return changed;
};

window.clearReadingTargetCompletion = (plan, books, label, book, today = window.ReadingSchedule.today(), sessions = []) => {
  if (book.target_completed_date !== today) return;
  const audio = label.trim() === 'Audiobooks';
  if ((audio ? book.current_time_seconds : book.current_page) == null) {
    book.target_completed_date = null;
    return;
  }
  const target = window.ReadingSchedule.sessionTarget(plan, books, label, book.id, today, today, sessions);
  if (target.completed < target.units) book.target_completed_date = null;
};

// Forecast inputs use normalized positions, but keep the origin and baseline
// of each chain. A carried position has no date and is never a session.
window.readingSessionRows = (book, sessions, label) => {
  const { ordered, positions, deleted, baseline } = readingSessionChain(book, sessions, label);
  return ordered.map(session => ({
    id: session.id.trim(), book_id: book.id.trim(), format: label.trim(),
    date: window.ReadingSchedule.iso(window.ReadingSchedule.parseDate(session.date)),
    position: positions.get(session), start_position: baseline, deleted: deleted.has(session.id.trim()),
  }));
};

// Follow the server's upsert precedence: a tombstone wins, only the origin
// can update a position, and copies cannot claim another book's session ID.
window.overlayReadingSessionRows = (rows, bundle) => {
  const overlay = row => {
    const saved = rows.get(row.id);
    if (saved?.deleted || (saved && saved.book_id !== row.book_id)) return;
    if (!saved || saved.plan_id === bundle.lineage) rows.set(row.id, { ...row, plan_id: bundle.lineage });
    else if (row.deleted) rows.set(row.id, { ...saved, deleted: true });
  };
  for (const row of Object.values(bundle.retained || {})) overlay(row);
  for (const section of bundle.books.sections) for (const book of section.books || []) {
    for (const row of window.readingSessionRows(book, bundle.sessions[book.id.trim()] || [], section.label)) overlay(row);
  }
  return rows;
};

window.forecastReadingSessions = bundle => {
  const retained = window.ReadingPlanHistory?.retainedSessions?.(bundle.lineage);
  if (!bundle.lineage || !retained) return null;
  const rows = window.overlayReadingSessionRows(new Map(retained.map(row => [row.id, row])), bundle);
  const positions = new Map(), erased = window.erasedReadingBooks(bundle);
  return [...rows.values()].filter(row => !row.deleted && !Object.hasOwn(erased, row.book_id)).sort((a, b) =>
    window.compareReadingSessions(a, b, a.position, b.position)).map(row => {
    const key = JSON.stringify([row.plan_id, row.book_id, row.format, row.start_position]);
    const before = positions.get(key) ?? row.start_position;
    positions.set(key, Math.max(before, row.position));
    const amount = Math.max(0, row.position - before);
    return row.format === 'Audiobooks' ? { ...row, current_time_seconds: row.position, time_listened_seconds: amount }
      : { ...row, current_page: row.position, pages_read: amount };
  });
};

// Erased books keep only an ID and date: on this device and in each bundle
// that mentions them, so stale sync copies and older backups lose their data.
// Every reader and writer of the erased_books marker goes through this helper.
const erasedBooksKey = 'reading-plan-erased-books-v1';
window.erasedReadingBooks = (...files) => {
  let saved = {};
  try { saved = JSON.parse(readerStorage.getItem(erasedBooksKey)) || {}; } catch { /* Bundle markers still apply. */ }
  return Object.assign(saved, ...files.map(file => file?.erased_books));
};
window.rememberErasedReadingBooks = (markers) => {
  readerStorage.setItem(erasedBooksKey, JSON.stringify(window.erasedReadingBooks({ erased_books: markers })));
};
// Remove from this plan: keep the book's sessions as retained rows so
// forecasts and other plans still see them.
window.retainRemovedReadingBook = (current, book, label) => {
  if (!window.ReadingPlanHistory) return;
  const rows = window.readingSessionRows(book, current.sessions.sessions[book.id.trim()] || [], label);
  if (rows.length) current.sessions.retained = { ...current.sessions.retained, ...Object.fromEntries(rows.map(row => [row.id, row])) };
};
// Remove and delete book data: tombstone every known copy of the book's
// sessions (this plan and older plans) under the same session and book IDs
// the server stored, so its upsert marks those rows deleted. Returns markers.
window.eraseRemovedReadingBook = (current, book, label) => {
  const id = book.id.trim();
  const rows = window.readingSessionRows(book, current.sessions.sessions[id] || [], label)
    .concat((window.ReadingPlanHistory?.retainedSessions?.(current.encoded.lineage) || []).filter(row => row.book_id === id));
  const markers = { [id]: window.ReadingSchedule.today() };
  current.sessions.retained = { ...current.sessions.retained, ...Object.fromEntries(rows.map(row => [row.id, row])) };
  current.sessions.erased_books = { ...current.sessions.erased_books, ...markers };
  // Rewrites each retained row as a plan-less tombstone, keeping id and book_id.
  window.eraseReadingBooks(current.books, current.sessions, window.erasedReadingBooks(current.sessions));
  return markers;
};
// Clears sessions and progress (including the target_completed_date flag,
// which records that a day's target was met) but keeps the book, its range,
// baseline schedule and deadline override.
window.eraseReadingBooks = (books, file, markers = window.erasedReadingBooks(file)) => {
  const updates = {};
  const mark = id => {
    if (file.erased_books?.[id]) return;
    file.erased_books = { ...file.erased_books, [id]: markers[id] };
    updates['sessions.json'] = file;
  };
  for (const section of books.sections) for (const book of section.books || []) {
    const id = book.id.trim();
    if (!Object.hasOwn(markers, id)) continue;
    mark(id);
    const key = Object.hasOwn(file.sessions, book.id) ? book.id : id;
    if (file.sessions[key]?.length) { file.sessions[key] = []; updates['sessions.json'] = file; }
    const audio = section.label.trim() === 'Audiobooks';
    const [currentKey, amountKey] = audio ? ['current_time_seconds', 'time_listened_seconds'] : ['current_page', 'pages_read'];
    if (book[currentKey] != null || book[amountKey] || book.carry_position != null || book.target_completed_date
      || (audio && book.remaining_time_seconds != null)) {
      book[currentKey] = null;
      book[amountKey] = 0;
      if (audio) book.remaining_time_seconds = null;
      if (book.target_completed_date) book.target_completed_date = null;
      delete book.carry_position;
      updates['books.json'] = books;
    }
  }
  for (const [id, row] of Object.entries(file.retained || {})) {
    if (!Object.hasOwn(markers, row.book_id)) continue;
    mark(row.book_id);
    if (row.deleted && !row.position && !row.start_position && row.date === markers[row.book_id]) continue;
    file.retained[id] = { id, book_id: row.book_id, format: row.format, date: markers[row.book_id], position: 0, start_position: 0, deleted: true };
    updates['sessions.json'] = file;
  }
  return updates;
};
