// Category capacity forecasts shared by charts and every metrics view.
// See docs/reading-projections.md for the sampling assumptions and limits.
(() => {
  const { parseDate, iso, normalizeRestDays, countDays, dayAt } = window.ReadingSchedule;
  const DAY_MS = 86400000;
  const MIN_OBSERVATION_DAYS = 7;
  const SIMULATIONS = 201;
  const WINDOW_DAYS = 90;
  const monthDays = (year, month) => [31, year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  const addYears = (day, years) => {
    const date = new Date(day * DAY_MS), year = date.getUTCFullYear() + years;
    if (year > 9999) return parseDate('9999-12-31');
    const month = date.getUTCMonth() + 1;
    return parseDate(`${String(year).padStart(4, '0')}-${month}-${Math.min(date.getUTCDate(), monthDays(year, month))}`);
  };
  const label = (day, today) => {
    const date = new Date(day * DAY_MS);
    const text = `${String(date.getUTCDate()).padStart(2, '0')}/${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
    return date.getUTCFullYear() === new Date(today * DAY_MS).getUTCFullYear() ? text : `${text}/${String(date.getUTCFullYear()).padStart(4, '0')}`;
  };
  const sum = (values) => values.reduce((total, value) => total + value, 0);
  const positive = (value) => Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0;
  const splitAtFinishes = (members, total) => {
    const remaining = members.map((book) => book.remaining).filter((work) => work > 0).sort((a, b) => a - b);
    if (remaining.length < 2) return null;
    // Each breakpoint maps a shared per-book progress level to the group capacity it costs.
    let finishedWork = 0;
    return remaining.map((level, index) => {
      const activeCount = remaining.length - index;
      // Shares spent on finished books plus equal shares for those still reading.
      // Tied last finishes all use the same endpoint as the sequential queue.
      const capacity = level === remaining.at(-1) ? total : finishedWork + level * activeCount;
      finishedWork += level;
      return { level, capacity, activeCount };
    });
  };
  const allocation = (book, stream, split) => {
    const finishCapacity = stream.offset + (split?.find(({ level }) => level === book.remaining)?.capacity ?? stream.remaining);
    const progress = (capacity) => {
      const spent = capacity - stream.offset;
      if (spent <= 0) return book.completed;
      if (capacity >= finishCapacity) return book.total;
      const band = split?.find((band) => spent <= band.capacity);
      const work = band ? band.level - (band.capacity - spent) / band.activeCount : spent / stream.remaining * book.remaining;
      // Do not display completion before capacity reaches it.
      return Math.max(book.completed, Math.min(book.total - 1, Math.floor(book.completed + work + 1e-9)));
    };
    return { finishCapacity, progress };
  };
  const formula = 'Last 90 completed days after the first observation; weight = ½^(age/30). Observed pace = weighted daily total / weights. 201 sampled paths; median finish and P10–P90 range. Categories stay separate; zeros count, rest days without reading do not. Habits may change; this is not a guarantee.';

  const model = ({ sections, sessions = [], restDays = [], today, startDate = today }) => {
    const todayDay = parseDate(today), horizonDay = addYears(todayDay, 10);
    const from = Math.max(todayDay + 1, parseDate(startDate));
    const rest = normalizeRestDays(restDays);
    const resting = (day) => rest.some((range) => range.start <= day && day <= range.end);
    const horizonText = new Date(todayDay * DAY_MS).getUTCFullYear() + 10 > 9999
      ? 'beyond supported date range' : 'beyond 10-year forecast horizon';
    const formats = sections.map((section) => {
      const log = new Map();
      for (const session of sessions) {
        if (session.deleted || session.format !== section.label) continue;
        const day = parseDate(session.date);
        if (day > todayDay) continue;
        const amount = positive(section.audio ? session.time_listened_seconds : session.pages_read);
        log.set(day, (log.get(day) || 0) + amount);
      }
      const first = log.size ? Math.min(...log.keys()) : todayDay;
      const observations = [];
      for (let day = Math.max(first + 1, todayDay - WINDOW_DAYS); day < todayDay; day++) {
        const amount = log.get(day) || 0;
        if (resting(day) && !amount) continue;
        observations.push({ day, amount, weight: 0.5 ** ((todayDay - day - 1) / 30) });
      }
      const weights = sum(observations.map((item) => item.weight));
      const pace = weights ? sum(observations.map((item) => item.weight * item.amount)) / weights : 0;
      const available = observations.length >= MIN_OBSERVATION_DAYS && pace > 0;
      const limitation = observations.length < MIN_OBSERVATION_DAYS
        ? `Not enough history (${observations.length}/${MIN_OBSERVATION_DAYS} completed observation days)`
        : pace <= 0 ? 'Not enough reading progress'
          : observations.length < 30 ? `Limited history (${observations.length} completed observation days)` : '';
      const groupOf = new Map();
      for (const group of window.ReadingSchedule.activeGroups(section)) for (const number of group) groupOf.set(number, group);
      const seen = new Set(), streams = [];
      let queued = 0;
      for (const book of section.books) {
        const group = groupOf.get(book.number) || [book.number];
        if (seen.has(group)) continue;
        seen.add(group);
        const members = group.map((number) => section.books.find((item) => item.number === number));
        const remaining = sum(members.map((member) => Math.max(0, member.remaining)));
        streams.push({ members, remaining, offset: queued, split: splitAtFinishes(members, remaining) });
        queued += remaining;
      }
      // Each path spends one category's capacity, never one full pace per book.
      // Monotone allocation lets us retain daily capacity quantiles, not a path matrix per book.
      const curves = [[], [], []], cumulative = new Float64Array(SIMULATIONS);
      let seed = 0x6d2b79f5;
      const random = () => {
        seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
        return (seed >>> 0) / 4294967296;
      };
      const cdf = [];
      let weight = 0;
      for (const observation of observations) { weight += observation.weight; cdf.push(weight); }
      const draw = () => {
        const target = random() * weights;
        let low = 0, high = cdf.length - 1;
        while (low < high) {
          const middle = (low + high) >>> 1;
          if (target < cdf[middle]) high = middle; else low = middle + 1;
        }
        return observations[low].amount;
      };
      if (available && queued > 0) {
        for (let day = todayDay; day <= horizonDay; day++) {
          if (day >= from && !resting(day)) {
            for (let path = 0; path < SIMULATIONS; path++) cumulative[path] += draw();
          }
          const ordered = [...cumulative].sort((a, b) => a - b);
          [20, 100, 180].forEach((index, quantile) => curves[quantile].push(ordered[index]));
          if (ordered[0] >= queued) break;
        }
      }
      const capacityAt = (day, quantile) => {
        const curve = curves[quantile];
        return curve[Math.max(0, Math.min(curve.length - 1, day - todayDay))] || 0;
      };
      const books = streams.flatMap((stream) => stream.members.map((book) => {
        const share = allocation(book, stream, stream.split);
        const progressAt = (day, quantile = 1) => {
          if (book.remaining <= 0) return book.total;
          if (day <= todayDay) return book.completed;
          if (!available) return -1;
          return share.progress(capacityAt(day, quantile));
        };
        const finish = (quantile) => {
          if (book.remaining <= 0) return todayDay;
          if (!available) return null;
          const index = curves[quantile].findIndex((capacity) => capacity >= share.finishCapacity);
          return index < 0 ? null : todayDay + index;
        };
        const fin = { early: finish(2), likely: finish(1), late: finish(0) };
        const date = (day) => day === null ? null : iso(day);
        const projectionLabel = `Projection · est. end date: ${fin.likely === null ? (available ? horizonText : 'unknown') : label(fin.likely, todayDay)}`;
        const rangeLabel = book.remaining <= 0 ? 'Book finished — no future uncertainty'
          : !available ? `Estimated finish range: ${limitation}`
            : `Estimated finish range: ${fin.early === null ? horizonText : `${label(fin.early, todayDay)}–${fin.late === null ? `unknown (${horizonText})` : label(fin.late, todayDay)}`}`;
        return { ...book, fin, pace, observationDays: observations.length, rangeAvailable: available && book.remaining > 0,
          horizon: iso(horizonDay), projectedDeadline: date(fin.likely), earliestDeadline: date(fin.early), latestDeadline: date(fin.late),
          projectionLabel, rangeLabel, limitation, formula, atDay: progressAt };
      }));
      return { label: section.label, audio: section.audio, log, observations, observationDays: observations.length, pace, available, limitation, streams, books };
    });
    return { formats, books: formats.flatMap((format) => format.books), horizon: iso(horizonDay), formula };
  };

  const flatPace = (format, { startDate, restDays }, today, horizon, pace, { equalSplit = false } = {}) => {
    const from = Math.max(parseDate(today) + 1, parseDate(startDate)), end = parseDate(horizon);
    const rest = normalizeRestDays(restDays);
    const dateAt = (index) => dayAt(from, end, rest, index);
    return new Map(format.streams.flatMap((stream) => {
      // An exact day's capacity starts the next stream on the next reading day.
      const start = pace > 0 ? dateAt(Math.floor(stream.offset / pace + 1e-9)) : null;
      return stream.members.filter((book) => book.remaining > 0).map((book) => {
        const share = allocation(book, stream, equalSplit ? stream.split : null);
        const finish = pace > 0 ? dateAt(Math.max(0, Math.ceil(share.finishCapacity / pace - 1e-9) - 1)) : null;
        return [book.id, { start, finish, atDay: (day) => finish !== null && day >= finish
          ? book.total : share.progress(countDays(from, day, rest) * (pace || 0)) }];
      });
    }));
  };
  const flatObservedPace = (format, state, today, horizon) =>
    flatPace(format, state, today, horizon, format.available ? format.pace : 0, { equalSplit: true });

  let cachedKey, cachedModel;
  const fromBundle = ({ bundle, sections, state, today }) => {
    const retained = window.forecastReadingSessions?.(bundle);
    const sessions = retained ?? bundle.books.sections.flatMap((section) => section.books.flatMap((book) =>
      (bundle.sessions[String(book.id).trim()] || []).map((session) => ({ ...session, book_id: String(book.id).trim(), format: section.label.trim() }))));
    // Future logs may have moved the persisted book position. Anchor only at today's known position.
    const key = JSON.stringify([sections, bundle.books, sessions, state.restDays, state.startDate, today]);
    if (key === cachedKey) return cachedModel;
    const anchored = sections.map((section) => ({ ...section, books: section.books.map((book) => {
      const history = sessions.filter((row) => row.book_id === book.id && row.format === section.label && !row.deleted);
      if (!history.some((row) => parseDate(row.date) > parseDate(today))) return book;
      const raw = bundle.books.sections.find((item) => item.label.trim() === section.label).books.find((item) => item.id.trim() === book.id);
      const start = Number(section.audio ? raw.start_time_seconds ?? 0 : raw.start_page ?? 1);
      const position = (row) => section.audio ? row.current_time_seconds ?? start + book.total - row.remaining_time_seconds : row.current_page;
      const before = start - (section.audio ? 0 : 1);
      const current = Math.max(raw.carry_position ?? before, ...history.filter((row) => parseDate(row.date) <= parseDate(today)).map(position));
      const completed = Math.max(0, Math.min(book.total, current - before));
      return { ...book, completed, remaining: book.total - completed };
    }) }));
    const result = model({ sections: anchored, sessions, restDays: state.restDays, startDate: state.startDate, today });
    cachedKey = key;
    cachedModel = result;
    return result;
  };
  window.ReadingProjection = { model, fromBundle, flatPace, flatObservedPace, MIN_OBSERVATION_DAYS, SIMULATIONS };
})();
