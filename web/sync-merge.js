// Compare the plan's logical values. The manifest and the contribution implied
// by the previous session are products of a save, not competing reader edits.
window.mergeReadingSnapshots = async (base, device, published, choices) => {
  const conflicts = [];
  const object = v => v != null && typeof v === 'object' && !Array.isArray(v);
  const ordered = v => Array.isArray(v) ? v.map(ordered) : object(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, ordered(v[k])])) : v;
  const eq = (a, b) => JSON.stringify(ordered(a)) === JSON.stringify(ordered(b));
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
    return `${plan.start_date} – ${plan.end_date}: ${books.join(', ')}; ${Object.values(data['sessions.json'].sessions).flat().length} sessions`;
  };
  function whole(reason) {
    conflicts.length = 0;
    const snapshot = choose(reason, device, published, 'published', s => title(s === device ? l : r));
    return { snapshot, conflicts };
  }
  if (base.lineage !== device.lineage || base.lineage !== published.lineage) return whole('Replaced reading plan');
  const progress = ['current_page','pages_read','current_time_seconds','time_listened_seconds','remaining_time_seconds'];
  const range = ['start_page','end_page','pages','start_time_seconds','end_time_seconds','duration_seconds'];
  const sectionMap = data => new Map(data['books.json'].sections.map(s => [s.label.trim(), s]));
  const sections = [b,l,r].map(sectionMap);
  function records(section, data) {
    return new Map((section.books || []).map(original => {
      const book = { ...original }, id = book.id.trim(), audio = section.label.trim() === 'Audiobooks';
      const sessions = structuredClone(data['sessions.json'].sessions[id]);
      window.recalculateReadingHistory(book, sessions, section.label);
      const events = Object.fromEntries(sessions.map(s => [s.id, s.deleted ? s
        : without(s, audio ? ['pages','pages_read','time_listened_seconds','remaining_time_seconds'] : ['pages','pages_read'])]));
      return [id, { fields: without(book, [...range,...progress,'number','baseline_schedule']),
        range: subset(book,range), baseline: book.baseline_schedule, progress: sessions.length ? undefined : subset(book,progress), events }];
    }));
  }
  function mergeHistory(path, label, bb, ll, rr, record) {
    const ids = keys(bb.events, ll.events, rr.events);
    const events = new Map();
    for (const id of ids) {
      const [old, left, right] = [bb,ll,rr].map(x => own(x.events, id));
      const picked = eq(left,right) || eq(old,right) ? left : eq(old,left) ? right :
        choose(`${path} / session ${id}`, left, right, !right || right.deleted ? 'device' : 'published');
      if (picked) events.set(id, picked);
    }
    const audio = label === 'Audiobooks', position = s => s[audio ? 'current_time_seconds' : 'current_page'];
    const field = audio ? 'current_time_seconds' : 'current_page';
    const start = Number(record.range[audio ? 'start_time_seconds' : 'start_page'] ?? (audio ? 0 : 1));
    const end = Number(record.range[audio ? 'end_time_seconds' : 'end_page'] ?? record.range.duration_seconds ?? record.range.pages);
    // Replace only the colliding sessions; retain other compatible additions.
    const bad = new Set();
    const sorted = [...events.values()].filter(s => !s.deleted)
      .sort((a,b) => window.compareReadingSessions(a,b,position(a),position(b)));
    let high;
    for (const s of sorted) {
      if (s[field] < start || s[field] > end || (audio && s[field] === start)) bad.add(s.id);
      if (high && position(s) <= position(high)) { bad.add(high.id); bad.add(s.id); }
      else high = s;
    }
    if (bad.size) {
      const affected = e => Object.values(e).filter(s => bad.has(s.id));
      const picked = choose(`${path} / sessions that cannot both advance`, affected(ll.events), affected(rr.events));
      for (const id of bad) events.delete(id);
      for (const s of picked) events.set(s.id,s);
    }
    return Object.fromEntries(events);
  }
  function mergeRecord(path, label, bb, ll, rr) {
    if (eq(ll,rr) || eq(bb,rr)) return ll;
    if (eq(bb,ll)) return rr;
    if (!ll || !rr || !bb) return choose(path, ll, rr, ll && !rr ? 'device' : 'published');
    if ((!eq(bb.range,ll.range) && !eq(bb.events,rr.events)) || (!eq(bb.range,rr.range) && !eq(bb.events,ll.events))) {
      return choose(`${path} / range and reading history`, ll, rr, !eq(bb.range,rr.range) ? 'device' : 'published');
    }
    const record = {
      fields: merge(path, bb.fields, ll.fields, rr.fields, true),
      range: merge(`${path} / range`, bb.range,ll.range,rr.range),
      baseline: merge(`${path} / baseline schedule`, bb.baseline,ll.baseline,rr.baseline),
      progress: merge(`${path} / recorded progress`, bb.progress,ll.progress,rr.progress),
    };
    record.events = mergeHistory(path,label,bb,ll,rr,record);
    return record;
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
  for (const label of sections[2].keys()) {
    const sec = sections.map(m => m.get(label));
    const maps = sec.map((s,i) => records(s,[b,l,r][i]));
    const kept = new Map();
    for (const id of new Set(maps.flatMap(m => [...m.keys()]))) {
      const [bb,ll,rr] = maps.map(m => m.get(id));
      const path = `${label} / ${(rr || ll || bb).fields.title} (${id})`;
      const record = mergeRecord(path,label,bb,ll,rr);
      if (record) kept.set(id,record);
    }
    const lists = maps.map(m => [...m.keys()]);
    const order = bookOrder(label,lists,kept);
    const attrs = sec.map((s,i) => ({ ...without(s,['books']), simultaneous_groups: (s.simultaneous_groups || []).map(g =>
      g.map(id => maps[i].has(id) ? id : lists[i][Number(id)-1])) }));
    const section = merge(label,...attrs,true);
    section.books = order.map((id,i) => {
      const v = kept.get(id), book = { ...v.fields, ...v.range, ...v.progress, number: i+1, baseline_schedule: v.baseline };
      sessions[id] = structuredClone(Object.values(v.events));
      window.recalculateReadingHistory(book, sessions[id],label);
      return book;
    });
    mergedSections.push(section);
  }
  const data = {
    'plan.json': merge('Reading plan',b['plan.json'],l['plan.json'],r['plan.json'],true),
    'books.json': { ...merge('Quarter', ...[b,l,r].map(d => without(d['books.json'],['sections'])),true), sections: mergedSections },
    'sessions.json': { ...merge('Reading history', ...[b,l,r].map(d => without(d['sessions.json'],['sessions'])),true), sessions },
  };
  try { window.validateBundleContents(data,new WeakMap()); }
  catch (error) { return whole(`Incompatible plan structure: ${error.message}`); }
  const snapshot = { lineage: published.lineage };
  const manifest = { ...r['manifest.json'], revision: r['manifest.json'].revision + 1, last_modified: new Date().toISOString(), modified_by: 'web sync', files: {} };
  for (const name of bundleNames.slice(0,3)) {
    const bytes = new TextEncoder().encode(JSON.stringify(data[name]));
    snapshot[name] = encodeFile(bytes); manifest.files[name] = await digest(bytes);
  }
  snapshot['manifest.json'] = encodeFile(new TextEncoder().encode(JSON.stringify(manifest)));
  return { snapshot, conflicts };
};
