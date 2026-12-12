// Runs against fresh, in-memory PostgreSQL instances only; no connection URL.
const { PGlite } = require('@electric-sql/pglite');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const read = name => readFileSync(join(__dirname, name), 'utf8');

const owner = '10000000-0000-4000-8000-000000000001';
const revision = '20000000-0000-4000-8000-000000000001';
const first = '30000000-0000-4000-8000-000000000001';
const second = '30000000-0000-4000-8000-000000000002';
const third = '30000000-0000-4000-8000-000000000003';
const snapshot = id => JSON.stringify({
  lineage: id, 'plan.json': 'synthetic-plan', 'books.json': 'synthetic-books',
  'sessions.json': 'synthetic-sessions', 'manifest.json': 'synthetic-manifest',
});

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
        edited := public.save_plan(expected, initial || '{"books.json":"edited"}');
        if edited is null or edited = expected then raise exception 'Legacy CAS did not advance'; end if;
        initial := initial || '{"books.json":"edited"}';
        if public.start_reading_plan(expected, next_plan) is not null then raise exception 'Stale start succeeded'; end if;
        if public.save_plan(expected, initial) is not null then raise exception 'Stale save succeeded'; end if;
        begin
          perform public.start_reading_plan(edited, next_plan - 'manifest.json');
          raise exception 'Invalid start succeeded';
        exception when invalid_parameter_value then null;
        end;
        if public.read_plan()->'snapshot' is distinct from initial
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
        if public.start_reading_plan(edited, next_plan || '{"books.json":"different request"}') is not null then
          raise exception 'Accepted a mismatched retry';
        end if;
        if public.start_reading_plan(edited, next_plan) is distinct from started then raise exception 'Retry not deduplicated'; end if;
        successor_edited := public.save_plan(started, next_plan || '{"books.json":"edited successor"}');
        if successor_edited is null or jsonb_array_length(public.list_saved_reading_plans()) <> 1 then
          raise exception 'Editing the successor created a new plan';
        end if;
        if public.save_plan(successor_edited, last_plan) is null then raise exception 'Legacy rollover failed'; end if;
        if public.read_saved_reading_plan('${second}') is distinct from (next_plan || '{"books.json":"edited successor"}') then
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
  } finally { await db.close(); }
}

(async () => {
  await verify(true);
  await verify(false);
  console.log('Plan history SQL: backfill, rollover, CAS, retries and role boundaries passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
