// Partner snapshots live only inside this modal and its opaque-origin frame.
// Never pass them to installBundle, readerStorage or an own-library sync input.
(() => {
  const service = window.ReadingSyncService;
  const button = document.getElementById('view-reading-partner');
  const style = document.createElement('link');
  style.rel = 'stylesheet'; style.href = './partner-view.css'; document.head.append(style);
  const modal = document.createElement('dialog');
  modal.id = 'partner-library'; modal.setAttribute('aria-labelledby', 'partner-library-heading');
  const heading = document.createElement('div'), title = document.createElement('h2'), back = document.createElement('button');
  heading.className = 'partner-library-heading';
  title.id = 'partner-library-heading'; title.textContent = 'Reading partner library';
  back.type = 'button'; back.textContent = 'Return to my library';
  heading.append(title, back);
  const status = document.createElement('p'), picker = document.createElement('label'), select = document.createElement('select');
  status.id = 'partner-library-status'; status.setAttribute('role', 'status');
  select.id = 'partner-reading-plan';
  select.setAttribute('aria-label', 'Partner reading plan');
  picker.id = 'partner-plan-picker'; picker.append('Partner reading plan', select); picker.hidden = true;
  modal.append(heading, status, picker); document.body.append(modal);
  window.AndroidControls.select(select);
  let generation = 0, library, shell, timer, controller, frame;
  const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
  function discard(message) {
    generation++; clearTimeout(timer); controller?.abort();
    frame?.remove(); frame = null; library = shell = null;
    select.replaceChildren(); window.AndroidControls.syncSelect(select); picker.hidden = true;
    status.textContent = message;
  }
  function close() { discard(''); modal.close(); }
  back.onclick = close;
  modal.addEventListener('cancel', event => { event.preventDefault(); close(); });
  modal.addEventListener('close', () => { if (!modal.open) discard(''); });
  const unavailable = () => discard('Partner library unavailable. Return to your library and try again online.');
  function current(epoch) {
    readerStorage.assertCurrent();
    if (epoch !== generation || !modal.open || !navigator.onLine || !service.load()?.refresh) throw Error('Partner view ended.');
  }
  async function validateLibrary(value) {
    if (!uuid(value?.reader_id) || value.reader_id === service.load()?.owner || !Array.isArray(value.saved)
        || !Array.isArray(value.retained)) throw Error('Unreadable partner library.');
    const snapshots = [...(value.current ? [value.current.snapshot] : []), ...value.saved.map(row => row.snapshot)];
    for (const snapshot of snapshots) {
      if (!uuid(snapshot?.lineage) || Object.keys(snapshot).some(name => name !== 'lineage' && !bundleNames.includes(name))) {
        throw Error('Unreadable partner plan.');
      }
      await validateBundleBytes(Object.fromEntries(bundleNames.map(name => {
        if (typeof snapshot[name] !== 'string') throw Error('Incomplete partner plan.');
        return [name, Uint8Array.from(atob(snapshot[name]), c => c.charCodeAt(0))];
      })));
    }
    if (value.saved.some(row => !uuid(row?.id) || typeof row.recovery !== 'boolean'
        || !Number.isFinite(Date.parse(row.archived_at)))
        || value.retained.some(row => !uuid(row?.plan_id) || typeof row.id !== 'string' || !row.id.trim()
          || typeof row.book_id !== 'string' || !row.book_id.trim() || typeof row.deleted !== 'boolean'
          || !['Physical books', 'Digital books', 'Audiobooks'].includes(row.format)
          || !Number.isSafeInteger(row.position) || !Number.isSafeInteger(row.start_position)
          || !Number.isFinite(window.ReadingSchedule.parseDate(row.date)))) throw Error('Unreadable partner history.');
    return value;
  }
  function showPlan() {
    try {
      current(generation);
      frame?.remove();
      const snapshot = select.value === 'current' ? library.current?.snapshot
        : library.saved[Number(select.value.slice(6))]?.snapshot;
      if (!snapshot) { status.textContent = `Reading partner ${library.reader_id} — no published reading plan. Online, read-only.`; return; }
      // Reuse the actual reading views, but never load account, sync, transfer
      // or recovery code into the viewer. No partner credential is transferred.
      const doc = new DOMParser().parseFromString(shell, 'text/html');
      doc.querySelectorAll('script').forEach(node => {
        // The own-library startup list is inert until its callback gate clears.
        // This sandbox activates only the existing read-only whitelist below.
        node.removeAttribute('type');
        const name = node.getAttribute('src')?.split('/').at(-1);
        if (name === 'reader-storage.js') node.setAttribute('src', './partner-frame.js');
        else if (!['schedule.js', 'projection.js', 'quarter.js', 'bundle-validator.js', 'history.js',
          'schedule-revisions.js', 'plan-history-board.js', 'android-controls.js', 'android-calendar.js', 'app.js', 'editor.js', 'charts.js'].includes(name)) node.remove();
      });
      doc.querySelectorAll('link[rel="manifest"], link[rel="preload"]').forEach(node => node.remove());
      const base = doc.createElement('base'); base.href = new URL('./', location.href).href;
      const csp = doc.createElement('meta'); csp.httpEquiv = 'Content-Security-Policy';
      csp.content = `default-src 'none'; script-src ${location.origin} 'unsafe-inline'; style-src ${location.origin} 'unsafe-inline'; img-src ${location.origin} data:; font-src ${location.origin}; connect-src 'none'; form-action 'none'; base-uri ${location.origin}`;
      const bootstrap = doc.createElement('script');
      bootstrap.textContent = `window.ReadingPartnerFrame = ${JSON.stringify({
        snapshot, current: library.current?.snapshot, retained: library.retained,
      }).replaceAll('<', '\\u003c')};`;
      doc.head.prepend(csp, base, bootstrap);
      frame = document.createElement('iframe');
      frame.id = 'partner-library-frame'; frame.title = 'Read-only partner reading views';
      // Opaque origin denies all browser storage and parent access. No forms,
      // navigation, popups or downloads are permitted by this sandbox.
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.srcdoc = '<!doctype html>\n' + doc.documentElement.outerHTML;
      modal.append(frame);
      status.textContent = `Reading partner ${library.reader_id} — online, read-only.`;
    } catch { unavailable(); }
  }
  // An access heartbeat detects failures even when the browser's online hint
  // stays true. Hidden/backgrounded viewers are discarded rather than cached.
  async function heartbeat(epoch) {
    try {
      current(epoch);
      const next = await validateLibrary(await service.rpc('read_partner_reading_library'));
      current(epoch);
      if (JSON.stringify(next) !== JSON.stringify(library)) {
        discard('Partner library changed. Return to your library and reopen to refresh.');
        return;
      }
      timer = setTimeout(() => heartbeat(epoch), 30000);
    } catch { if (epoch === generation) unavailable(); }
  }
  select.onchange = showPlan;
  button.onclick = async () => {
    discard('Opening online partner library…'); modal.showModal();
    const epoch = generation;
    try {
      current(epoch);
      controller = new AbortController();
      const [value, response] = await Promise.all([
        service.rpc('read_partner_reading_library'),
        fetch('./index.html', { cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]) }),
      ]);
      if (!response.ok) throw Error('Reader unavailable.');
      const [validated, html] = await Promise.all([validateLibrary(value), response.text()]);
      current(epoch); library = validated; shell = html;
      if (library.current) select.append(new Option('Current reading plan', 'current'));
      library.saved.forEach((row, i) => select.append(new Option(
        `${row.recovery ? 'Recovered edits' : 'Saved reading plan'} - ${new Date(row.archived_at).toLocaleString()}`, `saved:${i}`)));
      window.AndroidControls.syncSelect(select);
      picker.hidden = !select.options.length;
      showPlan();
      timer = setTimeout(() => heartbeat(epoch), 30000);
    } catch { if (epoch === generation) unavailable(); }
  };
  addEventListener('offline', () => { if (modal.open) discard('Internet is required for partner viewing. Partner data was discarded.'); });
  addEventListener('storage', event => {
    if (modal.open && (event.key === readerStorage.connectionKey || event.key === null)) unavailable();
  });
  addEventListener('message', event => {
    if (!frame || event.source !== frame.contentWindow || !modal.open) return;
    if (event.data?.type === 'reading-partner-error') unavailable();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && modal.open) discard('Partner view closed while hidden. Return to your library and reopen online.');
  });
  addEventListener('pagehide', () => discard(''));
})();
