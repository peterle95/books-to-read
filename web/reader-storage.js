// Every library access is pinned to the document that opened it. Connection
// changes never retarget an editor, pending callback, export or sync journal.
const readerStorage = (() => {
  const connectionKey = 'reading-plan-connection-v2';
  const legacyConnectionKey = 'reading-plan-connection-v1';
  const prefix = 'reading-plan-reader-v1:';
  const recoveryKey = 'reading-plan-recovered-library-v1';
  const scopeOf = c => c?.owner ? `${c.project}/${c.owner}` : null;
  const connection = () => {
    const raw = window.localStorage.getItem(connectionKey);
    if (raw === null) return null;
    let c;
    // JSON parser diagnostics can contain excerpts of credentials.
    try { c = JSON.parse(raw); }
    catch { throw Error('Unreadable library connection. Preserve browser data and recover before continuing.'); }
    if (!c || typeof c.epoch !== 'string' || !/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(c.project)
        || typeof c.key !== 'string' || (c.owner != null && typeof c.owner !== 'string')) {
      throw Error('Unreadable library connection. Preserve browser data and recover before continuing.');
    }
    return c;
  };
  let opened, startupError, locked = false;
  try { opened = connection(); } catch (error) { startupError = error; }
  const scope = scopeOf(opened);
  const physicalKey = (key, owner = scope) => owner ? `${prefix}${encodeURIComponent(owner)}:${key}` : key;
  let openedRecovery = false;
  try { openedRecovery = !!scope && window.localStorage.getItem(physicalKey(recoveryKey)) !== null; }
  catch (error) { startupError = error; }
  function lock(message) {
    if (locked) return;
    locked = true;
    // Close existing top-layer editors before displaying the blocking notice.
    document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
    document.querySelectorAll('main, nav, header').forEach(node => { node.inert = true; });
    const notice = document.createElement('dialog'), text = document.createElement('p'), reload = document.createElement('button');
    notice.setAttribute('aria-label', 'Library unavailable');
    text.textContent = message;
    reload.textContent = 'Reload library';
    reload.onclick = () => location.reload();
    notice.addEventListener('cancel', event => event.preventDefault());
    notice.append(text, reload); document.body.append(notice); notice.showModal();
  }
  function assertCurrent() {
    try {
      if (startupError) throw startupError;
      const current = connection();
      if (locked || scopeOf(current) !== scope || current?.epoch !== opened?.epoch
          || (!!scope && window.localStorage.getItem(physicalKey(recoveryKey)) !== null) !== openedRecovery) {
        throw Error('Library changed in another tab. Saved edits remain with their original library. Unsaved fields have not been saved. Reload to continue.');
      }
    } catch (error) {
      lock(error.message);
      throw error;
    }
  }
  const checkKey = key => {
    if (typeof key !== 'string' || !key.startsWith('reading-plan-') || key.startsWith(prefix)
        || key === connectionKey || key === legacyConnectionKey || key === recoveryKey) throw Error('Not a library storage key.');
    assertCurrent();
    return physicalKey(key);
  };
  function legacyRecords() {
    const records = {};
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      // Include unknown legacy library keys, but never credentials or reader namespaces.
      if (key?.startsWith('reading-plan-') && !key.startsWith(prefix)
          && key !== connectionKey && key !== legacyConnectionKey) records[key] = window.localStorage.getItem(key);
    }
    return records;
  }
  function records() {
    assertCurrent();
    if (!scope) return legacyRecords();
    const records = {}, start = `${prefix}${encodeURIComponent(scope)}:`;
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key?.startsWith(start)) records[key.slice(start.length)] = window.localStorage.getItem(key);
    }
    assertCurrent();
    const recovered = recoveryReceipt();
    if (recovered) {
      records[recoveryKey] = JSON.stringify(recovered);
      Object.assign(records, recovered.values);
    }
    return records;
  }
  function recoveryReceipt() {
    if (!scope) return null;
    const raw = window.localStorage.getItem(physicalKey(recoveryKey));
    if (raw === null) return null;
    try {
      const saved = JSON.parse(raw);
      if (saved?.version !== 1 || saved.scope !== scope || typeof saved.sourceHash !== 'string' || !/^[a-f0-9]{64}$/.test(saved.sourceHash)
          || !saved.source || typeof saved.source !== 'object' || Array.isArray(saved.source)
          || Object.entries(saved.source).some(([key, value]) => ![
            'reading-plan-bundle-v1', 'reading-plan-sync-v1', 'reading-plan-offline-starts-v1',
            'reading-plan-erased-books-v1', 'reading-plan-schedule-v1',
          ].includes(key) || (value !== null && typeof value !== 'string'))
          || !saved.values || typeof saved.values !== 'object' || Array.isArray(saved.values)
          || Object.entries(saved.values).some(([key, value]) => typeof value !== 'string'
            || !key.startsWith('reading-plan-') || key.startsWith(prefix) || [connectionKey, legacyConnectionKey, recoveryKey].includes(key))) throw Error();
      const start = `${prefix}${encodeURIComponent(scope)}:`;
      for (let i = 0; i < window.localStorage.length; i++) {
        const key = window.localStorage.key(i);
        if (key?.startsWith(start) && key !== physicalKey(recoveryKey)) throw Error();
      }
      return saved;
    } catch {
      const error = Error('Conflicting or unreadable recovered library. Preserve browser data before repairing it.');
      lock(error.message); throw error;
    }
  }
  function read(key) {
    const physical = checkKey(key), recovered = recoveryReceipt();
    return recovered ? recovered.values[key] ?? null : window.localStorage.getItem(physical);
  }
  function change(key, value) {
    const physical = checkKey(key), recovered = recoveryReceipt();
    if (!recovered) {
      if (value === null) window.localStorage.removeItem(physical);
      else window.localStorage.setItem(physical, String(value));
      return;
    }
    if (value === null) delete recovered.values[key];
    else recovered.values[key] = String(value);
    // One atomic write retains the immutable raw source alongside live values.
    window.localStorage.setItem(physicalKey(recoveryKey), JSON.stringify(recovered));
  }
  function installRecovered(source, values, sourceHash) {
    assertCurrent();
    if (!scope) throw Error('Sign in as the verified original reader first.');
    const previous = recoveryReceipt();
    if (previous) {
      if (previous.sourceHash !== sourceHash || JSON.stringify(previous.source) !== JSON.stringify(source)) {
        throw Error('This library already contains another recovery. Source remains quarantined.');
      }
      return false;
    }
    if (Object.keys(records()).length) throw Error('Recovery requires an empty reader library. Source remains quarantined.');
    for (const [key, raw] of Object.entries(source)) {
      if (window.localStorage.getItem(key) !== raw) throw Error('Legacy source changed. Source remains quarantined.');
    }
    // All participating values, including the paused journal/queue and exact
    // source strings, commit together. There is no partially copied namespace.
    window.localStorage.setItem(physicalKey(recoveryKey), JSON.stringify({ version: 1, scope, sourceHash, source, values }));
    reload();
    return true;
  }
  function reload() {
    lock('Opening the selected library. Saved edits remain in their original library.');
    location.hash = 'connection';
    location.reload();
  }
  addEventListener('storage', event => {
    if (event.key === connectionKey || event.key === physicalKey(recoveryKey) || event.key === null) {
      try { assertCurrent(); } catch { /* The blocking notice explains recovery. */ }
    }
  });
  addEventListener('pageshow', () => {
    try { assertCurrent(); } catch { /* Also covers back/forward-cache restoration. */ }
  });
  return {
    scope, connectionKey, legacyConnectionKey, connection, scopeOf, assertCurrent, physicalKey, legacyRecords, records, reload,
    recoveryKey, recoveryReceipt, installRecovered,
    getItem: read, setItem: (key, value) => change(key, value), removeItem: key => change(key, null),
    eventKey: event => {
      if (scope) {
        const start = `${prefix}${encodeURIComponent(scope)}:`;
        return event.key?.startsWith(start) ? event.key.slice(start.length) : null;
      }
      return event.key?.startsWith(prefix) ? null : event.key;
    },
  };
})();
