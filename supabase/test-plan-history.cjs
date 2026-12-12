// Runs against fresh, in-memory PostgreSQL instances only; no connection URL.
const { PGlite } = require('@electric-sql/pglite');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { fixtureBundle, sha256 } = require('../web-tests/fixture-bundle');
const read = name => readFileSync(join(__dirname, name), 'utf8');

const owner = '10000000-0000-4000-8000-000000000001';
const revision = '20000000-0000-4000-8000-000000000001';
const first = '30000000-0000-4000-8000-000000000001';
const second = '30000000-0000-4000-8000-000000000002';
const third = '30000000-0000-4000-8000-000000000003';
function snapshot(lineage, revision = 1, change) {
  const files = fixtureBundle('empty-quarter');
  const manifest = { ...JSON.parse(files['manifest.json']), revision };
  change?.(files, manifest);
  files['manifest.json'] = Buffer.from(JSON.stringify(manifest));
  return JSON.stringify({ lineage, ...Object.fromEntries(
    Object.entries(files).map(([name, bytes]) => [name, bytes.toString('base64')])
  ) });
}
const invalid = [
  ['bad base64', JSON.stringify({ ...JSON.parse(snapshot(second)), 'plan.json': '!!!' })],
  ...[
    ['bad UTF-8', files => { files['plan.json'] = Buffer.from([0xff]); }],
    ['bad JSON', files => { files['plan.json'] = Buffer.from('{'); }],
    ['wrong schema', files => { files['plan.json'] = Buffer.from('{"schema_version":3}'); }],
    ['wrong component shape', files => { files['sessions.json'] = Buffer.from('{"schema_version":2,"sessions":[]}'); }],
  ].map(([label, change]) => [label, snapshot(second, 1, (files, manifest) => {
    change(files);
    for (const name of Object.keys(manifest.files)) manifest.files[name] = sha256(files[name]);
  })]),
  ['wrong hash', snapshot(second, 1, (_, manifest) => { manifest.files['plan.json'] = '0'.repeat(64); })],
  ['wrong manifest name', snapshot(second, 1, (_, manifest) => {
    manifest.files['other.json'] = manifest.files['plan.json'];
    delete manifest.files['plan.json'];
  })],
  ['wrong manifest revision type', snapshot(second, '1')],
  ['extra envelope name', JSON.stringify({ ...JSON.parse(snapshot(second)), 'other.json': 'e30=' })],
];

async function verify(populated) {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create table auth.users(id uuid primary key);
      insert into auth.users values ('${owner}');
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
    `);
    await db.exec(read('reading-plan.sql').replace('REPLACE_WITH_OWNER_USER_UUID', owner));
    if (populated) {
      await db.query('insert into reading_sync.plan values (true, $1, $2)', [revision, snapshot(first)]);
    }
    await db.exec(read('reading-plan-history.sql'));
    await db.exec(`
      set role authenticated;
      set request.jwt.claim.sub = '${owner}';
      do $$
      declare
        initial jsonb := '${snapshot(first)}';
        next_plan jsonb := '${snapshot(second)}';
        edited_successor jsonb := '${snapshot(second, 2)}';
        last_plan jsonb := '${snapshot(third)}';
        expected uuid := '${revision}';
        started uuid;
        edited uuid;
        successor_edited uuid;
      begin
        if public.list_saved_reading_plans() is distinct from '[]'::jsonb then
          raise exception 'Backfill invented past plans';
        end if;
        if not ${populated} then
          if public.read_plan() is not null then raise exception 'Backfill invented a current plan'; end if;
          if public.start_reading_plan(expected, next_plan) is not null then raise exception 'Started without current plan'; end if;
          if public.save_plan(null, initial) is null then raise exception 'Legacy first publication failed'; end if;
          return;
        end if;
        if public.read_plan() is distinct from jsonb_build_object('revision', expected, 'snapshot', initial) then
          raise exception 'Backfill changed the published snapshot, plan identity or revision';
        end if;
        initial := '${snapshot(first, 2)}';
        edited := public.save_plan(expected, initial);
        if edited is null or edited = expected then raise exception 'Legacy CAS did not advance'; end if;
        if public.start_reading_plan(expected, next_plan) is not null then raise exception 'Stale start succeeded'; end if;
        if public.save_plan(expected, initial) is not null then raise exception 'Stale save succeeded'; end if;
        begin
          perform public.start_reading_plan(edited, next_plan - 'manifest.json');
          raise exception 'Invalid start succeeded';
        exception when invalid_parameter_value then null;
        end;
        ${invalid.flatMap(([label, candidate]) => ['start_reading_plan', 'save_plan'].map(writer => `
        begin
          perform public.${writer}(edited, '${candidate}');
          raise exception '${writer} accepted ${label}';
        exception when invalid_parameter_value then null;
        end;`)).join('')}
        if public.read_plan() is distinct from jsonb_build_object('revision', edited, 'snapshot', initial)
           or public.list_saved_reading_plans() is distinct from '[]'::jsonb then
          raise exception 'Rejected writes changed current or history';
        end if;
        started := public.start_reading_plan(edited, next_plan);
        if started is null or started in (edited, '${second}') then raise exception 'No distinct sync revision'; end if;
        if public.read_plan() is distinct from jsonb_build_object('revision', started, 'snapshot', next_plan)
           or public.read_saved_reading_plan('${first}') is distinct from initial
           or public.read_saved_reading_plan('${second}') is not null
           or jsonb_array_length(public.list_saved_reading_plans()) <> 1
           or public.list_saved_reading_plans()->0->>'id' is distinct from '${first}' then
          raise exception 'Rollover did not preserve the old plan and switch current';
        end if;
        if public.start_reading_plan(edited, edited_successor) is not null then
          raise exception 'Accepted a mismatched retry';
        end if;
        if public.start_reading_plan(edited, next_plan) is distinct from started then raise exception 'Retry not deduplicated'; end if;
        successor_edited := public.save_plan(started, edited_successor);
        if successor_edited is null or jsonb_array_length(public.list_saved_reading_plans()) <> 1 then
          raise exception 'Editing the successor created a new plan';
        end if;
        if public.save_plan(successor_edited, last_plan) is null then raise exception 'Legacy rollover failed'; end if;
        if public.read_saved_reading_plan('${second}') is distinct from edited_successor then
          raise exception 'Legacy rollover lost the last published version';
        end if;
        if public.start_reading_plan(edited, next_plan) is distinct from started
           or public.read_plan()->'snapshot' is distinct from last_plan
           or jsonb_array_length(public.list_saved_reading_plans()) <> 2 then
          raise exception 'Late retry changed the current plan or duplicated history';
        end if;
        begin
          perform public.save_plan((public.read_plan()->>'revision')::uuid, initial);
          raise exception 'Reactivated a past plan';
        exception when invalid_parameter_value then null;
        end;
        if public.read_plan()->'snapshot' is distinct from last_plan then raise exception 'Past plan replaced current'; end if;
      end $$;
      reset role;
    `);
    for (const [role, sub] of [['anon', ''], ['authenticated', third], ['authenticated', owner]]) {
      const queries = ['select * from reading_sync.saved_plan', 'delete from reading_sync.saved_plan',
        'select * from reading_sync.plan', 'delete from reading_sync.plan'];
      if (sub !== owner) queries.push('select public.read_plan()', 'select public.save_plan(null, null)',
        'select public.list_saved_reading_plans()', 'select public.read_saved_reading_plan(null)',
        'select public.start_reading_plan(null, null)');
      await db.exec(`set role ${role}; set request.jwt.claim.sub = '${sub}';`);
      for (const query of queries) {
        await db.exec(`do $$ begin
          ${query.replace(/^select /, 'perform ')};
          raise exception 'Unauthorized access: %', '${query}';
        exception when insufficient_privilege then null;
        end $$;`);
      }
      await db.exec('reset role');
    }
    if (populated) {
      await db.exec(read('reading-plan-offline.sql'));
      const offline = '30000000-0000-4000-8000-000000000004';
      await db.exec(`
        set role authenticated;
        set request.jwt.claim.sub = '${owner}';
        do $$
        declare
          prior jsonb := public.read_plan();
          expected uuid := (prior->>'revision')::uuid;
          candidate jsonb := '${snapshot(offline)}';
        begin
          if public.archive_offline_reading_plan('${revision}', candidate) is not null then
            raise exception 'Stale archive choice succeeded';
          end if;
          if public.archive_offline_reading_plan(null, prior->'snapshot') is not null then
            raise exception 'Archived the current plan in place';
          end if;
          begin
            perform public.archive_offline_reading_plan(null, candidate - 'manifest.json');
            raise exception 'Invalid archive succeeded';
          exception when invalid_parameter_value then null;
          end;
          if public.archive_offline_reading_plan(expected, candidate) is distinct from '${offline}'::uuid then
            raise exception 'Archive was not acknowledged';
          end if;
          if public.read_saved_reading_plan('${offline}') is distinct from candidate
             or public.read_plan() is distinct from prior
             or jsonb_array_length(public.list_saved_reading_plans()) <> 3 then
            raise exception 'Archive did not add exactly one history entry without changing current';
          end if;
          if public.save_plan(expected, prior->'snapshot') is null then raise exception 'CAS failed'; end if;
          if public.archive_offline_reading_plan(expected, candidate) is distinct from '${offline}'::uuid
             or public.archive_offline_reading_plan(null, '${snapshot(offline, 2)}') is not null
             or jsonb_array_length(public.list_saved_reading_plans()) <> 3 then
            raise exception 'Archive retry did not confirm the exact immutable snapshot';
          end if;
        end $$;
        set request.jwt.claim.sub = '${third}';
        do $$ begin
          perform public.archive_offline_reading_plan(null, null);
          raise exception 'Non-owner archived a plan';
        exception when insufficient_privilege then null;
        end $$;
        reset role;
        set role anon;
        do $$ begin
          perform public.archive_offline_reading_plan(null, null);
          raise exception 'Anonymous archive executable';
        exception when insufficient_privilege then null;
        end $$;
        reset role;
      `);
    }
  } finally { await db.close(); }
}

(async () => {
  await verify(true);
  await verify(false);
  console.log('Plan history SQL: backfill, rollover, CAS, retries and role boundaries passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
