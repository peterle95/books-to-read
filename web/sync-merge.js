// Compare the plan's logical values. The manifest and the contribution implied
// by the previous session are products of a save, not competing reader edits.
window.mergeReadingSnapshots = async (base, device, published, choices) => {
  const conflicts = [];
  const object = v => v != null && typeof v === 'object' && !Array.isArray(v);
  const ordered = v => Array.isArray(v) ? v.map(ordered) : object(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, ordered(v[k])])) : v;
  const eq = (a, b) => JSON.stringify(ordered(a)) === JSON.stringify(ordered(b));
  const invalid = (context,error) => Object.assign(new Error(`${context}: ${error.message}`), { code: 'SYNC_MERGE_INVALID' });
  const describe = v => v === undefined ? 'removed' : typeof v === 'string' ? v : JSON.stringify(v);
  function choose(label, l, r, prefer = 'published', format = describe) {
    conflicts.push({ label, local: format(l), remote: format(r), prefer });
    return (choices.get(label) || prefer) === 'device' ? l : r;
  }
  const keys = (...values) => [...new Set(values.flatMap(v => Object.keys(v || {})))];
  const own = (v, k) => Object.hasOwn(v || {}, k) ? v[k] : undefined;
  const without = (v, list) => Object.fromEntries(Object.entries(v).filter(([k]) => !list.includes(k)));
  const subset = (v, list) => Object.fromEntries(Object.entries(v).filter(([k]) => list.includes(k)));
  function merge(path, b, l, r, deep = false) {
    if (eq(l, r) || eq(b, r)) return l;
    if (eq(b, l)) return r;
    if (deep && object(l) && object(r) && (object(b) || b === undefined)) {
      return Object.fromEntries(keys(b,l,r).map(k => [k, merge(`${path} / ${k}`, own(b,k), own(l,k), own(r,k), deep)])
        .filter(([,v]) => v !== undefined));
    }
    return choose(path, l, r);
  }
  const unpack = s => Object.fromEntries(bundleNames.map(n => [n, JSON.parse(decodeFile(s, n))]));
  const [b,l,r] = [base,device,published].map(unpack);
  const title = data => {
    const plan = data['plan.json'];
    const books = data['books.json'].sections.flatMap(s => s.books || []).map(x => x.title);
    const active = Object.values(data['sessions.json'].sessions).flat().filter(s => !s.deleted);
    return `${plan.start_date} – ${plan.end_date}: ${books.join(', ')}; ${active.length} sessions`;
  };
  function whole(reason) {
    conflicts.length = 0;
    const snapshot = choose(reason, device, published, 'published', s => title(s === device ? l : r));
    return { snapshot, conflicts };
  }
  if (base.lineage !== device.lineage || base.lineage !== published.lineage) return whole('Replaced reading plan');
  const progress = ['current_page','pages_read','current_time_seconds','time_listened_seconds','remaining_time_seconds'];
  const range = ['start_page','end_page','pages','start_time_seconds','end_time_seconds','duration_seconds'];
  const queueFields = ['planned_quarter', 'planned_quarter_id', 'queued_quarters', 'planned_quarter_end_date'];
  function mergeQueue(files, books) {
    const quarter = window.ReadingQuarter;
    const queues = files.map(quarter.queueEntries);
    const [before, local, remote] = queues;
    if (eq(local, remote) || eq(before, remote)) return { ...books, ...subset(files[1], queueFields) };
    if (eq(before, local)) return { ...books, ...subset(files[2], queueFields) };

    const [ancestor, deviceDrafts, publishedDrafts] = queues.map(queue => new Map(queue.map(draft => [draft.id, draft])));
    const overlaps = (a, b) => a && b && quarter.datesOverlap(a.start_date, a.end_date, b.start_date, b.end_date);
    const ids = new Set([...deviceDrafts.keys(), ...publishedDrafts.keys()]);
    const variants = id => [deviceDrafts.get(id), publishedDrafts.get(id)];
    const describeDrafts = drafts => drafts.map(draft => {
      const titles = draft.sections.flatMap(section => (section.books || []).map(book => book.title));
      return `${draft.start_date} to ${quarter.effectiveEnd(draft.start_date, draft.end_date)} (${titles.join(', ') || 'no books'})`;
    }).join('; ') || 'No queued quarter';
    const dateFields = ['start_date', 'end_date'];
    const pair = draft => subset(draft, dateFields);
    const rangeText = draft => {
      let end = draft.end_date;
      if (end === undefined) {
        try { end = quarter.periodEnd(draft.start_date); } catch { end = describe(end); }
      }
      return `${draft.start_date ?? describe(draft.start_date)} to ${end}`;
    };
    const merged = [];
    const dateChoices = new Map();
    const repairDates = (draft, choice, total) => {
      const label = total === 1 ? 'Quarter / queued dates' : `${choice.path} / queued dates`;
      const picked = choose(label, pair(choice.l), pair(choice.r), 'published', rangeText);
      const repaired = { ...draft, ...pair(picked) };
      if (!Object.hasOwn(picked, 'end_date')) delete repaired.end_date;
      choice.resolved = true;
      return repaired;
    };
    for (const id of ids) {
      ids.delete(id);
      const group = [id];
      // Group alternatives that could share a day. Choose once per group so a
      // review cannot create another overlap and unrelated drafts still merge.
      for (const member of group) {
        for (const other of ids) {
          if (!variants(member).some(a => variants(other).some(b => overlaps(a, b)))) continue;
          group.push(other);
          ids.delete(other);
        }
      }
      if (group.length === 1) {
        const [l, r] = variants(id), b = ancestor.get(id);
        const path = `Queued quarter starting ${(b ?? l ?? r).start_date}`;
        if (object(b) && object(l) && object(r)) {
          const rest = merge(path, without(b, dateFields), without(l, dateFields), without(r, dateFields), true);
          const pick = key => {
            const [bv, lv, rv] = [b, l, r].map(draft => own(draft, key));
            if (eq(lv, rv) || eq(bv, rv)) return { value: lv };
            if (eq(bv, lv)) return { value: rv };
            return null;
          };
          const start = pick('start_date'), end = pick('end_date');
          const draft = { ...rest, ...(start && { start_date: start.value }),
            ...(end && end.value !== undefined && { end_date: end.value }) };
          dateChoices.set(draft, { b, l, r, path, forced: !start || !end, resolved: false });
          merged.push(draft);
        } else {
          const draft = merge(path, b, l, r);
          if (draft) merged.push(draft);
        }
        continue;
      }
      const options = (preferred, other) => {
        const keep = new Map(group.map(member => [member, preferred.get(member)]));
        for (const member of group) {
          const chosen = keep.get(member), alternative = other.get(member);
          if (!eq(chosen, ancestor.get(member)) || eq(chosen, alternative)) continue;
          if (![...keep].some(([key, draft]) => key !== member && overlaps(draft, alternative))) {
            keep.set(member, alternative);
          }
        }
        return [...keep.values()].filter(Boolean);
      };
      const l = options(deviceDrafts, publishedDrafts), r = options(publishedDrafts, deviceDrafts);
      const first = quarter.queueEntries({ planned_quarter: group.flatMap(variants).filter(Boolean) })[0];
      merged.push(...(eq(l, r) ? l : choose(`Overlapping queued quarters from ${first.start_date}`, l, r, 'published', describeDrafts)));
    }
    // Date ranges merge as a pair. Keep a valid combined start/end from
    // independent edits; only an incompatible or overlapping pair needs a
    // labelled choice instead of failing the whole merge validation.
    const dateValue = draft => {
      try { return schedule.parseDate(draft.start_date); } catch { return Infinity; }
    };
    const order = merged.map((draft, index) => ({ draft, index }))
      .sort((left, right) => dateValue(left.draft) - dateValue(right.draft));
    const planEnd = schedule.parseDate(plan.end_date);
    let previousEnd = null;
    for (const entry of order) {
      let choice = dateChoices.get(entry.draft);
      if (choice?.forced) {
        entry.draft = repairDates(entry.draft, choice, merged.length);
        merged[entry.index] = entry.draft;
        dateChoices.set(entry.draft, choice);
        choice = dateChoices.get(entry.draft);
      }
      const validate = draft => {
        try {
          const start = schedule.parseDate(draft.start_date);
          const end = draft.end_date === undefined
            ? schedule.parseDate(quarter.periodEnd(draft.start_date))
            : schedule.parseDate(draft.end_date);
          const explicit = draft.end_date !== undefined;
          const ok = end >= start
            && (explicit || quarter.isQuarterStart(draft.start_date))
            && (!(merged.length > 1 || explicit) || start > planEnd)
            && (previousEnd == null || start > previousEnd);
          return { ok, end };
        } catch {
          return { ok: false, end: previousEnd };
        }
      };
      let checked = validate(entry.draft);
      if (!checked.ok && choice && !choice.resolved) {
        entry.draft = repairDates(entry.draft, choice, merged.length);
        merged[entry.index] = entry.draft;
        dateChoices.set(entry.draft, choice);
        checked = validate(entry.draft);
      }
      if (checked.end != null) previousEnd = checked.end;
    }
    return quarter.withQueue(books, merged);
  }
  const sectionMap = data => new Map(data['books.json'].sections.map(s => [s.label.trim(), s]));
  const sections = [b,l,r].map(sectionMap);
  const locations = sections.map(map => new Map([...map].flatMap(([label,s]) =>
    (s.books || []).map(book => [book.id.trim(),label]))));
  const placements = new Map();
  for (const [id,label] of locations[1]) {
    const remote = locations[2].get(id);
    if (remote && remote !== label) {
      const option = (source,format) => format && ({ format, book: sections[source].get(format).books.find(book => book.id.trim() === id),
        history: [b,l,r][source]['sessions.json'].sessions[id] });
      placements.set(id,merge(`Book ${id} / conflicting formats`,option(0,locations[0].get(id)),option(1,label),option(2,remote)).format);
    }
  }
  const originals = new WeakMap();
  function historyText(events,label) {
    const audio = label === 'Audiobooks';
    return Object.values(events).map(s => {
      const position = audio ? s.current_time_seconds : s.current_page;
      const at = position == null ? '' : audio ? ` at ${window.formatReadingTime(position)}` : ` at page ${position}`;
      return `${s.date}${at}${s.deleted ? ' (deleted)' : ''} [${s.id}]`;
    }).join('; ') || 'no sessions';
  }
  function recalculate(book,sessions,label) {
    const working = { ...book, duration_seconds: book.duration_seconds ?? book.pages };
    try { window.recalculateReadingHistory(working,sessions,label); }
    catch (error) { throw invalid(`${label} / ${book.title} history`,error); }
    return subset(working,progress);
  }
  function records(section, data) {
    return new Map((section.books || []).map((original, index) => {
      const id = original.id.trim(), audio = section.label.trim() === 'Audiobooks';
      const raw = data['sessions.json'].sessions[id], sessions = structuredClone(raw);
      recalculate(original,sessions,section.label);
      const events = Object.fromEntries(sessions.map(s => [s.id, s.deleted ? s
        : without(s, audio ? ['pages','pages_read','time_listened_seconds','remaining_time_seconds'] : ['pages','pages_read'])]));
      const record = { fields: without(original, [...range,...progress,'number','baseline_schedule']),
        range: subset(original,range), baseline: original.baseline_schedule, progress: raw.length ? undefined : subset(original,progress), events };
      originals.set(record, { book: original, sessions: raw, index });
      return [id, record];
    }));
  }
  function mergeHistory(path, label, bb, ll, rr) {
    const ids = keys(bb.events, ll.events, rr.events);
    const events = new Map();
    for (const id of ids) {
      const [old, left, right] = [bb,ll,rr].map(x => own(x.events, id));
      const picked = eq(left,right) || eq(old,right) ? left : eq(old,left) ? right :
        choose(`${path} / session ${id}`, left, right, !right || right.deleted ? 'device' : 'published');
      if (picked) events.set(id, picked);
    }
    const audio = label === 'Audiobooks', position = s => s[audio ? 'current_time_seconds' : 'current_page'];
    // Components of overlapping position intervals in calendar order. Each
    // component can be reviewed without discarding compatible sessions.
    const resolved = new Map();
    for (;;) {
      const groups = [];
      for (const s of [...events.values()].filter(s => !s.deleted)
        .sort((a,b) => window.compareReadingSessions(a,b,position(a),position(b)))) {
        const group = { min: position(s), max: position(s), ids: [s.id] };
        while (groups.length && groups.at(-1).max >= group.min) {
          const other = groups.pop();
          group.ids = other.ids.concat(group.ids);
          group.min = Math.min(other.min,group.min);
          group.max = Math.max(other.max,group.max);
        }
        groups.push(group);
      }
      const bad = groups.find(g => g.ids.length > 1);
      if (!bad) break;
      // Restoring an alternative correction may collide with a neighbour.
      // Widen that decision, never loop between two invalid projections.
      const ids = [...new Set(bad.ids.flatMap(id => resolved.get(id) || [id]))].sort();
      if (resolved.has(ids[0]) && ids.every(id => resolved.get(id) === resolved.get(ids[0]))) {
        throw invalid(path,new Error(`The selected sessions still cannot advance: ${ids.join(', ')}.`));
      }
      const affected = e => ids.filter(id => Object.hasOwn(e,id)).map(id => e[id]);
      const picked = choose(`${path} / sessions that cannot both advance (${ids.join(', ')})`, affected(ll.events), affected(rr.events),
        'published',events => historyText(events,label));
      for (const id of ids) { events.delete(id); resolved.set(id,ids); }
      for (const s of picked) events.set(s.id, s);
    }
    return Object.fromEntries(events);
  }
  function mergeRecord(path, label, bb, ll, rr) {
    if (eq(ll,rr) || eq(bb,rr)) return ll;
    if (eq(bb,ll)) return rr;
    if (!ll || !rr || !bb) return choose(path, ll, rr, ll && !rr ? 'device' : 'published');
    const fields = merge(path, bb.fields, ll.fields, rr.fields, true);
    const changedRange = x => !eq(bb.range,x.range);
    const changedProgress = x => x.progress !== undefined && !eq(bb.progress,x.progress);
    const changedHistory = x => !eq(bb.events,x.events);
    const coupled = x => subset(x,['range','progress','events']);
    if (!eq(coupled(ll),coupled(rr)) && ((changedRange(ll) && (changedHistory(rr) || changedProgress(rr))) ||
        (changedRange(rr) && (changedHistory(ll) || changedProgress(ll))) ||
        (changedProgress(ll) && changedHistory(rr)) || (changedProgress(rr) && changedHistory(ll)))) {
      const prefer = changedHistory(ll) && !changedRange(ll) && changedRange(rr) ? 'device' : 'published';
      const details = x => `Range: ${describe(x.range)}; ${historyText(x.events,label)}${
        x.progress ? `; recorded progress: ${describe(x.progress)}` : ''}`;
      return { fields, ...choose(`${path} / range and reading history`, coupled(ll), coupled(rr), prefer,details) };
    }
    return { fields, range: merge(`${path} / range`, bb.range,ll.range,rr.range),
      progress: merge(`${path} / recorded progress`, bb.progress,ll.progress,rr.progress),
      events: mergeHistory(path,label,bb,ll,rr) };
  }
  function bookOrder(label, lists, kept) {
    const [old,left,right] = lists.map(ids => ids.filter(id => kept.has(id)));
    const common = old.filter(id => left.includes(id) && right.includes(id));
    const filter = ids => ids.filter(id => common.includes(id));
    const backbone = merge(`${label} / book order`,common,filter(left),filter(right));
    const result = backbone.slice();
    // Insert at the recorded neighbour, rather than appending new titles to the quarter.
    for (const ids of [right,left]) ids.forEach((id,index) => {
      if (result.includes(id)) return;
      const after = ids.slice(index+1).find(x => result.includes(x));
      result.splice(after ? result.indexOf(after) : result.length,0,id);
    });
    return result;
  }
  const sessions = Object.create(null);
  const mergedSections = [];
  const plans = [b,l,r].map(d => d['plan.json']);
  const plan = { ...merge('Reading plan', ...plans.map(p => without(p, ['schedule_revisions'])), true) };
  // Revisions describe explicit edits on either device, not a competing
  // setting or a schedule recalculated as a byproduct of this merge.
  const revisions = new Map();
  for (const revision of plans.flatMap(p => p.schedule_revisions || [])) {
    const key = revision.id || JSON.stringify(ordered(revision));
    if (revisions.has(key) && !eq(revisions.get(key), revision)) {
      throw invalid('Schedule revisions', new Error('Different snapshots share a revision ID.'));
    }
    revisions.set(key, revision);
  }
  if (revisions.size) {
    const order = revision => revision.kind === 'surviving' ? 0 : revision.kind === 'initial' ? 1 : 2;
    plan.schedule_revisions = [...revisions.values()].sort((a, b) => order(a) - order(b)
      || (a.at || '').localeCompare(b.at || ''));
  }
  if (window.ReadingSchedule.parseDate(plan.start_date) > window.ReadingSchedule.parseDate(plan.end_date)) {
    const period = p => subset(p,['start_date','end_date']);
    Object.assign(plan,choose('Reading plan / incompatible dates',period(plans[1]),period(plans[2])));
  }
  const densityOf = record => record?.fields.page_density ?? 'standard';
  const schedule = window.ReadingSchedule;
  const today = schedule.today(), day = schedule.parseDate(today);
  const completedToday = (book, history, label) => {
    const { total, throughToday } = schedule.progressToday(book, history, label, day);
    return throughToday >= total;
  };
  const completedBaseline = (book, rows, label) => {
    const overrideDay = value => value ? schedule.parseDate(value) : null;
    const start = overrideDay(book.start_date_override), deadline = overrideDay(book.deadline_override);
    const matches = (wanted, original, saved) => wanted === overrideDay(original)
      && (wanted === null || wanted === schedule.parseDate(saved));
    const candidates = rows.slice(1).filter(row => row?.baseline);
    if (!candidates.length && rows[0]?.baseline) candidates.push(rows[0]);
    if (!candidates.length) return undefined;
    const ranked = candidates.map(row => {
      const { baseline } = row;
      const { book: original, sessions } = originals.get(row);
      return { baseline, completed: completedToday(original, sessions, label),
        changed: !eq(baseline, rows[0]?.baseline),
        sameDeadline: matches(deadline, original.deadline_override, baseline.deadline),
        sameStart: matches(start, original.start_date_override, baseline.start_date),
        key: JSON.stringify(ordered(baseline)) };
    }).sort((a, b) => b.sameDeadline - a.sameDeadline || b.sameStart - a.sameStart
      || b.completed - a.completed || b.changed - a.changed || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const { baseline, sameDeadline, sameStart } = ranked[0];
    if (sameDeadline && sameStart) return baseline;
    // Independent edits can combine a manual start and deadline that no one
    // snapshot contains. Reapply them for this completed book only.
    const [section] = schedule.sectionsFromBooksFile({ sections: [{ label, books: [book] }] });
    const id = book.id.trim();
    const baselines = { [id]: { startDate: baseline.start_date, deadline: baseline.deadline,
      dailyTarget: baseline.daily_target, openingPages: baseline.opening_pages } };
    try {
      if (!sameDeadline && deadline === null) schedule.applyDeadlineOverride(section, baselines, section.books[0], null, plan.end_date, today, plan.rest_days);
      schedule.applyPersistedOverrides([section], baselines, plan.end_date, today, plan.rest_days);
      if (!sameStart && start === null) schedule.applyStartOverride(section.books[0], baselines, null, plan.start_date, today, plan.rest_days);
    }
    catch (error) { throw invalid(`${label} / ${book.title} baseline schedule`, error); }
    return schedule.serializeBaseline(baselines[id]);
  };
  const scheduleInputsFor = (p, ids, groups, map) => [
    p.start_date, p.end_date, p.rest_days || [], groups, ids.map(id => {
      const record = map.get(id), { fields, range } = record;
      return [id,range,fields.deadline_override || null,fields.start_date_override || null,densityOf(record)];
    }),
  ];
  for (const label of sections[2].keys()) {
    const sec = sections.map(m => m.get(label));
    const maps = sec.map((s,i) => records(s,[b,l,r][i]));
    const kept = new Map();
    for (const id of new Set(maps.flatMap(m => [...m.keys()]))) {
      const [bb,ll,rr] = maps.map(m => m.get(id));
      if (placements.has(id)) {
        if (placements.get(id) === label) kept.set(id,ll || rr);
        continue;
      }
      const path = `${label} / ${(rr || ll || bb).fields.title} (${id})`;
      const record = mergeRecord(path,label,bb,ll,rr);
      if (record) kept.set(id,record);
    }
    const lists = maps.map(m => [...m.keys()]);
    const groups = sec.map((s,i) => (s.simultaneous_groups || []).map(group =>
      group.map(id => maps[i].has(id) ? id : lists[i][Number(id)-1]).sort()));
    const groupKeys = groups.map(gs => gs.map(g => JSON.stringify(g)).sort());
    let combined = [...new Set(groupKeys.flat())].filter(k =>
      groupKeys[0].includes(k) ? groupKeys[1].includes(k) && groupKeys[2].includes(k) :
        groupKeys[1].includes(k) || groupKeys[2].includes(k)).sort().map(k => JSON.parse(k));
    const beforeOrder = conflicts.length;
    let order = bookOrder(label,lists,kept);
    try {
      window.ReadingSchedule.validateGroups(order,combined.map(g => g.map(id => order.indexOf(id)+1)));
    } catch {
      // The order and groups depend on one another, not on the books' titles
      // or their histories. Retain independent additions outside grouped runs.
      conflicts.splice(beforeOrder);
      const option = i => {
        const validGroups = groups[i].map(g => g.filter(id => kept.has(id))).filter(g => g.length >= 2);
        return { order: lists[i].filter(id => kept.has(id)).concat(order.filter(id => !maps[i].has(id))), groups: validGroups };
      };
      const name = id => (kept.get(id) || maps[2].get(id) || maps[1].get(id)).fields.title;
      const describeStructure = value => `Order: ${value.order.map(name).join(' → ')}; together: ${
        value.groups.map(g => g.map(name).join(' + ')).join('; ') || 'none'}`;
      const structure = choose(`${label} / incompatible book order and simultaneous groups`,option(1),option(2),'published',describeStructure);
      order = structure.order;
      combined = structure.groups;
    }
    const section = { ...merge(label,...sec.map(s => without(s,['books','simultaneous_groups','baseline_needs_recalculation'])),true) };
    const sources = [2,1,0];
    const combinedKeys = combined.map(g => JSON.stringify(g)).sort();
    const groupsFrom = sources.find(i => eq(groupKeys[i],combinedKeys) && eq(order,lists[i]));
    if (groupsFrom === undefined) section.simultaneous_groups = combined.map(g => order.filter(id => g.includes(id)));
    else if ('simultaneous_groups' in sec[groupsFrom]) section.simultaneous_groups = sec[groupsFrom].simultaneous_groups;

    const inputs = scheduleInputsFor(plan,order,combinedKeys,kept);
    const fits = [2,1].filter(i => eq(inputs,scheduleInputsFor(plans[i],lists[i],groupKeys[i],maps[i])));
    const densityReplan = label === 'Physical books' &&
      order.some(id => !maps[0].has(id) || densityOf(kept.get(id)) !== densityOf(maps[0].get(id)));
    const replan = !fits.length && densityReplan;
    const preserveCompleted = densityReplan && fits.length < 2
      && schedule.parseDate(plan.start_date) <= day && day <= schedule.parseDate(plan.end_date);
    const flag = 'baseline_needs_recalculation';
    const needs = fits.length === 1 ? sec[fits[0]][flag] : merge(`${label} / schedule status`,...sec.map(s => s[flag]));
    if (needs !== undefined) section[flag] = needs;
    const books = order.map((id,index) => {
      const v = kept.get(id), book = { ...v.fields, ...v.range, ...v.progress };
      const rows = maps.map(m => m.get(id));
      const existing = sources.map(i => rows[i]).filter(Boolean);
      const atIndex = existing.map(row => originals.get(row)).find(src => src.index === index);
      if (!atIndex || 'number' in atIndex.book) book.number = atIndex ? atIndex.book.number : index+1;
      const baseline = fits.length === 1 ? rows[fits[0]].baseline : fits.length === 2 ?
        merge(`${label} / ${book.title} (${id}) / baseline schedule`,...rows.map(row => row?.baseline)) :
        replan ? existing.find(row => row.baseline)?.baseline : undefined;
      if (baseline !== undefined) book.baseline_schedule = baseline;

      const historyFrom = existing.find(row => eq(row.range,v.range) && eq(row.events,v.events));
      if (historyFrom) {
        const src = originals.get(historyFrom);
        sessions[id] = src.sessions;
        if (sessions[id].length) Object.assign(book,subset(src.book,progress));
      } else {
        sessions[id] = structuredClone(Object.values(v.events));
        Object.assign(book,recalculate(book,sessions[id],label));
      }
      if (preserveCompleted && completedToday(book, sessions[id], label)) {
        const preserved = completedBaseline(book, rows.map(row => row && eq(row.range, v.range) ? row : null), label);
        if (preserved) book.baseline_schedule = preserved;
      }
      return book;
    });
    if (books.length || sec[groupsFrom ?? 2].books) section.books = books;
    if (fits.length || !books.length) mergedSections.push(section);
    else {
      try { mergedSections.push(withPlanBaselines({ sections: [section] },plan,undefined,{ replan, sessionsByBook: sessions }).sections[0]); }
      catch (error) { throw invalid(`${label} / combined baseline schedule`,error); }
    }
  }
  const booksFiles = [b,l,r].map(d => d['books.json']);
  const data = {
    'plan.json': plan,
    'books.json': mergeQueue(booksFiles,
      { ...merge('Quarter', ...booksFiles.map(file => without(file, ['sections', ...queueFields])), true), sections: mergedSections }),
    'sessions.json': { ...merge('Reading history', ...[b,l,r].map(d => without(d['sessions.json'],['sessions'])),true), sessions },
  };
  try { window.validateBundleContents(data,new WeakMap()); }
  catch (error) { throw invalid('The reviewed changes cannot form one valid bundle',error); }
  const snapshot = { lineage: published.lineage };
  const manifest = { ...r['manifest.json'], revision: r['manifest.json'].revision + 1, last_modified: new Date().toISOString(), modified_by: 'web sync', files: {} };
  for (const name of bundleNames.slice(0,3)) {
    const sources = device[name] !== base[name] && published[name] === base[name]
      ? [[l,device],[r,published]] : [[r,published],[l,device]];
    const from = [...sources,[b,base]].find(([parsed]) => eq(data[name],parsed[name]));
    if (from) {
      snapshot[name] = from[1][name];
      manifest.files[name] = from[0]['manifest.json'].files[name];
    } else {
      const bytes = new TextEncoder().encode(JSON.stringify(data[name]));
      snapshot[name] = encodeFile(bytes); manifest.files[name] = await digest(bytes);
    }
  }
  if (bundleNames.slice(0,3).every(n => snapshot[n] === published[n])) return { snapshot: published, conflicts };
  if (!Number.isSafeInteger(manifest.revision)) throw invalid('Bundle manifest',new Error('Cannot increment bundle revision.'));
  snapshot['manifest.json'] = encodeFile(new TextEncoder().encode(JSON.stringify(manifest)));
  return { snapshot, conflicts };
};
