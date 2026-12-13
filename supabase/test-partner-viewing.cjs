// Fresh in-memory PostgreSQL only; no hosted connection or secrets.
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { fixtureBundle } = require('../web-tests/fixture-bundle');
const sql = name => readFileSync(join(__dirname, name), 'utf8');
const a = '10000000-0000-4000-8000-000000000001';
const b = '10000000-0000-4000-8000-000000000002';
const unrelated = '10000000-0000-4000-8000-000000000003';
const first = '30000000-0000-4000-8000-000000000001';
const second = '30000000-0000-4000-8000-000000000002';
const offer = '40000000-0000-4000-8000-000000000001';
const snapshot = lineage => ({ lineage, ...Object.fromEntries(Object.entries(fixtureBundle('history-transfer'))
  .map(([name, bytes]) => [name, bytes.toString('base64')])) });

async function verify() {
  const db = new PGlite();
  const rpc = async (name, args = []) => (await db.query(
    `select public.${name}(${args.map((_, i) => `$${i + 1}`).join(',')}) as result`, args)).rows[0].result;
  const signIn = uid => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub = '${uid}'`);
  const inventory = async () => {
    await db.exec('reset role');
    const result = {};
    for (const table of ['plan', 'saved_plan', 'offline_offer', 'retained_session']) {
      result[table] = (await db.query(`select to_jsonb(t) as row from reading_sync.${table} t order by to_jsonb(t)::text`)).rows;
    }
    return result;
  };
  try {
    await db.exec(`create role anon; create role authenticated; create schema auth;
      create table auth.users(id uuid primary key); insert into auth.users values ('${a}'), ('${b}'), ('${unrelated}');
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;`);
    await db.exec(sql('reading-plan.sql').replace('REPLACE_WITH_OWNER_USER_UUID', a));
    for (const name of ['reading-plan-history.sql', 'reading-sessions-retention.sql', 'reading-plan-offline.sql',
      'reading-plan-legacy-block.sql', 'reading-reader-ownership.sql', 'reading-auth-identity.sql']) await db.exec(sql(name));
    await db.exec(sql('reading-second-reader.sql').replaceAll('REPLACE_WITH_ORIGINAL_READER_UUID', a)
      .replaceAll('REPLACE_WITH_SECOND_READER_UUID', b));
    // Approval is deliberately not partnership.
    await db.exec(`insert into reading_sync.owner values (true, '${unrelated}')`);
    await db.exec(sql('reading-partner-viewing.sql'));
    await signIn(a);
    await assert.rejects(rpc('read_partner_reading_library'), { code: '42501' });
    await db.exec(`reset role; insert into reading_sync.partner_pair values (true, '${a}', '${b}')`);
    await signIn(a);
    const empty = await rpc('read_partner_reading_library');
    assert.deepEqual(empty, { reader_id: b, current: null, saved: [], retained: [] });
    let revision = await rpc('save_reading_plan', [null, snapshot(first)]);
    revision = await rpc('start_reading_plan', [revision, snapshot(second)]);
    await rpc('offer_offline_reading_plan', [offer, snapshot(first), true]);
    await rpc('resolve_offline_reading_plan', [offer, revision, false]);
    const own = await rpc('read_plan');
    await signIn(b);
    const library = await rpc('read_partner_reading_library');
    assert.equal(library.reader_id, a);
    assert.deepEqual(library.current, own);
    assert.equal(library.saved.length, 2, 'saved plans and recovered edits');
    assert.deepEqual(library.saved.find(row => !row.recovery).snapshot, snapshot(first));
    assert.equal(library.saved.find(row => row.recovery).id, offer);
    assert.ok(library.retained.length, 'retained history available for forecasts');
    assert.ok(library.retained.every(row => !Object.hasOwn(row, 'reader_id')));
    assert.equal(await rpc('read_plan'), null, 'own RPC remains own-only');
    assert.deepEqual(await rpc('list_saved_reading_plans'), []);
    assert.equal(await rpc('read_saved_reading_plan', [first]), null);
    assert.equal(await rpc('read_offline_reading_plan', [offer]), null);
    const before = await inventory();
    await signIn(b);
    // All existing mutation paths with the partner's IDs. Snapshot ownership
    // claims cannot redirect the auth.uid()-scoped writer.
    assert.equal(await rpc('save_reading_plan', [revision, snapshot(second)]), null);
    assert.equal(await rpc('start_reading_plan', [revision, snapshot(first)]), null);
    assert.equal(await rpc('archive_offline_reading_plan', [revision, snapshot(first)]), null);
    assert.equal(await rpc('offer_offline_reading_plan', [offer, snapshot(first), true]), null);
    assert.equal(await rpc('resolve_offline_reading_plan', [offer, revision, true]), null);
    await assert.rejects(rpc('save_plan', [revision, snapshot(second)]), { code: '42501' });
    assert.equal(await rpc('save_reading_plan', [revision, { ...snapshot(second), reader_id: a }]), null);
    assert.deepEqual(await inventory(), before, 'forged requests leave both libraries byte-for-byte unchanged');
    await signIn(b);
    const ownRevision = await rpc('save_reading_plan', [null, snapshot(first)]);
    assert.ok(ownRevision, 'partner still edits their own library');
    await signIn(a);
    assert.equal((await rpc('read_partner_reading_library')).current.revision, ownRevision);
    for (const uid of [unrelated, '']) {
      await signIn(uid);
      await assert.rejects(rpc('read_partner_reading_library'), { code: '42501' });
    }
    await db.exec(`reset role; set role anon; set request.jwt.claim.sub = '${a}'`);
    await assert.rejects(rpc('read_partner_reading_library'), { code: '42501' });
    for (const uid of [a, b, unrelated]) {
      await signIn(uid);
      await assert.rejects(db.exec('select * from reading_sync.partner_pair'), { code: '42501' });
      await assert.rejects(db.exec(`insert into reading_sync.partner_pair values (true, '${a}', '${unrelated}')`), { code: '42501' });
      await assert.rejects(db.exec(`select reading_sync.retain_snapshot_sessions('{}'::jsonb)`), { code: '42501' });
    }
    // The viewer role has no write grants, helper EXECUTE or membership in the writer.
    await db.exec('reset role');
    assert.equal((await db.query(`select pg_has_role('reading_partner', 'reading_rpc', 'MEMBER') as value`)).rows[0].value, false);
    for (const table of ['plan', 'saved_plan', 'offline_offer', 'retained_session', 'partner_pair']) {
      assert.equal((await db.query(`select has_table_privilege('reading_partner', 'reading_sync.${table}',
        'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') as value`)).rows[0].value, false);
    }
    const helpers = (await db.query(`select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'reading_sync'`)).rows;
    for (const { oid } of helpers) for (const role of ['anon', 'authenticated', 'reading_partner']) {
      assert.equal((await db.query(`select has_function_privilege($1, $2::oid, 'EXECUTE') as value`, [role, oid])).rows[0].value,
        false, `${role} cannot execute internal helper ${oid}`);
    }
    await db.exec(`delete from reading_sync.partner_pair`);
    await signIn(a);
    await assert.rejects(rpc('read_partner_reading_library'), { code: '42501' }, 'revocation takes effect immediately');
    console.log('Partner viewing: designated reads, empty library, unrelated denial, forged writes and revocation passed.');
  } finally { await db.close(); }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
