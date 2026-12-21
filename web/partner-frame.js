// This script replaces reader-storage.js ONLY in the sandboxed partner frame.
// The frame receives library data, never credentials. Storage APIs are denied
// by its opaque origin; this adapter has no writable or persistent backing.
const readerStorage = (() => {
  const input = window.ReadingPartnerFrame;
  if (!input || window.parent === window) throw Error('Partner viewer requires an isolated frame.');
  const notify = type => window.parent.postMessage({ type }, '*');
  addEventListener('error', () => notify('reading-partner-error'));
  addEventListener('unhandledrejection', () => notify('reading-partner-error'));
  let encoded, erased;
  const decode = (snapshot, name) => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(
    Uint8Array.from(atob(snapshot[name]), c => c.charCodeAt(0))));
  const encode = value => btoa(Array.from(new TextEncoder().encode(JSON.stringify(value)), c => String.fromCharCode(c)).join(''));
  function prepare() {
    if (encoded) return;
    const books = decode(input.snapshot, 'books.json'), sessions = decode(input.snapshot, 'sessions.json');
    const current = input.current ? decode(input.current, 'sessions.json') : null;
    // This frame's isolated cache contains only the partner's markers.
    erased = window.readingErasures(sessions, current);
    window.eraseReadingBooks(books, sessions, erased, decode(input.snapshot, 'plan.json'));
    const tombstones = new Set(input.retained.filter(row => row.deleted).map(row => row.id.trim()));
    for (const section of books.sections) for (const book of section.books || []) {
      const entries = sessions.sessions[book.id] || [];
      let changed = false;
      for (const entry of entries) if (!entry.deleted && tombstones.has(entry.id.trim())) {
        entry.deleted = true; changed = true;
      }
      if (changed) window.recalculateReadingHistory(book, entries, section.label);
    }
    encoded = JSON.stringify({ ...input.snapshot, 'books.json': encode(books), 'sessions.json': encode(sessions) });
  }
  const deny = () => { throw Error('Reading partner mode is read-only.'); };
  window.ReadingPlanHistory = { retainedSessions: () => input.retained };
  // Deny mutation events before any editor handler sees them. The allowlist is
  // browsing only; new UI actions default to hidden/blocked, not editable.
  const browse = [
    '.tab-bar button', '[data-plan-section]', '#open-settings', '#settings-done',
    '#open-entries', '#close-entries', '#session-all', '#session-formats button', '#session-books button',
    '#books-formats button', '.books-card', '.books-tile', '.books-finished button',
    '#book-detail-back', '#book-detail-close', '#rest-days-open', '#close-rest-days',
    '#quarter-shortcut', '#cancel-quarter', '#quarter-list button',
    '#chart-menu-toggle', '#chart-menu-back', '#chart-book-toggle', '#chart-book-menu button', '#chart-explore', '#chart-reset',
    '[data-chart-view]', '#metrics-open', '#metrics-close', '.metrics-tabs button', '.metrics-plan-toggle',
    '.chart-lines button', '.forecast-chips button',
    '#entries-dialog .android-select-trigger', '#android-select-options [role="option"]',
    '#history-board button', '#history-board select', '#history-board input',
  ].join(',');
  document.addEventListener('submit', event => { event.preventDefault(); event.stopImmediatePropagation(); }, true);
  document.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (button && !button.matches(browse)) { event.preventDefault(); event.stopImmediatePropagation(); }
  }, true);
  const style = document.createElement('style');
  style.textContent = `button:not(:is(${browse})), a, #update-notice, #sync-review-notice,
    #saved-plans, .b-supabase, dialog.b-json, #plan-history-toast,
    #session-position, label[for="session-position"], .session-entry-fields,
    #screen-settings > :not(.settings-heading):not(.partner-preferences) { display:none !important; }
    #screen-settings .partner-preferences { display:block !important; }
    input:disabled { opacity:1; -webkit-text-fill-color:currentColor; }
    .partner-preferences pre { white-space:pre-wrap; overflow-wrap:anywhere; }`;
  document.head.append(style);
  function readOnlyFields() {
    document.querySelectorAll('input, textarea, select').forEach(node => {
      if (!['entries-book', 'session-book', 'chart-projection-toggle', 'chart-plan-toggle'].includes(node.id)
          && !node.closest('#history-board')) node.disabled = true;
    });
    const quarter = document.getElementById('quarter-shortcut');
    if (quarter) {
      if (quarter.textContent !== 'View next quarter') quarter.textContent = 'View next quarter';
      quarter.hidden = !decode(input.snapshot, 'books.json').planned_quarter;
    }
  }
  document.addEventListener('DOMContentLoaded', () => {
    readOnlyFields();
    new MutationObserver(readOnlyFields).observe(document.body, { childList: true, subtree: true });
    const preferences = document.createElement('section'), heading = document.createElement('h3'), values = document.createElement('pre');
    preferences.className = 'partner-preferences'; heading.textContent = 'Reading preferences';
    const plan = decode(input.snapshot, 'plan.json');
    values.textContent = JSON.stringify(plan.stats_options || {}, null, 2);
    preferences.append(heading, values);
    // Preserve all supported metadata (including notes/ratings where present)
    // without adding an editor or assuming that every field has a native form.
    const details = document.createElement('details'), summary = document.createElement('summary'), metadata = document.createElement('pre');
    summary.textContent = 'Plan, book and reading-history details (read-only)';
    prepare();
    const snapshot = JSON.parse(encoded);
    metadata.textContent = JSON.stringify(Object.fromEntries(['plan.json', 'books.json', 'sessions.json']
      .map(name => [name, decode(snapshot, name)])), null, 2);
    details.append(summary, metadata); preferences.append(details);
    document.querySelector('#screen-settings').append(preferences);
  });
  return {
    scope: null, connection: () => null, assertCurrent() {},
    getItem: key => {
      if (key === 'reading-plan-erased-books-v1') return erased ? JSON.stringify(erased) : null;
      prepare();
      return key === 'reading-plan-bundle-v1' ? encoded : null;
    },
    setItem: deny, removeItem: deny,
  };
})();
