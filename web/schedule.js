// Baseline scheduling for the web app, based on the desktop calculation model.
(() => {
  const DAY_MS = 86400000;
  const AUDIOBOOKS = 'Audiobooks';
  const PHYSICAL_BOOKS = 'Physical books';
  const densityEffect = { light: -1, standard: 0, dense: 1 };

  const parse = (value) => {
    // The desktop bundle accepts non-padded month and day numbers.
    const match = typeof value === 'string' && /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);
    if (!match) throw new Error(`Invalid date: ${value}`);
    const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
    const date = new Date(0);
    // Unlike Date.UTC, this preserves bundle years 0001–0099.
    date.setUTCFullYear(year, month - 1, day);
    if (year < 1 || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) throw new Error(`Invalid date: ${value}`);
    return date.getTime() / DAY_MS;
  };
  const iso = (day) => new Date(day * DAY_MS).toISOString().slice(0, 10);
  const total = (items) => items.reduce((sum, item) => sum + item, 0);

  // Rest-day ranges are validated, sorted and merged exactly like the desktop app.
  const normalizeRestDays = (ranges) => {
    const parsed = (ranges || []).map((range) => {
      const start = parse(range.start ?? range.start_date);
      const end = parse(range.end ?? range.end_date);
      if (end < start) throw new Error('A rest-day end date must be on or after its start date.');
      return { start, end };
    }).sort((a, b) => a.start - b.start);
    const merged = [];
    for (const range of parsed) {
      const last = merged[merged.length - 1];
      if (!last || range.start > last.end + 1) merged.push({ ...range });
      else last.end = Math.max(last.end, range.end);
    }
    return merged;
  };

  // Merged rest-day ranges are sorted and disjoint, so counts and single days can be
  // derived arithmetically instead of materializing every day in the interval.
  const countDays = (start, end, restDays) => {
    if (end < start) return 0;
    let days = end - start + 1;
    for (const range of restDays) {
      const from = Math.max(range.start, start), to = Math.min(range.end, end);
      if (to >= from) days -= to - from + 1;
    }
    return days;
  };

  // The index-th reading day of the interval, or null when the index is out of range.
  const dayAt = (start, end, restDays, index) => {
    if (end < start || index < 0) return null;
    let cursor = start;
    for (const range of restDays) {
      if (range.end < cursor) continue;
      if (range.start > end) break;
      const before = Math.max(range.start, cursor) - cursor;
      if (index < before) return cursor + index;
      index -= before;
      cursor = Math.max(cursor, range.end + 1);
      if (cursor > end) return null;
    }
    return index <= end - cursor ? cursor + index : null;
  };

  const firstDay = (start, end, restDays) => dayAt(start, end, restDays, 0);

  const availableDayCount = (startIso, endIso, restDays = []) => {
    const start = parse(startIso), end = parse(endIso);
    return end < start ? 0 : countDays(start, end, normalizeRestDays(restDays));
  };

  // Long plans are valid data, but no view needs every day listed. Refuse to
  // materialize one rather than silently truncating it or exhausting memory.
  const MAX_LISTED_DAYS = 10000;
  const availableReadingDays = (startIso, endIso, restDays) => {
    const start = parse(startIso), end = parse(endIso);
    if (end < start) return [];
    const rest = normalizeRestDays(restDays);
    const days = countDays(start, end, rest);
    if (days > MAX_LISTED_DAYS) {
      throw new RangeError(`Refusing to list ${days} reading days; the limit is ${MAX_LISTED_DAYS}. Use availableDayCount for long intervals.`);
    }
    return Array.from({ length: days }, (_, index) => iso(dayAt(start, end, rest, index)));
  };

  const count = (book, key, fallback) => (book[key] == null ? fallback : Number(book[key]));

  // Physical and digital books use pages; audiobooks use seconds.
  const units = (book, audio) => {
    const start = audio ? count(book, 'start_time_seconds', 0) : count(book, 'start_page', 1);
    const end = audio
      ? count(book, 'end_time_seconds', count(book, 'duration_seconds', count(book, 'pages', 0)))
      : count(book, 'end_page', count(book, 'pages', 0));
    const work = Math.max(0, end - start + (audio ? 0 : 1));
    let current = audio ? (book.remaining_time_seconds != null ? end - Number(book.remaining_time_seconds) : book.current_time_seconds) : book.current_page;
    if (current == null) {
      const read = count(book, audio ? 'time_listened_seconds' : 'pages_read', 0);
      current = read > 0 ? start + read - (audio ? 0 : 1) : null;
    }
    const completed = current == null ? 0 : Math.min(Math.max(Number(current) - start + (audio ? 0 : 1), 0), work);
    return { total: work, completed, remaining: work - completed };
  };

  const sectionsFromBooksFile = (booksFile) => (booksFile.sections || []).map((section) => {
    const label = String(section.label).trim();
    const audio = label === AUDIOBOOKS;
    const books = (section.books || []).map((book, index) => ({
      number: index + 1,
      id: String(book.id).trim(),
      title: typeof book.title === 'string' ? book.title : String(book.title ?? ''),
      audio,
      baseline: book.baseline_schedule,
      ...(label === PHYSICAL_BOOKS ? { density: book.page_density ?? 'standard' } : {}),
      deadlineOverride: book.deadline_override == null ? null : String(book.deadline_override),
      startDateOverride: book.start_date_override == null ? null : String(book.start_date_override),
      ...units(book, audio),
    }));
    const numbers = new Map(books.map((book) => [book.id, book.number]));
    const groups = (section.simultaneous_groups || []).map((group) => group
      .map((item) => (typeof item === 'string' && numbers.has(item.trim()) ? numbers.get(item.trim()) : Number(item)))
      .sort((a, b) => a - b));
    return { label, audio, books, groups };
  });

  // A book with its own override leaves its simultaneous group for scheduling purposes.
  const activeGroups = (section) => section.groups
    .map((group) => group.filter((number) => {
      const book = section.books.find((item) => item.number === number);
      return book && !book.deadlineOverride && !book.startDateOverride;
    }))
    .filter((group) => group.length >= 2);

  const effectiveRemainingStart = (start, end, today, restDays) => {
    const candidate = Math.min(Math.max(start, today), end);
    const day = firstDay(candidate, end, restDays);
    return day == null ? end : day;
  };

  // Books are scheduled in order at the section's pace; groups share a start and deadline.
  // A rollover schedules unfinished work instead of whole books and skips rest days.
  const calculateDeadlines = (section, start, end, dailyPace, groups, workOf, restDays = []) => {
    const groupByFirst = new Map(groups.map((group) => [group[0], group]));
    const grouped = new Set(groups.flat());
    const byNumber = new Map(section.books.map((book) => [book.number, book]));
    const readingDayCount = countDays(start, end, restDays);
    const deadlines = [];
    let cumulativeWork = 0, previousDays = 0;
    for (const book of section.books) {
      if (grouped.has(book.number) && !groupByFirst.has(book.number)) continue;
      const group = groupByFirst.get(book.number) || [book.number];
      const groupBooks = group.map((number) => byNumber.get(number));
      const groupWork = total(groupBooks.map(workOf));
      cumulativeWork += groupWork;
      const cumulativeDays = dailyPace <= 0 || cumulativeWork === 0 ? previousDays : Math.max(1, Math.ceil(cumulativeWork / dailyPace - 1e-9));
      const allocated = cumulativeDays - previousDays;
      const deadline = readingDayCount ? dayAt(start, end, restDays, Math.max(0, Math.min(cumulativeDays, readingDayCount) - 1)) : end;
      const groupStart = readingDayCount ? (allocated === 0 ? deadline : dayAt(start, end, restDays, previousDays) ?? end) : end;
      for (const member of groupBooks) deadlines.push({ book: member, start: groupStart, deadline });
      previousDays = cumulativeDays;
    }
    return deadlines;
  };

  // Dates can be allocated by effort, but daily targets always use actual work.
  const restAdjustedTargets = (section, deadlines, restDays, workOf) => {
    const groupOf = new Map();
    for (const group of activeGroups(section)) for (const number of group) groupOf.set(number, group);
    const byNumber = new Map(section.books.map((book) => [book.number, book]));
    const targets = new Map();
    for (const deadline of deadlines) {
      const group = groupOf.get(deadline.book.number) || [deadline.book.number];
      const groupBooks = group.map((number) => byNumber.get(number));
      const groupWork = total(groupBooks.map(workOf));
      const groupDays = countDays(deadline.start, deadline.deadline, restDays);
      const groupPace = groupWork && groupDays ? groupWork / groupDays : 0;
      const work = workOf(deadline.book);
      targets.set(deadline.book.number, groupWork && work ? groupPace * work / groupWork : 0);
    }
    return targets;
  };

  const calculateBaselines = (sections, startIso, endIso, restDays, remaining = false) => {
    const start = parse(startIso), end = parse(endIso);
    if (end < start) throw new Error('The plan finish date is before its start date.');
    const rest = normalizeRestDays(restDays);
    const baselines = {};
    for (const section of sections) {
      if (!section.books.length) continue;
      const workOf = remaining ? (book) => book.remaining : (book) => book.total;
      const work = total(section.books.map(workOf));
      const physical = section.label === PHYSICAL_BOOKS;
      const mixed = physical &&
        new Set(section.books.filter(book => workOf(book) > 0).map(book => book.density)).size > 1;
      const allocationRest = remaining || physical ? rest : [];
      const periodDays = countDays(start, end, allocationRest);
      // Half of the maximum tilt at 10 pages per reading day; never above 40%.
      const tilt = mixed && periodDays ? 0.4 * work / (work + 10 * periodDays) : 0;
      const effortOf = tilt ? book => workOf(book) * (1 + tilt * (densityEffect[book.density] ?? 0)) : workOf;
      const effort = tilt ? total(section.books.map(effortOf)) : work;
      const dailyPace = periodDays ? effort / periodDays : 0;
      const deadlines = calculateDeadlines(section, start, end, dailyPace, activeGroups(section), effortOf, allocationRest);
      const targets = restAdjustedTargets(section, deadlines, rest, workOf);
      for (const deadline of deadlines) {
        baselines[deadline.book.id] = {
          startDate: iso(deadline.start),
          deadline: iso(deadline.deadline),
          dailyTarget: targets.get(deadline.book.number),
        };
      }
    }
    return baselines;
  };

  // An override's opening progress and new pace must use the same remaining work.
  const updatedOpening = (book, baseline) => !book.audio && baseline?.openingPages != null
    ? { openingPages: book.total - book.remaining } : {};

  // A deadline override replaces one book's baseline without recalculating unrelated books.
  const applyDeadlineOverride = (section, baselines, book, override, planEndIso, todayIso, restDays, { persisted = false } = {}) => {
    const baseline = baselines[book.id];
    if (!baseline) throw new Error('Calculate the schedule before setting a deadline override.');
    const today = parse(todayIso), planEnd = parse(planEndIso);
    const overrideDay = override ? parse(override) : null;
    if (overrideDay != null) {
      // A valid saved deadline becoming overdue is not an invalid edit.
      if (!persisted && overrideDay < today) throw new Error('A deadline override cannot be before today.');
      if (overrideDay > planEnd) throw new Error('A deadline override cannot be after the plan finish date.');
    }
    const rest = normalizeRestDays(restDays);
    const containingGroup = section.groups.find((group) => group.includes(book.number)) || null;
    book.deadlineOverride = override || null;
    let deadline = planEnd;
    if (overrideDay != null) {
      deadline = overrideDay;
    } else if (containingGroup) {
      const other = containingGroup
        .map((number) => section.books.find((item) => item.number === number))
        .find((item) => item && item.id !== book.id && baselines[item.id]);
      if (other) deadline = parse(baselines[other.id].deadline);
    }
    const remaining = book.remaining;
    const paceStart = effectiveRemainingStart(parse(baseline.startDate), deadline, today, rest);
    const days = countDays(paceStart, deadline, rest);
    baselines[book.id] = { startDate: iso(paceStart), deadline: iso(deadline), dailyTarget: remaining && days ? remaining / days : 0,
      ...updatedOpening(book, baseline) };
    if (containingGroup) {
      const active = containingGroup.filter((number) => {
        const member = section.books.find((item) => item.number === number);
        return member && !member.deadlineOverride && !member.startDateOverride;
      });
      if (active.length >= 2) {
        const reference = baselines[section.books.find((item) => item.number === active[0]).id];
        const sharedStart = parse(reference.startDate), sharedDeadline = parse(reference.deadline);
        const groupBooks = active.map((number) => section.books.find((item) => item.number === number));
        const groupRemaining = total(groupBooks.map((item) => item.remaining));
        const groupStart = effectiveRemainingStart(sharedStart, sharedDeadline, today, rest);
        const groupDays = countDays(groupStart, sharedDeadline, rest);
        const groupPace = groupRemaining && groupDays ? groupRemaining / groupDays : 0;
        for (const member of groupBooks) {
          baselines[member.id] = {
            startDate: iso(groupStart),
            deadline: iso(sharedDeadline),
            dailyTarget: groupRemaining && member.remaining ? groupPace * member.remaining / groupRemaining : 0,
            ...updatedOpening(member, baselines[member.id]),
          };
        }
      }
    }
    return baselines;
  };

  // Persisted overrides are reapplied after a calculation, in book order.
  const applyStartOverride = (book, baselines, override, planStart, today, restDays) => {
    const baseline = baselines[book.id];
    if (!baseline) throw new Error('Calculate the schedule before setting a start date override.');
    const start = override || planStart;
    if (parse(start) > parse(baseline.deadline)) throw new Error('Start date override cannot be after the deadline.');
    const rest = normalizeRestDays(restDays);
    const effective = effectiveRemainingStart(parse(start), parse(baseline.deadline), parse(today), rest);
    const days = countDays(effective, parse(baseline.deadline), rest);
    baselines[book.id] = { ...baseline, startDate: start, dailyTarget: days ? book.remaining / days : 0, ...updatedOpening(book, baseline) };
  };
  const applyPersistedOverrides = (sections, baselines, planEndIso, todayIso, restDays, { replan = false } = {}) => {
    for (const section of sections) {
      for (const book of section.books) {
        if (book.deadlineOverride) applyDeadlineOverride(section, baselines, book, book.deadlineOverride, planEndIso, todayIso, restDays, { persisted: true });
      }
      for (const book of section.books) {
        if (!book.startDateOverride) continue;
        const baseline = baselines[book.id];
        // A redistributed automatic window must not end before a pinned start.
        const pinned = parse(book.startDateOverride), planEnd = parse(planEndIso);
        if ((replan || section.label === PHYSICAL_BOOKS) && !book.deadlineOverride && parse(baseline.deadline) < pinned && pinned <= planEnd) {
          baseline.deadline = iso(firstDay(pinned, planEnd, normalizeRestDays(restDays)) ?? pinned);
        }
        applyStartOverride(book, baselines, book.startDateOverride, baseline.startDate, todayIso, restDays);
      }
    }
    return baselines;
  };

  const validateGroups = (books, groups) => {
    const used = new Set();
    return groups.map((group) => {
      const ids = group.map(Number).sort((a, b) => a - b);
      if (ids.length < 2) throw new Error('Choose at least two books to read together.');
      if (new Set(ids).size !== ids.length) throw new Error('Each book can appear only once in a simultaneous group.');
      if (ids[0] < 1 || ids[ids.length - 1] > books.length) throw new Error(`Book numbers must be from 1 to ${books.length}.`);
      if (ids.some((number, index) => number !== ids[0] + index)) throw new Error('Books read together must be consecutive in the section.');
      if (ids.some((number) => used.has(number))) throw new Error('A book can belong to only one simultaneous group.');
      for (const number of ids) used.add(number);
      return ids;
    });
  };

  // Local group and override edits are layered over what the imported bundle stores.
  const withLocalSettings = (sections, groups, overrides, startOverrides) => sections.map((section) => ({
    ...section,
    groups: groups && groups[section.label] ? groups[section.label].map((group) => group.map(Number).sort((a, b) => a - b)) : section.groups,
    books: section.books.map((book) => ({
      ...book,
      deadlineOverride: overrides && overrides[book.id] !== undefined ? overrides[book.id] : book.deadlineOverride,
      startDateOverride: startOverrides && startOverrides[book.id] !== undefined ? startOverrides[book.id] : book.startDateOverride,
    })),
  }));

  const paceForWindow = (book, start, deadline, today, rest) => {
    const candidate = Math.min(Math.max(start, today), deadline);
    const days = countDays(candidate, deadline, rest);
    return days ? book.remaining / days : 0;
  };
  const formatPagePace = (pace) => String(Math.ceil(pace));

  // Current required pace only reads the saved baseline; it never changes it.
  const requiredPace = (sections, baselines, todayIso, restDays) => {
    const today = parse(todayIso);
    const rest = normalizeRestDays(restDays);
    const pace = {};
    for (const section of sections) {
      for (const book of section.books) {
        const baseline = baselines[book.id];
        if (!baseline) continue;
        pace[book.id] = paceForWindow(book, parse(baseline.startDate), parse(baseline.deadline), today, rest);
      }
    }
    return pace;
  };

  const readSavedBaseline = ({ baseline: saved, total }) => (
    saved?.start_date && saved.deadline && Number.isFinite(Number(saved.daily_target))
      ? { startDate: saved.start_date, deadline: saved.deadline, dailyTarget: Number(saved.daily_target),
        ...(saved.opening_pages != null && { openingPages: Math.min(total, saved.opening_pages) }) }
      : null
  );
  const serializeBaseline = (baseline) => baseline ? {
    start_date: baseline.startDate, deadline: baseline.deadline, daily_target: baseline.dailyTarget,
    ...(baseline.openingPages != null && { opening_pages: baseline.openingPages }),
  } : null;
  const savedSectionBaselines = (booksFile, section) => {
    if (booksFile.sections.find((item) => item.label.trim() === section.label).baseline_needs_recalculation) return null;
    const entries = section.books.map((book) => [book.id, readSavedBaseline(book)]);
    return entries.every(([, baseline]) => baseline) ? Object.fromEntries(entries) : null;
  };

  const stateFromBundle = (planFile, booksFile) => {
    const sections = sectionsFromBooksFile(booksFile);
    const baselines = {};
    let complete = true;
    for (const section of sections) {
      for (const book of section.books) {
        const saved = readSavedBaseline(book);
        if (saved) {
          baselines[book.id] = saved;
        } else {
          complete = false;
        }
      }
    }
    let restDays;
    try {
      restDays = normalizeRestDays(planFile.rest_days).map((range) => ({ start: iso(range.start), end: iso(range.end) }));
    } catch {
      restDays = [];
    }
    return {
      version: 1,
      startDate: planFile.start_date,
      endDate: planFile.end_date,
      restDays,
      groups: Object.fromEntries(sections.map((section) => [section.label, section.groups.map((group) => [...group])])),
      overrides: Object.fromEntries(sections.flatMap((section) => section.books.map((book) => [book.id, book.deadlineOverride || null]))),
      startOverrides: Object.fromEntries(sections.flatMap((section) => section.books.map((book) => [book.id, book.startDateOverride || null]))),
      baselines,
      needsRecalculation: !complete || (booksFile.sections || []).some((section) => section.baseline_needs_recalculation),
    };
  };

  // Only a book imported without history can use its stored position at daybreak.
  // Today's sessions count toward meeting the target, but cannot move it.
  const progressToday = (book, sessions, label, today) => {
    const audio = label.trim() === AUDIOBOOKS;
    const { total, completed: stored } = units(book, audio);
    let daybreak = stored, throughToday = stored;
    if (sessions?.length) {
      const origin = audio ? book.start_time_seconds ?? 0 : (book.start_page ?? 1) - 1;
      daybreak = throughToday = (book.carry_position ?? origin) - origin;
      for (const { session, position, deleted } of window.readingSessionDetails(book, sessions, label)) {
        if (deleted) continue;
        const day = parse(session.date);
        if (day > today) break;
        throughToday = Math.min(total, Math.max(throughToday, position - origin));
        if (day < today) daybreak = throughToday;
      }
    }
    return { total, stored, daybreak, throughToday };
  };

  const readingNow = (book, sessions, label, baseline, todayIso) => {
    const today = parse(todayIso);
    if (!baseline || parse(baseline.startDate) > today || today > parse(baseline.deadline)) return false;
    const { total, throughToday } = progressToday(book, sessions, label, today);
    return throughToday < total;
  };

  // Only adjust the scheduling copy, never the positions stored in the bundle.
  const setRemainingWork = (section, sectionFile, sessionsByBook, today, asOf) => {
    for (const book of section.books) {
      const raw = sectionFile.books[book.number - 1];
      const progress = progressToday(raw, sessionsByBook[book.id], section.label, today);
      book.remaining = book.total - progress[asOf];
    }
  };

  const bookTarget = (book, sessions, label, { start, deadline, today, rest, selectedDay = today }) => {
    const { total, stored, daybreak, throughToday } = progressToday(book, sessions, label, today);
    // Keep current required pace separate from the pace frozen at daybreak.
    const paceFrom = completed => paceForWindow({ remaining: total - completed }, start, deadline, today, rest);
    const dailyPace = paceFrom(selectedDay < today ? stored : throughToday);
    const frozenPace = paceFrom(daybreak);
    const atDay = (date) => {
      if (date > deadline) return total;
      // Past dates keep the previous rule, based on stored progress.
      const base = date < today ? stored : daybreak;
      const pace = date < today ? paceFrom(stored) : frozenPace;
      const from = base && today > start ? today : start;
      return Math.min(total, base + Math.ceil(pace * countDays(from, date, rest) - 1e-9));
    };
    return { atDay, completed: throughToday, dailyPace };
  };

  // A missing schedule on one book does not invalidate its siblings' saved windows.
  const targetBaselines = (planFile, sectionFile, todayIso, sessionsByBook = {}, dateIso = todayIso) => {
    const booksFile = { sections: [sectionFile] };
    const [section] = sectionsFromBooksFile(booksFile);
    const today = parse(todayIso), rest = normalizeRestDays(planFile.rest_days);
    const planStart = parse(planFile.start_date), end = parse(planFile.end_date);
    const start = effectiveRemainingStart(planStart, end, today, rest);
    const calculateRemaining = () => calculateBaselines([section], iso(start), planFile.end_date, planFile.rest_days, true);
    // Backdated entries retain the original whole-section, stored-progress rule.
    if (parse(dateIso) < today) return savedSectionBaselines(booksFile, section) || calculateRemaining();
    const saved = {};
    for (const book of section.books) {
      const baseline = readSavedBaseline(book);
      if (baseline) saved[book.id] = baseline;
    }
    if (section.books.every(book => Object.hasOwn(saved, book.id))) return saved;
    // The fallback divides days by the whole section's remaining work. Freeze
    // every sibling at daybreak, without changing the books in the snapshot.
    setRemainingWork(section, sectionFile, sessionsByBook, today, 'daybreak');
    // Validate start overrides against the book's own deadline, not a shorter
    // fallback slot. Only unscheduled books need the recalculated windows.
    const windows = { ...calculateRemaining(), ...saved };
    applyPersistedOverrides([section], windows, planFile.end_date, todayIso, planFile.rest_days, { replan: planStart <= today && today <= end });
    return { ...windows, ...saved };
  };

  const sessionTarget = (planFile, booksFile, sectionLabel, bookId, dateIso, todayIso = window.ReadingSchedule.today(), sessions = []) => {
    const section = booksFile.sections.find((item) => item.label.trim() === sectionLabel.trim());
    const raw = section?.books.find((item) => item.id === bookId);
    if (!raw) throw new Error('No target available.');
    const rest = normalizeRestDays(planFile.rest_days);
    const today = parse(todayIso), date = parse(dateIso);
    const id = bookId.trim();
    const sessionsByBook = Array.isArray(sessions) ? { [id]: sessions } : sessions;
    const baseline = targetBaselines(planFile, section, todayIso, sessionsByBook, dateIso)[id];
    if (!baseline) throw new Error('No target available.');
    const start = parse(baseline.startDate), deadline = parse(baseline.deadline);
    const { atDay, completed, dailyPace } = bookTarget(raw, sessionsByBook[id], section.label, { start, deadline, today, rest, selectedDay: date });
    const target = atDay(date);
    const audio = section.label.trim() === AUDIOBOOKS;
    const first = Number(raw.start_page ?? 1);
    return {
      value: audio ? formatDuration(units(raw, audio).total - target) : String(target <= 0 ? first : first + target - 1),
      dailyPace: audio ? formatDuration(dailyPace) : formatPagePace(dailyPace),
      units: target,
      completed,
    };
  };

  const formatDuration = (value) => {
    const seconds = Math.max(0, Math.round(value));
    const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds / 60) % 60, remainder = seconds % 60;
    return `${hours}:${String(minutes).padStart(2, '0')}${remainder ? `:${String(remainder).padStart(2, '0')}` : ''}`;
  };

  // The remaining-work plan decides which books appear; page amounts match Session.
  const todayReading = (planFile, booksFile, label, todayIso = window.ReadingSchedule.today(), sessionsByBook) => {
    const sectionFile = booksFile.sections.find((item) => item.label.trim() === label.trim());
    if (!sectionFile) return {};
    const [section] = sectionsFromBooksFile({ sections: [sectionFile] });
    const rest = normalizeRestDays(planFile.rest_days);
    const today = parse(todayIso), planStart = parse(planFile.start_date), end = parse(planFile.end_date);
    if (sessionsByBook) setRemainingWork(section, sectionFile, sessionsByBook, today, 'throughToday');
    const start = effectiveRemainingStart(planStart, end, today, rest);
    const live = calculateBaselines([section], iso(start), planFile.end_date, planFile.rest_days, true);
    const sessionBaselines = section.audio ? null : savedSectionBaselines(booksFile, section) || live;
    const baselines = applyPersistedOverrides([section], { ...live }, planFile.end_date, todayIso, planFile.rest_days, { replan: planStart <= today && today <= end });
    const result = {};
    for (const book of section.books) {
      const baseline = baselines[book.id];
      const first = parse(baseline.startDate), last = parse(baseline.deadline);
      let value = section.audio ? formatDuration(0) : '0';
      let dueToday = false;
      if (today >= first && today <= last && !rest.some((range) => today >= range.start && today <= range.end)) {
        const pace = baseline.dailyTarget;
        if (section.audio) {
          // Audio targets are cumulative rounded units; today's amount is the difference.
          const elapsed = countDays(first, today, rest);
          const audioUnits = Math.max(0, Math.min(book.remaining, Math.ceil(pace * elapsed - 1e-9))
            - Math.min(book.remaining, Math.ceil(pace * (elapsed - 1) - 1e-9)));
          value = formatDuration(audioUnits);
          dueToday = audioUnits > 0;
        } else if (pace > 0) {
          const { startDate, deadline } = sessionBaselines[book.id];
          value = formatPagePace(paceForWindow(book, parse(startDate), parse(deadline), today, rest));
          dueToday = true;
        }
      }
      result[book.id] = { value, dueToday, ...baseline };
    }
    return result;
  };

  window.ReadingSchedule = {
    todayReading,
    readingNow,
    applyStartOverride,
    sectionsFromBooksFile,
    units,
    normalizeRestDays,
    countDays,
    dayAt,
    availableDayCount,
    availableReadingDays,
    activeGroups,
    calculateBaselines,
    serializeBaseline,
    applyDeadlineOverride,
    applyPersistedOverrides,
    validateGroups,
    withLocalSettings,
    requiredPace,
    stateFromBundle,
    targetBaselines,
    progressToday,
    setRemainingWork,
    bookTarget,
    sessionTarget,
    iso,
    parseDate: parse,
    today: () => {
      const now = new Date();
      return `${String(now.getFullYear()).padStart(4, '0')}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    },
  };
})();
