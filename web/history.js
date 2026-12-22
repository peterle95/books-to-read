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
// Legacy copies share one contribution. A tombstone removes every copy from the chain.
function sessionContributions({ ordered, positions, deleted, baseline, amountKey }) {
  const details = new Map();
  let previous = baseline;
  for (const session of ordered) {
    const id = session.id.trim();
    const existing = details.get(id);
    if (existing) {
      existing.copies.push(session);
      continue;
    }
    const position = positions.get(session), removed = deleted.has(id);
    const amount = removed ? session[amountKey] ?? 0 : position - previous;
    if (!removed) previous = position;
    details.set(id, { session, copies: [session], position, amount, deleted: removed });
  }
  return details;
}
// Inspect saved snapshots without repairing them.
window.readingSessionDetails = (book, sessions, label) =>
  [...sessionContributions(readingSessionChain(book, sessions, label)).values()];
window.recalculateReadingHistory = (book, sessions, label, sort = true) => {
  const chain = readingSessionChain(book, sessions, label);
  const { audio, start, end, currentKey, amountKey, ordered, positions } = chain;
  const details = sessionContributions(chain);
  let current = book.carry_position ?? null, changed = ordered.some((session, index) => session !== sessions[index]);
  for (const session of ordered) {
    const { deleted, amount } = details.get(session.id.trim());
    if (deleted) continue;
    current = positions.get(session);
    if (!Number.isSafeInteger(current) || current < start || current > end || amount <= 0) throw new Error('Reading sessions must advance in date order within the book range.');
    if (session[amountKey] !== amount) { session[amountKey] = amount; changed = true; }
    if (sort) {
      session[currentKey] = current;
      if (audio) session.remaining_time_seconds = end - current;
    }
  }
  if (sort || changed) sessions.splice(0, sessions.length, ...ordered);
  // An imported book may have progress without any recorded history.
  if (sort && sessions.length) {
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
  const positions = new Map(), erased = window.readingErasures(bundle);
  return [...rows.values()].filter(row => !row.deleted && readingAfterErasure(row.id, erased[row.book_id])).sort((a, b) =>
    window.compareReadingSessions(a, b, a.position, b.position)).map(row => {
    const key = JSON.stringify([row.plan_id, row.book_id, row.format, row.start_position]);
    const before = positions.get(key) ?? row.start_position;
    positions.set(key, Math.max(before, row.position));
    const amount = Math.max(0, row.position - before);
    return row.format === 'Audiobooks' ? { ...row, current_time_seconds: row.position, time_listened_seconds: amount }
      : { ...row, current_page: row.position, pages_read: amount };
  });
};

// Schema 2 keeps the original date map. Date-only markers are generation
// zero. New deletions carry a unique event token and the tokens they've
// superseded. The calendar date cannot establish that two devices agreed.
const erasedBooksKey = 'reading-plan-erased-books-v1';
window.readingErasureMarker = (file, id) => {
  if (!Object.hasOwn(file?.erased_books || {}, id)) return null;
  const field = name => Object.hasOwn(file[name] || {}, id) ? file[name][id] : undefined;
  return {
    day: file.erased_books[id],
    version: field('erasure_versions') ?? 0,
    token: field('erasure_tokens'),
    ancestors: field('erasure_ancestors') ?? [],
  };
};
window.readingErasures = (...files) => {
  const markers = Object.create(null);
  const add = (id, { day, version = 0, token, ancestors = [] }) => {
    const saved = markers[id];
    day = window.ReadingSchedule.iso(window.ReadingSchedule.parseDate(day));
    const marker = { day, version, token, ancestors };
    if (!saved) { markers[id] = marker; return; }
    const order = day === saved.day ? Math.sign(version - saved.version) : day > saved.day ? 1 : -1;
    let conflict = order === 0 && token !== saved.token;
    if (token && saved.token) {
      const [older, newer] = order < 0 ? [marker, saved] : [saved, marker];
      conflict = token === saved.token
        ? order !== 0 || JSON.stringify(ancestors) !== JSON.stringify(saved.ancestors)
        : order === 0 || newer.ancestors[older.ancestors.length] !== older.token
          || !older.ancestors.every((ancestor, i) => newer.ancestors[i] === ancestor);
    }
    if (conflict) {
      throw Error(`Conflicting deletions for ${id} on ${day}. Keep both backups and review the reading history.`);
    }
    if (order > 0) markers[id] = marker;
  };
  let saved;
  try { saved = JSON.parse(readerStorage.getItem(erasedBooksKey)); } catch { /* Bundle markers still apply. */ }
  for (const [id, value] of Object.entries(saved || {})) {
    add(id, typeof value === 'string' ? { day: value } : value);
  }
  for (const file of files) for (const id of Object.keys(file?.erased_books || {})) {
    add(id, window.readingErasureMarker(file, id));
  }
  return markers;
};
window.erasedReadingBooks = (...files) => Object.fromEntries(
  Object.entries(window.readingErasures(...files)).map(([id, marker]) => [id, marker.day]));
window.rememberReadingErasures = (...files) => {
  if (!files.some(file => file?.erased_books)) return;
  const markers = window.readingErasures(...files);
  const saved = Object.fromEntries(Object.entries(markers).map(([id, marker]) => [id, marker.version ? marker : marker.day]));
  const value = JSON.stringify(saved);
  if (readerStorage.getItem(erasedBooksKey) !== value) readerStorage.setItem(erasedBooksKey, value);
};
// The retained-session service preserves opaque text IDs, not extra fields.
// Only a new session can attest to the erasure it follows. Never infer this
// from its reading date (which can be backdated) or stamp an imported row.
const erasureSuffix = marker => marker ? `:after:${marker.day}:${marker.version}${marker.token ? ':' + marker.token : ''}` : '';
window.newReadingSessionId = (file, id) => crypto.randomUUID() + erasureSuffix(window.readingErasures(file)[id.trim()]);
const readingAfterErasure = (id, marker) => !marker || (typeof id === 'string' && id.trim().endsWith(erasureSuffix(marker)));
// A rollover or range edit drops the session list but may keep its position.
// Keep the originating ID only when needed to distinguish this from old carry.
window.preserveReadingProgress = (file, book) => {
  const id = book.id.trim(), marker = window.readingErasures(file)[id];
  if (!marker) return;
  const origin = file.sessions[id]?.findLast(row => !row.deleted && readingAfterErasure(row.id, marker));
  if (origin) book.progress_session_id = origin.id;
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
  const markers = window.readingErasures(current.sessions), today = window.ReadingSchedule.today();
  const previous = markers[id];
  const repeat = previous && previous.day >= today;
  markers[id] = {
    day: repeat ? previous.day : today, version: repeat ? previous.version + 1 : 1, token: crypto.randomUUID(),
    ancestors: previous?.token ? [...previous.ancestors, previous.token] : [],
  };
  current.sessions.retained = { ...current.sessions.retained, ...Object.fromEntries(rows.map(row => [row.id, row])) };
  // Rewrites each retained row as a plan-less tombstone, keeping id and book_id.
  window.eraseReadingBooks(current.books, current.sessions, markers, current.plan);
  return current.sessions;
};
// Clears sessions and progress (including the target_completed_date flag,
// which records that a day's target was met) but keeps the book, its range,
// baseline schedule and deadline override.
window.eraseReadingBooks = (books, file, markers = window.readingErasures(file), plan) => {
  const updates = {};
  const mark = id => {
    const { day, version, token, ancestors } = markers[id];
    const prior = window.readingErasureMarker(file, id);
    if (prior?.day === day && prior.version === version && prior.token === token
      && JSON.stringify(prior.ancestors) === JSON.stringify(ancestors)) return;
    file.erased_books = { ...file.erased_books, [id]: day };
    if (version) file.erasure_versions = { ...file.erasure_versions, [id]: version };
    else if (file.erasure_versions) delete file.erasure_versions[id];
    if (token) file.erasure_tokens = { ...file.erasure_tokens, [id]: token };
    else if (file.erasure_tokens) delete file.erasure_tokens[id];
    if (ancestors.length) file.erasure_ancestors = { ...file.erasure_ancestors, [id]: ancestors };
    else if (file.erasure_ancestors) delete file.erasure_ancestors[id];
    updates['sessions.json'] = file;
  };
  for (const id of Object.keys(file.erased_books || {})) mark(id);
  for (const section of books.sections) for (const book of section.books || []) {
    const id = book.id.trim();
    if (!Object.hasOwn(markers, id)) continue;
    mark(id);
    const key = Object.hasOwn(file.sessions, book.id) ? book.id : id;
    const sessions = file.sessions[key], kept = sessions.filter(row => readingAfterErasure(row.id, markers[id]));
    const removed = kept.length !== sessions.length;
    if (removed) { file.sessions[key] = kept; updates['sessions.json'] = file; }
    const carried = readingAfterErasure(book.progress_session_id, markers[id]);
    if (!removed && (carried || (kept.some(row => !row.deleted) && book.carry_position == null))) continue;
    const audio = section.label.trim() === 'Audiobooks';
    const [currentKey, amountKey] = audio ? ['current_time_seconds', 'time_listened_seconds'] : ['current_page', 'pages_read'];
    if (book[currentKey] != null || book[amountKey] || book.carry_position != null || book.target_completed_date
      || (audio && book.remaining_time_seconds != null)) {
      const before = JSON.stringify(book);
      const { parseDate } = window.ReadingSchedule;
      if (book.target_completed_date && !kept.some(row => !row.deleted && parseDate(row.date) === parseDate(book.target_completed_date))) {
        book.target_completed_date = null;
      }
      if (!carried) {
        delete book.carry_position;
        delete book.progress_session_id;
      }
      if (kept.length) {
        if (window.recalculateReadingHistory(book, kept, section.label)) updates['sessions.json'] = file;
        // A surviving row on the credited day may not have reached the
        // target without the erased reading. Check the repaired chain.
        if (removed && book.target_completed_date) {
          window.clearReadingTargetCompletion(plan, books, section.label, book, book.target_completed_date, file.sessions);
        }
      } else {
        const { baseline, end, start } = readingSessionChain(book, kept, section.label);
        book[currentKey] = book.carry_position ?? null;
        book[amountKey] = baseline - start + (audio ? 0 : 1);
        if (audio) book.remaining_time_seconds = book.carry_position == null ? null : end - baseline;
      }
      if (JSON.stringify(book) !== before) updates['books.json'] = books;
    }
  }
  for (const [id, row] of Object.entries(file.retained || {})) {
    if (!Object.hasOwn(markers, row.book_id)) continue;
    mark(row.book_id);
    if (readingAfterErasure(row.id, markers[row.book_id])) continue;
    const { day } = markers[row.book_id];
    if (row.deleted && !row.position && !row.start_position && row.date === day) continue;
    file.retained[id] = { id, book_id: row.book_id, format: row.format, date: day, position: 0, start_position: 0, deleted: true };
    updates['sessions.json'] = file;
  }
  return updates;
};
