// Only public project configuration and the owner's expiring session belong in the PWA.
window.ReadingSyncService = (() => {
  const key = 'reading-plan-connection-v1';
  const projectURL = /^https:\/\/[a-z0-9-]+\.supabase\.co$/;
  const load = () => {
    try {
      const saved = JSON.parse(localStorage.getItem(key));
      return saved && projectURL.test(saved.project) && typeof saved.key === 'string' ? saved : null;
    } catch { return null; }
  };
  const save = value => localStorage.setItem(key, JSON.stringify(value));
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
    return response.json();
  }
  function session(c, data) {
    if (!data.user?.id || !data.access_token || !data.refresh_token || (c.owner && c.owner !== data.user.id)) {
      throw Error('Owner session did not match.');
    }
    return { ...c, owner: data.user.id, access: data.access_token, refresh: data.refresh_token,
      expires: Date.now() + Number(data.expires_in) * 1000 };
  }
  async function login(fields) {
    const project = fields.project.trim().replace(/\/$/, '');
    if (!projectURL.test(project) || !fields.key.trim().startsWith('sb_publishable_')) {
      throw Error('Use the HTTPS Supabase project URL and its sb_publishable_ key.');
    }
    const c = { project, key: fields.key.trim(), email: fields.email };
    const next = session(c, await post(c, '/auth/v1/token?grant_type=password', { email: c.email, password: fields.password }));
    await post(next, '/rest/v1/rpc/read_plan', {}, next.access); // Prove ownership before saving this connection.
    save(next);
  }
  async function rpc(name, body = {}, expectedScope) {
    let c = load();
    if (!c?.refresh) throw Error('Sign in to sync.');
    if (expectedScope && scope(c) !== expectedScope) throw Error('Connection changed. Retry.');
    if (Date.now() >= c.expires - 60000) {
      let data;
      try { data = await post(c, '/auth/v1/token?grant_type=refresh_token', { refresh_token: c.refresh }); }
      catch (error) {
        if (error.status === 400) error.status = 401; // expired or revoked refresh token
        throw error;
      }
      const next = session(c,data);
      if (load()?.refresh !== c.refresh) throw Error('Connection changed. Retry.');
      save(c = next);
    }
    return post(c, `/rest/v1/rpc/${name}`, body, c.access);
  }
  function signout() {
    const c = load();
    if (c) save({ project: c.project, email: c.email, key: c.key, owner: c.owner });
  }
  return { load, scope, login, rpc, signout };
})();
