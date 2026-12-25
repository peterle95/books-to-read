// Keep the original local plan until a conditional write is acknowledged.
// The journal survives lost replies, interrupted installs and later local saves.
(() => {
  const service = window.ReadingSyncService;
  const el = id => document.getElementById(id);
  const form = el('sync-login'), status = el('sync-status'), preview = el('sync-preview'), actions = el('sync-actions');
  const key = 'reading-plan-sync-v1';
  const readState = () => JSON.parse(readerStorage.getItem(key)) || {};
  const store = state => readerStorage.setItem(key, JSON.stringify(state));
  const raw = () => readerStorage.getItem(bundleKey);
  const scoped = scope => ({ scope, recovery: true });
  const sameData = (a, b) => !!a && !!b && a.lineage === b.lineage && bundleNames.slice(0, 3).every(n => a[n] === b[n]);
  const same = (a, b) => sameData(a, b) && a['manifest.json'] === b['manifest.json'];
  const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
  const text = message => { status.textContent = message; };
  // History writes remain opt-in on loopback; browsing is read-only.
  const { loopback, enabled: historyEnabled } = window.ReadingScheduleRevisions;
  // Separate from the normal comparison base: sign-out, recovery and ordinary
  // sync bookkeeping must not overwrite an unacknowledged queue.
  const offlineKey = 'reading-plan-offline-starts-v1';
  const offlineRaw = () => loopback ? readerStorage.getItem(offlineKey) : null;
  const saveOffline = batch => batch ? readerStorage.setItem(offlineKey, JSON.stringify(batch)) : readerStorage.removeItem(offlineKey);
  const board = window.ReadingPlanHistoryBoard;
  const historyPanel = el('plan-history');
  const isHistoryVisible = () => !el('screen-plan').hidden && !historyPanel.hidden;
  let historyScope, historyRequest = 0, pastSources = [], serverRetainedRows = null;
  const retainedKey = 'reading-plan-retained-sessions-v1';
  let busy = false, queued = false, nextCommand, timer, failures = 0, view, generation = 0;
  function clear() { preview.replaceChildren(); actions.replaceChildren(); el('sync-review-notice').hidden = true; view = null; }
  el('open-sync-review').onclick = () => { showScreen('settings'); preview.focus(); };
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
    historyConnection(c);
    form.hidden = !!c?.refresh;
    el('sync-signout').hidden = !c?.refresh;
    el('sync-dashboard').hidden = !c?.project;
    if (c) {
      for (const k of ['project','email','key']) form.elements[k].value = c[k];
      el('sync-dashboard').href = `https://supabase.com/dashboard/project/${new URL(c.project).hostname.split('.')[0]}`;
    }
    return c;
  }
  async function validate(s, cloud = true, repair = false) {
    if (cloud && !uuid(s?.lineage)) throw Error('Snapshot is missing its plan identity.');
    const data = await validateSnapshotBytes(s);
    return repair ? repairBundleHistory(data, s, await verifiedSessions(raw())) : data;
  }
  function summary(data) {
    if (!data) return 'No plan';
    const plan = data['plan.json'], books = data['books.json'].sections.flatMap(s => s.books || []);
    const history = Object.values(data['sessions.json'].sessions).flat().filter(s => !s.deleted);
    return `${plan.start_date} – ${plan.end_date}; ${books.length} books: ${books.map(b => b.title).join(', ')}; ${history.length} reading sessions`;
  }
  function clearHistory() {
    historyRequest++;
    pastSources = [];
    serverRetainedRows = null;
    board?.update({ past: [], retainedRows: null, pastStatus: '' });
  }
  const signedInScope = c => c?.refresh ? service.scope(c) : null;
  // Ordinary activation uses normal replacement/CAS. First sync the entire
  // outgoing plan so the cloud archive includes all of its books and sessions.
  window.checkPublishedActivation = source => {
    if (offlineRaw()) throw Error('Reopen the plan history test page to sync the pending rollover before activating.');
    const scope = signedInScope(service.load());
    if (!scope) return;
    const state = readState();
    if (state.scope !== scope || !uuid(state.base?.revision) || state.paused || state.recovery || state.review || state.attempt ||
        state.rebase || state.apply || state.rollover || !same(JSON.parse(source), state.base?.snapshot)) {
      throw Error('Sync the current plan before activating a queued quarter.');
    }
  };
  function cachedRetained(scope) {
    try {
      const saved = JSON.parse(readerStorage.getItem(retainedKey));
      if (saved?.scope === scope && Array.isArray(saved.rows)) return saved.rows;
    } catch { /* The retained cache is replaceable; pending snapshots are not. */ }
    return [];
  }
  function overlaySnapshot(rows, snapshot) {
    const history = JSON.parse(decodeFile(snapshot, 'sessions.json'));
    return window.overlayReadingSessionRows(rows, {
      lineage: snapshot.lineage, books: JSON.parse(decodeFile(snapshot, 'books.json')),
      sessions: history.sessions, retained: history.retained,
    });
  }
  function retainedSessions(lineage) {
    const scope = readerStorage.scope;
    try {
      if (!scope || readState().scope !== scope) return null;
      const retained = cachedRetained(scope), batch = JSON.parse(offlineRaw());
      if (!batch || batch.scope !== scope || batch.lineage !== lineage || batch.install) return retained;
      const rows = new Map(retained.map(row => [row.id, row]));
      for (const snapshot of batch.older) overlaySnapshot(rows, snapshot);
      return [...rows.values()];
    } catch { return null; }
  }
  async function refreshRetainedSessions(epoch) {
    if (!historyEnabled || !navigator.onLine || !retainedSessions()) return;
    const scope = signedInScope(service.load());
    const active = () => epoch === generation && scope === signedInScope(service.load());
    try {
      const rows = await service.rpc('read_retained_reading_sessions');
      if (!active()) return;
      if (!Array.isArray(rows) || rows.some(row => !uuid(row?.plan_id) || typeof row.id !== 'string'
        || typeof row.book_id !== 'string' || typeof row.deleted !== 'boolean'
        || !['Physical books', 'Digital books', 'Audiobooks'].includes(row.format)
        || !Number.isSafeInteger(row.position) || !Number.isSafeInteger(row.start_position)
        || !Number.isFinite(window.ReadingSchedule.parseDate(row.date)))) throw Error('Unreadable retained sessions.');
      const value = JSON.stringify({ scope, rows });
      if (value !== readerStorage.getItem(retainedKey)) {
        readerStorage.setItem(retainedKey, value);
        if (isHistoryVisible()) loadHistory();
        else clearHistory();
        renderSchedule();
      }
    } catch (error) {
      // The #96-only isolated backend does not have this optional RPC.
      if (active() && error.status !== 404) text(`${status.textContent} Could not refresh retained reading sessions.`);
    }
  }
  function historyConnection(c) {
    const scope = signedInScope(c);
    if (scope === historyScope) return;
    historyScope = scope;
    clearHistory();
  }
  const validRetained = rows => Array.isArray(rows) && rows.every(row => typeof row?.id === 'string'
    && row.id.trim() && typeof row.book_id === 'string' && row.book_id.trim()
    && uuid(row.plan_id) && typeof row.deleted === 'boolean'
    && ['Physical books', 'Digital books', 'Audiobooks'].includes(row.format)
    && Number.isSafeInteger(row.position) && Number.isSafeInteger(row.start_position)
    && Number.isFinite(window.ReadingSchedule.parseDate(row.date)));
  async function verifiedSessions(encoded) {
    return encoded === null ? null : (await validateSnapshotBytes(JSON.parse(encoded)))['sessions.json'];
  }
  // Hide erased data even on a device that never saw the deletion: the
  // current plan's marker and the server's tombstones both apply.
  function hideErasedPastData(data, currentSessions, local, retained) {
    const sessionsFile = data['sessions.json'], booksFile = data['books.json'];
    window.eraseReadingBooks(booksFile, sessionsFile, window.readingErasures(sessionsFile, currentSessions, local), data['plan.json']);
    const tombstones = new Set(retained.filter(row => row.deleted).map(row => row.id.trim()));
    for (const section of booksFile.sections) {
      for (const book of section.books || []) {
        const id = String(book.id ?? '').trim();
        for (const key of Object.keys(sessionsFile.sessions || {})) {
          if (String(key).trim() !== id) continue;
          const list = sessionsFile.sessions[key];
          if (!Array.isArray(list)) continue;
          const deletedIds = new Set(list.filter(session => session?.deleted === true).map(session => String(session.id ?? '').trim()));
          sessionsFile.sessions[key] = list.filter(session => session && session.deleted !== true
            && !deletedIds.has(String(session.id ?? '').trim())
            && !tombstones.has(String(session.id ?? '').trim()));
        }
      }
    }
  }
  function makePastSource(plan, data, snapshot, offer) {
    const recovery = !!plan.recovery;
    const lineage = String(snapshot?.lineage || offer?.plan_id || plan.id || '').toLowerCase();
    return {
      key: `${recovery ? 'offer' : 'saved'}:${plan.id}`,
      title: recovery ? 'Recovered edits' : 'Saved plan',
      kind: recovery ? 'recovery' : 'saved',
      id: plan.id, lineage, revision: null,
      archivedAt: plan.archived_at || null,
      offeredAt: recovery ? (offer?.offered_at || plan.archived_at || null) : null,
      sourceTable: recovery ? 'reading_sync.offline_offer' : 'reading_sync.saved_plan',
      receipt: null,
      offer: recovery && offer ? Object.fromEntries(Object.entries(offer).filter(([key]) => key !== 'snapshot')) : null,
      snapshot: recovery ? snapshot : null,
      data: {
        plan: data['plan.json'], books: data['books.json'],
        sessions: data['sessions.json'], manifest: data['manifest.json'],
      },
    };
  }
  async function loadHistory() {
    const scope = historyScope;
    if (!scope) {
      historyRequest++;
      pastSources = []; serverRetainedRows = null;
      board?.update({ past: [], retainedRows: null, pastStatus: 'Sign in to browse past reading plans.' });
      return;
    }
    if (!navigator.onLine) {
      historyRequest++;
      pastSources = []; serverRetainedRows = null;
      board?.update({ past: [], retainedRows: null, pastStatus: 'Past reading plans are unavailable offline.' });
      return;
    }
    const request = ++historyRequest;
    pastSources = []; serverRetainedRows = null;
    board?.update({ past: [], retainedRows: null, pastStatus: 'Loading past reading plans…' });
    const active = () => scope === historyScope && scope === signedInScope(service.load()) && request === historyRequest;
    try {
      const [plans, retained, published] = await Promise.all([
        service.rpc('list_saved_reading_plans', {}, scope),
        service.rpc('read_retained_reading_sessions', {}, scope),
        service.rpc('read_plan', {}, scope),
      ]);
      if (!active()) return;
      if (!Array.isArray(plans) || plans.some(plan => !uuid(plan?.id) || !Number.isFinite(Date.parse(plan.archived_at)))) {
        throw Error('Could not read the list of past plans.');
      }
      if (!validRetained(retained)) throw Error('Deletion information is unavailable.');
      const currentSessions = published?.snapshot ? (await validate(published.snapshot))['sessions.json'] : null;
      if (!active()) return;
      const source = raw(), local = await verifiedSessions(source);
      const loaded = await Promise.all(plans.map(async plan => {
        if (plan.recovery) {
          const offer = await service.rpc('read_offline_reading_plan', { offer_id: plan.id }, scope);
          if (offer?.id !== plan.id || !offer.recovery || offer.use_candidate !== false) throw Error('Could not read the recovered edits.');
          const data = await validate(offer.snapshot);
          hideErasedPastData(data, currentSessions, local, retained);
          return makePastSource(plan, data, offer.snapshot, offer);
        }
        const snapshot = await service.rpc('read_saved_reading_plan', { plan_id: plan.id }, scope);
        if (!uuid(snapshot?.lineage) || snapshot.lineage.toLowerCase() !== plan.id.toLowerCase()) {
          throw Error('Could not read this saved plan.');
        }
        const data = await validate(snapshot);
        hideErasedPastData(data, currentSessions, local, retained);
        return makePastSource(plan, data, snapshot, null);
      }));
      if (!active()) return;
      if (raw() !== source) throw Error('The saved plan changed. Reopen Past reading plans.');
      pastSources = loaded;
      serverRetainedRows = retained;
      let revision = null;
      try { const state = readState(); if (state.scope === scope) revision = state.base?.revision ?? null; } catch { /* No sync base. */ }
      const currentBundle = readBundleFiles();
      board?.update({
        current: currentBundle ? board.sourceFromBundle(currentBundle) : null,
        revision,
        past: pastSources,
        retainedRows: serverRetainedRows,
        pastStatus: plans.length ? '' : 'No past reading plans.',
      });
    } catch (error) {
      if (!active()) return;
      pastSources = []; serverRetainedRows = null;
      board?.update({ past: [], retainedRows: null, pastStatus: `Past reading plans unavailable. ${error.message}` });
    }
  }
  {
    addEventListener('storage', event => {
      const key = readerStorage.eventKey(event);
      const recovered = key === readerStorage.recoveryKey;
      try { readerStorage.assertCurrent(); } catch { return; }
      const previous = historyScope;
      historyConnection(service.load());
      const changed = recovered || key === retainedKey || key === offlineKey || key === 'reading-plan-erased-books-v1' || historyScope !== previous;
      if (changed) {
        if (isHistoryVisible()) loadHistory();
        else clearHistory();
      }
      if (recovered || key === retainedKey || key === offlineKey || historyScope !== previous) renderSchedule();
    });
    addEventListener('offline', () => {
      historyRequest++;
      pastSources = []; serverRetainedRows = null;
      if (isHistoryVisible()) board?.update({ past: [], retainedRows: null, pastStatus: 'Past reading plans are unavailable offline.' });
      else clearHistory();
    });
    addEventListener('reading-plan-saved', () => {
      if (isHistoryVisible()) {
        historyRequest++;
        pastSources = []; serverRetainedRows = null;
        board?.update({ past: [], retainedRows: null, pastStatus: 'Plan changed. Reopen Historical data to refresh.' });
      } else clearHistory();
    });
    addEventListener('reading-plan-section', event => {
      if (event.detail === 'history') loadHistory();
    });
    board?.setDownloadHandler(key => {
      const source = pastSources.find(item => item.key === key);
      if (source?.snapshot) downloadBundle(source.snapshot, 'recovered-reading-plan.zip');
    });
    if (historyEnabled) {
      window.ReadingPlanHistory = { start: startPlan, retainedSessions };
      showPlanActions();
    }
  }
  // Journal a local installation together with its new comparison base.
  let scrubArchivesPending = false;
  async function installBundle({ from, to }, message, inWriter, before) {
    const source = raw();
    if (source !== from && source !== to) throw Error(message);
    const epoch = generation, syncJournal = readerStorage.getItem(key), offlineJournal = offlineRaw();
    const [previous, installed] = await Promise.all([verifiedSessions(from), verifiedSessions(to)]);
    if (raw() !== source || epoch !== generation || (bundleWritePending && !inWriter)
        || readerStorage.getItem(key) !== syncJournal || offlineRaw() !== offlineJournal) throw Error(message);
    before?.();
    // On replay use the journal's exact previous plan, even when the new
    // bundle is already visible. It may be the only source of a deletion.
    const replace = source === from && from !== to;
    if (replace) readerStorage.setItem(bundleKey, to);
    try {
      window.rememberReadingErasures(previous, installed);
    } catch (error) {
      if (replace && raw() === to) {
        if (from === null) readerStorage.removeItem(bundleKey);
        else readerStorage.setItem(bundleKey, from);
      }
      throw error;
    }
    if (previous?.erased_books || installed?.erased_books) scrubArchivesPending = true;
  }
  async function finish(state, inWriter = false, before) {
    if (!state.apply) return state;
    await installBundle(state.apply, 'Interrupted installation: back up this plan and choose a copy again.', inWriter, before);
    const next = { ...state }; delete next.apply;
    store(next);
    scheduleState = null;
    showExports(); renderSchedule(); renderQuarter();
    return next;
  }
  async function stage(from, candidate, next, { rollover = false, inWriter = false } = {}) {
    if (raw() !== from || (bundleWritePending && !inWriter)) throw Error('Local plan changed. Checking again.');
    if (same(JSON.parse(from), candidate)) { store(next); return; }
    const state = { ...next, apply: { from, to: JSON.stringify(candidate), ...(rollover && { verifyCurrent: true }) } };
    await finish(state, inWriter, () => store(state));
  }
  async function finishOffline(batch, inWriter = false) {
    if (!batch?.install) return batch;
    const { base } = batch.install;
    await installBundle(batch.install, "Interrupted plan switch. Reopen this device's saved plan before syncing.", inWriter);
    const next = { ...batch }; delete next.install;
    if (base) {
      store({ scope: batch.scope, base });
      saveOffline(null);
    } else saveOffline(next);
    scheduleState = null;
    showExports(); renderSchedule(); renderQuarter();
    return base ? null : next;
  }
  let offlineStartup;
  if (loopback) {
    window.checkOfflinePlanWrite = replacement => {
      const batch = JSON.parse(offlineRaw());
      if (batch && (!historyEnabled || replacement || batch.install || batch.keep || batch.offer)) {
        throw Error('Finish syncing the pending reading plans before replacing or editing this plan.');
      }
    };
    // Finish a local switch before accepting edits, including when still offline.
    if (historyEnabled) {
      try {
        const batch = JSON.parse(offlineRaw()), c = service.load();
        if (batch?.install && c && batch.scope === service.scope(c) && !batch.install.base) {
          offlineStartup = finishOffline(batch).catch(error => text(error.message));
        }
      }
      catch (error) { text(error.message); }
    }
  }
  // Keep the acknowledged row as the comparison base. A local repair is
  // still outstanding until normal sync publishes it against that revision.
  async function installPublished(latest, current, complete) {
    if (!uuid(latest?.revision)) throw Error('Could not confirm the current reading plan.');
    const candidate = await validate(latest.snapshot, true, true);
    current();
    await complete(latest, candidate);
    if (!same(candidate, latest.snapshot)) queued = true;
  }
  async function reviewOffer(offer, { source, row, remote, command, current, scope, complete }) {
    if (!uuid(offer?.id) || typeof offer.recovery !== 'boolean'
        || ![null, true, false].includes(offer.use_candidate)) throw Error('Could not confirm the saved offline plan.');
    const candidate = await validate(offer.snapshot);
    current();
    const token = JSON.stringify([source, row?.revision ?? null, offer.id]);
    let decision = offer.use_candidate;
    if (decision === null && row && command?.token === token) {
      if (command.kind === 'keep-published-plan') decision = false;
      if (command.kind === 'use-offline-plan' && !offer.recovery) decision = true;
      if (decision !== null) {
        const revision = await service.rpc('resolve_offline_reading_plan', {
          offer_id: offer.id, expected: row.revision, use_candidate: decision,
        }, scope);
        current();
        if (revision === null) { queued = true; return; }
        if (!uuid(revision)) throw Error('Could not confirm the offline plan choice.');
      }
    }
    if (decision === null) {
      text(offer.recovery ? 'Later edits are saved in the cloud. Review the recovery copy.' :
        'The offline plan is saved in the cloud. Choose which plan to use.');
      display(offer.recovery ? 'offline-recovery' : 'offline-plan', token, candidate, remote);
      return;
    }
    // A choice receipt can outlive subsequent edits or replacements. Install
    // a verified current row, never the older snapshot named by the receipt.
    const latest = await service.rpc('read_plan', {}, scope);
    await installPublished(latest, current, complete);
    clear();
    text(decision ? 'Synced' : offer.recovery ? 'Kept the published plan. Your edits are in Past reading plans.'
      : 'Kept the published plan. Your offline plan is in Past reading plans.');
  }
  async function publishOffline(batch, { source, localSnapshot, local, row, remote, token, command, current, journal }) {
    let captured = journal;
    const check = () => {
      current();
      if (offlineRaw() !== captured) throw Error('Pending plans changed. Checking again.');
    };
    const update = next => {
      check(); saveOffline(next); batch = next; captured = offlineRaw();
    };
    async function archive(snapshot, expected = null) {
      await validate(snapshot);
      check();
      const receipt = await service.rpc('archive_offline_reading_plan', { expected, snapshot }, batch.scope);
      check();
      if (receipt !== null && receipt !== snapshot.lineage) throw Error('Could not confirm the saved reading plan.');
      return receipt !== null;
    }
    const complete = async (latest, candidate) => {
      update({ ...batch, install: { from: source, to: JSON.stringify(candidate), base: latest } });
      await finishOffline(batch);
    };
    async function offerLatest(recovery) {
      let offer;
      if (batch.offer) {
        offer = await service.rpc('read_offline_reading_plan', { offer_id: batch.offer }, batch.scope);
        check();
      }
      if (!batch.offer) update({ ...batch, offer: crypto.randomUUID() });
      offer ??= await service.rpc('offer_offline_reading_plan', {
        offer_id: batch.offer, snapshot: localSnapshot, recovery,
      }, batch.scope);
      check();
      if (offer?.id !== batch.offer || offer.recovery !== recovery || !same(offer.snapshot, localSnapshot)) {
        throw Error('Could not confirm the saved offline plan.');
      }
      await reviewOffer(offer, { source, row, remote, command, scope: batch.scope, current: check, complete });
    }
    check();
    if (batch.install?.base) {
      if (!row || (source !== batch.install.from && source !== batch.install.to)) throw Error('Could not resume the plan switch.');
      // The replacement may already be visible after a crash. Retain the
      // original evidence before staging the verified latest server copy.
      if (source === batch.install.to) {
        await installBundle(batch.install, 'Could not resume the plan switch.');
        check();
      }
      await installPublished(row, check, complete);
      clear(); text('Synced'); queued = true; return;
    }
    if (localSnapshot?.lineage !== batch.lineage) throw Error('The local copy of the pending reading plan changed.');
    while (batch.older.length) {
      const snapshot = batch.older[0];
      if (!await archive(snapshot)) throw Error('Could not confirm a pending past reading plan.');
      // Hand off to the scoped cache before removing the pending overlay,
      // including when the archive reply is available before a refresh is.
      const rows = overlaySnapshot(new Map(cachedRetained(batch.scope).map(row => [row.id, row])), snapshot);
      readerStorage.setItem(retainedKey, JSON.stringify({ scope: batch.scope, rows: [...rows.values()] }));
      update({ ...batch, older: batch.older.slice(1) });
    }
    const alreadyPublished = same(localSnapshot, batch.archived);
    if (batch.keep || (row && command?.kind === 'keep-published-plan' && command.token === token && alreadyPublished)) {
      if (!batch.keep) update({ ...batch, keep: row });
      if (alreadyPublished || await archive(localSnapshot, batch.keep.revision)) {
        const latest = await service.rpc('read_plan', {}, batch.scope);
        await installPublished(latest, check, complete);
        clear(); text('Kept the published plan. Your offline plan is in Past reading plans.');
        return;
      }
      update({ ...batch, keep: undefined });
      queued = true; return;
    }
    if (batch.archived) {
      if (!alreadyPublished) return offerLatest(true);
      text('Saved on this device. The previously published plan is now in Past reading plans.');
      display('offline-archived', token, local, remote);
      return;
    }
    if (batch.offer) return offerLatest(false);
    const expected = batch.expected;
    if (batch.attempt || (row && row.revision === expected)) {
      if (!batch.attempt) update({ ...batch, attempt: { expected, snapshot: localSnapshot } });
      const { expected: compared, snapshot } = batch.attempt;
      await validate(snapshot);
      check();
      const revision = await service.rpc('start_reading_plan', { expected: compared, snapshot }, batch.scope);
      check();
      if (revision !== null) {
        if (!uuid(revision) || revision === compared) throw Error('Could not confirm the offline plan.');
        const latest = await service.rpc('read_plan', {}, batch.scope);
        check();
        if (latest?.snapshot?.lineage === batch.lineage) {
          if (!uuid(latest.revision) || (latest.revision === revision && !same(latest.snapshot, snapshot))) {
            throw Error('Could not verify the published offline plan.');
          }
          // Use the acknowledged snapshot as the ancestor, not a later edit
          // returned by read_plan. Normal sync handles edits on either side.
          store({ scope: batch.scope, base: { revision, snapshot } });
          update(null);
          queued = true; return;
        }
        // A late receipt proves publication, not that this plan is current.
        // Confirm that the server archived it before offering a separate
        // recovery copy. The archived identity cannot become current again.
        const archived = await service.rpc('read_saved_reading_plan', { plan_id: snapshot.lineage }, batch.scope);
        await validate(archived);
        check();
        if (archived.lineage !== snapshot.lineage) throw Error('Could not confirm the archived offline plan.');
        update({ ...batch, archived: snapshot, attempt: undefined });
        queued = true; return;
      }
      update({ ...batch, expected: null, attempt: undefined });
      queued = true; return;
    }
    if (!row) {
      text('No published plan is available. The offline plan is still saved here.');
      display('offline-unavailable', token, local, remote);
      return;
    }
    return offerLatest(false);
  }
  async function sendRollover(state, active, inWriter = false) {
    const { source, candidate, expected } = state.rollover;
    const unconfirmed = 'Could not confirm the new plan. Check sync before trying again.';
    const unchanged = () => raw() === source && (!bundleWritePending || inWriter) && !readerStorage.getItem(scheduleKey);
    let revision, row;
    try {
      active();
      if (!unchanged()) return 'changed';
      revision = await service.rpc('start_reading_plan', { expected, snapshot: candidate });
      active();
      if (revision !== null) {
        if (!uuid(revision) || revision === expected) throw Error(unconfirmed);
        // A receipt still works after later edits or rollovers. Only install it
        // if it describes the current server row, not just a past success.
        row = await service.rpc('read_plan');
      }
    } catch (error) {
      throw Object.assign(Error(unconfirmed), { status: error.status });
    }
    active();
    if (revision === null) return 'stale';
    if (row?.revision !== revision || !same(row.snapshot, candidate) || !unchanged()) return 'changed';
    await stage(source, candidate, { scope: state.scope, base: row }, { rollover: true, inWriter });
    clearHistory();
    clear(); text('Synced');
  }
  function rolloverActive(state, epoch) {
    const latest = readState();
    if (epoch !== generation || signedInScope(service.load()) !== state.scope || latest.scope !== state.scope
        || latest.base?.revision !== state.base?.revision
        || JSON.stringify(latest.rollover) !== JSON.stringify(state.rollover) || latest.paused) throw Error('The local sync state or connection changed.');
  }
  async function startPlan(source, encoded) {
    if (busy) throw Error('Sync is checking the current plan. Try again when it finishes.');
    const scope = signedInScope(service.load()), state = readState(), base = state.base, epoch = generation;
    const offline = offlineRaw(), batch = JSON.parse(offline), previous = JSON.parse(source);
    if (!scope || state.scope !== scope || state.paused || state.review
        || state.attempt || state.rebase || state.recovery || state.apply || state.rollover || !uuid(base?.revision)
        || (batch ? batch.scope !== scope || batch.lineage !== previous?.lineage || batch.install || batch.attempt || batch.keep || batch.archived || batch.offer
          : !same(previous, base.snapshot)) || readerStorage.getItem(scheduleKey)) {
      throw Error('Sign in and sync the current plan before starting a new one.');
    }
    busy = true;
    try {
      const candidate = { ...encoded, lineage: crypto.randomUUID() };
      await validate(candidate);
      if (raw() !== source || readerStorage.getItem(scheduleKey) || epoch !== generation || scope !== signedInScope(service.load())
          || offlineRaw() !== offline || JSON.stringify(readState()) !== JSON.stringify(state)) throw Error('The local plan or connection changed.');
      if (!navigator.onLine || batch) {
        const next = { scope, expected: batch ? batch.expected : base.revision, lineage: candidate.lineage,
          older: batch ? [...batch.older, previous] : [], install: { from: source, to: JSON.stringify(candidate) } };
        saveOffline(next);
        await finishOffline(next, true);
        clear(); text('New reading plan saved on this device. Waiting to sync.');
        queued = true;
        return;
      }
      const pending = { ...state, rollover: { source, candidate, expected: base.revision } };
      store(pending);
      const result = await sendRollover(pending, () => rolloverActive(pending, epoch), true);
      if (result === 'stale') {
        store(state);
        throw Error('The published plan changed. Check sync before starting a new plan.');
      }
      if (result === 'changed') {
        throw Error('The local plan or published copy changed during rollover. Check sync before continuing.');
      }
      await refreshRetainedSessions(epoch);
    } finally {
      busy = false;
      if (queued) { queued = false; schedule(0); }
    }
  }
  async function pauseConnection() {
    let state;
    try { state = readState(); } catch { state = scoped(service.scope(service.load())); }
    if (state.base || state.attempt || state.recovery) store({ ...state, paused: true });
    await service.signout(); connection(); showSourceStatus();
    if (historyEnabled) renderSchedule();
  }
  function display(mode, token, local, remote, conflicts = [], choices = new Map()) {
    const labels = JSON.stringify(conflicts.map(x => x.label));
    if (view?.mode === mode && view.token === token && view.labels === labels) return;
    clear(); view = { mode, token, labels, choices: new Map(choices) };
    const line = message => { const p = document.createElement('p'); p.textContent = message; preview.append(p); };
    const savedOffer = mode === 'offline-plan' || mode === 'offline-recovery';
    line(`${savedOffer ? 'Saved offline plan' : 'On this device'}: ${summary(local)}`);
    line(`Published: ${summary(remote)}`);
    function choose(label, kind, message) {
      action(label, () => {
        if (message && !confirm(message)) return;
        run({ kind, token, labels, choices: new Map(view.choices) });
      });
    }
    if (mode === 'review') {
      const notice = el('sync-review-notice');
      if (historyEnabled) notice.querySelector('p').textContent = 'Your changes are saved on this device. Choose how to combine them before syncing.';
      notice.hidden = false;
      for (const conflict of conflicts) {
        const label = document.createElement('label'), select = document.createElement('select');
        label.textContent = conflict.label;
        for (const [side, value] of [['published', conflict.remote], ['device', conflict.local]]) {
          select.add(new Option(`${side}: ${value}`, side));
        }
        select.value = choices.get(conflict.label) || conflict.prefer || 'published';
        select.onchange = () => view.choices.set(conflict.label, select.value);
        label.append(select); preview.append(label);
        const detail = document.createElement('details'), summary = document.createElement('summary');
        summary.textContent = 'Compare both values'; detail.append(summary);
        for (const [source, value] of [['Published', conflict.remote], ['On this device', conflict.local]]) {
          const p = document.createElement('p'); p.textContent = `${source}: ${value}`; detail.append(p);
        }
        preview.append(detail);
      }
      choose('Confirm reviewed changes', 'merge');
    } else if (mode.startsWith('offline-')) {
      const notice = el('sync-review-notice');
      notice.querySelector('p').textContent = 'The published reading plan changed. Review which plan to use.';
      notice.hidden = false;
      if (remote) {
        choose('Keep published plan', 'keep-published-plan');
        if (mode === 'offline-archived') line('This device’s plan was already published and later archived.');
        else if (mode === 'offline-recovery') line('This plan was already archived and cannot become current again. Keep the published plan to make the recovered edits available in Past reading plans.');
        else {
          line('Both plans will be kept. Only the plan you choose will be current.');
          choose('Use saved offline plan', 'use-offline-plan');
        }
      } else line('No published plan is available to compare. The offline plan is still saved here.');
    } else if (mode === 'paused') {
      choose('Resume automatic sync', 'resume', 'Resume syncing the saved plan on this device?');
    } else {
      const backup = 'Have you backed up each existing plan and checked all four files? ';
      if (local && !remote) choose('Publish this plan', 'publish', backup + 'Use this device’s whole plan as the published copy?');
      if (mode === 'recover' && remote && !historyEnabled) line('To start over from your local backup instead, first back up the published copy and explicitly clear the project snapshot in the dashboard.');
      if (remote) choose('Adopt published plan', 'adopt', backup + 'Replace this device’s plan with the published copy?');
    }
  }
  async function cycle(command, epoch) {
    const c = connection();
    if (!c?.refresh) { clear(); text('Saved on this device. Sign in to sync.'); return; }
    const bound = service.scope(c);
    let batch = JSON.parse(offlineRaw());
    if (batch) {
      if (!historyEnabled || batch.scope !== bound) throw Error('Reopen the plan history test page with the original connection to sync pending plans.');
      if (bundleWritePending) throw Error('Waiting for this device to finish saving.');
      if (batch.install && !batch.install.base) batch = await finishOffline(batch);
    }
    const journal = offlineRaw();
    const active = () => {
      if (epoch !== generation || bound !== signedInScope(service.load())) throw Error('Connection changed.');
      if (!journal && offlineRaw()) throw Error('Pending plans changed. Checking again.');
    };
    let state;
    try { state = readState(); } catch { state = { recovery: true }; }
    if (state.scope !== bound) state = { scope: bound, recovery: !!(state.scope || state.recovery) };
    if (state.apply && !state.apply.verifyCurrent) {
      let trustworthy = raw() === state.apply.from || raw() === state.apply.to;
      try {
        await validate(JSON.parse(state.apply.to));
        if (state.base) {
          if (!uuid(state.base.revision)) throw Error();
          await validate(state.base.snapshot);
        }
      } catch { trustworthy = false; }
      active();
      if (trustworthy) state = await finish(state);
      else { state = scoped(bound); store(state); }
    }
    if (readerStorage.getItem(scheduleKey)) throw Error('Export a bundle ZIP to include your locally saved schedule before syncing.');
    if (!navigator.onLine) throw Error('Offline.');
    const row = batch ? await service.rpc('read_plan', {}, bound) : await service.rpc('read_plan');
    active();
    if (row !== null && !uuid(row?.revision)) throw Error('Unreadable published revision.');
    const remote = row && await validate(row.snapshot);
    const source = raw(), localSnapshot = JSON.parse(source);
    const local = localSnapshot && await validate(localSnapshot, false);
    const current = () => { active(); if (source !== raw() || bundleWritePending) throw Error('Local plan changed. Checking again.'); };
    current();
    const token = JSON.stringify([source, row?.revision ?? null]);
    const choice = command?.kind === 'use-offline-plan' || command?.kind === 'keep-published-plan' ? command : null;
    if (command?.token !== token) command = null;
    if (state.paused) {
      if (command?.kind !== 'resume') {
        text('Saved on this device. Review your copy before resuming sync.'); display('paused',token,local,remote); return;
      }
      delete state.paused; store(state); command = null;
    }
    if (batch) return publishOffline(batch, { source, localSnapshot, local, row, remote, token, command: choice, current, journal });
    if (state.apply?.verifyCurrent) {
      let candidate;
      try {
        candidate = JSON.parse(state.apply.to);
        await validate(candidate);
      } catch { candidate = null; }
      current();
      if (row && row.revision === state.base?.revision && same(row.snapshot, state.base.snapshot)
          && (source === state.apply.from || source === state.apply.to) && candidate) {
        const repaired = await validate(row.snapshot, true, true);
        current();
        // A fresh repair has a new timestamp. Verify the journal's data
        // against the server row or its repair, then stage the fresh copy.
        const changed = !same(row.snapshot, repaired);
        if (same(row.snapshot, candidate) || (changed && sameData(repaired, candidate))) {
          if (changed && source !== state.apply.to) {
            await stage(source, repaired, { scope: bound, base: row }, { rollover: true });
          } else await finish(state);
          if (changed) queued = true;
          clear(); text('Synced'); return;
        }
      }
      if (candidate && source === state.apply.to) {
        await installBundle(state.apply, 'Could not resume the verified plan switch.');
      }
      state = scoped(bound); store(state);
    }
    let base = state.base;
    try {
      if (state.attempt) {
        await validate(state.attempt.candidate);
        await validate(state.attempt.captured);
        if (state.attempt.expected !== null && !uuid(state.attempt.expected)) throw Error();
        if (state.attempt.expected !== null && !base) throw Error();
      }
      if (state.rebase) {
        await validate(state.rebase.captured);
        if (!base) throw Error();
      }
    } catch { state = scoped(bound); store(state); base = null; }
    if (base) {
      try {
        if (!uuid(base.revision)) throw Error();
        await validate(base.snapshot);
        if (base.revision === row?.revision && !same(base.snapshot, row.snapshot)) throw Error();
      } catch { state = scoped(bound); store(state); base = null; }
    }
    if (state.rollover) {
      if (!historyEnabled) throw Error('Reopen the plan history test page to check the pending rollover.');
      const { source: captured, candidate, expected } = state.rollover;
      const eligible = source === captured && base && base.revision === expected && same(base.snapshot, localSnapshot)
        && candidate?.lineage !== localSnapshot.lineage;
      // Automatic replay can only confirm the matching successor. If the
      // original CAS can still write, leave that decision to the owner.
      if (eligible && row?.revision === expected && command?.kind !== 'retry-rollover' && command?.kind !== 'cancel-rollover') {
        current();
        clear(); text('The new plan has not been confirmed. Retry the pending rollover or review the current plan.');
        action('Retry pending rollover', () => run({ kind: 'retry-rollover', token }));
        action('Review current plan', () => run({ kind: 'cancel-rollover', token }));
        return;
      }
      if (eligible && row && command?.kind !== 'cancel-rollover' && (row.revision === expected || same(row.snapshot, candidate))) {
        await validate(candidate);
        current();
        if (!await sendRollover(state, () => rolloverActive(state, epoch))) return;
      }
      current();
      rolloverActive(state, epoch);
      state = { ...scoped(bound), recoveryReason: 'The new plan was not installed.' };
      store(state); base = null;
    }
    async function send(candidate, expected, review) {
      candidate = await validate(candidate,true,true);
      current();
      const attempt = { candidate, captured: localSnapshot, expected, review };
      const prior = { scope: bound, base, rebase: state.rebase, review: review || state.review };
      store({ ...prior, attempt });
      clear(); text('Saved on this device. Uploading…');
      const revision = await service.rpc('save_reading_plan', { expected, snapshot: candidate });
      active();
      if (revision === null) {
        store({ ...prior, recovery: !row || !base });
        queued = true; return;
      }
      if (!uuid(revision) || revision === expected) throw Error('Unconfirmed upload.');
      const confirmed = { revision, snapshot: candidate };
      store({ scope: bound, base: confirmed, rebase: { captured: localSnapshot } });
      if (source === raw() && !bundleWritePending) {
        await stage(source, candidate, { scope: bound, base: confirmed });
        text('Synced');
      } else { text('Saved on this device. More changes pending.'); queued = true; }
    }
    if (state.attempt && !state.recovery) {
      const { candidate, captured, expected, review } = state.attempt;
      current();
      if (row && row.revision !== expected && same(candidate, row.snapshot)) {
        store({ scope: bound, base: row, rebase: { captured } }); queued = true; return;
      }
      if ((row?.revision ?? null) === expected && (expected === null || base)) {
        if (same(localSnapshot, captured)) return send(candidate, expected, review);
        state = { scope: bound, base, rebase: state.rebase, review, recovery: !row };
        store(state);
      } else {
        state.recovery = true; store(state);
      }
    }
    current();
    if (historyEnabled && row && (!local || same(localSnapshot, row.snapshot) || same(localSnapshot, base?.snapshot))
        && !state.attempt && !state.rebase && !state.review) {
      const offer = await service.rpc('read_offline_reading_plan', { offer_id: null }, bound).catch(error => {
        if (error.status === 404) return null; // History-only isolated backend.
        throw error;
      });
      current();
      if (offer) return reviewOffer(offer, {
        source, row, remote, command: choice, current, scope: bound,
        complete: (latest, candidate) => stage(source, candidate, { scope: bound, base: latest }, { rollover: true }),
      });
    }
    if (command?.kind === 'adopt' && row) {
      const candidate = await validate(row.snapshot,true,true);
      current(); await stage(source, candidate, { scope: bound, base: row });
      clear(); if (same(candidate,row.snapshot)) text('Synced'); else { text('Saved on this device. History repaired.'); queued = true; } return;
    }
    if (command?.kind === 'publish' && local && !row) {
      if (!localSnapshot.lineage) {
        // Start tracking replacements only after explicit first link. The
        // packaged backup still contains exactly the original four files.
        const marked = { ...localSnapshot, lineage: crypto.randomUUID() };
        await stage(source,marked,{ scope: bound, base, recovery: state.recovery });
        return cycle({ ...command, token: JSON.stringify([raw(),null]) },epoch);
      }
      return send(localSnapshot, null, true);
    }
    if (!base || !row || !local || state.recovery) {
      const recover = !!(state.recovery || base);
      if (recover && !state.recovery) store({ ...state, recovery: true });
      text(recover ? `Saved on this device. ${state.recoveryReason ? `${state.recoveryReason} ` : ''}Back up and choose which whole plan to use.` : 'Not linked. Back up both devices before choosing a plan.');
      display(recover ? 'recover' : 'link', token, local, remote);
      return;
    }
    if (same(localSnapshot, row.snapshot) && !state.review) {
      if (base.revision !== row.revision || state.rebase) store({ scope: bound, base: row });
      clear(); text('Synced'); return;
    }
    // Check deletion ancestry before merging individual fields; a merge
    // choice must not discard one of two independent deletion records.
    window.readingErasures(local['sessions.json'], remote['sessions.json']);
    let candidate, conflicts = [];
    // After an acknowledgement only edits since capture are outstanding.
    // Compare those to the latest published plan, not to an older preview.
    const ancestor = state.rebase?.captured ?? base.snapshot;
    if (same(localSnapshot, ancestor)) candidate = row.snapshot;
    else if (same(row.snapshot, ancestor)) candidate = localSnapshot;
    else {
      try {
        const result = await window.mergeReadingSnapshots(ancestor, localSnapshot, row.snapshot, command?.choices || new Map());
        candidate = result.snapshot; conflicts = result.conflicts;
      } catch (error) {
        if (error.code !== 'SYNC_MERGE_INVALID') throw error;
        current();
        store({ ...state, recovery: true, recoveryReason: error.message });
        text(`Saved on this device. ${error.message} Back up and choose which whole plan to use.`);
        display('recover',token,local,remote); return;
      }
    }
    current();
    if ((conflicts.length || state.review) && (command?.kind !== 'merge' || command.labels !== JSON.stringify(conflicts.map(x => x.label)))) {
      if (!state.review) store({ ...state, review: true });
      text('Saved on this device. Review changes before publishing.');
      display('review', token, local, remote, conflicts, command?.choices); return;
    }
    candidate = await validate(candidate,true,true);
    current();
    if (same(candidate, row.snapshot)) {
      await stage(source, candidate, { scope: bound, base: row }); clear(); text('Synced'); return;
    }
    return send(candidate, row.revision, !!command);
  }
  async function run(command) {
    if (busy) { queued = true; if (command) nextCommand = command; return; }
    command ||= nextCommand;
    nextCommand = null;
    busy = true;
    const epoch = generation;
    try {
      if (offlineStartup) await offlineStartup;
      if (epoch !== generation) return;
      await cycle(command, epoch);
      if (scrubArchivesPending) {
        await window.eraseArchivedReadingBooks();
        scrubArchivesPending = false;
      }
      await refreshRetainedSessions(epoch);
      failures = 0;
    }
    catch (error) {
      if (epoch === generation) {
        failures++;
        clear(); text(`Saved on this device. ${error.message}`);
        if (error.status === 401 || error.status === 403) {
          try {
            await pauseConnection(); el('sync-settings').open = true;
            text('Saved on this device. Sign in with the configured owner to resume.');
          } catch (failure) { text(`Could not pause sync. ${failure.message} Download recovery records before continuing.`); }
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
      const switching = await service.login(Object.fromEntries(new FormData(form)));
      if (switching) return;
      form.elements.password.value = ''; generation++; showSourceStatus(); await run();
    } catch (error) { text(`Saved on this device. ${error.message}`); }
    finally { button.disabled = false; }
  };
  el('sync-signout').onclick = async () => {
    generation++; clearTimeout(timer);
    try {
      await pauseConnection();
      clear(); text('Saved on this device. Sign in to sync.');
    } catch (error) { text(`Could not sign out. ${error.message}`); }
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
  const initial = connection();
  el('reader-library-status').textContent = readerStorage.scope
    ? `Reading library: ${initial?.email || initial?.owner}. Sign in online to switch readers.`
    : 'Local-only library. Not associated with an authenticated reader.';
  try {
    el('legacy-library').hidden = !Object.keys(readerStorage.legacyRecords()).length;
  } catch (error) { text(error.message); }
  el('legacy-open').onclick = async () => {
    try { await service.openLegacy(); } catch (error) { text(error.message); }
  };
  el('legacy-recover').onclick = async () => {
    const button = el('legacy-recover'), status = el('legacy-recovery-status');
    button.disabled = true;
    try {
      const installed = await window.ReadingLegacyRecovery.recover();
      if (installed === false) status.textContent = 'This captured source is already recovered. Existing reader work was not overwritten.';
    } catch (error) { status.textContent = `Recovery refused. ${error.message}`; }
    finally { button.disabled = false; }
  };
  function downloadRecovery(records, localOnly) {
    readerStorage.assertCurrent();
    const url = URL.createObjectURL(new Blob([JSON.stringify({ version: 1, local_only: localOnly, scope: localOnly ? null : readerStorage.scope, records })], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url;
    link.download = localOnly ? 'local-only-reading-recovery.json' : 'reader-library-recovery.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  el('legacy-download').onclick = () => {
    try {
      downloadRecovery(readerStorage.legacyRecords(), true);
    } catch (error) { text(`Recovery download failed. ${error.message}`); }
  };
  el('reader-recovery-download').onclick = () => {
    try { downloadRecovery(readerStorage.records(), !readerStorage.scope); }
    catch (error) { text(`Recovery download failed. ${error.message}`); }
  };
  if (location.hash === '#connection') {
    showScreen('settings'); el('sync-settings').open = true;
    window.history.replaceState(null, '', location.pathname + location.search);
  }
  if (initial?.refresh) run();
})();
