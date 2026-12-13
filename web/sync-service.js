// Only public project configuration and the owner's expiring session belong in the PWA.
window.ReadingSyncService = (() => {
  const key = readerStorage.connectionKey;
  const projectURL = /^https:\/\/[a-z0-9-]+\.supabase\.co$/;
  const load = () => {
    try {
      readerStorage.assertCurrent();
      const saved = readerStorage.connection() || JSON.parse(window.localStorage.getItem(readerStorage.legacyConnectionKey));
      // A legacy session proves no original-reader mapping. Never resume it.
      if (saved && !saved.epoch && projectURL.test(saved.project) && typeof saved.key === 'string') {
        return { project: saved.project, key: saved.key, email: saved.email };
      }
      return saved && projectURL.test(saved.project) && typeof saved.key === 'string' ? saved : null;
    } catch { return null; }
  };
  const save = value => window.localStorage.setItem(key, JSON.stringify(value));
  // Serialize connection commits across tabs. Never fall back to an unsafe
  // read/check/write sequence when the browser cannot provide this lock.
  const changeConnection = change => {
    if (!navigator.locks) throw Error('This browser cannot safely switch accounts. Use a current browser.');
    return navigator.locks.request('reading-plan-connection', change);
  };
  const scope = c => `${c.project}/${c.owner}`;
  async function post(c, path, body, token) {
    const response = await fetch(c.project + path, {
      method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(20000),
      headers: { apikey: c.key, 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const message = response.status === 401 || response.status === 403 ? 'Sign in with the configured owner account.'
        : response.status === 429 ? 'Service quota or rate limit reached.'
        : `Service unavailable or request rejected (${response.status}).`;
      throw Object.assign(new Error(message), { status: response.status });
    }
    try { return await response.json(); }
    catch { throw Error('Service returned an unreadable response.'); }
  }
  function session(c, data) {
    if (!data.user?.id || !data.access_token || !data.refresh_token || (c.owner && c.owner !== data.user.id)) {
      throw Error('Owner session did not match.');
    }
    return { ...c, owner: data.user.id, access: data.access_token, refresh: data.refresh_token,
      expires: Date.now() + Number(data.expires_in) * 1000 };
  }
  async function login(fields) {
    readerStorage.assertCurrent();
    if (!navigator.onLine) throw Error('Internet is required to sign in or switch readers.');
    const opening = window.localStorage.getItem(key);
    const project = fields.project.trim().replace(/\/$/, '');
    if (!projectURL.test(project) || !fields.key.trim().startsWith('sb_publishable_')) {
      throw Error('Use the HTTPS Supabase project URL and its sb_publishable_ key.');
    }
    const c = { project, key: fields.key.trim(), email: fields.email };
    const next = session(c, await post(c, '/auth/v1/token?grant_type=password', { email: c.email, password: fields.password }));
    await post(next, '/rest/v1/rpc/read_plan', {}, next.access); // Prove ownership before saving this connection.
    const changed = await changeConnection(() => {
      readerStorage.assertCurrent();
      if (!navigator.onLine || window.localStorage.getItem(key) !== opening) throw Error('Connection changed. Retry.');
      const changed = scope(next) !== readerStorage.scope;
      const epoch = changed ? crypto.randomUUID() : readerStorage.connection().epoch;
      // Check access to the target namespace before committing the one-key switch.
      window.localStorage.getItem(readerStorage.physicalKey('reading-plan-bundle-v1', scope(next)));
      save({ ...next, epoch });
      return changed;
    });
    if (changed) readerStorage.reload();
    return changed;
  }
  async function rpc(name, body = {}, expectedScope) {
    readerStorage.assertCurrent();
    let c = load();
    if (!c?.refresh) throw Error('Sign in to sync.');
    if (scope(c) !== readerStorage.scope) throw Error('Library and account do not match.');
    const captured = window.localStorage.getItem(key);
    if (expectedScope && scope(c) !== expectedScope) throw Error('Connection changed. Retry.');
    if (Date.now() >= c.expires - 60000) {
      c = await changeConnection(async () => {
        readerStorage.assertCurrent();
        const latest = load();
        if (!latest?.refresh || scope(latest) !== scope(c)) throw Error('Connection changed. Retry.');
        if (window.localStorage.getItem(key) !== captured) {
          if (Date.now() < latest.expires - 60000) return latest;
          throw Error('Connection changed. Retry.');
        }
        let data;
        try { data = await post(c, '/auth/v1/token?grant_type=refresh_token', { refresh_token: c.refresh }); }
        catch (error) {
          if (error.status === 400) error.status = 401; // expired or revoked refresh token
          throw error;
        }
        const next = session(c, data);
        readerStorage.assertCurrent();
        if (window.localStorage.getItem(key) !== captured) throw Error('Connection changed. Retry.');
        save(next);
        return next;
      });
    }
    readerStorage.assertCurrent();
    if (load()?.refresh !== c.refresh || load()?.access !== c.access) throw Error('Connection changed. Retry.');
    const result = await post(c, `/rest/v1/rpc/${name}`, body, c.access);
    readerStorage.assertCurrent();
    if (load()?.refresh !== c.refresh || load()?.access !== c.access) throw Error('Connection changed. Retry.');
    return result;
  }
  function signout() {
    return changeConnection(() => {
      const c = load();
      readerStorage.assertCurrent();
      if (c?.epoch) save({ project: c.project, email: c.email, key: c.key, owner: c.owner, epoch: c.epoch });
    });
  }
  async function openLegacy() {
    if (!readerStorage.scope) return;
    await changeConnection(() => {
      readerStorage.assertCurrent();
      const c = load();
      if (!c?.epoch) return;
      save({ project: c.project, email: c.email, key: c.key, epoch: crypto.randomUUID() });
    });
    if (readerStorage.scope) readerStorage.reload();
  }
  return { load, scope, login, rpc, signout, openLegacy };
})();
