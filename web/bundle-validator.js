// Validate the parsed data files after their manifest and checksums have been checked.
window.validateBundleContents = (values, nonIntegers) => {
  const fail = (path, message) => { throw new Error(`${path}: ${message}`); };
  const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const date = (value, path) => {
    const match = typeof value === 'string' && /^(\d{4})-(\d{1,2})-(\d{1,2})(?![\s\S])/.exec(value);
    if (!match) fail(path, 'invalid date');
    const [, y, m, d] = match.map(Number);
    const days = [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (!y || m < 1 || m > 12 || d < 1 || d > days[m - 1]) fail(path, 'invalid date');
    return y * 10000 + m * 100 + d;
  };
  const integer = (value, path) => {
    if (typeof value === 'boolean') return Number(value);
    if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
    if (typeof value === 'string' && /^[+-]?\d+$/.test(value.trim())) return Number(value);
    fail(path, 'must be a whole number');
  };
  const progress = (parent, key, low, high, path) => {
    const value = parent[key];
    if (value == null) return;
    if (!Number.isInteger(value) || nonIntegers.get(parent)?.has(key) || value < low || value > high) fail(path, `must be an integer between ${low} and ${high}`);
  };
  const plan = values && values['plan.json'];
  const booksFile = values && values['books.json'];
  const sessionsFile = values && values['sessions.json'];
  if (!object(plan) || !object(booksFile) || !object(sessionsFile)) fail('bundle', 'data files must be objects');
  const planEnd = date(plan.end_date, 'plan.json end_date');
  if (planEnd < date(plan.start_date, 'plan.json start_date')) fail('plan.json', 'finish date precedes start date');
  if (typeof plan.end_label !== 'string' || !['Quarter end', 'Target finish date'].includes(plan.end_label.trim())) fail('plan.json end_label', 'unknown finish label');
  if (plan.stats_options != null) {
    if (!object(plan.stats_options)) fail('plan.json stats_options', 'must be an object');
    for (const key of ['book_counts', 'page_share', 'average_pages', 'reading_period', 'pace_driver']) {
      if (key in plan.stats_options && typeof plan.stats_options[key] !== 'boolean') fail(`plan.json stats_options.${key}`, 'must be a boolean');
    }
  }
  const restDays = (ranges, path) => {
    if (!Array.isArray(ranges)) fail(path, 'must be a list');
    for (const range of ranges) {
      if (!object(range) || date(range.end_date, 'rest_days end_date') < date(range.start_date, 'rest_days start_date')) fail(path, 'invalid range');
    }
  };
  if (plan.rest_days != null) restDays(plan.rest_days, 'plan.json rest_days');
  const labels = ['Physical books', 'Digital books', 'Audiobooks'];
  if ('schedule_revisions' in plan) {
    const path = 'plan.json schedule_revisions', ids = new Set();
    if (!Array.isArray(plan.schedule_revisions) || !plan.schedule_revisions.length) fail(path, 'must be a non-empty list');
    for (const revision of plan.schedule_revisions) {
      if (!object(revision)) fail(path, 'invalid schedule revision');
      if (revision.kind === 'surviving') {
        if ('id' in revision || 'at' in revision) fail(path, 'surviving baseline cannot have a revision date or ID');
      } else {
        if (!['initial', 'baseline', 'deadline', 'start'].includes(revision.kind)
            || typeof revision.id !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(revision.id)
            || ids.has(revision.id) || typeof revision.at !== 'string' || !Number.isFinite(Date.parse(revision.at))
            || new Date(revision.at).toISOString() !== revision.at) fail(path, 'invalid revision identity or date');
        ids.add(revision.id);
      }
      if (date(revision.end_date, path) < date(revision.start_date, path)) fail(path, 'finish date precedes start date');
      restDays(revision.rest_days, path);
      if (!Array.isArray(revision.books)) fail(path, 'scheduled books must be a list');
      for (const book of revision.books) {
        if (!object(book) || typeof book.id !== 'string' || !book.id.trim()
            || typeof book.title !== 'string' || !labels.includes(book.format)
            || !Number.isFinite(book.daily_target) || book.daily_target < 0) fail(path, 'invalid scheduled book');
        date(book.start_date, path);
        date(book.deadline, path);
        if ('deadline_override' in book) date(book.deadline_override, path);
        if ('start_date_override' in book) date(book.start_date_override, path);
      }
    }
  }
  const parseSections = (payload, prefix) => {
    if (!Array.isArray(payload.sections)) fail(prefix, 'sections must be a list');
    const seenLabels = new Set(), ids = new Set(), books = new Map();
    for (const section of payload.sections) {
      if (!object(section) || typeof section.label !== 'string' || !labels.includes(section.label.trim())) fail(prefix, 'unknown section');
      const label = section.label.trim(), audio = label === 'Audiobooks';
      if (seenLabels.has(label)) fail(prefix, 'duplicate section');
      seenLabels.add(label);
      const list = section.books === undefined ? [] : section.books;
      if (!Array.isArray(list)) fail(prefix, 'books must be a list');
      const sectionIds = new Map();
      for (const [index, raw] of list.entries()) {
        const path = `${prefix} ${label} book ${index + 1}`;
        if (!object(raw) || typeof raw.id !== 'string' || !raw.id.trim()) fail(path, 'stable book ID is required');
        // Every reader keys books by the trimmed ID, so reject collisions after trimming.
        const id = raw.id.trim();
        if (ids.has(id)) fail(path, 'duplicate book ID');
        ids.add(id);
        if ('reading_sessions' in raw) fail(path, 'reading history belongs in sessions.json');
        if (raw.title === undefined || (typeof raw.title === 'string' && !raw.title.trim())) fail(path, 'title is required');
        if ('page_density' in raw && (label !== 'Physical books' || !['light', 'standard', 'dense'].includes(raw.page_density))) {
          fail(path, 'page_density must be light, standard, or dense and is only for physical books');
        }
        let start, end;
        if (audio) {
          if ('start_time_seconds' in raw && 'end_time_seconds' in raw) {
            start = integer(raw.start_time_seconds, path); end = integer(raw.end_time_seconds, path);
          } else { start = 0; end = integer(raw.duration_seconds !== undefined ? raw.duration_seconds : raw.pages !== undefined ? raw.pages : 0, path); }
        } else if ('start_page' in raw && 'end_page' in raw) {
          start = integer(raw.start_page, path); end = integer(raw.end_page, path);
        } else { start = 1; end = integer(raw.pages === undefined ? 0 : raw.pages, path); }
        if (start < 0 || end < start) fail(path, 'invalid book range');
        const total = end - start + (audio ? 0 : 1);
        const currentKey = audio ? 'current_time_seconds' : 'current_page';
        const amountKey = audio ? 'time_listened_seconds' : 'pages_read';
        // The parser converts the amount before the stricter bundle progress checks.
        const amount = integer(raw[amountKey] === undefined ? 0 : raw[amountKey], path);
        if (amount < 0) fail(path, 'negative progress');
        progress(raw, currentKey, start, end, `${path}.${currentKey}`);
        progress(raw, amountKey, 0, total, `${path}.${amountKey}`);
        if (audio) progress(raw, 'remaining_time_seconds', 0, total, `${path}.remaining_time_seconds`);
        if (raw[currentKey] != null && raw[amountKey] != null && raw[amountKey] !== raw[currentKey] - start + (audio ? 0 : 1)) fail(path, 'progress conflicts with current position');
        if (audio && raw[currentKey] != null && raw.remaining_time_seconds != null && raw.remaining_time_seconds !== end - raw[currentKey]) fail(path, 'remaining time conflicts with current position');
        let current = audio && raw.remaining_time_seconds != null ? end - raw.remaining_time_seconds : raw[currentKey];
        if (current == null && amount > 0) current = Math.min(end, start + amount - (audio ? 0 : 1));
        progress(raw, 'carry_position', start, end, `${path}.carry_position`);
        if (raw.carry_position != null && (current == null || current < raw.carry_position)) fail(path, 'progress precedes carried position');
        if (raw.baseline_schedule != null) {
          const baseline = raw.baseline_schedule;
          if (!object(baseline)) fail(path, 'baseline_schedule must be an object');
          date(baseline.start_date, `${path}.baseline_schedule.start_date`);
          date(baseline.deadline, `${path}.baseline_schedule.deadline`);
          if (typeof baseline.daily_target !== 'number' || !Number.isFinite(baseline.daily_target) || baseline.daily_target < 0) fail(path, 'invalid baseline daily target');
          if (baseline.opening_pages != null) {
            if (audio) fail(path, 'opening pages require a page range');
            progress(baseline, 'opening_pages', 0, total, `${path}.baseline_schedule.opening_pages`);
          }
        }
        for (const key of ['deadline_override', 'start_date_override', 'target_completed_date']) {
          if (raw[key] != null && raw[key] !== '') date(raw[key], `${path}.${key}`);
        }
        sectionIds.set(id, index + 1);
        books.set(id, { start, end, total, audio, current: current ?? null, carry: raw.carry_position });
      }
      const groups = section.simultaneous_groups === undefined ? [] : section.simultaneous_groups;
      if (!Array.isArray(groups)) fail(prefix, 'simultaneous groups must be a list');
      const used = new Set();
      for (const group of groups) {
        if (!Array.isArray(group)) fail(prefix, 'simultaneous group must be a list');
        const numbers = group.map((item) => sectionIds.has(item) ? sectionIds.get(item) : integer(item, prefix)).sort((a, b) => a - b);
        if (numbers.length < 2 || numbers.some((n, i) => n < 1 || n > list.length || used.has(n) || (i && n !== numbers[i - 1] + 1))) fail(prefix, 'invalid simultaneous group');
        numbers.forEach((n) => used.add(n));
      }
    }
    if (seenLabels.size !== labels.length) fail(prefix, 'all three book sections are required');
    return books;
  };
  const books = parseSections(booksFile, 'books.json');
  if (sessionsFile.retained !== undefined) {
    if (!object(sessionsFile.retained)) fail('sessions.json', 'retained sessions must be an object');
    for (const [id, row] of Object.entries(sessionsFile.retained)) {
      if (!object(row) || !id || row.id !== id || id.trim() !== id
        || typeof row.book_id !== 'string' || !row.book_id.trim() || row.book_id.trim() !== row.book_id
        || !labels.includes(row.format) || typeof row.deleted !== 'boolean'
        || !Number.isSafeInteger(row.position) || row.position < 0
        || !Number.isSafeInteger(row.start_position) || row.start_position < -1
        || (!row.deleted && row.position <= row.start_position)) fail('sessions.json', 'invalid retained session');
      date(row.date, 'retained session date');
    }
  }
  if (sessionsFile.erased_books !== undefined) {
    if (!object(sessionsFile.erased_books)) fail('sessions.json', 'erased books must be an object');
    for (const [id, day] of Object.entries(sessionsFile.erased_books)) {
      if (!id || id.trim() !== id) fail('sessions.json', 'invalid erased book');
      date(day, 'erased book date');
    }
  }
  if (sessionsFile.erasure_versions !== undefined) {
    if (!object(sessionsFile.erasure_versions)) fail('sessions.json', 'erasure versions must be an object');
    for (const [id, version] of Object.entries(sessionsFile.erasure_versions)) {
      if (!Object.hasOwn(sessionsFile.erased_books || {}, id) || !Number.isSafeInteger(version) || version < 1
        || nonIntegers.get(sessionsFile.erasure_versions)?.has(id)) fail('sessions.json', 'invalid erasure version');
    }
  }
  const erasureToken = token => typeof token === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(token);
  if (sessionsFile.erasure_tokens !== undefined) {
    if (!object(sessionsFile.erasure_tokens)) fail('sessions.json', 'erasure tokens must be an object');
    for (const [id, token] of Object.entries(sessionsFile.erasure_tokens)) {
      if (!Object.hasOwn(sessionsFile.erasure_versions || {}, id) || !erasureToken(token)) fail('sessions.json', 'invalid erasure token');
    }
  }
  if (sessionsFile.erasure_ancestors !== undefined) {
    if (!object(sessionsFile.erasure_ancestors)) fail('sessions.json', 'erasure ancestors must be an object');
    for (const [id, tokens] of Object.entries(sessionsFile.erasure_ancestors)) {
      if (!Object.hasOwn(sessionsFile.erasure_tokens || {}, id) || !Array.isArray(tokens) || !tokens.every(erasureToken)
        || new Set(tokens).size !== tokens.length || tokens.includes(sessionsFile.erasure_tokens[id])) {
        fail('sessions.json', 'invalid erasure ancestors');
      }
    }
  }
  if (!object(sessionsFile.sessions)) fail('sessions.json', 'sessions must be an object');
  if (Object.keys(sessionsFile.sessions).length !== books.size || Object.keys(sessionsFile.sessions).some((id) => !books.has(id))) fail('sessions.json', 'session lists must match book IDs');
  const sessionIds = new Set();
  for (const [id, book] of books) {
    const sessions = sessionsFile.sessions[id], path = `sessions.json ${id}`;
    if (!Array.isArray(sessions)) fail(path, 'session list must be an array');
    let previous = book.carry ?? null;
    const events = new Map();
    for (const session of sessions) {
      if (!object(session) || typeof session.id !== 'string' || !session.id.trim()) fail(path, 'stable session ID is required');
      if (sessionIds.has(session.id)) fail(path, 'duplicate session ID');
      sessionIds.add(session.id);
      const sessionDate = date(session.date, `${path} date`);
      const currentKey = book.audio ? 'current_time_seconds' : 'current_page';
      const amountKey = book.audio ? 'time_listened_seconds' : 'pages_read';
      progress(session, currentKey, book.start, book.end, `${path}.${currentKey}`);
      progress(session, amountKey, 0, book.total, `${path}.${amountKey}`);
      if (book.audio) progress(session, 'remaining_time_seconds', 0, book.total, `${path}.remaining_time_seconds`);
      if (session[amountKey] != null && session[amountKey] <= 0 && session.deleted !== true) fail(path, 'session progress must be positive');
      let current, amount;
      if (book.audio && session.remaining_time_seconds != null) current = book.end - session.remaining_time_seconds;
      else if (currentKey in session) current = integer(session[currentKey], path);
      if (current !== undefined) {
        amount = amountKey in session ? integer(session[amountKey], path) : current - (previous ?? (book.start - (book.audio ? 0 : 1)));
      } else {
        amount = integer(book.audio ? (session.pages ?? session.pages_read) : session.pages, path);
        current = (previous ?? (book.start - (book.audio ? 0 : 1))) + amount;
      }
      if (amount <= 0 && session.deleted !== true) fail(path, 'session progress must be positive');
      current = Math.min(book.end, Math.max(book.start, current));
      const normalizedId = session.id.trim(), existing = events.get(normalizedId);
      if (existing && (existing.date !== sessionDate || existing.current !== current || existing.amount !== amount)) fail(path, 'conflicting reading session UUID');
      if (existing) existing.deleted ||= session.deleted === true;
      else events.set(normalizedId, { date: sessionDate, current, amount, deleted: session.deleted === true });
      if (session.deleted !== true) previous = Math.max(previous ?? current, current);
    }
    const active = [...events.values()].filter((event) => !event.deleted);
    let completed = book.carry ?? book.start - (book.audio ? 0 : 1);
    for (const event of active.sort((a, b) => a.date - b.date || a.current - b.current)) {
      if (event.current <= completed) fail(path, 'reading session progress must advance in date order');
      completed = event.current;
    }
    const derived = active.length ? completed : sessions.length ? book.carry ?? null : book.current;
    if (derived !== book.current) fail(path, 'book progress conflicts with reading sessions');
  }
  const quarter = window.ReadingQuarter;
  const legacyArray = Array.isArray(booksFile.planned_quarter);
  if ('queued_quarters' in booksFile && (!Array.isArray(booksFile.queued_quarters) || legacyArray)) {
    fail('books.json queued_quarters', 'must be a list accompanying a single first draft');
  }
  const queue = quarter.queueFromJson(booksFile);
  const multiple = queue.length > 1 || legacyArray;
  const queuedRanges = [], queuedIds = new Set(books.keys()), draftIds = new Set();
  for (const [index, planned] of queue.entries()) {
    const path = `books.json planned_quarter${multiple ? ` entry ${index + 1}` : ''}`;
    if (!object(planned)) fail(path, 'must be an object');
    const start = date(planned.start_date, 'planned_quarter start_date');
    let end;
    if (planned.end_date === undefined) {
      if (!quarter.isQuarterStart(planned.start_date)) fail(path, 'must start at a quarter boundary');
      end = date(quarter.effectiveEnd(planned.start_date), path);
    } else {
      end = date(planned.end_date, 'planned_quarter end_date');
      if (end < start) fail(path, 'end date must be on or after the start date');
    }
    // Legacy calendar-only drafts could predate the current plan. Keep them
    // readable as single drafts, but require valid dates when adding to them.
    if ((multiple || planned.end_date !== undefined) && start <= planEnd) fail(path, 'start date must be after the current plan ends');
    const id = quarter.draftId(planned);
    if (typeof id !== 'string' || !id.trim() || draftIds.has(id)) fail(path, 'queued drafts must have unique IDs');
    draftIds.add(id);
    queuedRanges.push({ start, end });
    for (const [id, book] of parseSections(planned, path)) {
      if (queuedIds.has(id) || (book.current != null && (!book.audio || book.current > book.start))) fail(path, 'planned books must have unique IDs and no progress');
      queuedIds.add(id);
    }
  }
  queuedRanges.sort((a, b) => a.start - b.start);
  if (queuedRanges.some(({ start }, index) => index > 0 && start <= queuedRanges[index - 1].end)) {
    fail('books.json planned_quarter', 'queued date ranges must not overlap');
  }
};
