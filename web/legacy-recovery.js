// Recover only captured, original-scoped operations with a server-owned base.
// Adjacent unbound data is not evidence and is never assigned to the caller.
window.ReadingLegacyRecovery = (() => {
  const bundle = 'reading-plan-bundle-v1', journal = 'reading-plan-sync-v1';
  const queue = 'reading-plan-offline-starts-v1', erased = 'reading-plan-erased-books-v1', schedule = 'reading-plan-schedule-v1';
  const fail = () => { throw Error('Legacy provenance is missing or inconsistent. Source remains quarantined.'); };
  const same = (a, b) => !!a && !!b && a.lineage === b.lineage && bundleNames.every(name => a[name] === b[name]);
  async function snapshot(value) {
    if (!value || !planLineage(value.lineage) || Object.keys(value).some(key => key !== 'lineage' && !bundleNames.includes(key))) fail();
    await validateBundleBytes(Object.fromEntries(bundleNames.map(name => {
      if (typeof value[name] !== 'string') fail();
      return [name, Uint8Array.from(atob(value[name]), character => character.charCodeAt(0))];
    })));
    return value;
  }
  async function recover() {
    readerStorage.assertCurrent();
    const service = window.ReadingSyncService, scope = readerStorage.scope, c = service.load();
    if (!navigator.onLine || !scope || !c?.refresh) throw Error('Sign in online as the original reader to recover pending work.');
    if (bundleWritePending) throw Error('Wait for the current save before recovery.');
    const source = Object.fromEntries([bundle, journal, queue, erased, schedule].map(key => [key, window.localStorage.getItem(key)]));
    const token = JSON.stringify(source), connection = JSON.stringify(c);
    const current = () => {
      readerStorage.assertCurrent();
      if (!navigator.onLine || bundleWritePending || JSON.stringify(service.load()) !== connection
          || [bundle, journal, queue, erased, schedule].some(key => window.localStorage.getItem(key) !== source[key])) {
        throw Error('Connection or legacy source changed. Source remains quarantined.');
      }
    };
    if (await service.rpc('is_original_reading_reader', {}, scope) !== true) throw Error('Only the authoritative original reader may recover this work.');
    current();
    let state, batch, saved, local, recovered, values;
    try {
      state = JSON.parse(source[journal]); batch = JSON.parse(source[queue]); local = JSON.parse(source[bundle]);
      if (source[schedule] !== null || state?.scope !== scope || !state.base
          || (source[queue] !== null && (!batch || typeof batch !== 'object' || Array.isArray(batch)))
          || Object.keys(state.base).some(key => !['revision', 'snapshot'].includes(key))
          || ['paused', 'recovery'].some(key => Object.hasOwn(state, key) && typeof state[key] !== 'boolean')
          || (Object.hasOwn(state, 'recoveryReason') && typeof state.recoveryReason !== 'string')
          || Object.keys(state).some(key => !['scope', 'base', 'attempt', 'paused', 'recovery', 'recoveryReason'].includes(key))) fail();
      await snapshot(state.base.snapshot);
      saved = await service.rpc('read_plan', {}, scope);
      current();
      if (saved?.revision !== state.base.revision || !same(saved.snapshot, state.base.snapshot)) fail();
      if (batch) {
        if (!window.ReadingScheduleRevisions.enabled || state.attempt || batch.scope !== scope || batch.expected !== saved.revision || !Array.isArray(batch.older)
            || !batch.install || batch.install.base
            || Object.keys(batch.install).some(key => !['from', 'to'].includes(key))
            || Object.keys(batch).some(key => !['scope', 'expected', 'lineage', 'older', 'install'].includes(key))) fail();
        const from = await snapshot(JSON.parse(batch.install.from));
        recovered = await snapshot(JSON.parse(batch.install.to));
        for (const older of batch.older) await snapshot(older);
        const identities = [...batch.older.map(older => older.lineage), recovered.lineage];
        if (new Set(identities).size !== identities.length || identities.includes(saved.snapshot.lineage)) fail();
        if (!same(from, batch.older.at(-1) || saved.snapshot) || recovered.lineage !== batch.lineage
            || recovered.lineage === saved.snapshot.lineage
            || (source[bundle] !== batch.install.from && source[bundle] !== batch.install.to)) fail();
        values = { [queue]: source[queue], [bundle]: batch.install.to };
      } else {
        if (!state.attempt || state.attempt.expected !== saved.revision
            || Object.keys(state.attempt).some(key => !['expected', 'captured', 'candidate', 'review'].includes(key))
            || (Object.hasOwn(state.attempt, 'review') && typeof state.attempt.review !== 'boolean')) fail();
        await snapshot(state.attempt.candidate); await snapshot(state.attempt.captured); await snapshot(local);
        if (!same(local, state.attempt.captured) || local.lineage !== saved.snapshot.lineage
            || state.attempt.candidate.lineage !== local.lineage) fail();
        recovered = local;
        values = { [bundle]: source[bundle] };
      }
      // Only deletion markers already in the captured operation are eligible.
      // An unrelated global marker cannot suppress this reader's sessions.
      const markers = JSON.parse(source[erased] || '{}'), captured = JSON.parse(decodeFile(recovered, 'sessions.json'));
      if (!markers || typeof markers !== 'object' || Array.isArray(markers)
          || Object.entries(markers).some(([id, value]) => {
            const marker = window.readingErasureMarker(captured, id);
            if (!marker) return true;
            if (!marker.version) return marker.day !== value;
            return !value || typeof value !== 'object' || Array.isArray(value)
              || Object.keys(value).some(key => !Object.hasOwn(marker, key))
              || value.day !== marker.day || value.version !== marker.version || value.token !== marker.token
              || JSON.stringify(Object.hasOwn(value, 'ancestors') ? value.ancestors : []) !== JSON.stringify(marker.ancestors);
          })) fail();
      if (source[erased] !== null) values[erased] = source[erased];
      values[journal] = JSON.stringify({ ...state, paused: true });
    } catch (error) {
      if (error.status) throw error;
      fail();
    }
    current();
    const sourceHash = await digest(new TextEncoder().encode(token));
    current();
    if (!confirm('Recover this captured original-reader pending work into an empty library? Keep your raw recovery download. The source is not deleted and sync stays paused until you explicitly resume.')) return;
    if (!navigator.locks) throw Error('This browser cannot safely recover a library.');
    return navigator.locks.request('reading-plan-connection', () => {
      current();
      return readerStorage.installRecovered(source, values, sourceHash);
    });
  }
  return { recover };
})();
