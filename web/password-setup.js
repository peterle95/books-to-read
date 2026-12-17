// Runs before the app: callback credentials live only in this closure.
(() => {
  let fragment = new URLSearchParams(location.hash.slice(1));
  let query = new URLSearchParams(location.search);
  const authNames = /^(access_token|refresh_token|token|token_hash|type|code|error.*|expires_in|expires_at|token_type)$/;
  const callback = [...fragment.keys(), ...query.keys()].some(name => authNames.test(name));
  if (!callback && !location.pathname.endsWith('/password-setup.html')) {
    window.readingPasswordSetup = false;
    return;
  }
  window.readingPasswordSetup = true;
  // Drop the entire query/fragment, including malformed and error callbacks,
  // before parsing credentials, loading other resources or making requests.
  history.replaceState(null, '', location.pathname);
  let access = fragment.get('access_token');
  const valid = !query.size && ['invite', 'recovery'].includes(fragment.get('type'))
    && fragment.getAll('access_token').length === 1 && fragment.getAll('type').length === 1
    && typeof access === 'string' && /^[A-Za-z0-9._~-]+$/.test(access)
    && ![...fragment.keys()].some(name => /^(code|error.*|token_hash)$/.test(name));
  if (!valid) access = null;
  // Refresh tokens are deliberately never read, refreshed or persisted.
  fragment = query = null;
  let verified = false;
  let config;
  const invalidMessage = 'Setup link unavailable or expired. Request a recovery email below, or contact the operator.';
  addEventListener('pagehide', () => {
    access = null;
    verified = false;
    document.getElementById('setup-password')?.reset();
  });
  document.addEventListener('DOMContentLoaded', () => {
    document.body.innerHTML = `
      <style>
        input, button { font: inherit; padding: .65rem; min-height: 3rem; box-sizing: border-box; max-width: 100%; }
        input { width: 100%; margin-block: .25rem 1rem; }
        form { margin-block: 1.5rem; }
      </style>
      <main style="max-width:32rem;margin:2rem auto;padding:1rem;font:1rem/1.5 system-ui">
        <h1>Set your password</h1>
        <p>This does not sign in, select a reader or sync a library. Use only the project URL and public key supplied privately by your trusted operator, never values from an email link.</p>
        <form id="setup-config" method="post" action="./password-setup.html">
          <label for="setup-project">Supabase project URL</label><br>
          <input id="setup-project" name="project" type="url" required><br>
          <label for="setup-key">Publishable key</label><br>
          <input id="setup-key" name="key" required spellcheck="false"><br>
          <button type="submit">Verify setup session</button>
        </form>
        <form id="setup-password" method="post" action="./password-setup.html" hidden>
          <p>Use at least 8 characters; the project's password policy also applies.</p>
          <label for="setup-new">New password</label><br>
          <input id="setup-new" name="password" type="password" autocomplete="new-password" minlength="8" required><br>
          <label for="setup-confirm">Confirm new password</label><br>
          <input id="setup-confirm" name="confirm" type="password" autocomplete="new-password" minlength="8" required><br>
          <button type="submit">Save password</button>
        </form>
        <p id="setup-status" role="status"></p>
        <h2>Used or expired invitation?</h2>
        <p>Enter the trusted project details above, then request recovery for your own invited email. Public registration is not available.</p>
        <form id="setup-recovery" method="post" action="./password-setup.html">
          <label for="setup-email">Invited email</label><br>
          <input id="setup-email" name="email" type="email" autocomplete="username" required><br>
          <button type="submit">Request recovery email</button>
        </form>
        <p><a href="./">Return to Reading Plan</a>. After saving, sign in normally under Settings → Connection and recovery. Library approval is still required.</p>
      </main>`;
    const el = id => document.getElementById(`setup-${id}`);
    const status = message => { el('status').textContent = message; };
    status(access ? 'Enter trusted project details to verify this setup session.' : invalidMessage);
    function configuration() {
      const project = el('project').value.trim().replace(/\/$/, '');
      const key = el('key').value.trim();
      if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(project) || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) {
        throw Error('configuration');
      }
      return { project, key };
    }
    async function request(c, path, method, body, token) {
      const response = await fetch(c.project + path, {
        method, credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(20000),
        headers: { apikey: c.key, 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
        ...(body && { body: JSON.stringify(body) }),
      });
      if (!response.ok) throw Error('request');
      // Never show response text or parser diagnostics (they may contain secrets).
      try { return await response.json(); } catch { throw Error('response'); }
    }
    el('config').addEventListener('submit', async event => {
      event.preventDefault();
      if (!access || verified) return status(invalidMessage);
      const button = event.submitter;
      button.disabled = true;
      try {
        config = configuration();
        const user = await request(config, '/auth/v1/user', 'GET', null, access);
        if (!user?.id || !user.email || user.is_anonymous !== false) throw Error('identity');
        verified = true;
        el('password').hidden = false;
        el('project').disabled = el('key').disabled = true;
        status('Session verified. Choose your new password.');
        el('new').focus();
      } catch {
        access = null;
        status(invalidMessage);
      } finally { button.disabled = false; }
    });
    el('password').addEventListener('submit', async event => {
      event.preventDefault();
      if (!verified || !access) return status(invalidMessage);
      if (el('new').value.length < 8 || el('new').value !== el('confirm').value) {
        status('Use at least 8 characters and matching passwords.');
        return el('confirm').focus();
      }
      event.submitter.disabled = true;
      try {
        await request(config, '/auth/v1/user', 'PUT', { password: el('new').value }, access);
        status('Password saved. Return to Reading Plan and sign in normally. Library approval is still required.');
      } catch { status('Password could not be saved. Request a fresh recovery email, then try again.'); }
      finally {
        access = null;
        verified = false;
        el('password').reset();
        el('password').hidden = true;
      }
    });
    el('recovery').addEventListener('submit', async event => {
      event.preventDefault();
      let c;
      try { c = configuration(); }
      catch { return status('Enter the trusted HTTPS Supabase project URL and sb_publishable_ key first.'); }
      event.submitter.disabled = true;
      try {
        const redirect = new URL('./password-setup.html', location.href).href;
        await request(c, `/auth/v1/recover?redirect_to=${encodeURIComponent(redirect)}`, 'POST', { email: el('email').value.trim() });
      } catch { /* Same message for absent identities, rate limits and service failures. */ }
      finally {
        el('recovery').reset();
        status('If this email is eligible, a recovery link will arrive. Check spam; if none arrives, wait before retrying or contact the operator.');
        event.submitter.disabled = false;
      }
    });
  });
})();
