// Isolated PostgreSQL verification; no connection URL or real data.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { PGlite } = require('@electric-sql/pglite');
const { fixtureBundle, sha256 } = require('../web-tests/fixture-bundle');
const sql = name => readFileSync(join(__dirname, name), 'utf8');
const owner = '10000000-0000-4000-8000-000000000001';
const first = '30000000-0000-4000-8000-000000000001';
const next = '30000000-0000-4000-8000-000000000002';
const snapshot = (lineage, sessions = null, retained) => {
  const files = fixtureBundle('empty-quarter');
  if (sessions) {
    const books = JSON.parse(files['books.json']);
    books.sections.find(section => section.label === 'Physical books').books = [{ id: 'book', title: 'Book', pages: 100 }];
    files['books.json'] = Buffer.from(JSON.stringify(books));
    files['sessions.json'] = Buffer.from(JSON.stringify({ schema_version: 2, sessions: { book: sessions } }));
  }
  if (retained) files['sessions.json'] = Buffer.from(JSON.stringify({ ...JSON.parse(files['sessions.json']), retained }));
  const manifest = JSON.parse(files['manifest.json']);
  for (const name of Object.keys(manifest.files)) manifest.files[name] = sha256(files[name]);
  files['manifest.json'] = Buffer.from(JSON.stringify(manifest));
  return JSON.stringify({ lineage, ...Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, bytes.toString('base64')])) });
};

async function verify() {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create schema auth;
      create table auth.users(id uuid primary key); insert into auth.users values ('${owner}');
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;`);
    await db.exec(sql('reading-plan.sql').replace('REPLACE_WITH_OWNER_USER_UUID', owner));
    await db.exec(sql('reading-plan-history.sql'));
    const session = { id: 'session', date: '2026-03-30', current_page: 10, pages_read: 10 };
    let ownership = false;
    const call = async (name, args = []) => (await db.query(
      `select public.${ownership && name === 'save_plan' ? 'save_reading_plan' : name}(${args.length ? '$1::uuid, $2::jsonb' : ''}) as result`, args
    )).rows[0].result;
    await db.exec(`set role authenticated; set request.jwt.claim.sub = '${owner}';`);
    let revision = await call('save_plan', [null, snapshot(first, [session])]);
    await db.exec('reset role');
    await db.exec(sql('reading-sessions-retention.sql'));
    await db.exec(sql('reading-plan-offline.sql'));
    if (process.env.TEST_READER_OWNERSHIP === '1') {
      await db.exec(sql('reading-plan-legacy-block.sql'));
      await db.exec(sql('reading-reader-ownership.sql'));
      await db.exec(sql('reading-auth-identity.sql'));
      ownership = true;
    }
    await db.exec('set role authenticated');
    const read = () => call('read_retained_reading_sessions');
    const row = { id: 'session', plan_id: first, book_id: 'book', format: 'Physical books', date: '2026-03-30',
      position: 10, start_position: 0, deleted: false };
    assert.deepEqual(await read(), [row]);
    assert.equal((await call('read_plan')).revision, revision);
    revision = await call('save_plan', [revision, snapshot(first, [{ ...session, current_page: 12, pages_read: 12 }])]);
    assert.deepEqual(await read(), [{ ...row, position: 12 }]);
    revision = await call('save_plan', [revision, snapshot(first)]);
    const successor = snapshot(next, [session]); // A legacy copied session must not overwrite its origin.
    const rolled = await call('start_reading_plan', [revision, successor]);
    assert.ok(rolled);
    assert.equal(await call('start_reading_plan', [revision, successor]), rolled);
    assert.deepEqual(await read(), [{ ...row, position: 12 }]);
    await call('save_plan', [rolled, snapshot(next, [{ ...session, deleted: true }])]);
    assert.deepEqual(await read(), [{ ...row, position: 12, deleted: true }]);
    const detached = { ...row, id: 'offline', book_id: 'removed-before-sync', position: 22 };
    delete detached.plan_id;
    await call('save_plan', [(await call('read_plan')).revision, snapshot(next, null, { offline: detached })]);
    assert.deepEqual(await read(), [{ ...row, position: 12, deleted: true }, { ...detached, plan_id: next }]);
    const legacy = [
      { id: 'legacy-amount', date: '2026-4-1', pages: 8 },
      { id: 'legacy-duplicate', date: '2026-04-02', current_page: 13, pages_read: 5 },
      { id: '\tlegacy-duplicate ', date: '2026-04-02', current_page: 13, pages_read: 5, deleted: true },
      { id: 'legacy-after', date: '2026-04-03', pages: 8 },
    ];
    const browser = { window: {} };
    for (const script of ['schedule.js', 'history.js']) {
      runInNewContext(readFileSync(join(__dirname, '../web', script), 'utf8'), browser);
    }
    const expected = [
      { ...row, id: 'legacy-amount', plan_id: next, date: '2026-04-01', position: 8 },
      { ...row, id: 'legacy-duplicate', plan_id: next, date: '2026-04-02', position: 13, deleted: true },
      { ...row, id: 'legacy-after', plan_id: next, date: '2026-04-03', position: 21 },
    ];
    const browserRows = browser.window.overlayReadingSessionRows(new Map(), {
      lineage: next, books: { sections: [{ label: 'Physical books', books: [{ id: 'book', pages: 100 }] }] },
      sessions: { book: legacy },
    });
    assert.deepEqual(JSON.parse(JSON.stringify([...browserRows.values()])), expected);
    await call('save_plan', [(await call('read_plan')).revision, snapshot(next, legacy)]);
    assert.deepEqual((await read()).filter(entry => entry.date >= '2026-04-01'), expected);
    const earlier = '30000000-0000-4000-8000-000000000003';
    const earlierSnapshot = snapshot(earlier, [{ ...session, id: 'queued-session' }]);
    assert.equal(await call('archive_offline_reading_plan', [null, earlierSnapshot]), earlier);
    assert.equal(await call('archive_offline_reading_plan', [null, earlierSnapshot]), earlier);
    assert.deepEqual((await read()).filter(entry => entry.id === 'queued-session'), [
      { ...row, id: 'queued-session', plan_id: earlier },
    ]);
    await assert.rejects(db.query('select * from reading_sync.retained_session'), { code: '42501' });
    await db.exec(`set request.jwt.claim.sub = '10000000-0000-4000-8000-000000000002'`);
    await assert.rejects(read(), { code: '42501' });
    await db.exec('reset role; set role anon');
    await assert.rejects(read(), { code: '42501' });
  } finally { await db.close(); }
}
verify().then(() => console.log('Retained reading sessions: passed')).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
