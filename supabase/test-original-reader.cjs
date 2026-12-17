// Synthetic in-memory PostgreSQL only. No project URL or credentials.
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { fixtureBundle } = require('../web-tests/fixture-bundle');
const sql = name => readFileSync(join(__dirname, name), 'utf8');
const original = '10000000-0000-4000-8000-000000000001';
const second = '10000000-0000-4000-8000-000000000002';
const unapproved = '10000000-0000-4000-8000-000000000003';
async function verify() {
  const db = new PGlite();
  const signIn = uid => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub = '${uid}'`);
  const proof = async () => (await db.query('select public.is_original_reading_reader() as result')).rows[0].result;
  const additive = uid => sql('reading-original-reader.sql').replaceAll('REPLACE_WITH_VERIFIED_ORIGINAL_READER_UUID', uid);
  try {
    await db.exec(`create role anon; create role authenticated; create schema auth;
      create table auth.users(id uuid primary key); insert into auth.users values ('${original}'), ('${second}'), ('${unapproved}');
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;`);
    await db.exec(sql('reading-plan.sql').replace('REPLACE_WITH_OWNER_USER_UUID', original));
    for (const file of ['reading-plan-history.sql', 'reading-sessions-retention.sql', 'reading-plan-offline.sql',
      'reading-plan-legacy-block.sql']) await db.exec(sql(file));
    await signIn(original);
    const snapshot = { lineage: '30000000-0000-4000-8000-000000000001',
      ...Object.fromEntries(Object.entries(fixtureBundle('empty-quarter')).map(([name, bytes]) => [name, bytes.toString('base64')])) };
    await db.query('select public.save_reading_plan(null, $1)', [snapshot]);
    const before = (await db.query('select public.read_plan() as result')).rows[0].result;
    await db.exec('reset role');
    await db.exec(sql('reading-reader-ownership.sql'));
    await db.exec(sql('reading-auth-identity.sql'));
    await signIn(original);
    assert.equal(await proof(), true);
    assert.deepEqual((await db.query('select public.read_plan() as result')).rows[0].result, before, 'wire format and bytes unchanged');
    await db.exec('reset role');
    await assert.rejects(db.exec(additive(original)), /already installed/);
    await db.exec('rollback');
    for (const uid of [second, unapproved, '']) {
      await signIn(uid);
      await assert.rejects(proof(), { code: '42501' });
    }
    await db.exec('reset role; set role anon');
    await assert.rejects(proof(), { code: '42501' });
    const onboard = sql('reading-second-reader.sql').replaceAll('REPLACE_WITH_ORIGINAL_READER_UUID', original)
      .replaceAll('REPLACE_WITH_SECOND_READER_UUID', second);
    // Rehearse the additive upgrade for an older #111 installation: no mapping,
    // but exactly one approval. No inference is allowed after a second approval.
    await db.exec(`reset role; drop function public.is_original_reading_reader();
      drop table reading_sync.original_reader; drop function reading_sync.prevent_original_reader_change();`);
    await assert.rejects(db.exec(onboard), /Original reader provenance migration required/);
    await db.exec('rollback');
    await assert.rejects(db.exec(additive(second)), /Original reader evidence does not match/);
    await db.exec('rollback');
    await db.exec(additive(original));
    await db.exec(sql('reading-auth-identity.sql'));
    await db.exec(onboard);
    await signIn(second);
    assert.equal(await proof(), false);
    for (const uid of [original, second, unapproved]) {
      await signIn(uid);
      await assert.rejects(db.query('select public.is_original_reading_reader($1::uuid)', [original]), { code: '42883' });
      await assert.rejects(db.query('select * from reading_sync.original_reader'), { code: '42501' });
      await assert.rejects(db.exec(`update reading_sync.original_reader set reader_id = '${second}'`), { code: '42501' });
      await assert.rejects(db.exec('select reading_sync.prevent_original_reader_change()'), { code: '42501' });
    }
    await signIn(original);
    assert.equal(await proof(), true);
    await db.exec('reset role');
    for (const mutation of [`update reading_sync.original_reader set reader_id = '${second}'`,
      'delete from reading_sync.original_reader', 'truncate reading_sync.original_reader']) {
      await assert.rejects(db.exec(mutation), /Original reader mapping is immutable/);
    }
    await db.exec(`drop function public.is_original_reading_reader();
      drop table reading_sync.original_reader; drop function reading_sync.prevent_original_reader_change();`);
    await assert.rejects(db.exec(additive(original)), /Expected exactly one original approval/);
    await db.exec('rollback');
    assert.equal((await db.query("select to_regclass('reading_sync.original_reader') as table_name")).rows[0].table_name, null);
    console.log('Original reader: immutable mapping, authorization, exact wire preservation and additive fail-closed upgrade passed.');
  } finally { await db.close(); }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
