// Schedule history travels with the plan, including offline edits and rollover.
window.ReadingScheduleRevisions = (() => {
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  const enabled = loopback && new URLSearchParams(location.search).get('test-plan-history') === '1';
  const kinds = {
    initial: 'Initial schedule',
    baseline: 'Baseline recalculation',
    deadline: 'Deadline override',
    start: 'Start date override',
    surviving: 'Surviving baseline (date unknown)',
  };
  const snapshot = (plan, books) => ({
    start_date: plan.start_date,
    end_date: plan.end_date,
    rest_days: plan.rest_days || [],
    books: books.sections.flatMap(section => (section.books || []).flatMap(book => book.baseline_schedule ? [{
      id: book.id.trim(), title: String(book.title), format: section.label.trim(),
      start_date: book.baseline_schedule.start_date, deadline: book.baseline_schedule.deadline,
      daily_target: book.baseline_schedule.daily_target,
      ...(book.deadline_override && { deadline_override: book.deadline_override }),
      ...(book.start_date_override && { start_date_override: book.start_date_override }),
    }] : [])),
  });
  function entries(plan, books) {
    if (plan.schedule_revisions) return plan.schedule_revisions;
    const surviving = snapshot(plan, books);
    return surviving.books.length ? [{ kind: 'surviving', ...surviving }] : [];
  }
  function record(plan, books, previous, kind) {
    return { ...plan, schedule_revisions: [
      ...(kind === 'initial' ? [] : entries(previous.plan, previous.books)),
      { kind, id: crypto.randomUUID(), at: new Date().toISOString(), ...snapshot(plan, books) },
    ] };
  }
  function display(list, revisions) {
    const element = (tag, text) => {
      const node = document.createElement(tag);
      if (text) node.textContent = text;
      return node;
    };
    const existing = new Map([...list.querySelectorAll('details')].map(item => [item.dataset.key, item]));
    const items = revisions.map(revision => {
      const key = revision.id || JSON.stringify(revision);
      if (existing.has(key)) return existing.get(key);
      const item = element('details'), summary = element('summary');
      item.dataset.key = key;
      summary.append(element('span', kinds[revision.kind]));
      if (revision.at) {
        const time = element('time', new Date(revision.at).toLocaleString());
        time.dateTime = revision.at;
        summary.append(' — ', time);
      }
      const days = revision.rest_days.map(({ start_date, end_date }) =>
        start_date === end_date ? start_date : `${start_date} to ${end_date}`);
      item.append(summary, element('p', `${revision.start_date} to ${revision.end_date}`),
        element('p', `Rest days: ${days.join(', ') || 'None'}`));
      const targets = element('ul');
      for (const book of revision.books) {
        const unit = book.format === 'Audiobooks' ? 'seconds' : 'pages';
        const override = `${book.start_date_override ? `; start override ${book.start_date_override}` : ''}`
          + `${book.deadline_override ? `; deadline override ${book.deadline_override}` : ''}`;
        const target = Number(book.daily_target.toFixed(2));
        targets.append(element('li', `${book.title} (${book.format}): ${book.start_date} to ${book.deadline}; ${target} ${unit}/day${override}`));
      }
      item.append(revision.books.length ? targets : element('p', 'No scheduled books.'));
      return item;
    });
    if (!items.length) items.push(element('p', 'No baseline schedule was saved.'));
    if (items.length !== list.children.length || items.some((item, index) => item !== list.children[index])) list.replaceChildren(...items);
  }
  return { loopback, enabled, entries, record, display };
})();
