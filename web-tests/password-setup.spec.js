const { test, expect } = require('@playwright/test');

const project = 'https://reader-test.supabase.co';
const callback = '#access_token=invite-secret&refresh_token=refresh-secret&type=invite';

test('invite setup scrubs URL before requests and never starts the library', async ({ page }) => {
  const calls = [];
  await page.route(`${project}/**`, async route => {
    calls.push({ url: route.request().url(), method: route.request().method(), body: route.request().postData() });
    await route.fulfill({ json: { id: 'reader-two', email: 'two@example.test', is_anonymous: false } });
  });
  await page.addInitScript(() => localStorage.setItem('preserved', 'original-library'));
  await page.goto(`./${callback}`);
  await expect(page.getByRole('heading', { name: 'Set your password' })).toBeVisible();
  expect(new URL(page.url()).hash).toBe('');
  expect(calls).toEqual([]);
  await page.getByLabel('Supabase project URL').fill(project);
  await page.getByLabel('Publishable key').fill('sb_publishable_test');
  await page.getByRole('button', { name: 'Verify setup session' }).click();
  await page.getByLabel('New password', { exact: true }).fill('new-password-123');
  await page.getByLabel('Confirm new password').fill('new-password-123');
  await page.getByRole('button', { name: 'Save password' }).click();
  await expect(page.getByRole('status')).toContainText('Password saved');
  expect(calls.map(c => [c.method, new URL(c.url).pathname])).toEqual([
    ['GET', '/auth/v1/user'], ['PUT', '/auth/v1/user'],
  ]);
  expect(JSON.parse(calls[1].body)).toEqual({ password: 'new-password-123' });
  expect(await page.evaluate(() => ({ ...localStorage }))).toEqual({ preserved: 'original-library' });
  expect(await page.evaluate(() => [typeof readerStorage, typeof ReadingSyncService, typeof app])).toEqual(['undefined', 'undefined', 'undefined']);
  await expect(page.locator('body')).not.toContainText('invite-secret');
  await expect(page.locator('body')).not.toContainText('refresh-secret');
});

for (const suffix of [
  '#error=access_denied&error_description=invite-secret',
  '#access_token=invite-secret&type=recovery&error_code=expired',
  '?code=invite-secret', '#access_token=invite-secret&type=invite&type=recovery',
  '#access_token=%00&type=invite', '?token_hash=invite-secret&type=recovery',
]) {
  test(`invalid callback is scrubbed and isolated: ${suffix}`, async ({ page }) => {
    const calls = [];
    page.on('request', request => { if (request.url().includes('supabase.co')) calls.push(request.url()); });
    await page.goto(`./${suffix}`);
    expect(new URL(page.url()).search + new URL(page.url()).hash).toBe('');
    await expect(page.getByRole('status')).toContainText('Setup link unavailable');
    await expect(page.locator('body')).not.toContainText('invite-secret');
    expect(await page.evaluate(() => ({ ...localStorage }))).toEqual({});
    expect(calls).toEqual([]);
    expect(await page.evaluate(() => typeof ReadingSyncService)).toBe('undefined');
  });
}

for (const failure of ['expired', 'malformed', 'anonymous', 'network', 'update']) {
  test(`recovery handles ${failure} safely without storing secrets`, async ({ page }) => {
    const logs = [];
    page.on('console', message => logs.push(message.text()));
    page.on('pageerror', error => logs.push(error.message));
    const methods = [];
    await page.route(`${project}/**`, async route => {
      methods.push(route.request().method());
      if (failure === 'network') return route.abort();
      if (failure === 'expired' || (failure === 'update' && route.request().method() === 'PUT')) {
        return route.fulfill({ status: 401, body: 'invite-secret' });
      }
      if (failure === 'malformed') return route.fulfill({ body: 'invite-secret' });
      await route.fulfill({ json: { id: 'reader-two', email: 'two@example.test', is_anonymous: failure === 'anonymous' } });
    });
    await page.goto(`./password-setup.html${callback.replace('type=invite', 'type=recovery')}`);
    await page.getByLabel('Supabase project URL').fill(project);
    await page.getByLabel('Publishable key').fill('sb_publishable_test');
    await page.getByRole('button', { name: 'Verify setup session' }).click();
    if (failure === 'update') {
      await page.getByLabel('New password', { exact: true }).fill('new-password-123');
      await page.getByLabel('Confirm new password').fill('new-password-123');
      await page.getByRole('button', { name: 'Save password' }).click();
      await expect(page.getByRole('status')).toContainText('could not be saved');
    } else await expect(page.getByRole('status')).toContainText('Setup link unavailable');
    expect(methods).toEqual(failure === 'update' ? ['GET', 'PUT'] : ['GET']);
    expect(await page.evaluate(() => ({ ...localStorage }))).toEqual({});
    expect(await page.evaluate(() => ({ ...sessionStorage }))).toEqual({});
    expect(logs.join(' ')).not.toContain('invite-secret');
    await expect(page.locator('body')).not.toContainText('invite-secret');
  });
}

test('recovery succeeds only after validation, matching passwords, and does not switch existing tabs', async ({ page, context }) => {
  const other = await context.newPage();
  await other.goto('./password-setup.html');
  await other.evaluate(() => {
    localStorage.setItem('reading-plan-connection-v2', 'existing-credentials');
    localStorage.setItem('reading-plan-bundle-v1', 'pending-work');
    window.storageEvents = 0;
    addEventListener('storage', () => window.storageEvents++);
  });
  let updates = 0;
  await page.route(`${project}/**`, async route => {
    if (route.request().method() === 'PUT') updates++;
    await route.fulfill({ json: { id: 'reader-two', email: 'two@example.test', is_anonymous: false } });
  });
  await page.goto(`./password-setup.html${callback.replace('type=invite', 'type=recovery')}`);
  await page.getByLabel('Supabase project URL').fill(project);
  await page.getByLabel('Publishable key').fill('sb_publishable_test');
  await page.getByRole('button', { name: 'Verify setup session' }).click();
  await page.getByLabel('New password', { exact: true }).fill('new-password-123');
  await page.getByLabel('Confirm new password').fill('different-password');
  await page.getByRole('button', { name: 'Save password' }).click();
  await expect(page.getByRole('status')).toContainText('matching passwords');
  expect(updates).toBe(0);
  await page.getByLabel('Confirm new password').fill('new-password-123');
  await page.getByRole('button', { name: 'Save password' }).click();
  await expect(page.getByRole('status')).toContainText('Password saved');
  expect(updates).toBe(1);
  expect(await other.evaluate(() => window.storageEvents)).toBe(0);
  expect(await page.evaluate(() => ({ ...localStorage }))).toEqual({
    'reading-plan-connection-v2': 'existing-credentials', 'reading-plan-bundle-v1': 'pending-work',
  });
  await page.reload();
  await expect(page.getByRole('status')).toContainText('Setup link unavailable');
});

test('leaving setup discards the temporary credential and clears password inputs', async ({ page }) => {
  let updates = 0;
  await page.route(`${project}/**`, async route => {
    if (route.request().method() === 'PUT') updates++;
    await route.fulfill({ json: { id: 'reader-two', email: 'two@example.test', is_anonymous: false } });
  });
  await page.goto(`./password-setup.html${callback}`);
  await page.getByLabel('Supabase project URL').fill(project);
  await page.getByLabel('Publishable key').fill('sb_publishable_test');
  await page.getByRole('button', { name: 'Verify setup session' }).click();
  await page.getByLabel('New password', { exact: true }).fill('new-password-123');
  await page.getByLabel('Confirm new password').fill('new-password-123');
  await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide')));
  await expect(page.getByLabel('New password', { exact: true })).toHaveValue('');
  await page.getByLabel('New password', { exact: true }).fill('new-password-123');
  await page.getByLabel('Confirm new password').fill('new-password-123');
  await page.getByRole('button', { name: 'Save password' }).click();
  await expect(page.getByRole('status')).toContainText('Setup link unavailable');
  expect(updates).toBe(0);
});

test('missing callback guard fails closed instead of starting library code', async ({ page }) => {
  await page.route('**/password-setup.js', route => route.fulfill({ status: 404 }));
  await page.goto('./');
  expect(await page.evaluate(() => typeof readerStorage)).toBe('undefined');
  expect(await page.evaluate(() => typeof ReadingSyncService)).toBe('undefined');
  expect(await page.evaluate(() => ({ ...localStorage }))).toEqual({});
});

for (const responseStatus of [200, 400, 429, 500]) {
  test(`recovery request has identical safe messaging for HTTP ${responseStatus}`, async ({ page }) => {
    let request;
    await page.route(`${project}/**`, async route => {
      request = route.request();
      await route.fulfill({ status: responseStatus, body: '{"message":"private-account-detail"}' });
    });
    await page.goto('./password-setup.html');
    await page.getByLabel('Supabase project URL').fill(project);
    await page.getByLabel('Publishable key').fill('sb_publishable_test');
    await page.getByLabel('Invited email').fill('two@example.test');
    await page.getByRole('button', { name: 'Request recovery email' }).click();
    await expect(page.getByRole('status')).toHaveText('If this email is eligible, a recovery link will arrive. Check spam; if none arrives, wait before retrying or contact the operator.');
    const url = new URL(request.url());
    expect(url.pathname).toBe('/auth/v1/recover');
    expect(url.searchParams.get('redirect_to')).toBe(new URL('password-setup.html', page.url()).href);
    expect(request.headers().authorization).toBeUndefined();
    expect(request.postDataJSON()).toEqual({ email: 'two@example.test' });
    expect(await page.evaluate(() => ({ ...localStorage }))).toEqual({});
  });
}

test('callback configuration cannot supply destinations or privileged keys', async ({ page }) => {
  let calls = 0;
  await page.route('https://**/*', route => { calls++; return route.abort(); });
  await page.goto(`./password-setup.html${callback}&project=https://attacker.test&key=sb_publishable_evil`);
  await expect(page.getByLabel('Supabase project URL')).toHaveValue('');
  await expect(page.getByLabel('Publishable key')).toHaveValue('');
  await page.getByLabel('Supabase project URL').fill('https://attacker.test');
  await page.getByLabel('Publishable key').fill('sb_secret_forbidden');
  await page.getByRole('button', { name: 'Verify setup session' }).click();
  await expect(page.getByRole('status')).toContainText('Setup link unavailable');
  expect(calls).toBe(0);
});

test('completed setup still requires normal password login and library approval', async ({ page }) => {
  const paths = [];
  await page.route(`${project}/**`, async route => {
    const path = new URL(route.request().url()).pathname;
    paths.push(path);
    if (path.endsWith('/read_plan')) return route.fulfill({ status: 403 });
    if (path.endsWith('/token')) return route.fulfill({ json: {
      user: { id: '22222222-2222-4222-8222-222222222222' },
      access_token: 'normal-login-access', refresh_token: 'normal-login-refresh', expires_in: 3600,
    } });
    return route.fulfill({ json: { id: 'reader-two', email: 'two@example.test', is_anonymous: false } });
  });
  await page.goto(`./password-setup.html${callback}`);
  await page.getByLabel('Supabase project URL').fill(project);
  await page.getByLabel('Publishable key').fill('sb_publishable_test');
  await page.getByRole('button', { name: 'Verify setup session' }).click();
  await page.getByLabel('New password', { exact: true }).fill('new-password-123');
  await page.getByLabel('Confirm new password').fill('new-password-123');
  await page.getByRole('button', { name: 'Save password' }).click();
  await expect(page.getByRole('status')).toContainText('Password saved');
  await page.getByRole('link', { name: 'Return to Reading Plan' }).click();
  await page.getByRole('button', { name: 'Session', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.locator('#sync-settings').evaluate(node => { node.open = true; });
  await page.getByLabel('Supabase project URL').fill(project);
  await page.getByLabel('Publishable key').fill('sb_publishable_test');
  await page.getByLabel('Owner email').fill('two@example.test');
  await page.getByLabel('Password', { exact: true }).fill('new-password-123');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.locator('#sync-status')).toContainText('configured owner');
  expect(paths).toEqual(['/auth/v1/user', '/auth/v1/user', '/auth/v1/token', '/rest/v1/rpc/read_plan']);
  expect(await page.evaluate(() => localStorage.getItem('reading-plan-connection-v2'))).toBeNull();
});
