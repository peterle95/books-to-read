// Historical data board (prototype option B): current-plan revisions, books and
// past Supabase snapshots. Shared by the app and the read-only partner view.
window.ReadingPlanHistoryBoard = (() => {
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const KIND = {
    initial: 'Initial schedule',
    baseline: 'Baseline recalculation',
    deadline: 'Deadline override',
    start: 'Start date override',
    surviving: 'Surviving baseline (date unknown)',
  };
  const FMT_SHORT = { 'Physical books': 'Physical', 'Digital books': 'Digital', Audiobooks: 'Audio' };

  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
  const parseDay = s => {
    const [y, m, d] = String(s ?? '').slice(0, 10).split('-').map(Number);
    return Date.UTC(y || 0, (m || 1) - 1, d || 1);
  };
  const fmtDate = s => {
    if (!s) return '—';
    const [y, m, d] = String(s).slice(0, 10).split('-').map(Number);
    if (!y || !m || !d) return '—';
    return `${d} ${MONTHS[m - 1]} ${y}`;
  };
  const fmtDayMonth = s => {
    const [, m, d] = String(s ?? '').slice(0, 10).split('-').map(Number);
    return `${d} ${MONTHS[(m || 1) - 1]}`;
  };
  const fmtDateRange = (a, b) => {
    if (!a && !b) return '—';
    if (!a) return fmtDate(b);
    if (!b) return fmtDate(a);
    if (String(a).slice(0, 10) === String(b).slice(0, 10)) return fmtDate(a);
    return String(a).slice(0, 4) === String(b).slice(0, 4)
      ? `${fmtDayMonth(a)} – ${fmtDate(b)}`
      : `${fmtDate(a)} – ${fmtDate(b)}`;
  };
  const fmtDateTime = s => {
    if (!s) return '—';
    return `${fmtDate(s)}, ${String(s).slice(11, 16)}`;
  };
  const fmtRestDays = list => !list || !list.length ? 'None'
    : list.map(r => r.start_date === r.end_date ? fmtDate(r.start_date) : fmtDateRange(r.start_date, r.end_date)).join(', ');
  const secToClock = sec => {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  };
  const secToWords = sec => {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
    if (h && m) return `${h}h ${m}m`;
    if (h) return `${h}h`;
    if (m) return `${m}m`;
    return `${s}s`;
  };
  const num = (n, digits = 2) => Number(n || 0).toLocaleString('en-GB', {
    minimumFractionDigits: digits, maximumFractionDigits: digits,
  });
  const paceText = (format, v) => format === 'Audiobooks' ? `${num(v)} seconds/day` : `${num(v)} pages/day`;
  const paceShort = (format, v) => format === 'Audiobooks' ? `${num(v)} s/day` : `${num(v)} p/day`;
  const fmtClass = f => f === 'Physical books' ? 'fmt-physical' : f === 'Digital books' ? 'fmt-digital' : 'fmt-audio';
  const kindLabel = kind => KIND[kind] || String(kind ?? '');
  const dayDelta = (from, to) => Math.round((parseDay(to) - parseDay(from)) / 86400000);
  const signedDays = n => n === 0 ? '' : `${n > 0 ? '+' : '−'}${Math.abs(n)} day${Math.abs(n) === 1 ? '' : 's'}`;
  const signedAmount = (n, unit, digits = 2) => `${n > 0 ? '+' : '−'}${num(Math.abs(n), digits)} ${unit}`;
  const restDayCount = list => (list || []).reduce((sum, r) => sum + dayDelta(r.start_date, r.end_date) + 1, 0);

  const state = {
    base: 0, compare: 0, format: 'all', search: '', showDeleted: false,
    openBooks: new Set(), revisionKey: '',
  };
  const data = { current: null, past: [], retainedRows: null, pastStatus: '' };
  let bound = false, downloadHandler = null;

  const rootEl = () => document.getElementById('history-board');
  const allSources = () => data.current ? [data.current, ...data.past] : [...data.past];
  const allBooks = source => (source?.data?.books?.sections || []).flatMap(section => {
    const format = String(section.label ?? '').trim();
    return (section.books || []).map(book => ({ book, format, audio: format === 'Audiobooks' }));
  });
  const lineageOf = source => source?.lineage || source?.id || source?.offer?.plan_id || null;

  function bookSessions(source, book) {
    const sessions = source?.data?.sessions?.sessions || {};
    const id = book?.id;
    if (id != null && Object.prototype.hasOwnProperty.call(sessions, id)) {
      return Array.isArray(sessions[id]) ? sessions[id] : [];
    }
    const trimmed = String(id ?? '').trim();
    if (Object.prototype.hasOwnProperty.call(sessions, trimmed)) {
      return Array.isArray(sessions[trimmed]) ? sessions[trimmed] : [];
    }
    return [];
  }
  function audioEnd(book) {
    return Number(book?.end_time_seconds ?? book?.duration_seconds ?? book?.pages ?? 0);
  }
  function sessionCurrent(book, session) {
    if (session?.current_time_seconds != null) return Number(session.current_time_seconds);
    if (session?.remaining_time_seconds != null) return audioEnd(book) - Number(session.remaining_time_seconds);
    return 0;
  }
  function sessionPositionValue(book, session, audio) {
    return audio ? sessionCurrent(book, session) : Number(session?.current_page ?? 0);
  }
  function orderedSessions(source, book, format) {
    const audio = format === 'Audiobooks';
    const list = bookSessions(source, book);
    const deletedIds = new Set();
    for (const s of list) if (s?.deleted === true) deletedIds.add(String(s.id ?? '').trim());
    const richness = s => (s?.current_page != null || s?.current_time_seconds != null
      || s?.remaining_time_seconds != null || s?.pages_read != null || s?.time_listened_seconds != null) ? 1 : 0;
    const byId = new Map(), noId = [];
    for (const s of list) {
      if (!s || typeof s !== 'object') continue;
      const id = String(s.id ?? '').trim();
      const entry = { ...s, deleted: s.deleted === true || (id && deletedIds.has(id)) };
      if (!id) { noId.push(entry); continue; }
      const existing = byId.get(id);
      if (!existing) { byId.set(id, entry); continue; }
      const bothDeleted = existing.deleted || entry.deleted;
      if (richness(entry) > richness(existing)) byId.set(id, { ...entry, deleted: bothDeleted });
      else existing.deleted = bothDeleted;
    }
    const dateNumber = s => {
      try {
        const value = Number(window.ReadingSchedule?.parseDate?.(s.date));
        if (Number.isFinite(value)) return value;
      } catch { /* Fall back to the UTC date parser. */ }
      return parseDay(s.date);
    };
    return [...byId.values(), ...noId].sort((a, b) => dateNumber(a) - dateNumber(b)
      || sessionPositionValue(book, a, audio) - sessionPositionValue(book, b, audio)
      || (String(a.id ?? '') < String(b.id ?? '') ? -1 : String(a.id ?? '') > String(b.id ?? '') ? 1 : 0));
  }
  function visibleSessions(source, book, format, showDeleted = false) {
    return orderedSessions(source, book, format).filter(session => showDeleted || !session.deleted);
  }
  function sessionAmount(session, audio) {
    return audio ? `+${secToWords(session?.time_listened_seconds ?? 0)}` : `+${session?.pages_read ?? 0} pages`;
  }
  function sessionPosition(session, audio, book) {
    return audio ? secToClock(sessionCurrent(book, session)) : `p. ${session?.current_page ?? '—'}`;
  }

  function sessionStats(source) {
    let active = 0, deleted = 0, pages = 0, seconds = 0;
    for (const { book, audio, format } of allBooks(source)) {
      for (const session of orderedSessions(source, book, format)) {
        if (session.deleted) { deleted++; continue; }
        active++;
        if (audio) seconds += Number(session.time_listened_seconds) || 0;
        else pages += Number(session.pages_read) || 0;
      }
    }
    return { active, deleted, pages, seconds };
  }

  function derivedRetainedRows(sources) {
    const rows = [], seen = new Set();
    const push = row => {
      const key = String(row?.id ?? '').trim();
      if (!key || seen.has(key)) return;
      seen.add(key);
      rows.push(row);
    };
    for (const source of sources) {
      const lineage = lineageOf(source);
      for (const { book, audio, format } of allBooks(source)) {
        const startPosition = audio ? (book.start_time_seconds ?? 0) : (book.carry_position ?? ((book.start_page ?? 1) - 1));
        for (const session of bookSessions(source, book)) {
          if (!session || typeof session !== 'object') continue;
          push({
            id: session.id, plan_id: lineage, book_id: book.id, book_title: book.title, format,
            date: session.date,
            position: audio ? sessionCurrent(book, session) : (session.current_page ?? 0),
            start_position: startPosition, deleted: session.deleted === true,
          });
        }
      }
      for (const row of Object.values(source?.data?.sessions?.retained || {})) {
        if (!row || typeof row !== 'object') continue;
        push({ ...row, plan_id: lineage, book_title: row.book_title || 'removed' });
      }
    }
    return rows;
  }
  const retainedRows = () => Array.isArray(data.retainedRows) ? data.retainedRows : derivedRetainedRows(allSources());
  function retainedForSource(source) {
    const ids = new Set();
    for (const { book } of allBooks(source)) {
      for (const session of bookSessions(source, book)) {
        if (session?.id != null) ids.add(String(session.id).trim());
      }
    }
    const retained = source?.data?.sessions?.retained || {};
    for (const [key, row] of Object.entries(retained)) {
      ids.add(String(key).trim());
      if (row?.id != null) ids.add(String(row.id).trim());
    }
    return retainedRows().filter(row => ids.has(String(row?.id ?? '').trim()));
  }

  function revisionList(source) {
    const plan = source?.data?.plan;
    if (!plan) return [];
    if (plan.schedule_revisions) return plan.schedule_revisions;
    const books = allBooks(source).filter(({ book }) => book.baseline_schedule).map(({ book, format }) => ({
      id: String(book.id ?? '').trim(), title: String(book.title ?? ''), format,
      start_date: book.baseline_schedule.start_date, deadline: book.baseline_schedule.deadline,
      daily_target: book.baseline_schedule.daily_target,
      ...(book.deadline_override && { deadline_override: book.deadline_override }),
      ...(book.start_date_override && { start_date_override: book.start_date_override }),
    }));
    return books.length ? [{ kind: 'surviving', start_date: plan.start_date, end_date: plan.end_date, rest_days: plan.rest_days || [], books }] : [];
  }

  function bookProgress({ book, audio }) {
    if (audio) {
      const total = audioEnd(book);
      const read = Number(book?.current_time_seconds ?? 0);
      return { total, read, pct: total ? Math.round(read / total * 100) : 0 };
    }
    const total = Number(book?.end_page ?? book?.pages ?? 0) - Number(book?.start_page ?? 1) + 1;
    const read = book?.current_page == null ? 0 : Number(book.current_page) - Number(book.start_page ?? 1) + 1;
    return { total, read, pct: total ? Math.round(read / total * 100) : 0 };
  }
  const progressLabel = ({ book, audio }) => {
    const p = bookProgress({ book, audio });
    if (audio) return `${secToClock(p.read)} of ${secToClock(p.total)} · ${p.pct}%`;
    return `p. ${p.read} of ${p.total} · ${p.pct}%`;
  };
  const remainingLabel = ({ book, audio }) => {
    const p = bookProgress({ book, audio });
    return audio ? `${secToWords(p.total - p.read)} left` : `${p.total - p.read} pages left`;
  };

  function diffRevisions(base, compare) {
    const changes = [];
    if (!base || !compare) return changes;
    if (base.start_date !== compare.start_date) {
      const d = dayDelta(base.start_date, compare.start_date);
      changes.push({ area: 'Plan', field: 'Start date', from: fmtDate(base.start_date), to: fmtDate(compare.start_date), delta: signedDays(d), dir: d > 0 ? 'down' : 'up' });
    }
    if (base.end_date !== compare.end_date) {
      const d = dayDelta(base.end_date, compare.end_date);
      changes.push({ area: 'Plan', field: 'End date', from: fmtDate(base.end_date), to: fmtDate(compare.end_date), delta: signedDays(d), dir: d < 0 ? 'down' : 'up' });
    }
    if (JSON.stringify(base.rest_days || []) !== JSON.stringify(compare.rest_days || [])) {
      const d = restDayCount(compare.rest_days) - restDayCount(base.rest_days);
      changes.push({ area: 'Rest days', field: 'Rest days', from: fmtRestDays(base.rest_days), to: fmtRestDays(compare.rest_days), delta: signedDays(d), dir: d > 0 ? 'down' : 'up' });
    }
    const baseBooks = new Map((base.books || []).map(b => [String(b.id ?? '').trim(), b]));
    const nextBooks = new Map((compare.books || []).map(b => [String(b.id ?? '').trim(), b]));
    for (const b of baseBooks.values()) {
      if (!nextBooks.has(String(b.id ?? '').trim())) changes.push({ area: b.title, field: 'Book', from: b.title, to: 'removed', delta: 'removed', dir: 'down' });
    }
    for (const b of nextBooks.values()) {
      const a = baseBooks.get(String(b.id ?? '').trim());
      if (!a) { changes.push({ area: b.title, field: 'Book', from: 'not scheduled', to: b.title, delta: 'added', dir: 'up' }); continue; }
      if (a.start_date !== b.start_date) {
        const d = dayDelta(a.start_date, b.start_date);
        changes.push({ area: b.title, field: 'Start date', from: fmtDate(a.start_date), to: fmtDate(b.start_date), delta: signedDays(d), dir: d < 0 ? 'down' : 'up' });
      }
      if (a.deadline !== b.deadline) {
        const d = dayDelta(a.deadline, b.deadline);
        changes.push({ area: b.title, field: 'Deadline', from: fmtDate(a.deadline), to: fmtDate(b.deadline), delta: signedDays(d), dir: d < 0 ? 'down' : 'up' });
      }
      if (Number(a.daily_target) !== Number(b.daily_target)) {
        const d = Number(b.daily_target) - Number(a.daily_target);
        changes.push({ area: b.title, field: 'Daily target', from: paceText(b.format, a.daily_target), to: paceText(b.format, b.daily_target), delta: signedAmount(d, b.format === 'Audiobooks' ? 's/day' : 'pages/day'), dir: d > 0 ? 'up' : 'down' });
      }
      if ((a.deadline_override || null) !== (b.deadline_override || null)) {
        changes.push({ area: b.title, field: 'Deadline override', from: a.deadline_override ? fmtDate(a.deadline_override) : 'none', to: b.deadline_override ? fmtDate(b.deadline_override) : 'none', delta: b.deadline_override ? 'set' : 'cleared', dir: b.deadline_override ? 'up' : 'down' });
      }
      if ((a.start_date_override || null) !== (b.start_date_override || null)) {
        changes.push({ area: b.title, field: 'Start date override', from: a.start_date_override ? fmtDate(a.start_date_override) : 'none', to: b.start_date_override ? fmtDate(b.start_date_override) : 'none', delta: b.start_date_override ? 'set' : 'cleared', dir: b.start_date_override ? 'up' : 'down' });
      }
    }
    return changes;
  }

  function revisionProse(source, index) {
    const list = revisionList(source), r = list[index], prev = index > 0 ? list[index - 1] : null;
    if (!r) return '';
    if (r.kind === 'surviving') return 'Saved before schedule revisions were recorded. This baseline is rebuilt from each book\'s baseline schedule, so the date is unknown.';
    const restDays = r.rest_days || [];
    if (!prev) {
      const count = restDayCount(restDays);
      const rest = count ? `with ${count} rest day${count === 1 ? '' : 's'}` : 'with no rest days';
      const countBooks = (r.books || []).length;
      return `The first schedule: ${countBooks} book${countBooks === 1 ? '' : 's'} from ${fmtDate(r.start_date)} to ${fmtDate(r.end_date)}, ${rest}.`;
    }
    const changes = diffRevisions(prev, r);
    if (!changes.length) return 'No schedule values changed in this revision.';
    return changes.map(c => c.area === 'Plan' || c.area === 'Rest days'
      ? `${c.field} ${c.from} → ${c.to}${c.delta ? ` (${c.delta})` : ''}.`
      : `${c.area}: ${c.field.toLowerCase()} ${c.from} → ${c.to}${c.delta && c.delta !== 'set' && c.delta !== 'cleared' ? ` (${c.delta})` : ''}.`).join(' ');
  }

  const snapshotDocs = source => ({
    'plan.json': source?.data?.plan, 'books.json': source?.data?.books,
    'sessions.json': source?.data?.sessions, 'manifest.json': source?.data?.manifest,
  });
  function sourceMeta(source) {
    const manifest = source?.data?.manifest || {};
    const meta = {
      table: source?.sourceTable || null,
      plan_id: lineageOf(source),
      revision: source?.revision || null,
      archived_at: source?.archivedAt || null,
      offered_at: source?.offeredAt || null,
      manifest_revision: manifest.revision ?? null,
      last_modified: manifest.last_modified ?? null,
      modified_by: manifest.modified_by ?? null,
      file_sha256: manifest.files ?? null,
    };
    if (source?.receipt) {
      meta.successor = source.receipt.successor;
      meta.successor_revision = source.receipt.successor_revision;
      meta.successor_digest = source.receipt.successor_digest;
    }
    if (source?.offer) {
      const { snapshot, ...offer } = source.offer;
      Object.assign(meta, offer);
    }
    return meta;
  }
  function rawFor(source, file) {
    if (file === 'meta') return sourceMeta(source);
    if (file === 'retained_session') return retainedForSource(source).map(({ book_title, ...row }) => row);
    return { lineage: lineageOf(source), [file]: snapshotDocs(source)[file] };
  }

  let toastTimerRef;
  function toast(message) {
    const el = document.getElementById('plan-history-toast');
    if (!el) return;
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(toastTimerRef);
    toastTimerRef = setTimeout(() => el.classList.remove('show'), 1900);
  }
  async function copyText(text, label = 'Copied') {
    try { await navigator.clipboard.writeText(text); }
    catch {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.cssText = 'position:fixed;opacity:0';
      document.body.append(area);
      area.select();
      try { document.execCommand('copy'); } catch { /* Clipboard permission denied. */ }
      area.remove();
    }
    toast(label);
  }

  const formatSeg = () => `<div class="seg" role="group" aria-label="Filter by format">${[
    ['all', 'All'], ['Physical books', 'Physical'], ['Digital books', 'Digital'], ['Audiobooks', 'Audiobooks'],
  ].map(([value, label]) => `<button type="button" data-act="b-format" data-value="${value}" aria-pressed="${state.format === value}">${label}</button>`).join('')}</div>`;
  const allBooksForFilter = (source) => allBooks(source).filter(({ book, format }) =>
    (state.format === 'all' || format === state.format)
    && (!state.search || String(book.title ?? '').toLowerCase().includes(state.search.toLowerCase())));

  function bKpisHtml() {
    const sources = allSources();
    const current = data.current;
    const stats = current ? sessionStats(current) : { active: 0, deleted: 0 };
    const revs = current ? revisionList(current) : [];
    const books = allBooks(current);
    const formats = books.reduce((acc, item) => { acc[item.format] = (acc[item.format] || 0) + 1; return acc; }, {});
    const retained = retainedRows();
    const saved = sources.filter(s => s.kind === 'saved').length;
    const recovery = sources.filter(s => s.kind === 'recovery').length;
    return `<div class="b-kpis">
      <div class="b-kpi"><b>${sources.length}</b><span>plans tracked</span><small>${current ? 1 : 0} current · ${saved} saved · ${recovery} recovery</small></div>
      <div class="b-kpi"><b>${stats.active}</b><span>reading sessions</span><small>${stats.deleted} deleted tombstones</small></div>
      <div class="b-kpi"><b>${revs.length}</b><span>schedule revisions</span><small>recorded in plan.json</small></div>
      <div class="b-kpi"><b>${books.length}</b><span>books in plan</span><small>${formats['Physical books'] || 0} physical · ${formats['Digital books'] || 0} digital · ${formats.Audiobooks || 0} audio</small></div>
      <div class="b-kpi"><b>${retained.length}</b><span>retained rows</span><small>retained_session · ${retained.filter(r => r?.deleted === true).length} deleted</small></div>
    </div>`;
  }

  function revBooksTable(rev) {
    if (!rev.books || !rev.books.length) return '<p class="a-note">No scheduled books.</p>';
    return `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Book</th><th>Format</th><th>Start</th><th>Deadline</th><th class="num">Daily target</th><th>Overrides</th></tr></thead><tbody>${rev.books.map(b => {
      const overrides = [b.deadline_override && `deadline ${fmtDate(b.deadline_override)}`, b.start_date_override && `start ${fmtDate(b.start_date_override)}`].filter(Boolean).join('<br>') || '—';
      return `<tr><td><b>${esc(b.title)}</b></td><td><span class="chip ${fmtClass(b.format)}">${esc(FMT_SHORT[b.format] || b.format)}</span></td><td>${esc(fmtDate(b.start_date))}</td><td>${esc(fmtDate(b.deadline))}</td><td class="num">${esc(paceText(b.format, b.daily_target))}</td><td>${overrides === '—' ? '—' : overrides}</td></tr>`;
    }).join('')}</tbody></table></div>`;
  }

  function bRevisionsHtml() {
    const current = data.current;
    const revs = current ? revisionList(current) : [];
    const key = revs.map(r => r.id || JSON.stringify(r)).join('|');
    if (key !== state.revisionKey) {
      state.revisionKey = key;
      state.base = Math.max(0, revs.length - 2);
      state.compare = Math.max(0, revs.length - 1);
    } else {
      if (state.base >= revs.length) state.base = Math.max(0, revs.length - 1);
      if (state.compare >= revs.length) state.compare = Math.max(0, revs.length - 1);
    }
    if (!revs.length) {
      return `<div class="b-panel" id="current-schedule-revisions">
        <div class="b-panel-head"><div><h2>Schedule revisions</h2><p class="sub">${current ? 'Current plan · no baseline schedule was saved.' : 'No current plan.'}</p></div></div>
        <div class="empty">${current ? 'No baseline schedule was saved.' : 'Import a bundle to schedule its books.'}</div>
      </div>`;
    }
    const base = revs[state.base] || revs[0], compare = revs[state.compare] || revs[state.compare = revs.length - 1];
    const steps = revs.map((r, i) => `<button type="button" class="b-step" data-act="b-pick-compare" data-index="${i}" data-base="${i === state.base}" data-compare="${i === state.compare}">
      ${i === state.base ? '<span class="role">base</span>' : i === state.compare ? '<span class="role">compare</span>' : ''}
      <span class="step-kind"><span class="chip kind-${esc(r.kind)}">${esc(kindLabel(r.kind))}</span></span>
      <b>${esc(fmtDateRange(r.start_date, r.end_date))}</b>
      <small>${r.at ? esc(fmtDateTime(r.at)) : 'date unknown'} · ${(r.books || []).length} books</small>
    </button>`).join('');
    const opts = selected => revs.map((r, i) => `<option value="${i}"${i === selected ? ' selected' : ''}>${esc(kindLabel(r.kind))}${r.at ? ` · ${esc(fmtDate(r.at))}` : ''}</option>`).join('');
    const changes = diffRevisions(base, compare);
    const rows = changes.length ? changes.map(c => `<tr>
      <td><b>${esc(c.area)}</b></td><td>${esc(c.field)}</td>
      <td class="same">${esc(c.from)}</td><td class="chg">${esc(c.to)}</td>
      <td class="delta-cell"><span class="delta ${c.dir === 'down' ? 'down' : ''}">${esc(c.delta)}</span></td>
    </tr>`).join('') : '<tr><td colspan="5" class="same">These two revisions have the same schedule values.</td></tr>';
    return `<div class="b-panel" id="current-schedule-revisions">
      <div class="b-panel-head"><div><h2>Schedule revisions</h2><p class="sub">Current plan · click a revision to compare it with the base. Rest days: ${esc(fmtRestDays(compare.rest_days))}.</p></div></div>
      <div class="b-stepper">${steps}</div>
      <div class="b-diff-tools">
        <label class="b-field">Base<select data-field="base">${opts(state.base)}</select></label>
        <button type="button" class="btn small" data-act="b-swap" aria-label="Swap base and compare">⇄ Swap</button>
        <label class="b-field">Compare<select data-field="compare">${opts(state.compare)}</select></label>
        <div class="b-diff-summary"><b>${esc(kindLabel(base.kind))}</b> → <b>${esc(kindLabel(compare.kind))}</b><br>${changes.length} change${changes.length === 1 ? '' : 's'} · rest days ${esc(fmtRestDays(base.rest_days))} → ${esc(fmtRestDays(compare.rest_days))}</div>
      </div>
      <div class="tbl-wrap"><table class="tbl b-diff"><thead><tr><th>Area</th><th>Field</th><th>Base</th><th>Compare</th><th>Delta</th></tr></thead><tbody>${rows}</tbody></table></div>
    </div>`;
  }

  const bSessionLines = (rows, audio, book) => rows.length
    ? rows.map(s => `<div class="b-session-line${s.deleted ? ' deleted' : ''}"><span>${esc(fmtDate(s.date))}${s.deleted ? ' · deleted' : ''}</span><span class="r">${esc(sessionPosition(s, audio, book))} · ${esc(sessionAmount(s, audio))}</span></div>`).join('')
    : '<p class="a-note" style="margin:4px 0 0">No sessions recorded.</p>';

  function bBooksListHtml() {
    const source = data.current;
    if (!source) return '<div class="empty">No current plan.</div>';
    const list = allBooksForFilter(source);
    if (!list.length) return '<div class="empty">No books match the filter.</div>';
    const cards = list.map(({ book, format, audio }) => {
      const allS = orderedSessions(source, book, format);
      const shown = visibleSessions(source, book, format, state.showDeleted);
      const open = state.openBooks.has(book.id);
      const p = bookProgress({ book, audio });
      const status = p.pct >= 100 ? 'finished' : p.read > 0 ? 'reading' : 'not started';
      const overrides = [book.deadline_override && `deadline override ${fmtDate(book.deadline_override)}`, book.start_date_override && `start override ${fmtDate(book.start_date_override)}`].filter(Boolean);
      return `<article class="b-book">
        <div class="b-book-top">
          <div><h3>${esc(book.title)}</h3>
            <div class="fmt-row"><span class="chip ${fmtClass(format)}">${esc(format)}</span><span class="chip tag-muted">${status}</span>${book.carry_position != null ? `<span class="chip tag-muted">carry-forward ${audio ? secToClock(book.carry_position) : `p. ${book.carry_position}`}</span>` : ''}${book.target_completed_date ? `<span class="chip kind-start">target met ${esc(fmtDate(book.target_completed_date))}</span>` : ''}</div>
          </div>
          <button type="button" class="btn small" data-act="b-toggle-book" data-book="${esc(book.id)}" aria-expanded="${open}">${open ? 'Hide' : 'Show'} ${allS.length} session${allS.length === 1 ? '' : 's'}</button>
        </div>
        <div class="b-book-progress"><div class="lbl"><span>${esc(progressLabel({ book, audio }))}</span><b>${esc(remainingLabel({ book, audio }))}</b></div><div class="progress" data-fmt="${esc(format)}"><i style="width:${p.pct}%"></i></div></div>
        <div class="b-book-meta">
          <div><small>Baseline start</small><b>${esc(fmtDate(book.baseline_schedule?.start_date))}</b></div>
          <div><small>Deadline</small><b>${esc(fmtDate(book.baseline_schedule?.deadline))}</b></div>
          <div><small>Original pace</small><b>${esc(paceShort(format, book.baseline_schedule?.daily_target ?? 0))}</b></div>
        </div>
        <div class="b-book-foot"><span>${overrides.length ? esc(overrides.join(' · ')) : 'No overrides'}</span><span>${allS.length} row${allS.length === 1 ? '' : 's'} in sessions.json</span></div>
        ${open ? `<div class="b-sessions"><h4>Reading sessions${state.showDeleted ? ' · deleted shown' : ''}</h4>${bSessionLines(shown, audio, book)}</div>` : ''}
      </article>`;
    }).join('');
    const hiddenDeleted = allBooks(source).reduce((n, { book, format }) => n
      + orderedSessions(source, book, format).filter(s => s.deleted).length, 0);
    return `<div class="b-book-grid">${cards}</div>${!state.showDeleted && hiddenDeleted ? `<p class="a-note" style="margin:10px 0 0">${hiddenDeleted} deleted session rows hidden. Turn on “Show deleted” to include tombstones.</p>` : ''}`;
  }

  function pastMeta(source) {
    if (source.kind === 'saved') {
      const suffix = source.receipt?.successor
        ? ` · receipt successor ${String(source.receipt.successor).slice(0, 8)}…`
        : source.id ? ` · plan ${String(source.id).slice(0, 8)}…` : '';
      return `Archived ${fmtDateTime(source.archivedAt)}${suffix}`;
    }
    const recovery = source.offer?.recovery ?? true;
    return `Offered ${fmtDateTime(source.offeredAt || source.archivedAt)} · recovery=${recovery} · offer ${String(source.id ?? '').slice(0, 8)}…`;
  }

  function bPastHtml() {
    return data.past.map(source => {
      const stats = sessionStats(source);
      const revs = revisionList(source);
      const books = allBooks(source);
      const manifest = source.data?.manifest || {};
      const meta = pastMeta(source);
      const revDetails = revs.length ? revs.map((r, i) => `<details class="plain"><summary><span><span class="chip kind-${esc(r.kind)}">${esc(kindLabel(r.kind))}</span> ${r.at ? esc(fmtDateTime(r.at)) : 'date unknown'}</span></summary><div class="plain-body"><p class="a-note">${esc(revisionProse(source, i))}</p>${revBooksTable(r)}</div></details>`).join('') : '<p class="a-note" style="margin:0">No baseline schedule was saved.</p>';
      const bookRows = books.map(({ book, format, audio }) => {
        const allS = orderedSessions(source, book, format).filter(session => !session.deleted);
        const p = bookProgress({ book, audio });
        return `<details class="plain"><summary><span><b>${esc(book.title)}</b> · <span class="chip ${fmtClass(format)}">${esc(FMT_SHORT[format] || format)}</span> · ${esc(progressLabel({ book, audio }))} · ${allS.length} session${allS.length === 1 ? '' : 's'}</span></summary><div class="plain-body"><div class="progress" data-fmt="${esc(format)}" style="margin:4px 0 8px"><i style="width:${p.pct}%"></i></div><div class="b-sessions" style="border-top:0;margin-top:0;padding-top:0">${bSessionLines(allS, audio, book)}</div></div></details>`;
      }).join('');
      const download = source.kind === 'recovery' && source.snapshot
        ? `<button type="button" class="btn small" style="margin-top:8px" data-act="b-download-recovery" data-source="${esc(source.key)}">Download recovered plan ZIP</button>` : '';
      return `<details class="b-past-card">
        <summary>
          <span class="past-main"><b>${esc(source.title)}</b><small>${esc(fmtDateRange(source.data?.plan?.start_date, source.data?.plan?.end_date))} · ${esc(meta)}</small></span>
          <span class="past-mini"><span class="chip tag-muted">${books.length} books</span><span class="chip tag-muted">${stats.active} sessions</span><span class="chip tag-muted">${revs.length} revision${revs.length === 1 ? '' : 's'}</span>${source.kind === 'recovery' ? '<span class="chip tag-recovery">recovery copy</span>' : ''}<span class="chev" aria-hidden="true">›</span></span>
        </summary>
        <div class="b-past-body">
          <div><h4>Manifest</h4><p class="a-note" style="margin:0">manifest.revision <b>${esc(manifest.revision ?? '—')}</b> · last_modified ${esc(fmtDateTime(manifest.last_modified))} · modified_by <span class="mono">${esc(manifest.modified_by ?? '—')}</span> · lineage <span class="mono">${esc(lineageOf(source) || '—')}</span></p>${download}</div>
          <div><h4>Schedule revisions</h4><div class="b-past-rev">${revDetails}</div></div>
          <div><h4>Books &amp; sessions</h4><div style="display:grid;gap:6px">${bookRows || '<p class="a-note" style="margin:0">No books in this plan.</p>'}</div></div>
        </div>
      </details>`;
    }).join('');
  }

  function bTablesHtml() {
    const sources = allSources();
    const savedSources = sources.filter(s => s.kind === 'saved');
    const recoverySources = sources.filter(s => s.kind === 'recovery');
    const retained = retainedRows();
    const tables = [
      { name: 'reading_sync.plan', rows: data.current ? 1 : 0, note: 'current snapshot' },
      { name: 'reading_sync.saved_plan', rows: savedSources.length, note: savedSources.length ? savedSources.map(s => fmtDateRange(s.data?.plan?.start_date, s.data?.plan?.end_date)).join(' + ') : 'none' },
      { name: 'reading_sync.offline_offer', rows: recoverySources.length, note: recoverySources.length === 1 ? 'recovery copy' : recoverySources.length ? `${recoverySources.length} recovery copies` : 'none' },
      { name: 'reading_sync.retained_session', rows: retained.length, note: `${retained.filter(r => r?.deleted === true).length} tombstones` },
    ];
    return `<div class="b-panel b-supabase">
      <div class="b-panel-head"><div><h2>Supabase tables</h2><p class="sub">Row counts from the schema this history reads. Open the snapshot to inspect every field.</p></div><button type="button" class="btn solid small" data-act="b-open-json"${sources.length ? '' : ' disabled'}>Open snapshot JSON</button></div>
      <div class="b-tables"><div class="b-table-chips">${tables.map(t => `<span><b>${esc(t.name)}</b><em>${t.rows} row${t.rows === 1 ? '' : 's'} · ${esc(t.note)}</em></span>`).join('')}</div></div>
    </div>`;
  }

  function bDialogHtml() {
    const sources = allSources();
    return `<dialog class="b-json" id="b-json-dialog" aria-labelledby="b-json-title">
      <div class="b-json-inner">
        <div class="b-json-head">
          <h3 id="b-json-title">Snapshot JSON</h3>
          <label class="b-field">Source<select data-field="b-json-source">${sources.length ? sources.map(s => `<option value="${esc(s.key)}">${esc(s.title)}</option>`).join('') : '<option value="">No plans</option>'}</select></label>
          <label class="b-field">Table / file<select data-field="b-json-file">
            <option value="meta">envelope metadata</option>
            <option value="plan.json">plan.json</option>
            <option value="books.json">books.json</option>
            <option value="sessions.json">sessions.json</option>
            <option value="manifest.json">manifest.json</option>
            <option value="retained_session">reading_sync.retained_session</option>
          </select></label>
          <button type="button" class="btn small" data-act="b-copy-json">Copy</button>
          <button type="button" class="btn small" data-act="b-close-json">Close</button>
        </div>
        <div class="b-json-body"><p class="a-note" style="margin:0" id="b-json-note"></p><pre class="json" id="b-json-pre"></pre></div>
      </div>
    </dialog>`;
  }

  function bJsonUpdate() {
    const root = rootEl();
    const dialog = root?.querySelector('#b-json-dialog');
    if (!dialog) return;
    const key = dialog.querySelector('[data-field="b-json-source"]')?.value;
    const file = dialog.querySelector('[data-field="b-json-file"]')?.value || 'meta';
    const source = allSources().find(item => item.key === key);
    const pre = dialog.querySelector('#b-json-pre'), note = dialog.querySelector('#b-json-note');
    if (!source) {
      pre.textContent = '';
      note.textContent = 'No snapshot data is available.';
      return;
    }
    const payload = rawFor(source, file);
    pre.textContent = JSON.stringify(payload, null, 2);
    note.textContent = file === 'retained_session'
      ? `${Array.isArray(payload) ? payload.length : 0} rows from reading_sync.retained_session for ${source.title}.`
      : file === 'meta'
        ? `Envelope fields for ${source.title} from ${source.sourceTable}.`
        : `Decoded ${file} from the snapshot of ${source.title}.`;
  }

  function isVisible() {
    const root = rootEl();
    return !!root && !root.closest('[hidden]') && root.getClientRects().length > 0;
  }

  function render() {
    const root = rootEl();
    if (!root) return;
    const current = data.current;
    const sources = allSources();
    root.innerHTML = `<div class="b-wrap">
      ${bKpisHtml()}
      ${bRevisionsHtml()}
      <div class="b-panel">
        <div class="b-panel-head"><div><h2>Books in the current plan</h2><p class="sub">Progress, baseline schedule and every reading session from sessions.json.</p></div></div>
        <div class="a-toolbar">
          <div class="a-toolbar-left">${formatSeg()}<input class="a-search" type="search" data-field="b-search" placeholder="Search book title" aria-label="Search book title" value="${esc(state.search)}"><button type="button" class="btn small" data-act="b-toggle-deleted" aria-pressed="${state.showDeleted}">${state.showDeleted ? '✓ ' : ''}Show deleted</button></div>
          <span class="a-note" style="margin:0">${current ? allBooksForFilter(current).length : 0} of ${current ? allBooks(current).length : 0} books</span>
        </div>
        <div id="b-books-list">${bBooksListHtml()}</div>
      </div>
      <section class="b-panel" id="saved-plans" aria-labelledby="saved-plans-heading">
        <div class="b-panel-head"><div><h2 id="saved-plans-heading">Past reading plans</h2><p class="sub">Open a card for its manifest, schedule revisions, books and sessions. Recovery copies come from offline_offer.</p></div></div>
        <p id="saved-plans-status" role="status">${esc(data.pastStatus)}</p>
        <div id="saved-plan-detail" class="b-past-grid">${bPastHtml()}</div>
      </section>
      ${bTablesHtml()}
      ${bDialogHtml()}
    </div>`;
  }

  function sourceFromBundle(bundle) {
    if (!bundle) return null;
    const rawLineage = bundle.encoded?.lineage;
    const lineage = typeof rawLineage === 'string' && rawLineage.trim() ? rawLineage.trim() : null;
    return {
      key: 'current', title: 'Current plan', kind: 'current',
      id: lineage, lineage, revision: null,
      archivedAt: null, offeredAt: null, sourceTable: 'reading_sync.plan',
      receipt: null, offer: null,
      data: {
        plan: bundle.plan, books: bundle.books, sessions: bundle.sessions, manifest: bundle.manifest,
      },
    };
  }

  function update(patch = {}) {
    if (Object.prototype.hasOwnProperty.call(patch, 'current')) {
      let current = patch.current || null;
      if (current) {
        const prev = data.current;
        const same = !!(prev && prev.id === current.id && lineageOf(prev) === lineageOf(current));
        const revision = Object.prototype.hasOwnProperty.call(patch, 'revision')
          ? (patch.revision ?? null)
          : same ? (prev.revision ?? null) : (current.revision ?? null);
        current = { ...current, revision };
      }
      data.current = current;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'past')) data.past = Array.isArray(patch.past) ? patch.past : [];
    if (Object.prototype.hasOwnProperty.call(patch, 'retainedRows')) {
      data.retainedRows = Array.isArray(patch.retainedRows) ? patch.retainedRows : null;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'pastStatus')) data.pastStatus = patch.pastStatus || '';
    if (isVisible()) render();
  }

  function bind() {
    if (bound) return;
    const root = rootEl();
    if (!root) return;
    bound = true;
    root.addEventListener('click', event => {
      const dialog = root.querySelector('#b-json-dialog');
      if (dialog && event.target === dialog) { dialog.close(); return; }
      const button = event.target.closest?.('[data-act]');
      if (!button || !root.contains(button)) return;
      const act = button.dataset.act;
      if (act === 'b-format') { state.format = button.dataset.value; render(); }
      else if (act === 'b-toggle-deleted') { state.showDeleted = !state.showDeleted; render(); }
      else if (act === 'b-toggle-book') {
        const id = button.dataset.book;
        if (state.openBooks.has(id)) state.openBooks.delete(id); else state.openBooks.add(id);
        const list = root.querySelector('#b-books-list');
        if (list) list.innerHTML = bBooksListHtml(); else render();
      } else if (act === 'b-pick-compare') {
        const index = Number(button.dataset.index);
        state.compare = index;
        if (state.base === index && state.base > 0) state.base = index - 1;
        render();
      } else if (act === 'b-swap') {
        const swap = state.base; state.base = state.compare; state.compare = swap; render();
      } else if (act === 'b-open-json') {
        if (dialog && dialog.showModal) { dialog.showModal(); bJsonUpdate(); }
      } else if (act === 'b-close-json') {
        if (dialog) dialog.close();
      } else if (act === 'b-copy-json') {
        const pre = root.querySelector('#b-json-pre');
        if (pre) copyText(pre.textContent, 'JSON copied');
      } else if (act === 'b-download-recovery') {
        downloadHandler?.(button.dataset.source);
      }
    });
    root.addEventListener('change', event => {
      const field = event.target?.dataset?.field;
      if (field === 'base') { state.base = Number(event.target.value); render(); }
      else if (field === 'compare') { state.compare = Number(event.target.value); render(); }
      else if (field === 'b-json-source' || field === 'b-json-file') bJsonUpdate();
    });
    root.addEventListener('input', event => {
      if (event.target?.matches?.('[data-field="b-search"]')) {
        state.search = event.target.value;
        const list = root.querySelector('#b-books-list');
        if (list) list.innerHTML = bBooksListHtml(); else render();
      }
    });
    window.addEventListener('reading-plan-section', event => {
      if (event.detail === 'history') render();
    });
    if (isVisible()) render();
  }

  function init() {
    if (!bound) bind();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  return {
    update,
    sourceFromBundle,
    setDownloadHandler(handler) { downloadHandler = handler; },
    getSources: allSources,
    render,
  };
})();
