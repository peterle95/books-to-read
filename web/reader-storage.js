// Every library access is pinned to the document that opened it. Connection
// changes never retarget an editor, pending callback, export or sync journal.
const readerStorage = (() => {
  const connectionKey = 'reading-plan-connection-v2';
  const legacyConnectionKey = 'reading-plan-connection-v1';
  const prefix = 'reading-plan-reader-v1:';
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
      if (locked || scopeOf(current) !== scope || current?.epoch !== opened?.epoch) {
        throw Error('Library changed in another tab. Saved edits remain with their original library. Unsaved fields have not been saved. Reload to continue.');
      }
    } catch (error) {
      lock(error.message);
      throw error;
    }
  }
  const checkKey = key => {
    if (typeof key !== 'string' || !key.startsWith('reading-plan-') || key.startsWith(prefix)
        || key === connectionKey || key === legacyConnectionKey) throw Error('Not a library storage key.');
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
    return records;
  }
  function reload() {
    lock('Opening the selected library. Saved edits remain in their original library.');
    location.hash = 'connection';
    location.reload();
  }
  addEventListener('storage', event => {
    if (event.key === connectionKey || event.key === null) {
      try { assertCurrent(); } catch { /* The blocking notice explains recovery. */ }
    }
  });
  addEventListener('pageshow', () => {
    try { assertCurrent(); } catch { /* Also covers back/forward-cache restoration. */ }
  });
  return {
    scope, connectionKey, legacyConnectionKey, connection, scopeOf, assertCurrent, physicalKey, legacyRecords, records, reload,
    getItem: key => window.localStorage.getItem(checkKey(key)),
    setItem: (key, value) => window.localStorage.setItem(checkKey(key), value),
    removeItem: key => window.localStorage.removeItem(checkKey(key)),
    eventKey: event => {
      if (scope) {
        const start = `${prefix}${encodeURIComponent(scope)}:`;
        return event.key?.startsWith(start) ? event.key.slice(start.length) : null;
      }
      return event.key?.startsWith(prefix) ? null : event.key;
    },
  };
})();
