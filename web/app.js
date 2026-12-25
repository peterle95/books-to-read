const bundleKey = 'reading-plan-bundle-v1';
const bundleNames = ['plan.json', 'books.json', 'sessions.json', 'manifest.json'];
const bundleMessage = document.querySelector('#bundle-status');
const exports = document.querySelector('#bundle-exports');
const backupReminder = document.querySelector('#backup-reminder');
const lastBackupKey = 'reading-plan-last-backup-v1';
const backupReminderDays = 7;

// Screen height is display-relative; cap it in CSS when browser chrome or a
// keyboard leaves less room than the native sheet would need.
function sizeNativeSheets() {
  if (screen.height > 0) document.documentElement.style.setProperty('--native-sheet-height', `${screen.height * 0.86}px`);
}
sizeNativeSheets();
window.addEventListener('resize', sizeNativeSheets);

const screens = [...document.querySelectorAll('main > .screen')];
const tabs = [...document.querySelectorAll('.tab-bar button')];
const planScreen = document.querySelector('#screen-plan');
const planSections = [...planScreen.querySelectorAll('[data-plan-section]')];
const planPanels = [...planScreen.querySelectorAll('[data-plan-panel]')];
const scheduleStatus = document.querySelector('#schedule-status');
const planPeriodDates = document.querySelector('#plan-period-dates');
const planBookCount = document.querySelector('#plan-book-count');
const planRestCount = document.querySelector('#plan-rest-count');
const planNextQuarter = document.querySelector('#plan-next-quarter');
const planGroupCount = document.querySelector('#plan-group-count');
const planDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
function showPlanSection(name) {
  for (const button of planSections) button.setAttribute('aria-pressed', String(button.dataset.planSection === name));
  for (const panel of planPanels) panel.hidden = panel.dataset.planPanel !== name;
  scheduleStatus.hidden = name === 'history';
  window.dispatchEvent(new CustomEvent('reading-plan-section', { detail: name }));
}
planSections.forEach((button) => button.addEventListener('click', () => showPlanSection(button.dataset.planSection)));

let previousScreen = 'session';
function showScreen(name) {
  const enteringPlan = name === 'plan' && planScreen.hidden;
  if (enteringPlan) showPlanSection('setup');
  if (name !== 'settings') previousScreen = name;
  for (const screen of screens) screen.hidden = screen.id !== `screen-${name}`;
  if (enteringPlan) window.scrollTo(0, 0);
  for (const tab of tabs) {
    if (tab.dataset.screen === name) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  document.querySelector('#open-settings').setAttribute('aria-expanded', String(name === 'settings'));
  if (name === 'settings') renderBackupArchives();
  document.querySelector('#chart-menu-anchor').hidden = name !== 'charts';
  if (name !== 'charts') { window.closeChartMenu?.(); window.resetChartExpansion?.(); }
  else window.renderCharts?.();
}
tabs.forEach((tab) => tab.addEventListener('click', () => showScreen(tab.dataset.screen)));
document.querySelector('#open-settings').addEventListener('click', () => showScreen('settings'));
document.querySelector('#settings-done').addEventListener('click', () => showScreen(previousScreen));

async function showSourceStatus() {
  let loaded = false, stored;
  try {
    stored = readerStorage.getItem(bundleKey);
    const encoded = JSON.parse(stored);
    const values = {};
    const bytes = {};
    for (const name of bundleNames) {
      bytes[name] = Uint8Array.from(atob(encoded[name]), (character) => character.charCodeAt(0));
      values[name] = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes[name]));
      if (values[name]?.schema_version !== 2) throw new Error('Invalid schema.');
    }
    window.validateBundleContents(values, new WeakMap());
    const manifest = values['manifest.json'];
    if (!Number.isSafeInteger(manifest.revision) || manifest.revision < 0 || !manifest.last_modified || !manifest.modified_by || Object.keys(manifest.files).length !== 3) throw new Error('Invalid manifest.');
    for (const name of bundleNames.slice(0, 3)) {
      const hash = await crypto.subtle.digest('SHA-256', bytes[name]);
      const actual = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
      if (actual !== manifest.files[name]?.toLowerCase()) throw new Error('Invalid checksum.');
    }
    loaded = true;
  } catch {
    // Missing, unreadable or invalid local data is not a loaded JSON source.
  }
  try { if (readerStorage.getItem(bundleKey) !== stored) return; } catch { /* Storage may be unavailable. */ }
  const label = loaded ? 'JSON loaded' : 'JSON not loaded';
  const connected = window.ReadingSyncService?.load()?.refresh;
  document.querySelector('#source-status').textContent = `${label} in this browser. ${connected ? 'See sync status below.' : 'Transfers are manual.'}`;
}

// The export is a complete backup; remind only when it is missing or a week old.
function showExports() {
  showSourceStatus();
  exports.hidden = !readerStorage.getItem(bundleKey);
  const last = Date.parse(readerStorage.getItem(lastBackupKey) || '');
  const due = !Number.isFinite(last) || Date.now() - last >= backupReminderDays * 24 * 60 * 60 * 1000;
  backupReminder.hidden = exports.hidden || !due;
  if (!backupReminder.hidden) {
    backupReminder.textContent = Number.isFinite(last)
      ? `Your last backup was on ${new Date(last).toLocaleDateString()}. Export a bundle ZIP to keep your own copy.`
      : 'No backup has been made on this device yet. Export a bundle ZIP to keep your own copy.';
  }
}

try {
  showExports();
} catch {
  document.querySelector('#editor-status').textContent = 'Unable to read storage on this device.';
}

// The browser reads a selected file from disk when the import asks for bytes,
// not when the input changes. Antivirus, indexing or sync software can hold a
// transient lock on that file and turn the read into a NotReadableError even
// though the file is intact, so retry briefly before reporting the failure.
const readSelectedFile = async (file) => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await file.arrayBuffer();
    } catch (error) {
      if (error?.name !== 'NotReadableError' || attempt === 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
    }
  }
};

async function validateBundleBytes(buffers) {
    const names = bundleNames;
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const nonIntegers = new WeakMap();
    const parsed = {};
    const parse = (name) => {
      if (parsed[name]) return parsed[name];
      const text = decoder.decode(buffers[name]);
      let hasSource = false;
      JSON.parse('1', (key, value, context) => { hasSource = !!context?.source; return value; });
      let input = text, marker;
      if (!hasSource) {
        // Validate first and choose a key absent from the entire decoded document.
        const keys = new Set();
        JSON.parse(text, (key, value) => { keys.add(key); return value; });
        marker = '__decimal_token__';
        while (keys.has(marker)) marker += '_';
        input = text.replace(/"(?:\\.|[^"\\])*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/g, (token) =>
          token[0] !== '"' && /[.eE]/.test(token) ? `{${JSON.stringify(marker)}:${JSON.stringify(token)}}` : token);
      }
      const value = JSON.parse(input, function (key, item, context) {
        const wrapped = marker && item && typeof item === 'object' && Object.prototype.hasOwnProperty.call(item, marker);
        if (wrapped || (typeof item === 'number' && context?.source && /[.eE]/.test(context.source))) {
          if (!nonIntegers.has(this)) nonIntegers.set(this, new Set());
          nonIntegers.get(this).add(key);
        }
        return wrapped ? Number(item[marker]) : item;
      });
      if (!value || Array.isArray(value) || typeof value !== 'object' || value.schema_version !== 2 || nonIntegers.get(value)?.has('schema_version')) throw new Error(`${name} must use schema 2.`);
      parsed[name] = value;
      return value;
    };
    const manifest = parse('manifest.json');
    const dataNames = names.slice(0, 3);
    if (!Number.isSafeInteger(manifest.revision) || nonIntegers.get(manifest)?.has('revision') || manifest.revision < 0 || typeof manifest.last_modified !== 'string' || !manifest.last_modified || typeof manifest.modified_by !== 'string' || !manifest.modified_by || !manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files) || Object.keys(manifest.files).length !== 3) throw new Error('Invalid manifest.');
    for (const name of dataNames) {
      parse(name);
      const expected = manifest.files[name];
      if (typeof expected !== 'string' || !/^[a-f\d]{64}$/i.test(expected)) throw new Error(`Invalid checksum for ${name}.`);
      const hash = await crypto.subtle.digest('SHA-256', buffers[name]);
      const actual = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
      if (actual !== expected.toLowerCase()) throw new Error(`Checksum mismatch for ${name}.`);
    }
    window.validateBundleContents(Object.fromEntries(names.map((name) => [name, parse(name)])), nonIntegers);
    return parsed;
}

async function repairBundleHistory(parsed, encoded, ...installed) {
  const plan = parsed['plan.json'], books = parsed['books.json'];
  const sessions = parsed['sessions.json'], manifest = parsed['manifest.json'];
  const updates = window.eraseReadingBooks(books, sessions, window.readingErasures(sessions, ...installed), plan);
  for (const section of books.sections) {
    for (const book of section.books || []) {
      if (window.recalculateReadingHistory(book, sessions.sessions[book.id.trim()], section.label, false)) updates['sessions.json'] = sessions;
    }
  }
  if (!Object.keys(updates).length) return encoded;
  if (manifest.revision === Number.MAX_SAFE_INTEGER) throw Error('Cannot increment bundle revision.');
  return { ...encoded, ...await encodeBundleChanges({ encoded, plan, books, sessions, manifest }, updates) };
}

const bundleForm = document.querySelector('#bundle-form');
const bundleImport = bundleForm.querySelector('button[type="submit"]');
const backupArchivesKey = 'reading-plan-backup-archives-v1';
const backupArchives = document.querySelector('#backup-archives');
const backupChoice = document.querySelector('#backup-choice');
const backupTarget = document.querySelector('#backup-target');
const planLineage = (id) => typeof id === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)
  ? id.toLowerCase() : null;

function archiveLabel(encoded) {
  const { plan, books } = readBundleFiles(encoded);
  const titles = books.sections.flatMap(section => (section.books || []).map(book => book.title));
  return `${plan.start_date} to ${plan.end_date} — ${titles.join(', ') || 'No books'}`;
}

function renderBackupArchives() {
  const list = backupArchives.querySelector('ul');
  list.replaceChildren();
  try {
    const current = planLineage(readBundleFiles()?.encoded.lineage);
    for (const [id, encoded] of Object.entries(JSON.parse(readerStorage.getItem(backupArchivesKey)) || {})) {
      if (id === current) continue;
      const item = document.createElement('li');
      const title = document.createElement('p');
      title.textContent = archiveLabel(encoded);
      const download = document.createElement('button');
      download.type = 'button';
      download.textContent = 'Export archived plan ZIP';
      download.setAttribute('aria-description', title.textContent);
      download.addEventListener('click', async () => {
        try {
          const archives = await window.eraseArchivedReadingBooks();
          if (!archives[id]) throw Error('The archived plans changed. Try again.');
          downloadBundle(archives[id].encoded, `reading-plan-${id}.zip`);
        } catch (error) {
          bundleMessage.textContent = `Archived plan could not be exported: ${error.message}`;
        }
      });
      item.append(title, download);
      list.append(item);
    }
  } catch (error) {
    bundleMessage.textContent = `Archived plans could not be read: ${error.message}`;
  }
  backupArchives.hidden = !list.childElementCount;
}

function validateSnapshotBytes(encoded) {
  if (!encoded || Object.keys(encoded).some(name => name !== 'lineage' && !bundleNames.includes(name))) throw Error('Unexpected snapshot contents.');
  return validateBundleBytes(Object.fromEntries(bundleNames.map(name => {
    if (typeof encoded[name] !== 'string') throw Error(`Missing ${name}.`);
    return [name, Uint8Array.from(atob(encoded[name]), c => c.charCodeAt(0))];
  })));
}

async function readInstalledHistory(current, saved) {
  // Only trust markers from a verified snapshot, even when the reader's
  // separate marker cache predates the installed plan.
  if (current?.sessions.erased_books) await validateSnapshotBytes(current.encoded);
  const archives = saved === null ? {} : JSON.parse(saved);
  if (!archives || typeof archives !== 'object' || Array.isArray(archives)) throw Error('Invalid archived plans.');
  for (const [id, encoded] of Object.entries(archives)) {
    if (!planLineage(id) || planLineage(encoded?.lineage) !== id) throw Error('Invalid archived plan identity.');
    const data = await validateSnapshotBytes(encoded);
    archives[id] = { encoded, plan: data['plan.json'], books: data['books.json'],
      sessions: data['sessions.json'], manifest: data['manifest.json'] };
  }
  return { archives, installed: [current?.sessions, ...Object.values(archives).map(plan => plan.sessions)] };
}

const encodeArchives = archives => JSON.stringify(Object.fromEntries(
  Object.entries(archives).map(([id, snapshot]) => [id, snapshot.encoded])));

async function scrubSnapshot(snapshot, markers) {
  const updates = window.eraseReadingBooks(snapshot.books, snapshot.sessions, markers, snapshot.plan);
  if (!Object.keys(updates).length) return null;
  if (snapshot.manifest.revision === Number.MAX_SAFE_INTEGER) throw Error('Cannot increment bundle revision.');
  return { ...await encodeBundleChanges(snapshot, updates), lineage: snapshot.encoded.lineage };
}

async function scrubArchives(archives, markers) {
  let changed = false;
  for (const snapshot of Object.values(archives)) {
    const repaired = await scrubSnapshot(snapshot, markers);
    if (!repaired) continue;
    snapshot.encoded = repaired;
    changed = true;
  }
  return changed;
}

// Scrub plans archived on this device; downloaded ZIPs are scrubbed on restore.
window.eraseArchivedReadingBooks = async () => {
  const saved = readerStorage.getItem(backupArchivesKey);
  if (saved === null) return {};
  const prior = readerStorage.getItem(erasedBooksKey), original = readerStorage.getItem(bundleKey);
  const { archives, installed } = await readInstalledHistory(readBundleFiles(), saved);
  const changed = await scrubArchives(archives, window.readingErasures(...installed));
  if (readerStorage.getItem(backupArchivesKey) !== saved || readerStorage.getItem(erasedBooksKey) !== prior ||
    readerStorage.getItem(bundleKey) !== original) {
    throw Error('The archived plans changed. Try again.');
  }
  if (changed) {
    readerStorage.setItem(backupArchivesKey, encodeArchives(archives));
    renderBackupArchives();
  }
  return archives;
};

function chooseOlderBackupTarget(current, archives) {
  backupTarget.replaceChildren(backupTarget.querySelector('legend'));
  const addTarget = (text, value) => {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'backup-target';
    input.value = value;
    input.checked = !backupTarget.querySelector('input');
    label.append(input, ' ' + text);
    backupTarget.append(label);
  };
  if (current) addTarget('Current plan — ' + archiveLabel(current), 'current');
  for (const [id, { encoded }] of Object.entries(archives)) {
    if (id !== planLineage(current?.lineage)) addTarget('Archived plan — ' + archiveLabel(encoded), id);
  }
  backupChoice.returnValue = '';
  document.querySelector('#bundle-files').focus();
  backupChoice.showModal();
  return new Promise(resolve => backupChoice.addEventListener('close', () => {
    resolve(backupChoice.returnValue === 'restore' ? backupTarget.querySelector('input:checked').value : backupChoice.returnValue);
  }, { once: true }));
}

bundleForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (bundleImport.disabled) return;
  bundleImport.disabled = true;
  bundleMessage.textContent = '';
  let imported = false;
  try {
    const original = readerStorage.getItem(bundleKey), legacySchedule = readerStorage.getItem(scheduleKey);
    const savedArchives = readerStorage.getItem(backupArchivesKey), savedErasures = readerStorage.getItem(erasedBooksKey);
    const current = readBundleFiles();
    const currentId = planLineage(current?.encoded.lineage);
    const files = Array.from(document.querySelector('#bundle-files').files);
    const names = bundleNames;
    if (files.length !== names.length || names.some((name) => files.filter((file) => file.name === name).length !== 1)) throw new Error('Select exactly the four required files.');
    const buffers = Object.fromEntries(await Promise.all(files.map(async (file) => [file.name, await readSelectedFile(file)])));
    const parsed = await validateBundleBytes(buffers);
    const manifest = parsed['manifest.json'];
    const id = planLineage(manifest.lineage);
    if (Object.hasOwn(manifest, 'lineage') && !id) throw Error('Invalid plan ID in manifest.json.');
    if (id) {
      delete manifest.lineage;
      buffers['manifest.json'] = new TextEncoder().encode(JSON.stringify(manifest));
    }
    const snapshot = Object.fromEntries(names.map(name => [name, encodeFile(new Uint8Array(buffers[name]))]));
    // Older installations may only have recorded the deletion in a plan
    // about to be replaced, including an archive with no matching current book.
    const { archives, installed } = await readInstalledHistory(current, savedArchives);
    const encoded = await repairBundleHistory(parsed, snapshot, ...installed);
    let target;
    if (!id && (current || Object.keys(archives).length)) {
      target = await chooseOlderBackupTarget(current?.encoded, archives);
      if (!target || target === 'cancel') return;
    } else {
      target = id && currentId === id ? 'current' : id && Object.hasOwn(archives, id) ? id : 'separate';
      const question = target === 'current' ? 'Restore the current plan from this backup?'
        : target !== 'separate' ? 'Restore the matching archived plan from this backup? It will stay archived.'
        : current ? 'Import this as a separate plan and archive the current plan on this device?'
        : 'Import this reading-plan backup?';
      if (!window.confirm(question)) return;
    }

    // The local archive is not the opt-in history backend or its recovery queue.
    if (window.ReadingPlanHistory && window.ReadingSyncService?.load()?.refresh) {
      throw Error('Sign out of plan history sync before importing a backup.');
    }
    window.checkOfflinePlanWrite?.(true);
    encoded.lineage = id || (target === 'current' ? currentId : target !== 'separate' ? target : null) || crypto.randomUUID();
    const archiveOnly = target !== 'current' && target !== 'separate';
    const archiveCurrent = target === 'separate' && current;
    if (current && !current.sessions.erased_books && (archiveCurrent || archiveOnly)) await validateSnapshotBytes(current.encoded);
    if (archiveCurrent) {
      const snapshot = legacySchedule
        ? await encodeBundleChanges(current, scheduleUpdates(current, loadSchedule(readBundleData()), true))
        : current.encoded;
      const priorId = currentId || crypto.randomUUID();
      archives[priorId] = readBundleFiles({ ...snapshot, lineage: priorId });
    }
    // Stage cross-plan erasures in memory. An archive restore can affect the
    // current book too, but must never switch the current plan's identity.
    const history = parsed['sessions.json'];
    const markers = window.readingErasures(history, ...installed);
    if (archiveOnly) archives[target] = readBundleFiles(encoded);
    const scrubbed = await scrubArchives(archives, markers);
    const replacement = archiveOnly ? current && await scrubSnapshot(current, markers) : encoded;
    const saveArchives = archiveOnly || archiveCurrent || scrubbed;
    if (bundleWritePending || readerStorage.getItem(bundleKey) !== original || readerStorage.getItem(scheduleKey) !== legacySchedule ||
      readerStorage.getItem(backupArchivesKey) !== savedArchives || readerStorage.getItem(erasedBooksKey) !== savedErasures) {
      throw Error('The saved plans changed during import. Try again.');
    }
    // Publish the bundle (and notify sync) last. Undo only successful writes,
    // in reverse order, so a failed quota check doesn't require extra space.
    try {
      if (saveArchives) readerStorage.setItem(backupArchivesKey, encodeArchives(archives));
      window.rememberReadingErasures(history, ...installed);
      if (!archiveOnly && legacySchedule !== null) readerStorage.removeItem(scheduleKey);
      if (replacement) saveLocalBundle(replacement, true);
    } catch (error) {
      for (const [key, prior] of [[scheduleKey, legacySchedule], [erasedBooksKey, savedErasures], [backupArchivesKey, savedArchives]]) {
        if (readerStorage.getItem(key) === prior) continue;
        if (prior === null) readerStorage.removeItem(key);
        else readerStorage.setItem(key, prior);
      }
      throw error;
    }
    if (replacement) {
      scheduleState = null;
      imported = true;
    }
    showExports();
    renderBackupArchives();
  } catch (error) {
    bundleMessage.textContent = `Bundle could not be imported: ${error.message}`;
  } finally {
    bundleImport.disabled = false;
  }
  if (imported) {
    renderSchedule();
    renderQuarter();
  }
});

function downloadBundle(encoded, filename) {
  readerStorage.assertCurrent();
  const url = URL.createObjectURL(window.createBundleZip(encoded));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

exports.addEventListener('click', async () => {
  try {
    // Include legacy locally saved schedules in the transferable backup too.
    if (readerStorage.getItem(scheduleKey)) await saveSchedule();
    const encoded = JSON.parse(readerStorage.getItem(bundleKey));
    if (!encoded.lineage) {
      encoded.lineage = crypto.randomUUID();
      readerStorage.setItem(bundleKey, JSON.stringify(encoded));
    }
    downloadBundle(encoded, 'reading-plan-bundle.zip');
    readerStorage.setItem(lastBackupKey, new Date().toISOString());
    showExports();
  } catch (error) {
    bundleMessage.textContent = `Bundle could not be exported: ${error.message}`;
  }
});

const scheduleKey = 'reading-plan-schedule-v1';
const restDaysDialog = document.querySelector('#rest-days-dialog');
const restDaysOpen = document.querySelector('#rest-days-open');
const restDaysList = document.querySelector('#rest-days-list');
const restDaysEmpty = document.querySelector('#rest-days-empty');
const restDaysForm = document.querySelector('#rest-days-form');
const restDaysStart = document.querySelector('#rest-days-start');
const restDaysEnd = document.querySelector('#rest-days-end');
const restDaysStatus = document.querySelector('#rest-days-status');
window.ReadingCalendar.attach(restDaysStart);
window.ReadingCalendar.attach(restDaysEnd);
const scheduleTable = document.querySelector('#schedule-table');
const scheduleRows = document.querySelector('#schedule-rows');
const scheduleEmpty = document.querySelector('#schedule-empty');
const groupList = document.querySelector('#group-list');
let scheduleState = null;

const readBundleData = () => {
  try {
    const encoded = JSON.parse(readerStorage.getItem(bundleKey));
    if (!encoded) return null;
    const file = (name) => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(encoded[name]), (character) => character.charCodeAt(0))));
    const planData = file('plan.json'), booksFile = file('books.json'), sessionFile = file('sessions.json');
    return {
      plan: planData,
      books: booksFile,
      sessions: sessionFile.sessions || {},
      retained: sessionFile.retained,
      erased_books: sessionFile.erased_books,
      erasure_versions: sessionFile.erasure_versions,
      erasure_tokens: sessionFile.erasure_tokens,
      erasure_ancestors: sessionFile.erasure_ancestors,
      lineage: encoded.lineage?.toLowerCase(),
      sections: window.ReadingSchedule.sectionsFromBooksFile(booksFile),
    };
  } catch {
    return null;
  }
};

const formatUnits = (value) => String(Math.round(value * 100) / 100);

const loadSchedule = (bundle) => {
  const defaults = window.ReadingSchedule.stateFromBundle(bundle.plan, bundle.books);
  try {
    const saved = JSON.parse(readerStorage.getItem(scheduleKey) || 'null');
    if (saved && saved.version === 1 && saved.startDate && saved.endDate) {
      return { ...saved, groups: saved.groups ?? defaults.groups, overrides: saved.overrides ?? defaults.overrides, startOverrides: saved.startOverrides ?? defaults.startOverrides };
    }
  } catch {
    // Fall back to the imported bundle's own dates and baselines.
  }
  return defaults;
};

function scheduleUpdates(current, state, updateSectionSettings) {
    const sections = sectionsForState(readBundleData(), state);
    return {
      'plan.json': {
        ...current.plan,
        start_date: state.startDate,
        end_date: state.endDate,
        rest_days: state.restDays.map((range) => ({ start_date: range.start, end_date: range.end })),
      },
      'books.json': {
        ...current.books,
        sections: current.books.sections.map((section, index) => ({
          ...section,
          ...(updateSectionSettings ? {
            baseline_needs_recalculation: state.needsRecalculation,
            simultaneous_groups: sections[index].groups.map((group) => group.map((number) => section.books[number - 1].id)),
          } : {}),
          books: section.books.map((book, bookIndex) => {
            const settings = sections[index].books[bookIndex];
            const baseline = state.baselines[settings.id];
            return { ...book, deadline_override: settings.deadlineOverride || null,
              start_date_override: settings.startDateOverride || null,
              baseline_schedule: window.ReadingSchedule.serializeBaseline(baseline) };
          }),
        })),
      },
    };
}

const saveSchedule = async (recalculated = false, revisionKind = recalculated ? 'baseline' : null) => {
  try {
    const current = readBundleFiles();
    const updates = scheduleUpdates(current, scheduleState, recalculated || readerStorage.getItem(scheduleKey));
    if (recalculated) {
      updates['books.json'] = withPlanBaselines(updates['books.json'], updates['plan.json'], undefined, {
        replan: true, sessionsByBook: current.sessions.sessions || {},
      });
    }
    await writeBundleFiles(updates, false, undefined, revisionKind);
    readerStorage.removeItem(scheduleKey);
    if (recalculated) {
      const { baselines } = window.ReadingSchedule.stateFromBundle(updates['plan.json'], updates['books.json']);
      scheduleState.baselines = baselines;
      scheduleState.needsRecalculation = false;
    }
  } catch (error) {
    scheduleState = loadSchedule(readBundleData());
    throw new Error(`Unable to save the schedule on this device: ${error.message}`);
  }
};

const sectionsForState = (bundle, state) => window.ReadingSchedule.withLocalSettings(bundle.sections, state.groups, state.overrides, state.startOverrides);

const withPlanBaselines = (books, plan, changedLabels = books.sections.map((section) => section.label), { remaining = false, replan = false, sessionsByBook = {} } = {}) => {
  const { today, parseDate, sectionsFromBooksFile, setRemainingWork, calculateBaselines, applyPersistedOverrides, serializeBaseline, units } = window.ReadingSchedule;
  const currentDay = today();
  const day = parseDate(currentDay);
  const inProgress = replan && parseDate(plan.start_date) <= day && day <= parseDate(plan.end_date);
  const selected = books.sections.filter(section => changedLabels.includes(section.label));
  const sections = sectionsFromBooksFile({ sections: selected });
  if (inProgress) {
    sections.forEach((section, index) => {
      setRemainingWork(section, selected[index], sessionsByBook, day, 'throughToday');
      section.books = section.books.filter(book => book.remaining > 0);
    });
  }
  const baselines = calculateBaselines(sections, inProgress ? currentDay : plan.start_date, plan.end_date, plan.rest_days, remaining || inProgress);
  applyPersistedOverrides(sections, baselines, plan.end_date, currentDay, plan.rest_days, { replan: inProgress });
  if (inProgress) for (const section of sections) {
    if (!section.audio) for (const book of section.books) {
      baselines[book.id].openingPages = book.total - book.remaining;
    }
  }
  return { ...books, sections: books.sections.map((section) => changedLabels.includes(section.label) ? ({
    ...section, baseline_needs_recalculation: false,
    books: section.books.map((book) => {
      const baseline = baselines[String(book.id).trim()];
      if (inProgress && !baseline) {
        const saved = book.baseline_schedule;
        if (saved?.opening_pages > 0) {
          const total = units(book, section.label.trim() === 'Audiobooks').total;
          if (saved.opening_pages > total) return { ...book, baseline_schedule: { ...saved, opening_pages: total } };
        }
        return book;
      }
      return { ...book, baseline_schedule: serializeBaseline(baseline) };
    }),
  }) : section) };
};

// Older bundles may not have a saved baseline. Fill only the entries an override needs.
const overrideBaselines = (section, book, includeGroup = false) => {
  const { baselines, startDate, endDate, restDays } = scheduleState;
  const group = includeGroup && section.groups.find((members) => members.includes(book.number));
  const affected = group ? section.books.filter((member) => group.includes(member.number)) : [book];
  const missing = affected.filter((member) => !baselines[member.id]);
  if (!missing.length) return { ...baselines };
  const calculated = window.ReadingSchedule.calculateBaselines([section], startDate, endDate, restDays);
  return { ...baselines, ...Object.fromEntries(missing.map(({ id }) => [id, calculated[id]])) };
};

const setOverride = async (bookId, value, status = scheduleStatus) => {
  status.textContent = '';
  try {
    const bundle = readBundleData();
    if (!bundle) throw new Error('Import a bundle before scheduling its books.');
    scheduleState = loadSchedule(bundle);
    const sections = sectionsForState(bundle, scheduleState);
    let section = null, book = null;
    for (const candidate of sections) {
      const found = candidate.books.find((item) => item.id === bookId);
      if (found) {
        section = candidate;
        book = found;
        break;
      }
    }
    if (!book) throw new Error('That book is not part of the imported bundle.');
    const baselines = overrideBaselines(section, book, true);
    window.ReadingSchedule.applyDeadlineOverride(section, baselines, book, value || null, scheduleState.endDate, window.ReadingSchedule.today(), scheduleState.restDays);
    scheduleState.baselines = baselines;
    scheduleState.overrides = { ...scheduleState.overrides, [bookId]: value || null };
    await saveSchedule(false, 'deadline');
    renderSchedule();
    return true;
  } catch (error) {
    status.textContent = error.message;
    return false;
  }
};

const setStartOverride = async (bookId, value, status = scheduleStatus) => {
  status.textContent = '';
  try {
    const bundle = readBundleData();
    if (!bundle) throw new Error('Import a bundle before scheduling its books.');
    scheduleState = loadSchedule(bundle);
    const section = sectionsForState(bundle, scheduleState).find((item) => item.books.some((book) => book.id === bookId));
    if (!section) throw new Error('That book is not part of the imported bundle.');
    const book = section.books.find((item) => item.id === bookId);
    const baselines = overrideBaselines(section, book);
    window.ReadingSchedule.applyStartOverride(book, baselines, value, scheduleState.startDate, window.ReadingSchedule.today(), scheduleState.restDays);
    scheduleState.baselines = baselines;
    scheduleState.startOverrides = { ...scheduleState.startOverrides, [book.id]: value || null };
    await saveSchedule(false, 'start');
    renderSchedule();
    return true;
  } catch (error) {
    status.textContent = error.message;
    return false;
  }
};

const renderGroups = (sections) => {
  const items = [];
  for (const item of sections) {
    item.groups.forEach((group) => {
      const listItem = document.createElement('li');
      const titles = group.map((number) => item.books.find((book) => book.number === number)?.title ?? `Book ${number}`);
      listItem.textContent = `${item.label}: ${titles.join(', ')}`;
      items.push(listItem);
    });
  }
  groupList.replaceChildren(...items);
};

const renderRestDays = () => {
  const ranges = scheduleState?.restDays ?? [];
  restDaysList.replaceChildren(...ranges.map((range, index) => {
    const item = document.createElement('li');
    // ReadingPlanPlanView renders every range as "start ? end", including single days.
    const label = `${range.start} ? ${range.end}`;
    const remove = document.createElement('button');
    item.append(`${label} `);
    remove.type = 'button';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', `Remove rest days ${label}`);
    remove.addEventListener('click', async () => {
      scheduleState.restDays = scheduleState.restDays.filter((_, position) => position !== index);
      try { await scheduleChanged(); restDaysStatus.textContent = ''; } catch (error) { restDaysStatus.textContent = error.message; }
    });
    item.append(remove);
    return item;
  }));
  restDaysEmpty.hidden = ranges.length > 0;
};

const renderSchedule = () => {
  if (window.renderEditor) window.renderEditor();
  if (window.renderCharts) window.renderCharts();
  document.querySelector('#csv-export').hidden = !readerStorage.getItem(bundleKey);
  const bundle = readBundleData();
  renderCurrentScheduleRevisions(!!bundle);
  scheduleEmpty.hidden = !!bundle;
  restDaysOpen.hidden = !bundle;
  if (!bundle) {
    planPeriodDates.textContent = 'No active plan';
    planBookCount.textContent = '';
    planRestCount.textContent = planGroupCount.textContent = 'None';
    showPlanActions();
    scheduleTable.hidden = true;
    restDaysList.replaceChildren();
    restDaysEmpty.hidden = false;
    groupList.replaceChildren();
    return;
  }
  if (!scheduleState) scheduleState = loadSchedule(bundle);
  const { startDate, endDate } = scheduleState;
  const start = new Date(startDate), end = new Date(endDate);
  planPeriodDates.textContent = start.getUTCFullYear() === end.getUTCFullYear()
    ? `${planDate.format(start)} – ${planDate.format(end)}`
    : `${startDate} – ${endDate}`;
  const ranges = scheduleState.restDays.length;
  planRestCount.textContent = ranges ? `${ranges} ${ranges === 1 ? 'range' : 'ranges'}` : 'None';
  renderRestDays();
  const sections = sectionsForState(bundle, scheduleState);
  const activeBooks = sections.reduce((count, section) => count + section.books.filter((book) => book.remaining > 0).length, 0);
  const groups = sections.reduce((count, section) => count + section.groups.length, 0);
  planBookCount.textContent = `${activeBooks} ${activeBooks === 1 ? 'book' : 'books'} in progress`;
  planGroupCount.textContent = groups ? String(groups) : 'None';
  const pace = window.ReadingSchedule.requiredPace(sections, scheduleState.baselines, window.ReadingSchedule.today(), scheduleState.restDays);
  const rows = [];
  for (const section of sections) {
    if (!section.books.length) continue;
    const header = document.createElement('tr'), headerCell = document.createElement('th');
    header.setAttribute('role', 'row');
    headerCell.scope = 'rowgroup';
    headerCell.colSpan = 6;
    headerCell.textContent = `${section.label} · ${section.audio ? 'seconds' : 'pages'}`;
    header.append(headerCell);
    rows.push(header);
    for (const book of section.books) {
      const baseline = scheduleState.baselines[book.id];
      const values = baseline
        ? [book.title, book.remaining, baseline.startDate, baseline.deadline, formatUnits(baseline.dailyTarget), formatUnits(pace[book.id] ?? 0)]
        : [book.title, book.remaining, 'Not scheduled', 'Not scheduled', 'Not scheduled', 'Not scheduled'];
      const row = document.createElement('tr');
      row.setAttribute('role', 'row');
      for (const [index, value] of values.entries()) {
        const cell = document.createElement('td');
        cell.setAttribute('role', 'cell');
        cell.dataset.label = ['', 'Left', 'Baseline start', 'Baseline finish', 'Original pace', 'Required now'][index];
        cell.textContent = String(value);
        row.append(cell);
      }
      rows.push(row);
    }
  }
  scheduleRows.replaceChildren(...rows);
  scheduleTable.hidden = !rows.length;
  renderGroups(sections);
  showPlanActions();
  if (!Object.keys(scheduleState.baselines).length) {
    scheduleStatus.textContent = activeBooks ? 'No baseline schedule is saved. The schedule will update when books or rest days change.' : '';
  } else if (scheduleState.needsRecalculation) {
    scheduleStatus.textContent = 'The imported schedule will update when books or rest days change.';
  } else {
    scheduleStatus.textContent = '';
  }
};

const scheduleChanged = async () => {
  await saveSchedule(true);
  renderSchedule();
};

const addRestDays = async (start, end, status) => {
  try {
    if (!scheduleState) throw new Error('Import a bundle before adding rest days.');
    if (!start.value || !end.value) throw new Error('Set both rest-day dates.');
    window.AndroidControls.parseDate(start.value);
    window.AndroidControls.parseDate(end.value);
    const ranges = window.ReadingSchedule.normalizeRestDays([...scheduleState.restDays, { start: start.value, end: end.value }]);
    scheduleState.restDays = ranges.map((range) => ({ start: window.ReadingSchedule.iso(range.start), end: window.ReadingSchedule.iso(range.end) }));
    await scheduleChanged();
    status.textContent = '';
  } catch (error) {
    status.textContent = error.message;
  }
};

restDaysForm.addEventListener('submit', (event) => {
  event.preventDefault();
  addRestDays(restDaysStart, restDaysEnd, restDaysStatus);
});

restDaysOpen.addEventListener('click', () => {
  if (!scheduleState) return;
  restDaysStatus.textContent = '';
  renderRestDays();
  restDaysDialog.showModal();
});

document.querySelector('#close-rest-days').addEventListener('click', () => restDaysDialog.close());

const quarterDialog = document.querySelector('#quarter-dialog');
const quarterDraftStatus = document.querySelector('#quarter-draft-status');
const quarterDates = document.querySelector('#quarter-dates');
const quarterStartInput = document.querySelector('#quarter-start');
const quarterEndInput = document.querySelector('#quarter-end');
const quarterDateStatus = document.querySelector('#quarter-date-status');
const quarterBookForm = document.querySelector('#quarter-book-form');
let pageDensityCount = 0;
const mountPageDensity = (form) => {
  const field = form.querySelector('[data-page-density]');
  field.append(document.querySelector('#page-density-options').content.cloneNode(true));
  const input = field.querySelector('select');
  input.id = `page-density-${++pageDensityCount}`;
  field.querySelector('label').htmlFor = input.id;
  window.AndroidControls.select(input);
  return input;
};
const quarterDensity = mountPageDensity(quarterBookForm);
const quarterSection = document.querySelector('#quarter-section');
window.AndroidControls.select(quarterSection);
const showQuarterDensity = () => { quarterDensity.parentElement.hidden = quarterSection.value !== 'Physical books'; };
quarterSection.addEventListener('change', showQuarterDensity);
const quarterTitle = document.querySelector('#quarter-title');
const quarterFrom = document.querySelector('#quarter-from');
const quarterTo = document.querySelector('#quarter-to');
const quarterList = document.querySelector('#quarter-list');
const quarterStatus = document.querySelector('#quarter-status');
let editingPlannedBook = null;
let quarterDraft = null;
let quarterOpeningToken = null;
const cancelPlannedEdit = () => {
  editingPlannedBook = null;
  quarterBookForm.reset();
  window.AndroidControls.syncSelect(quarterDensity);
};
quarterDialog.addEventListener('close', () => {
  quarterDraft = null;
  quarterOpeningToken = null;
  cancelPlannedEdit();
});
document.querySelector('#cancel-quarter').addEventListener('click', () => quarterDialog.close());

const decodeFile = (encoded, name) => new TextDecoder().decode(Uint8Array.from(atob(encoded[name]), (character) => character.charCodeAt(0)));
const encodeFile = (bytes) => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
};

const readBundleFiles = (snapshot) => {
  try {
    const stored = snapshot === undefined ? readerStorage.getItem(bundleKey) : snapshot;
    const encoded = typeof stored === 'string' ? JSON.parse(stored) : stored;
    if (!encoded) return null;
    return {
      encoded,
      plan: JSON.parse(decodeFile(encoded, 'plan.json')),
      books: JSON.parse(decodeFile(encoded, 'books.json')),
      sessions: JSON.parse(decodeFile(encoded, 'sessions.json')),
      manifest: JSON.parse(decodeFile(encoded, 'manifest.json')),
    };
  } catch {
    return null;
  }
};

const digest = async (bytes) => Array.from(
  new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
  (byte) => byte.toString(16).padStart(2, '0'),
).join('');

function renderCurrentScheduleRevisions(hasPlan) {
  const board = window.ReadingPlanHistoryBoard;
  if (!board) return;
  const current = hasPlan ? readBundleFiles() : null;
  board.update({ current: current ? board.sourceFromBundle(current) : null });
}

// Rewrite the changed files, keep the rest byte for byte, and re-checksum the bundle.
let bundleWritePending = false;
function saveLocalBundle(encoded, replacement = false) {
  window.checkOfflinePlanWrite?.(replacement);
  const previous = readerStorage.getItem(bundleKey);
  let marker;
  try { marker = JSON.parse(previous)?.lineage; } catch { /* Explicit import may replace an unreadable copy. */ }
  encoded.lineage ??= (!replacement && marker) || crypto.randomUUID();
  readerStorage.setItem(bundleKey, JSON.stringify(encoded));
  window.dispatchEvent(new Event('reading-plan-saved'));
}

async function encodeBundleChanges(current, updates) {
  const encoder = new TextEncoder();
  const data = {};
  for (const name of bundleNames.slice(0, 3)) {
    data[name] = updates[name]
      ? encoder.encode(JSON.stringify(updates[name]))
      : Uint8Array.from(atob(current.encoded[name]), (character) => character.charCodeAt(0));
  }
  const manifest = {
    ...current.manifest,
    revision: Number(current.manifest.revision) + 1,
    last_modified: new Date().toISOString(),
    modified_by: 'web app',
    files: {},
  };
  for (const name of bundleNames.slice(0, 3)) manifest.files[name] = await digest(data[name]);
  data['manifest.json'] = encoder.encode(JSON.stringify(manifest));
  window.validateBundleContents({ 'plan.json': updates['plan.json'] || current.plan,
    'books.json': updates['books.json'] || current.books,
    'sessions.json': updates['sessions.json'] || current.sessions }, new WeakMap());
  return Object.fromEntries(bundleNames.map((name) => [name, encodeFile(data[name])]));
}

const writeBundleFiles = async (updates, replacement = false, publish, revisionKind = replacement ? 'initial' : null, expected) => {
  if (bundleWritePending) throw new Error('A save is already in progress. Wait for it to finish.');
  bundleWritePending = true;
  const controls = [...document.querySelectorAll('button, input, select')].filter((control) => !control.disabled);
  controls.forEach((control) => { control.disabled = true; });
  try {
    const original = readerStorage.getItem(bundleKey);
    if (expected !== undefined && expected !== original) throw new Error('The plan changed before this save. Try again.');
    const current = readBundleFiles(original) || (bundleNames.slice(0, 3).every((name) => updates[name])
      ? { manifest: { schema_version: 2, revision: 0 }, encoded: {} } : null);
    if (!current) throw new Error('Import a bundle before changing its plan.');
    if (revisionKind && window.ReadingScheduleRevisions.enabled) {
      updates = { ...updates, 'plan.json': window.ReadingScheduleRevisions.record(
        updates['plan.json'] || current.plan, updates['books.json'] || current.books, current, revisionKind) };
    }
    const encoded = await encodeBundleChanges(current, updates);
    if (readerStorage.getItem(bundleKey) !== original) throw new Error('The plan changed during this save. Try again.');
    if (publish) await publish(original, encoded);
    else saveLocalBundle(encoded, replacement);
    showExports();
  } finally {
    bundleWritePending = false;
    controls.forEach((control) => { control.disabled = false; });
  }
};

const newPlanForm = document.querySelector('#create-plan-form');
const newPlanStart = document.querySelector('#create-plan-start');
const newPlanFinish = document.querySelector('#create-plan-finish');
window.AndroidControls.date(newPlanStart, { mode: 'text' });
window.AndroidControls.date(newPlanFinish, { mode: 'text' });
const newPlanStatus = document.querySelector('#new-plan-status');
const quarterShortcut = document.querySelector('#quarter-shortcut');
const addQueuedQuarter = document.querySelector('#add-queued-quarter');
let planActionsToken = null;
quarterShortcut.addEventListener('click', () => openQuarterDialog(0, planActionsToken));
addQueuedQuarter.addEventListener('click', () => openQuarterDialog(undefined, planActionsToken));
const plannedQuarterSummary = document.querySelector('#planned-quarter-summary');
const deletePlannedQuarter = document.querySelector('#delete-planned-quarter');
const activateQueuedQuarter = document.querySelector('#activate-queued-quarter');
const quarterIsDue = (current, planned, today) => {
  if (!planned) return false;
  const { parseDate } = window.ReadingSchedule;
  const quarter = window.ReadingQuarter;
  // Explicit drafts and queues with more than one draft activate on their
  // saved start. Only a legacy single-object draft rolls forward to the
  // quarter containing today, matching ReadingQuarter.activate.
  const savedStart = planned.endDate != null || quarter.queueEntries(current?.books).length > 1;
  const start = parseDate(savedStart ? planned.startDate : quarter.quarterStart(today));
  return parseDate(planned.startDate) <= parseDate(today)
    && start > parseDate(effectivePlanEnd(current)) && start <= parseDate(today);
};
const showPlanActions = () => {
  let token = null;
  try { token = readerStorage.getItem(bundleKey); } catch { /* Reader storage reports its own lock. */ }
  planActionsToken = token;
  const current = readBundleFiles(token);
  const queue = window.ReadingQuarter.queueFromBundle(current?.books);
  const next = queue[0], multiple = queue.length > 1;
  const viewing = !!window.ReadingPartnerFrame;
  planNextQuarter.textContent = next?.startDate ?? 'Not planned';
  plannedQuarterSummary.hidden = !next;
  deletePlannedQuarter.hidden = queue.length !== 1;
  activateQueuedQuarter.hidden = viewing || !quarterIsDue(current, next, window.ReadingSchedule.today());
  quarterShortcut.hidden = multiple || (viewing && !next);
  addQueuedQuarter.hidden = viewing || !next;
  quarterShortcut.textContent = viewing ? 'View next quarter'
    : next?.sections.some(section => section.books.length) ? 'Edit next-quarter plan' : 'Plan next quarter';
  plannedQuarterSummary.replaceChildren(...queue.map((planned, index) => {
    const item = document.createElement('li');
    const count = planned.sections.reduce((total, section) => total + section.books.length, 0);
    const end = window.ReadingQuarter.effectiveEnd(planned.startDate, planned.endDate);
    const range = document.createElement('div');
    range.id = `queued-quarter-range-${index}`;
    range.textContent = `Queued: ${planned.startDate} to ${end} — ${count} ${count === 1 ? 'book' : 'books'}.`;
    item.append(range);
    if (!multiple) range.append(' The current plan is unchanged.');
    else {
      const actions = document.createElement('div');
      actions.className = 'plan-action-buttons';
      for (const [label, run] of [
        [viewing ? 'View queued quarter' : 'Edit queued quarter', () => openQuarterDialog(index, token)],
        ['Delete queued quarter', () => removeQueuedQuarter(index, token)],
      ]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.setAttribute('aria-describedby', range.id);
        if (actions.children.length === 0) {
          button.dataset.viewQuarter = '';
          button.setAttribute('aria-haspopup', 'dialog');
          button.setAttribute('aria-controls', 'quarter-dialog');
        }
        button.addEventListener('click', run);
        actions.append(button);
      }
      item.append(actions);
    }
    return item;
  }));
  if (next) activateQueuedQuarter.setAttribute('aria-describedby', 'queued-quarter-range-0');
  else activateQueuedQuarter.removeAttribute('aria-describedby');
  return current;
};
const checkQuarterList = (token) => {
  const saved = readerStorage.getItem(bundleKey);
  if (token === saved) return saved;
  renderQuarter();
  throw new Error('The plan changed. Review the queued quarters and try again.');
};
async function archiveAndActivateLocal(source, encoded) {
  if (readerStorage.getItem(scheduleKey) !== null) throw Error('Export a bundle ZIP to include your locally saved schedule before activating.');
  const saved = readerStorage.getItem(backupArchivesKey), current = readBundleFiles(source);
  if (!current.sessions.erased_books) await validateSnapshotBytes(current.encoded);
  const { archives } = await readInstalledHistory(current, saved);
  const id = planLineage(current.encoded.lineage) || crypto.randomUUID();
  const outgoing = { ...current.encoded, lineage: id };
  if (archives[id] && JSON.stringify(archives[id].encoded) !== JSON.stringify(outgoing)) {
    throw Error('A different copy of the current plan is already archived on this device. Activation would replace that archive, so nothing was changed.');
  }
  archives[id] = { encoded: outgoing };
  if (readerStorage.getItem(bundleKey) !== source || readerStorage.getItem(backupArchivesKey) !== saved ||
      readerStorage.getItem(scheduleKey) !== null) throw Error('The saved plans changed during activation. Try again.');
  window.checkPublishedActivation?.(source);
  // Archive first, so an interrupted activation cannot lose the outgoing plan.
  readerStorage.setItem(backupArchivesKey, encodeArchives(archives));
  try {
    saveLocalBundle(encoded, true);
  } catch (error) {
    if (saved === null) readerStorage.removeItem(backupArchivesKey);
    else readerStorage.setItem(backupArchivesKey, saved);
    throw error;
  }
}
activateQueuedQuarter.addEventListener('click', async () => {
  try {
    const token = checkQuarterList(planActionsToken);
    const current = readBundleFiles(token), today = window.ReadingSchedule.today();
    const quarter = window.ReadingQuarter;
    if (window.ReadingPartnerFrame || !quarterIsDue(current, quarter.plannedFromBundle(current?.books), today)) {
      throw Error('The queued quarter is not ready to activate.');
    }
    const remaining = quarter.queueEntries(current.books).slice(1);
    const next = quarter.activate(current.books, today, { retainHistory: true, useSavedDates: remaining.length > 0 });
    const endLabel = quarter.isQuarterStart(next.start) && quarter.periodEnd(next.start) === next.end ? 'Quarter end' : 'Target finish date';
    const plan = { ...current.plan, start_date: next.start, end_date: next.end, end_label: endLabel,
      rest_days: (current.plan.rest_days || []).filter(range => range.end_date >= next.start) };
    for (const section of next.sections) for (const book of section.books) {
      if (book.carry_position != null) window.preserveReadingProgress(current.sessions, book);
    }
    const { erased_books, erasure_versions, erasure_tokens, erasure_ancestors } = current.sessions;
    const books = { schema_version: 2, sections: next.sections };
    await writeBundleFiles({
      'plan.json': plan,
      'books.json': withPlanBaselines(remaining.length ? quarter.withQueue(books, remaining) : books, plan, undefined, { remaining: true }),
      'sessions.json': { schema_version: 2, sessions: next.sessions, erased_books, erasure_versions, erasure_tokens, erasure_ancestors },
    }, true, window.ReadingPlanHistory?.start ?? archiveAndActivateLocal, undefined, token);
    scheduleState = null;
    if (typeof resetBook === 'function') resetBook();
    if (typeof resetSession === 'function') resetSession();
    renderSchedule();
    renderQuarter();
  } catch (error) {
    quarterStatus.textContent = error.message;
  }
});
const removeQueuedQuarter = async (index, token) => {
  try {
    const current = readBundleFiles(checkQuarterList(token));
    if (!current) throw new Error('Import a bundle before changing its next-quarter plan.');
    const quarter = window.ReadingQuarter;
    const queue = quarter.queueEntries(current.books);
    queue.splice(index, 1);
    await writeBundleFiles({ 'books.json': quarter.withQueue(current.books, queue) }, false, undefined, undefined, token);
    renderQuarter();
    (queue.length ? addQueuedQuarter : quarterShortcut).focus();
  } catch (error) {
    quarterStatus.textContent = error.message;
  }
};
deletePlannedQuarter.addEventListener('click', () => removeQueuedQuarter(0, planActionsToken));
const newPlanDialog = document.querySelector('#create-plan-dialog');
const newPlanBooks = document.querySelector('#new-plan-books');
const newPlanError = document.querySelector('#new-plan-error');
const newPlanAddBook = document.querySelector('#new-plan-add-book');
const newPlanArchiveNote = document.querySelector('#new-plan-archive-note');
let creatingPlan = false;
let rolloverSource;
document.querySelector('#cancel-new-plan').addEventListener('click', () => {
  if (!creatingPlan) newPlanDialog.close();
});
newPlanDialog.addEventListener('cancel', (event) => { if (creatingPlan) event.preventDefault(); });
newPlanAddBook.addEventListener('click', () => {
  const row = document.createElement('fieldset');
  row.innerHTML = `<legend>New book</legend>
    <label>Book type <select name="type"><option>Physical books</option><option>Digital books</option><option>Audiobooks</option></select></label>
    <label>Book name <input name="title" required></label>
    <label><span>Start page</span><input name="from" value="1" inputmode="numeric" required></label>
    <label><span>End page</span><input name="to" inputmode="numeric" required></label>
    <div data-page-density></div>
    <button type="button" data-remove-book>Remove book</button>`;
  newPlanBooks.append(row);
  const type = row.querySelector('[name="type"]');
  const density = mountPageDensity(row);
  const from = row.querySelector('[name="from"]'), to = row.querySelector('[name="to"]');
  type.addEventListener('change', () => {
    density.parentElement.hidden = type.value !== 'Physical books';
    const audio = type.value === 'Audiobooks';
    const unit = audio ? 'time' : 'page';
    from.previousElementSibling.textContent = `Start ${unit}`;
    to.previousElementSibling.textContent = `End ${unit}`;
    from.inputMode = to.inputMode = audio ? 'text' : 'numeric';
    from.value = audio ? '0:00' : '1';
    to.value = '';
    to.placeholder = audio ? 'HH:MM or HH:MM:SS' : '';
  });
  row.querySelector('[data-remove-book]').addEventListener('click', () => {
    row.remove();
    newPlanAddBook.focus();
  });
  row.querySelector('[name="title"]').focus();
});

document.querySelector('#new-plan').addEventListener('click', () => {
  const current = readBundleFiles();
  rolloverSource = current && window.ReadingPlanHistory ? readerStorage.getItem(bundleKey) : null;
  const queued = window.ReadingQuarter.queueEntries(current?.books).length > 1 ? 'queued quarters' : 'queued quarter';
  if (current && !rolloverSource && !window.confirm(`Replace the current plan? Creating the new plan will remove all existing books, reading history, rest days, and the ${queued}.`)) return;
  newPlanArchiveNote.hidden = !rolloverSource;
  if (rolloverSource) newPlanArchiveNote.textContent = navigator.onLine
    ? 'The published plan will be saved in Past reading plans.'
    : 'This plan will be saved on this device. Pending plans will sync when you reconnect.';
  newPlanStatus.textContent = '';
  newPlanError.textContent = '';
  newPlanBooks.replaceChildren();
  const start = window.ReadingSchedule.today();
  let finish = start;
  try { finish = window.ReadingQuarter.periodEnd(start); } catch { /* Keep today at the supported date limit. */ }
  window.AndroidControls.sync(newPlanStart, start);
  window.AndroidControls.sync(newPlanFinish, finish);
  newPlanDialog.showModal();
});

newPlanForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (creatingPlan) return;
  creatingPlan = true;
  newPlanError.textContent = '';
  try {
    const start = newPlanStart.value, finish = newPlanFinish.value;
    if (!start || !finish || finish < start) throw new Error('Finish date must be on or after the start date.');
    window.AndroidControls.parseDate(start);
    window.AndroidControls.parseDate(finish);
    const end = finish;
    let endLabel = 'Target finish date';
    try { if (finish === window.ReadingQuarter.periodEnd(start)) endLabel = 'Quarter end'; } catch { /* an out-of-range start keeps the target label */ }
    const sections = window.ReadingQuarter.blankSections();
    for (const row of newPlanBooks.children) {
      const section = sections.find((item) => item.label === row.querySelector('[name="type"]').value);
      const audio = section.label === 'Audiobooks';
      const title = row.querySelector('[name="title"]').value.trim();
      if (!title) throw new Error('Enter a book name for each book, or remove the empty row.');
      const from = window.parseBookField(row.querySelector('[name="from"]').value, audio);
      const to = window.parseBookField(row.querySelector('[name="to"]').value, audio);
      if (from < 0 || to < from) throw new Error(`${title}: the end ${audio ? 'time' : 'page'} must be at or after the start, and neither can be negative.`);
      const density = row.querySelector('[name="page-density"]').value;
      section.books.push({ ...window.ReadingQuarter.newBook(section.label, title, from, to, density), number: section.books.length + 1 });
    }
    const plan = {
      schema_version: 2, start_date: start, end_date: end, end_label: endLabel, rest_days: [],
      stats_options: { book_counts: true, page_share: true, average_pages: true, reading_period: true, pace_driver: true },
    };
    const sessions = Object.fromEntries(sections.flatMap((section) => section.books.map((book) => [book.id, []])));
    await writeBundleFiles({
      'plan.json': plan,
      'books.json': withPlanBaselines({ schema_version: 2, sections }, plan),
       'sessions.json': { schema_version: 2, sessions },
    }, true, rolloverSource ? (source, encoded) => {
      if (source !== rolloverSource) throw Error('The local plan changed. Reopen New plan and try again.');
      return window.ReadingPlanHistory.start(source, encoded);
    } : undefined);
    newPlanDialog.close();
    readerStorage.removeItem(scheduleKey);
    scheduleState = null;
    if (typeof resetBook === 'function') resetBook();
    if (typeof resetSession === 'function') resetSession();
    renderSchedule();
    renderQuarter();
  } catch (error) {
    (newPlanDialog.open ? newPlanError : newPlanStatus).textContent = error.message;
  } finally {
    creatingPlan = false;
  }
});

// The displayed schedule takes precedence over bundle dates while its legacy
// local copy has not yet been migrated (renderSchedule loads it the same way).
const effectivePlanEnd = (current) => {
  const { iso, parseDate } = window.ReadingSchedule;
  const bundle = readBundleData();
  const state = bundle ? scheduleState || loadSchedule(bundle) : null;
  return iso(parseDate(state?.endDate ?? current.plan.end_date));
};
const quarterAnchor = (current) => {
  const { iso, parseDate, today } = window.ReadingSchedule;
  return iso(Math.max(parseDate(today()), parseDate(effectivePlanEnd(current))));
};
const nextQuarterDates = (after) => {
  const startDate = window.ReadingQuarter.nextQuarterStart(after);
  return { startDate, endDate: window.ReadingQuarter.periodEnd(startDate) };
};
const nextUnqueuedDates = (after, queue) => {
  const quarter = window.ReadingQuarter;
  let dates = nextQuarterDates(after);
  for (const planned of queue) {
    if (quarter.datesOverlap(dates.startDate, dates.endDate, planned.startDate, planned.endDate)) {
      dates = nextQuarterDates(quarter.effectiveEnd(planned.startDate, planned.endDate));
    }
  }
  return dates;
};
const latestQueuedEnd = (anchor, queue) => [
  anchor,
  ...queue.map(planned => planned.endDate ?? window.ReadingQuarter.periodEnd(planned.startDate)),
].sort().at(-1);
const nextQuarterDraftDates = (current, queue) => {
  const anchor = quarterAnchor(current);
  try {
    return nextUnqueuedDates(anchor, queue);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    const after = latestQueuedEnd(anchor, queue);
    if (after >= '9999-12-31') throw error;
    const { iso, parseDate } = window.ReadingSchedule;
    return { startDate: iso(parseDate(after) + 1), endDate: '9999-12-31' };
  }
};

const refreshQuarterDates = () => {
  quarterDateStatus.textContent = '';
  quarterStartInput.removeAttribute('aria-invalid');
  quarterEndInput.removeAttribute('aria-invalid');
  const start = quarterStartInput.value, end = quarterEndInput.value;
  const range = quarterStartInput.validity.valid && quarterEndInput.validity.valid && start <= end ? ` — ${start} to ${end}` : '';
  document.querySelector('#quarter-dialog-heading').textContent = `Next quarter${range}`;
};
quarterDates.addEventListener('input', refreshQuarterDates);

document.querySelector('#advance-quarter').addEventListener('click', () => {
  try {
    const current = readBundleFiles(quarterOpeningToken);
    const after = quarterAnchor(current);
    const start = quarterStartInput.value;
    const queue = window.ReadingQuarter.queueFromBundle(current.books).filter((_, index) => index !== editingQueuedQuarter);
    const dates = nextUnqueuedDates(quarterStartInput.validity.valid && start > after ? start : after, queue);
    quarterStartInput.value = dates.startDate;
    quarterEndInput.value = dates.endDate;
    refreshQuarterDates();
  } catch (error) {
    quarterDateStatus.textContent = error.message;
  }
});

const readQuarterDates = (current) => {
  const { books } = current;
  const startDate = quarterStartInput.value, endDate = quarterEndInput.value;
  const currentEnd = effectivePlanEnd(current);
  const reject = (input, message) => {
    quarterDates.open = true;
    input.setAttribute('aria-invalid', 'true');
    input.focus();
    quarterDateStatus.textContent = message;
    return null;
  };
  if (!quarterStartInput.validity.valid) return reject(quarterStartInput, 'Enter a valid queued start date.');
  if (startDate <= currentEnd) return reject(quarterStartInput, `The queued start date must be after the current plan ends (${currentEnd}).`);
  if (!quarterEndInput.validity.valid) return reject(quarterEndInput, 'Enter a valid queued end date.');
  if (endDate < startDate) return reject(quarterEndInput, 'The queued end date must be on or after the start date.');
  const quarter = window.ReadingQuarter;
  for (const [index, other] of quarter.queueFromBundle(books).entries()) {
    if (index === editingQueuedQuarter) continue;
    const end = quarter.effectiveEnd(other.startDate, other.endDate);
    if (quarter.datesOverlap(startDate, endDate, other.startDate, end)) {
      return reject(startDate < other.startDate ? quarterEndInput : quarterStartInput,
        `This range overlaps ${other.startDate} to ${end}. Choose dates that do not share a day.`);
    }
  }
  return { startDate, endDate };
};

// The queued quarter remains a draft until explicitly activated.
const renderQuarter = () => {
  const current = showPlanActions();
  if (!current) {
    quarterStatus.textContent = 'Import a bundle to plan the next quarter.';
    return;
  }
  const quarter = window.ReadingQuarter;
  const queue = quarter.queueFromBundle(current.books);
  const blocked = queue[0];
  if (blocked && !quarter.startsAfterPlan(blocked.startDate, effectivePlanEnd(current))) {
    addQueuedQuarter.disabled = true;
    quarterShortcut.disabled = false;
    quarterStatus.textContent = `Edit or delete the queued quarter starting ${blocked.startDate}; it overlaps the current plan.`;
    return;
  }
  try {
    nextUnqueuedDates(quarterAnchor(current), queue);
    addQueuedQuarter.disabled = quarterShortcut.disabled = false;
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    // No full calendar quarter remains, but a clamped custom range may still exist.
    if (latestQueuedEnd(quarterAnchor(current), queue) >= '9999-12-31') {
      addQueuedQuarter.disabled = true;
      quarterShortcut.disabled = !queue.length;
      quarterStatus.textContent = error.message;
      return;
    }
    addQueuedQuarter.disabled = quarterShortcut.disabled = false;
  }
  quarterStatus.textContent = '';
};

let editingQueuedQuarter;
const openQuarterDialog = (index, token) => {
  try {
    const openingToken = checkQuarterList(token);
    const current = readBundleFiles(openingToken);
    if (!current) throw new Error('Import a bundle to plan the next quarter.');
    const quarter = window.ReadingQuarter;
    const queue = quarter.queueFromBundle(current.books);
    const draft = queue[index];
    editingQueuedQuarter = draft ? index : undefined;
    quarterOpeningToken = openingToken;
    quarterDraft = draft ?? { ...nextQuarterDraftDates(current, queue), id: crypto.randomUUID(), sections: quarter.blankSections() };
    cancelPlannedEdit();
    quarterDraftStatus.textContent = '';
    quarterDates.open = false;
    quarterStartInput.value = quarterDraft.startDate;
    quarterEndInput.value = quarter.effectiveEnd(quarterDraft.startDate, quarterDraft.endDate);
    refreshQuarterDates();
    renderQuarterDraft();
    quarterDialog.showModal();
  } catch (error) {
    quarterStatus.textContent = error.message;
  }
};

const renderQuarterDraft = () => {
  const chosen = quarterSection.value;
  quarterSection.replaceChildren(...window.ReadingQuarter.blankSections().map((section) => {
    const option = document.createElement('option');
    option.value = section.label;
    option.textContent = section.label;
    return option;
  }));
  if (chosen) quarterSection.value = chosen;
  window.AndroidControls.syncSelect(quarterSection);
  showQuarterDensity();
  const items = [];
  for (const section of quarterDraft.sections) {
    const audio = section.label === 'Audiobooks';
    for (const book of section.books) {
      const from = audio ? book.start_time_seconds : book.start_page;
      const to = audio ? book.end_time_seconds : book.end_page;
      const item = document.createElement('li');
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.textContent = `${section.label} — ${book.title}`;
      edit.setAttribute('aria-pressed', String(editingPlannedBook === book.id));
      edit.addEventListener('click', () => {
        editingPlannedBook = book.id;
        quarterSection.value = section.label;
        quarterTitle.value = book.title;
        quarterFrom.value = audio ? window.formatReadingTime(from) : from;
        quarterTo.value = audio ? window.formatReadingTime(to) : to;
        quarterDensity.value = book.page_density ?? 'standard';
        window.AndroidControls.syncSelect(quarterDensity);
        renderQuarterDraft();
        quarterTitle.focus();
      });
      // Native clipToPadding leaves only the corner slivers of these full-width shadows.
      const cast = document.createElement('span');
      cast.className = 'quarter-shadow-cast';
      cast.setAttribute('aria-hidden', 'true');
      item.append(cast, edit);
      items.push(item);
    }
  }
  quarterList.replaceChildren(...items);
};

// Resolve legacy numeric groups before mutation, then retain only consecutive live IDs.
const normalizePlannedSections = () => {
  for (const section of quarterDraft.sections) {
    const positions = new Map(section.books.map((book, index) => [book.id, index]));
    section.simultaneous_groups = (section.simultaneous_groups || []).map((group) => group.filter((id) => positions.has(id))
      .sort((left, right) => positions.get(left) - positions.get(right)))
      .filter((group) => group.length > 1 && group.every((id, index) => !index || positions.get(id) === positions.get(group[index - 1]) + 1));
    section.books.forEach((book, index) => { book.number = index + 1; });
  }
};
const resolvePlannedGroups = () => {
  for (const section of quarterDraft.sections) {
    section.simultaneous_groups = (section.simultaneous_groups || []).map((group) => group.map((entry) =>
      section.books.some((book) => book.id === entry) ? entry : section.books[Number(entry) - 1]?.id));
  }
};

const storePlannedBook = (replace) => {
  try {
    if (!quarterDraft) return;
    const section = quarterDraft.sections.find((item) => item.label === quarterSection.value);
    if (!section) throw new Error('Choose a book section.');
    const audio = section.label === 'Audiobooks';
    const title = quarterTitle.value.trim();
    if (!title) throw new Error('A planned book needs a title.');
    // Android's planned dialog defaults a blank start to page 1 or audio second 0 and
    // has no default end, so blank fields are resolved here instead of by the form.
    const from = quarterFrom.value.trim() ? window.parseBookField(quarterFrom.value, audio) : audio ? 0 : 1;
    const to = window.parseBookField(quarterTo.value, audio);
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from) {
      throw new Error(audio ? 'Set whole-second times, with the end time on or after the start.' : 'Set whole page numbers, with the end page on or after the start page.');
    }
    const source = quarterDraft.sections.find((item) => item.books.some((book) => book.id === editingPlannedBook));
    if (replace && !source) throw new Error('Select a planned book first.');
    resolvePlannedGroups();
    const book = window.ReadingQuarter.newBook(section.label, title, from, to, quarterDensity.value);
    if (replace) {
      book.id = editingPlannedBook;
      const index = source.books.findIndex((item) => item.id === book.id);
      if (source === section) section.books[index] = book;
      else {
        source.books.splice(index, 1);
        section.books.push(book);
      }
    } else section.books.push(book);
    editingPlannedBook = book.id;
    normalizePlannedSections();
    renderQuarterDraft();
    quarterDraftStatus.textContent = '';
  } catch (error) {
    quarterDraftStatus.textContent = error.message;
  }
};
quarterBookForm.addEventListener('submit', (event) => {
  event.preventDefault();
  storePlannedBook(false);
});
document.querySelector('#update-planned-book').addEventListener('click', () => storePlannedBook(true));
document.querySelector('#remove-planned-book').addEventListener('click', () => {
  if (!quarterDraft || !editingPlannedBook) return;
  resolvePlannedGroups();
  for (const section of quarterDraft.sections) section.books = section.books.filter((book) => book.id !== editingPlannedBook);
  normalizePlannedSections();
  cancelPlannedEdit();
  renderQuarterDraft();
  quarterDraftStatus.textContent = '';
});
document.querySelector('#save-quarter').addEventListener('click', async () => {
  try {
    if (readerStorage.getItem(bundleKey) !== quarterOpeningToken) {
      throw new Error('The plan changed while you were editing. Reopen the editor before saving.');
    }
    const current = readBundleFiles(quarterOpeningToken);
    const dates = readQuarterDates(current);
    if (!dates) return;
    resolvePlannedGroups();
    normalizePlannedSections();
    const quarter = window.ReadingQuarter;
    const queue = quarter.queueEntries(current.books);
    queue.splice(editingQueuedQuarter ?? queue.length, editingQueuedQuarter === undefined ? 0 : 1,
      quarter.plannedToJson({ ...quarterDraft, ...dates }));
    const legacy = readerStorage.getItem(scheduleKey);
    const updates = {};
    if (legacy) {
      const state = scheduleState || loadSchedule(readBundleData());
      const migrated = scheduleUpdates(current, state, true);
      updates['plan.json'] = migrated['plan.json'];
      updates['books.json'] = quarter.withQueue(migrated['books.json'], queue);
    } else {
      updates['books.json'] = quarter.withQueue(current.books, queue);
    }
    await writeBundleFiles(updates, false, undefined, undefined, quarterOpeningToken);
    if (legacy) {
      readerStorage.removeItem(scheduleKey);
      scheduleState = null;
      renderSchedule();
    }
    quarterDialog.close();
    renderQuarter();
    if (queue.length > 1) addQueuedQuarter.focus();
  } catch (error) {
    quarterDraftStatus.textContent = error.message;
  }
});

renderSchedule();
renderQuarter();
// A sync install may have persisted the deletion and cleared its journal
// just before the browser closed. Resume from the reader's durable markers.
if (!window.ReadingPartnerFrame) window.eraseArchivedReadingBooks().catch(error => {
  bundleMessage.textContent = `Archived plans could not be checked: ${error.message}`;
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) showExports();
});
setInterval(showExports, 60 * 60 * 1000);

const updateNotice = document.querySelector('#update-notice');
const updateReload = document.querySelector('#reload-update');
let waitingWorker = null;
let applyingUpdate = false;

// A worker that installs beside an existing active one is an update, not the first install.
const offerUpdate = (registration, worker) => {
  if (!worker || !registration.active) return;
  waitingWorker = worker;
  updateNotice.hidden = false;
};

if (!window.ReadingPartnerFrame && 'serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (applyingUpdate) window.location.reload();
  });
  updateReload.addEventListener('click', () => {
    if (!waitingWorker) return;
    applyingUpdate = true;
    waitingWorker.postMessage({ type: 'SKIP_WAITING' });
  });
  navigator.serviceWorker.register('./sw.js').then((registration) => {
    if (registration.waiting) offerUpdate(registration, registration.waiting);
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed') offerUpdate(registration, worker);
      });
    });
    const checkForUpdate = () => registration.update().catch(() => {});
    setInterval(checkForUpdate, 60 * 60 * 1000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) checkForUpdate();
    });
  }).catch(() => {
    document.querySelector('#editor-status').textContent = 'Offline access is unavailable. Please reconnect and reload.';
  });
}
