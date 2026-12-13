// Fresh in-memory PostgreSQL only. No credentials or connection URL.
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { fixtureBundle, sha256 } = require('../web-tests/fixture-bundle');
const sql = name => readFileSync(join(__dirname, name), 'utf8');
const owner = '10000000-0000-4000-8000-000000000001';
const other = '10000000-0000-4000-8000-000000000002';
const first = '30000000-0000-4000-8000-000000000001';
const second = '30000000-0000-4000-8000-000000000002';
const offer = '40000000-0000-4000-8000-000000000001';
function snapshot(lineage, deleted = false, forgedReader) {
  const files = fixtureBundle('empty-quarter');
  const books = JSON.parse(files['books.json']);
  books.sections.find(section => section.label === 'Physical books').books =
    [{ id: 'book', title: 'Book', pages: 100 }];
  files['books.json'] = Buffer.from(JSON.stringify(books));
  files['sessions.json'] = Buffer.from(JSON.stringify({
    schema_version: 2, sessions: { book: [{ id: 'session', date: '2026-03-30', current_page: 10, deleted }] },
    retained: forgedReader ? { forged: { id: 'forged', book_id: 'book', format: 'Physical books',
      date: '2026-03-30', position: 11, start_position: 0, deleted: true, reader_id: forgedReader } } : {},
  }));
  const manifest = JSON.parse(files['manifest.json']);
  for (const name of Object.keys(manifest.files)) manifest.files[name] = sha256(files[name]);
  files['manifest.json'] = Buffer.from(JSON.stringify(manifest));
  return { lineage, ...Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, bytes.toString('base64')])) };
}
async function initialize(db) {
  await db.exec(`create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key); insert into auth.users values ('${owner}'), ('${other}');
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;`);
  await db.exec(sql('reading-plan.sql').replace('REPLACE_WITH_OWNER_USER_UUID', owner));
  for (const file of ['reading-plan-history.sql', 'reading-sessions-retention.sql',
    'reading-plan-offline.sql', 'reading-plan-legacy-block.sql']) await db.exec(sql(file));
}
async function verify() {
  const db = new PGlite();
  const rpc = async (name, args = []) => (await db.query(
    `select public.${name}(${args.map((_, i) => `$${i + 1}`).join(',')}) as result`, args
  )).rows[0].result;
  const signIn = uid => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub = '${uid}'`);
  try {
    await initialize(db);
    await signIn(owner);
    const original = snapshot(first);
    let revision = await rpc('save_reading_plan', [null, original]);
    const successor = snapshot(second, true);
    const receiptRevision = revision;
    revision = await rpc('start_reading_plan', [revision, successor]);
    await rpc('offer_offline_reading_plan', [offer, snapshot(first), true]);
    const before = {};
    for (const [name, args] of [['read_plan', []], ['list_saved_reading_plans', []],
      ['read_saved_reading_plan', [first]], ['read_retained_reading_sessions', []],
      ['read_offline_reading_plan', [offer]]]) before[name] = await rpc(name, args);
    await db.exec('reset role');
    const tables = ['owner', 'plan', 'saved_plan', 'offline_offer', 'retained_session'];
    const rowsBefore = {};
    for (const table of tables) rowsBefore[table] =
      (await db.query(`select to_jsonb(t) as row from reading_sync.${table} t`)).rows;
    await db.exec('grant execute on function public.save_plan(uuid,jsonb) to authenticated');
    await assert.rejects(db.exec(sql('reading-reader-ownership.sql')), /Complete legacy writer cutover/);
    await db.exec('rollback');
    await db.exec('revoke execute on function public.save_plan(uuid,jsonb) from authenticated');
    await db.exec(sql('reading-reader-ownership.sql'));
    for (const table of tables) {
      assert.deepEqual((await db.query(`select to_jsonb(t) - 'reader_id' as row from reading_sync.${table} t`)).rows,
        rowsBefore[table], `${table} exact migration preservation`);
    }
    await signIn(owner);
    for (const [name, args] of [['read_plan', []], ['list_saved_reading_plans', []],
      ['read_saved_reading_plan', [first]], ['read_retained_reading_sessions', []],
      ['read_offline_reading_plan', [offer]]]) assert.deepEqual(await rpc(name, args), before[name], name);
    assert.equal(await rpc('start_reading_plan', [receiptRevision, successor]), revision);
    assert.equal(await rpc('resolve_offline_reading_plan', [offer, revision, false]), revision);
    await assert.rejects(rpc('save_plan', [revision, successor]), { code: '42501' });
    revision = await rpc('save_reading_plan', [revision, successor]);
    assert.ok(revision);
    // Unapproved identities cannot use any entry point, even with known IDs.
    const forbidden = [
      ['is_original_reading_reader', []],
      ['read_plan', []], ['save_plan', [revision, successor]], ['save_reading_plan', [revision, successor]],
      ['start_reading_plan', [revision, original]], ['list_saved_reading_plans', []],
      ['read_saved_reading_plan', [first]], ['read_retained_reading_sessions', []],
      ['archive_offline_reading_plan', [revision, original]],
      ['offer_offline_reading_plan', [offer, original, true]], ['read_offline_reading_plan', [offer]],
      ['resolve_offline_reading_plan', [offer, revision, false]],
    ];
    for (const uid of [other, '']) {
      await signIn(uid);
      for (const [name, args] of forbidden) await assert.rejects(rpc(name, args), { code: '42501' });
    }
    await db.exec(`reset role; set role anon; set request.jwt.claim.sub = '${owner}'`);
    for (const [name, args] of forbidden) await assert.rejects(rpc(name, args), { code: '42501' });
    // Provision only inside the test as administrator; no onboarding API exists.
    await db.exec('reset role');
    const onboard = sql('reading-second-reader.sql')
      .replaceAll('REPLACE_WITH_ORIGINAL_READER_UUID', owner)
      .replaceAll('REPLACE_WITH_SECOND_READER_UUID', other);
    await assert.rejects(db.exec(onboard.replaceAll(other, owner)), /distinct Auth identities/);
    await db.exec('rollback');
    await assert.rejects(db.exec(onboard.replaceAll(other, '10000000-0000-4000-8000-000000000003')),
      /distinct Auth identities/);
    await db.exec('rollback');
    await assert.rejects(db.exec(onboard.replaceAll(owner, 'TEMP_UUID').replaceAll(other, owner)
      .replaceAll('TEMP_UUID', other)), /exactly one original approval/);
    await db.exec('rollback');
    const onboardingBefore = {};
    for (const table of tables) onboardingBefore[table] =
      (await db.query(`select to_jsonb(t) as row from reading_sync.${table} t order by to_jsonb(t)::text`)).rows;
    for (const role of ['authenticated', 'anon']) {
      await db.exec(`set role ${role}; set request.jwt.claim.sub = '${owner}'`);
      await assert.rejects(db.exec(onboard), { code: '42501' }, `${role} cannot execute approval template`);
      await db.exec('rollback; reset role');
    }
    // Simulate incomplete cutover/privilege drift inside rolled-back transactions.
    for (const drift of [
      'alter table reading_sync.saved_plan disable row level security',
      'alter table reading_sync.offline_offer no force row level security',
      'alter table reading_sync.retained_session drop constraint retained_session_pkey, alter column reader_id drop not null',
      'grant execute on function public.save_plan(uuid,jsonb) to authenticated',
      'grant select on reading_sync.plan to anon',
      'grant execute on function reading_sync.validate_replacement(jsonb) to public',
      'grant reading_rpc to authenticated',
      'alter role reading_rpc bypassrls',
      'alter function public.read_plan() owner to current_user',
    ]) {
      await db.exec(`begin; ${drift}`);
      await assert.rejects(db.exec(onboard), /Incomplete reader ownership schema or ACL/);
      await db.exec('rollback');
    }
    await db.exec(onboard);
    for (const table of tables) {
      const actual = (await db.query(`select to_jsonb(t) as row from reading_sync.${table} t order by to_jsonb(t)::text`)).rows;
      assert.deepEqual(table === 'owner' ? actual.filter(({ row }) => row.uid === owner) : actual,
        onboardingBefore[table], `${table} exact onboarding preservation`);
      if (table === 'owner') assert.deepEqual(actual.filter(({ row }) => row.uid !== owner),
        [{ row: { singleton: true, uid: other } }], 'only the approved second identity is added');
    }
    await assert.rejects(db.exec(onboard), /exactly one original approval/);
    await db.exec('rollback');
    await signIn(other);
    assert.equal(await rpc('read_plan'), null);
    assert.deepEqual(await rpc('list_saved_reading_plans'), []);
    assert.deepEqual(await rpc('read_retained_reading_sessions'), []);
    assert.equal(await rpc('read_saved_reading_plan', [first]), null);
    assert.equal(await rpc('read_offline_reading_plan', [offer]), null);
    assert.equal(await rpc('resolve_offline_reading_plan', [offer, revision, false]), null);
    assert.equal(await rpc('save_reading_plan', [revision, successor]), null);
    assert.equal(await rpc('start_reading_plan', [receiptRevision, successor]), null);
    // Same lineage, session IDs, receipts and pending-offer identities are independent.
    let otherRevision = await rpc('save_reading_plan', [null, snapshot(first, false, owner)]);
    assert.ok(otherRevision);
    // A valid revision from the other reader is not authority to write ours.
    const otherBefore = await rpc('read_plan');
    assert.equal(await rpc('save_reading_plan', [revision, snapshot(second, true)]), null);
    assert.equal(await rpc('start_reading_plan', [revision, snapshot(second, true)]), null);
    assert.equal(await rpc('archive_offline_reading_plan', [revision, snapshot(second, true)]), null);
    assert.deepEqual(await rpc('read_plan'), otherBefore);
    otherRevision = await rpc('start_reading_plan', [otherRevision, snapshot(second)]);
    assert.ok(otherRevision);
    assert.ok(await rpc('offer_offline_reading_plan', [offer, snapshot(first), true]));
    assert.equal((await rpc('read_retained_reading_sessions')).find(row => row.id === 'session').deleted, false);
    await signIn(owner);
    assert.equal((await rpc('read_plan')).revision, revision);
    assert.equal((await rpc('read_retained_reading_sessions')).find(row => row.id === 'session').deleted, true);
    assert.equal((await rpc('read_retained_reading_sessions')).some(row => row.id === 'forged'), false);
    assert.equal((await rpc('read_offline_reading_plan', [offer])).use_candidate, false);
    const queued = '30000000-0000-4000-8000-000000000003';
    const pending = '40000000-0000-4000-8000-000000000003';
    assert.ok(await rpc('offer_offline_reading_plan', [pending, snapshot(queued), false]));
    await assert.rejects(rpc('start_reading_plan', [revision, snapshot(queued)]), { code: '22023' });
    await signIn(other);
    // Another reader's pending guard cannot block our direct archive or its retry.
    assert.equal(await rpc('archive_offline_reading_plan', [otherRevision, snapshot(queued)]), queued);
    assert.equal(await rpc('archive_offline_reading_plan', [otherRevision, snapshot(queued)]), queued);
    await signIn(owner);
    assert.equal(await rpc('read_saved_reading_plan', [queued]), null);
    assert.equal((await rpc('read_plan')).revision, revision);
    for (const role of ['authenticated', 'anon']) {
      await db.exec(`reset role; set role ${role}`);
      for (const table of tables) {
        for (const operation of [`select * from`, `delete from`]) {
          await assert.rejects(db.query(`${operation} reading_sync.${table}`), { code: '42501' });
        }
        await assert.rejects(db.query(`insert into reading_sync.${table} default values`), { code: '42501' });
        const column = table === 'owner' ? 'uid' : table === 'plan' ? 'revision' : 'id';
        await assert.rejects(db.query(`update reading_sync.${table} set ${column} = ${column}`), { code: '42501' });
      }
    }
    await db.exec('reset role');
    const roles = (await db.query(`select rolsuper, rolbypassrls, rolcanlogin from pg_roles where rolname = 'reading_rpc'`)).rows;
    assert.deepEqual(roles, [{ rolsuper: false, rolbypassrls: false, rolcanlogin: false }]);
    assert.equal((await db.query(`select exists (
      select from pg_auth_members m join pg_roles r on r.oid = m.roleid
      join pg_roles a on a.oid = m.member
      where r.rolname = 'reading_rpc' and a.rolname = current_user and m.admin_option
    ) as allowed`)).rows[0].allowed, true, 'migration administrator can maintain the function role');
    for (const role of ['authenticated', 'anon']) {
      assert.equal((await db.query('select pg_has_role($1, $2, $3) as member',
        [role, 'reading_rpc', 'MEMBER'])).rows[0].member, false);
    }
    const helpers = (await db.query(`select p.oid::regprocedure::text as signature, r.rolname as owner
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      join pg_roles r on r.oid = p.proowner where n.nspname = 'reading_sync'`)).rows;
    assert.equal(helpers.length, 7);
    assert.ok(helpers.some(helper => helper.signature === 'reading_sync.prevent_original_reader_change()'));
    for (const helper of helpers) {
      assert.equal(helper.owner, 'reading_rpc', helper.signature);
      for (const role of ['authenticated', 'anon']) {
        assert.equal((await db.query('select has_function_privilege($1, $2, $3) as allowed',
          [role, helper.signature, 'EXECUTE'])).rows[0].allowed, false, helper.signature);
      }
    }
  } finally { await db.close(); }
}
async function verifyEmpty() {
  const db = new PGlite();
  try {
    await initialize(db);
    await assert.rejects(db.exec(sql('reading-second-reader.sql')
      .replaceAll('REPLACE_WITH_ORIGINAL_READER_UUID', owner)
      .replaceAll('REPLACE_WITH_SECOND_READER_UUID', other)), /Reader ownership migration required/);
    await db.exec('rollback');
    await db.exec('delete from reading_sync.owner');
    await assert.rejects(db.exec(sql('reading-reader-ownership.sql')), /Expected exactly one original reader/);
    await db.exec('rollback');
    await db.exec(`insert into reading_sync.owner values (true, '${owner}')`);
    await db.exec(sql('reading-reader-ownership.sql'));
    await db.exec(`set role authenticated; set request.jwt.claim.sub = '${owner}'`);
    assert.equal((await db.query('select public.read_plan() as plan')).rows[0].plan, null);
    const revision = (await db.query('select public.save_reading_plan(null, $1::jsonb) as revision',
      [snapshot(first)])).rows[0].revision;
    assert.ok(revision);
    assert.equal((await db.query('select public.read_plan() as plan')).rows[0].plan.revision, revision);
  } finally { await db.close(); }
}
async function verifyOfferResolution(useCandidate, recovery) {
  const db = new PGlite();
  const rpc = async (name, args = []) => (await db.query(
    `select public.${name}(${args.map((_, i) => `$${i + 1}`).join(',')}) as result`, args
  )).rows[0].result;
  const signIn = uid => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub = '${uid}'`);
  const library = async () => {
    const state = {};
    for (const [name, args] of [['read_plan', []], ['list_saved_reading_plans', []],
      ['read_saved_reading_plan', [first]], ['read_saved_reading_plan', [second]],
      ['read_retained_reading_sessions', []], ['read_offline_reading_plan', [offer]]]) {
      state[`${name}:${args}`] = await rpc(name, args);
    }
    return state;
  };
  try {
    await initialize(db);
    await signIn(owner);
    const original = snapshot(first);
    let expected = await rpc('save_reading_plan', [null, original]);
    if (recovery) expected = await rpc('start_reading_plan', [expected, snapshot(second)]);
    const candidate = snapshot(recovery ? first : second, true);
    assert.ok(await rpc('offer_offline_reading_plan', [offer, candidate, recovery]));
    await db.exec('reset role');
    await db.exec(sql('reading-reader-ownership.sql'));
    await db.exec(`insert into reading_sync.owner values (true, '${other}')`);
    // Colliding plan, session and offer IDs must not share a decision or tombstone.
    await signIn(other);
    let peerRevision = await rpc('save_reading_plan', [null, snapshot(first, true)]);
    if (recovery) peerRevision = await rpc('start_reading_plan', [peerRevision, snapshot(second, true)]);
    assert.ok(await rpc('offer_offline_reading_plan', [offer, snapshot(recovery ? first : second), recovery]));
    const peerBefore = await library();
    await signIn(owner);
    const before = await rpc('read_plan');
    assert.equal(await rpc('resolve_offline_reading_plan', [offer, peerRevision, useCandidate]), null);
    if (recovery) assert.equal(await rpc('resolve_offline_reading_plan', [offer, expected, true]), null);
    const result = await rpc('resolve_offline_reading_plan', [offer, expected, useCandidate]);
    assert.ok(result, 'successful migrated resolution returns a receipt');
    if (useCandidate) assert.notEqual(result, expected, 'activation advances the revision');
    else assert.equal(result, expected, 'keeping current does not advance the revision');
    const current = await rpc('read_plan');
    assert.deepEqual(current, useCandidate ? { revision: result, snapshot: candidate } : before);
    assert.deepEqual(await rpc('read_saved_reading_plan', [first]), recovery || useCandidate ? original : null);
    assert.deepEqual(await rpc('read_saved_reading_plan', [second]), !recovery && !useCandidate ? candidate : null);
    const history = await rpc('list_saved_reading_plans');
    assert.equal(history.length, recovery ? 2 : 1);
    if (recovery) assert.equal(history.filter(entry => entry.id === offer && entry.recovery === true).length, 1);
    const receipt = await rpc('read_offline_reading_plan', [offer]);
    assert.equal(receipt.use_candidate, useCandidate);
    assert.equal(receipt.resolved_revision, result);
    assert.deepEqual(receipt.snapshot, candidate);
    assert.equal(await rpc('read_offline_reading_plan', [null]), null);
    assert.equal((await rpc('read_retained_reading_sessions'))[0].deleted, !recovery,
      'published/archive deletion is retained, but a recovery copy does not apply its deletion');
    const advanced = await rpc('save_reading_plan', [result, current.snapshot]);
    assert.ok(advanced && advanced !== result);
    const afterEdit = await library();
    assert.equal(await rpc('resolve_offline_reading_plan', [offer, expected, useCandidate]), result);
    assert.equal(await rpc('resolve_offline_reading_plan', [offer, expected, !useCandidate]), null);
    assert.deepEqual(await library(), afterEdit, 'late exact/opposite retries leave all library state unchanged');
    await signIn(other);
    assert.deepEqual(await library(), peerBefore, 'resolution and retries do not touch the other reader');
    console.log(`Migrated offline resolution: activate=${useCandidate}, recovery=${recovery} passed.`);
  } finally { await db.close(); }
}
async function verifyRoleCreator(selfGrant) {
  const db = new PGlite();
  try {
    // PG16+ automatically gives a non-superuser creator ADMIN, but neither
    // SET nor INHERIT. Unlike the default superuser fixture, this catches 0LP01.
    await initialize(db);
    await db.exec(`create role migration_admin createrole bypassrls;
      alter schema public owner to migration_admin;
      grant usage on schema auth to migration_admin with grant option;
      grant select on auth.users to migration_admin;
      grant execute on function auth.uid() to migration_admin with grant option;
      alter schema reading_sync owner to migration_admin;
      do $$ declare obj record; begin
        for obj in select oid::regclass as name from pg_class
          where relnamespace = 'reading_sync'::regnamespace and relkind = 'r' loop
          execute format('alter table %s owner to migration_admin', obj.name);
        end loop;
        for obj in select oid::regprocedure as name from pg_proc
          where pronamespace in ('reading_sync'::regnamespace, 'public'::regnamespace) loop
          execute format('alter function %s owner to migration_admin', obj.name);
        end loop;
      end $$;
      set role migration_admin;
      set createrole_self_grant = '${selfGrant}'`);
    await db.exec(sql('reading-reader-ownership.sql'));
    await db.exec(sql('reading-second-reader.sql')
      .replaceAll('REPLACE_WITH_ORIGINAL_READER_UUID', owner)
      .replaceAll('REPLACE_WITH_SECOND_READER_UUID', other));
    await db.exec(sql('reading-partner-viewing.sql'));
    for (const role of ['reading_rpc', 'reading_partner']) {
      assert.deepEqual((await db.query(`select
        pg_has_role(current_user, $1, 'MEMBER WITH ADMIN OPTION') as admin,
        pg_has_role(current_user, $1, 'SET') as can_set,
        pg_has_role(current_user, $1, 'USAGE') as inherited`, [role])).rows,
      [{ admin: true, can_set: true, inherited: true }], role);
      assert.equal((await db.query(`select exists (
        select from pg_class where relnamespace = 'reading_sync'::regnamespace
          and relowner = $1::regrole) as owns_table`, [role])).rows[0].owns_table, false);
      for (const client of ['anon', 'authenticated']) {
        assert.equal((await db.query(`select pg_has_role($1, $2, 'MEMBER') as member`,
          [client, role])).rows[0].member, false);
      }
      assert.deepEqual((await db.query(`select admin_option, inherit_option, set_option
        from pg_auth_members where roleid = $1::regrole
          and member = current_user::regrole and grantor <> current_user::regrole`, [role])).rows,
      [{ admin_option: true, inherit_option: false, set_option: false }], 'bootstrap ADMIN grant unchanged');
      assert.deepEqual((await db.query(`select admin_option, inherit_option, set_option
        from pg_auth_members where roleid = $1::regrole
          and member = current_user::regrole and grantor = current_user::regrole`, [role])).rows,
      [{ admin_option: false, inherit_option: true, set_option: true }], 'creator grants only SET/INHERIT');
      assert.equal((await db.query(`select pg_has_role($1, current_user, 'MEMBER') as member`,
        [role])).rows[0].member, false, 'function role has no reverse administrator membership');
      assert.deepEqual((await db.query(`select rolsuper, rolbypassrls, rolcanlogin
        from pg_roles where rolname = $1`, [role])).rows,
      [{ rolsuper: false, rolbypassrls: false, rolcanlogin: false }]);
    }
    // A non-superuser can still maintain functions after the ownership change.
    await db.exec(`comment on function public.read_plan() is 'maintenance check';
      comment on function public.read_partner_reading_library() is 'maintenance check'`);
    console.log(`Non-superuser role creator (${selfGrant || 'default'}): both migrations, ADMIN/SET/INHERIT and maintenance passed.`);
  } finally { await db.close(); }
}
verifyRoleCreator('').then(() => verifyRoleCreator('inherit, set'))
  .then(verify).then(verifyEmpty).then(() => verifyOfferResolution(true, false))
  .then(() => verifyOfferResolution(false, false))
  .then(() => verifyOfferResolution(false, true))
  .then(() => console.log('Reader ownership: preservation, RPC authorization and cross-reader isolation passed.'))
  .catch(error => { console.error(error); process.exitCode = 1; });
