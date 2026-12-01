// Save locally first. The durable attempt always describes the exact local
// candidate sent, so a later save already includes any merged remote edits.
(() => {
  const service = window.ReadingSyncService;
  const el = id => document.getElementById(id);
  const form = el('sync-login'), status = el('sync-status'), preview = el('sync-preview'), actions = el('sync-actions');
  const key = 'reading-plan-sync-v1';
  const readState = () => JSON.parse(localStorage.getItem(key)) || {};
  const store = state => localStorage.setItem(key, JSON.stringify(state));
  const raw = () => localStorage.getItem(bundleKey);
  const same = (a, b) => !!a && !!b && a.lineage === b.lineage && bundleNames.every(n => a[n] === b[n]);
  const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
  const text = message => { status.textContent = message; };
  let busy = false, queued = false, nextCommand, timer, failures = 0, view, generation = 0;
  function clear() { preview.replaceChildren(); actions.replaceChildren(); view = null; }
  function action(label, callback) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label; b.onclick = callback; actions.append(b);
  }
  function schedule(delay) {
    clearTimeout(timer);
    if (service.load()?.refresh) timer = setTimeout(() => run(), delay);
  }
  function connection() {
    const c = service.load();
    form.hidden = !!c?.refresh;
    el('sync-signout').hidden = !c?.refresh;
    el('sync-dashboard').hidden = !c?.project;
    if (c) {
      for (const k of ['project','email','key']) form.elements[k].value = c[k];
      el('sync-dashboard').href = `https://supabase.com/dashboard/project/${new URL(c.project).hostname.split('.')[0]}`;
    }
    return c;
  }
  async function validate(s, cloud = true) {
    if (cloud && !uuid(s?.lineage)) throw Error('Snapshot is missing its plan identity.');
    const bytes = Object.fromEntries(bundleNames.map(name => {
      if (typeof s?.[name] !== 'string') throw Error(`Missing ${name}.`);
      return [name, Uint8Array.from(atob(s[name]), c => c.charCodeAt(0))];
    }));
    return validateBundleBytes(bytes);
  }
  function summary(data) {
    if (!data) return 'No plan';
    const plan = data['plan.json'], books = data['books.json'].sections.flatMap(s => s.books || []);
    const history = Object.values(data['sessions.json'].sessions).flat().filter(s => !s.deleted);
    return `${plan.start_date} – ${plan.end_date}; ${books.length} books: ${books.map(b => b.title).join(', ')}; ${history.length} reading sessions`;
  }
  // Journal a local installation together with its new comparison base. A
  // crash between the two localStorage writes must never imply an upload.
  function finish(state) {
    if (!state.apply) return state;
    const { from, to } = state.apply;
    if (raw() === from) localStorage.setItem(bundleKey, to);
    else if (raw() !== to) throw Error('Interrupted installation: back up this plan and choose a copy again.');
    const next = { ...state }; delete next.apply;
    store(next);
    scheduleState = null;
    showExports(); renderSchedule(); renderQuarter();
    return next;
  }
  function stage(from, candidate, next) {
    if (raw() !== from || bundleWritePending) throw Error('Local plan changed. Checking again.');
    if (same(JSON.parse(from), candidate)) { store(next); return; }
    const state = { ...next, apply: { from, to: JSON.stringify(candidate) } };
    store(state); finish(state);
  }
  function display(mode, token, local, remote, conflicts = [], choices = new Map()) {
    const labels = JSON.stringify(conflicts.map(x => x.label));
    if (view?.mode === mode && view.token === token && view.labels === labels) return;
    clear(); view = { mode, token, labels, choices: new Map(choices) };
    const line = message => { const p = document.createElement('p'); p.textContent = message; preview.append(p); };
    line(`On this device: ${summary(local)}`);
    line(`Published: ${summary(remote)}`);
    function choose(label, kind, message) {
      action(label, () => {
        if (message && !confirm(message)) return;
        run({ kind, token, labels, choices: new Map(view.choices) });
      });
    }
    if (mode === 'review') {
      for (const conflict of conflicts) {
        const label = document.createElement('label'), select = document.createElement('select');
        label.textContent = conflict.label;
        for (const [side, value] of [['published', conflict.remote], ['device', conflict.local]]) {
          select.add(new Option(`${side}: ${value}`, side));
        }
        select.value = choices.get(conflict.label) || conflict.prefer || 'published';
        select.onchange = () => view.choices.set(conflict.label, select.value);
        label.append(select); preview.append(label);
      }
      choose('Confirm reviewed changes', 'merge');
    } else if (mode === 'paused') {
      choose('Resume automatic sync', 'resume', 'Resume syncing the saved plan on this device?');
    } else {
      const backup = 'Have you backed up each existing plan and checked all four files? ';
      if (local && (!remote || mode === 'recover')) choose('Publish this plan', 'publish', backup + 'Use this device’s whole plan as the published copy?');
      if (remote) choose('Adopt published plan', 'adopt', backup + 'Replace this device’s plan with the published copy?');
    }
  }
  async function cycle(command, epoch) {
    const c = connection();
    if (!c?.refresh) { clear(); text('Saved on this device. Sign in to sync.'); return; }
    const bound = service.scope(c);
    const active = () => { if (epoch !== generation || !service.load()?.refresh) throw Error('Connection changed.'); };
    let state;
    try { state = readState(); } catch { state = { recovery: true }; }
    if (state.scope !== bound) state = { scope: bound, recovery: !!(state.scope || state.recovery) };
    if (state.apply) {
      if (raw() === state.apply.from || raw() === state.apply.to) state = finish(state);
      else { state = { scope: bound, recovery: true }; store(state); }
    }
    if (localStorage.getItem(scheduleKey)) throw Error('Export a bundle ZIP to include your locally saved schedule before syncing.');
    if (!navigator.onLine) throw Error('Offline.');
    const row = await service.rpc('read_plan');
    active();
    if (row !== null && !uuid(row?.revision)) throw Error('Unreadable published revision.');
    const remote = row && await validate(row.snapshot);
    const source = raw(), localSnapshot = JSON.parse(source);
    const local = localSnapshot && await validate(localSnapshot, false);
    const current = () => { active(); if (source !== raw() || bundleWritePending) throw Error('Local plan changed. Checking again.'); };
    current();
    const token = JSON.stringify([source, row?.revision ?? null]);
    if (command?.token !== token) command = null;
    if (state.paused) {
      if (command?.kind !== 'resume') {
        text('Saved on this device. Review your copy before resuming sync.'); display('paused',token,local,remote); return;
      }
      delete state.paused; store(state); command = null;
    }
    let base = state.base;
    if (base) {
      try {
        if (!uuid(base.revision)) throw Error();
        await validate(base.snapshot);
        if (base.revision === row?.revision && !same(base.snapshot, row.snapshot)) throw Error();
      } catch { state.recovery = true; base = null; }
    }
    async function send(candidate, expected, review) {
      await validate(candidate);
      current();
      const attempt = { candidate, expected, review };
      stage(source, candidate, { scope: bound, base: row, attempt });
      clear(); text('Saved on this device. Uploading…');
      const revision = await service.rpc('save_plan', { expected, snapshot: candidate });
      active();
      if (revision === null) {
        store({ scope: bound, base: row, review, recovery: !row });
        queued = true; return;
      }
      if (!uuid(revision) || revision === expected) throw Error('Unconfirmed upload.');
      store({ scope: bound, base: { revision, snapshot: candidate } });
      if (same(JSON.parse(raw()), candidate)) text('Synced');
      else { text('Saved on this device. More changes pending.'); queued = true; }
    }
    if (state.attempt && !state.recovery) {
      const { candidate, expected, review } = state.attempt;
      await validate(candidate);
      current();
      if (row && row.revision !== expected && same(candidate, row.snapshot)) {
        store({ scope: bound, base: row }); queued = true; return;
      }
      if ((row?.revision ?? null) === expected && (row || !base)) {
        // The attempted revision is still current. Recompute from the saved
        // candidate plus later local edits; never overwrite them with candidate.
        if (!row && same(localSnapshot, candidate)) return send(candidate, null, review);
        state = { scope: bound, base: row, review, recovery: !row };
        store(state);
      } else {
        state.recovery = true; store(state);
      }
    }
    current();
    if (command?.kind === 'adopt' && row) {
      stage(source, row.snapshot, { scope: bound, base: row });
      clear(); text('Synced'); return;
    }
    if (command?.kind === 'publish' && local) {
      return send({ ...localSnapshot, lineage: localSnapshot.lineage || crypto.randomUUID() }, row?.revision ?? null, true);
    }
    if (!base || !row || !local || state.recovery) {
      const recover = !!(state.recovery || base);
      if (recover && !state.recovery) store({ ...state, recovery: true });
      text(recover ? 'Saved on this device. Back up and choose which whole plan to use.' : 'Not linked. Back up both devices before choosing a plan.');
      display(recover ? 'recover' : 'link', token, local, remote);
      return;
    }
    if (same(localSnapshot, row.snapshot) && !state.review) {
      if (base.revision !== row.revision) store({ scope: bound, base: row });
      clear(); text('Synced'); return;
    }
    let candidate, conflicts = [];
    if (same(localSnapshot, base.snapshot)) candidate = row.snapshot;
    else if (same(row.snapshot, base.snapshot)) candidate = localSnapshot;
    else {
      const result = await window.mergeReadingSnapshots(base.snapshot, localSnapshot, row.snapshot, command?.choices || new Map());
      candidate = result.snapshot; conflicts = result.conflicts;
    }
    current();
    if ((conflicts.length || state.review) && (command?.kind !== 'merge' || command.labels !== JSON.stringify(conflicts.map(x => x.label)))) {
      if (!state.review) store({ ...state, review: true });
      text('Saved on this device. Review changes before publishing.');
      display('review', token, local, remote, conflicts, command?.choices); return;
    }
    if (same(candidate, row.snapshot)) {
      stage(source, candidate, { scope: bound, base: row }); clear(); text('Synced'); return;
    }
    return send(candidate, row.revision, !!command);
  }
  async function run(command) {
    if (busy) { queued = true; if (command) nextCommand = command; return; }
    command ||= nextCommand;
    nextCommand = null;
    busy = true;
    const epoch = generation;
    try { await cycle(command, epoch); failures = 0; }
    catch (error) {
      if (epoch === generation) {
        failures++;
        clear(); text(`Saved on this device. ${error.message}`);
        if (error.status === 401 || error.status === 403) {
          service.signout(); connection(); el('sync-settings').open = true;
          text('Saved on this device. Sign in with the configured owner to resume.');
        } else action('Retry now', () => run());
      }
    } finally {
      busy = false;
      schedule(queued ? 0 : Math.min(300000, 15000 * 2 ** Math.min(failures, 5)));
      queued = false;
    }
  }
  form.onsubmit = async event => {
    event.preventDefault();
    const button = form.querySelector('button'); button.disabled = true;
    try {
      await service.login(Object.fromEntries(new FormData(form)));
      form.elements.password.value = ''; generation++; showSourceStatus(); await run();
    } catch (error) { text(`Saved on this device. ${error.message}`); }
    finally { button.disabled = false; }
  };
  el('sync-signout').onclick = () => {
    generation++; service.signout(); clearTimeout(timer);
    const state = readState();
    if (state.base || state.attempt) store({ ...state, paused: true });
    clear(); connection(); showSourceStatus(); text('Saved on this device. Sign in to sync.');
  };
  function wake() {
    if (!service.load()?.refresh) return;
    schedule(0);
  }
  window.addEventListener('reading-plan-saved', () => {
    if (!service.load()?.refresh) return;
    clear(); text('Saved on this device. Changes pending.'); wake();
  });
  window.addEventListener('online', wake);
  window.addEventListener('offline', wake);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
  if (connection()?.refresh) run();
})();
