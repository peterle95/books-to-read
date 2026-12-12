-- Issue #98: apply after reading-plan-history.sql in the isolated test project only.
begin;

create table reading_sync.retained_session (
  id text primary key check (id <> ''),
  plan_id uuid not null,
  book_id text not null check (book_id <> ''),
  format text not null check (format in ('Physical books', 'Digital books', 'Audiobooks')),
  date date not null,
  position bigint not null check (position >= 0),
  start_position bigint not null check (start_position >= -1),
  deleted boolean not null
);
alter table reading_sync.retained_session enable row level security;
revoke all on reading_sync.retained_session from public, anon, authenticated;

create function reading_sync.upsert_retained_session(candidate reading_sync.retained_session) returns void
language sql set search_path = '' as $$
  insert into reading_sync.retained_session as retained
  select candidate.*
  on conflict (id) do update set
    date = case when retained.plan_id = excluded.plan_id then excluded.date else retained.date end,
    position = case when retained.plan_id = excluded.plan_id then excluded.position else retained.position end,
    start_position = case when retained.plan_id = excluded.plan_id then excluded.start_position else retained.start_position end,
    format = case when retained.plan_id = excluded.plan_id then excluded.format else retained.format end,
    deleted = excluded.deleted
  where retained.book_id = excluded.book_id and not retained.deleted
    and (retained.plan_id = excluded.plan_id or excluded.deleted);
$$;
revoke all on function reading_sync.upsert_retained_session(reading_sync.retained_session) from public, anon, authenticated;

create function reading_sync.retain_snapshot_sessions(snapshot jsonb) returns void
language plpgsql set search_path = '' as $$
declare
  docs jsonb := ltrim(convert_from(decode(snapshot->>'books.json', 'base64'), 'UTF8'), chr(65279))::jsonb;
  history jsonb := ltrim(convert_from(decode(snapshot->>'sessions.json', 'base64'), 'UTF8'), chr(65279))::jsonb;
  origin uuid := (snapshot->>'lineage')::uuid;
  -- Match String.trim() in the browser, including legacy padded IDs.
  whitespace constant text := U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
  record_book record;
  session jsonb;
  audio boolean;
  start_at bigint;
  end_at bigint;
  prior bigint;
  pos bigint;
  removed boolean;
begin
  -- Remove-from-plan before sync still submits the original sessions; the
  -- bundle keeps them separate from the editable lists of active books.
  for session in select value from jsonb_each(coalesce(history->'retained', '{}'::jsonb))
  loop
    perform reading_sync.upsert_retained_session(jsonb_populate_record(
      null::reading_sync.retained_session, session || jsonb_build_object('plan_id', origin)));
  end loop;
  for record_book in
    select btrim(section->>'label', whitespace) as format, book, btrim(book->>'id', whitespace) as id
    from jsonb_array_elements(docs->'sections') section
    cross join lateral jsonb_array_elements(section->'books') book
  loop
    audio := record_book.format = 'Audiobooks';
    start_at := coalesce((record_book.book->>'carry_position')::bigint,
      case when audio then coalesce((record_book.book->>'start_time_seconds')::bigint, 0)
      else coalesce((record_book.book->>'start_page')::bigint, 1) - 1 end);
    end_at := case when audio then coalesce((record_book.book->>'end_time_seconds')::bigint,
      (record_book.book->>'duration_seconds')::bigint, (record_book.book->>'pages')::bigint)
      else coalesce((record_book.book->>'end_page')::bigint, (record_book.book->>'pages')::bigint) end;
    prior := start_at;
    -- Older bundles may encode an amount instead of a position; resolve
    -- that encoding in file order before applying canonical order on read.
    for session in select value from jsonb_array_elements(history->'sessions'->record_book.id)
    loop
      removed := coalesce(session->'deleted' = 'true'::jsonb, false);
      pos := case when audio then coalesce(end_at - (session->>'remaining_time_seconds')::bigint,
        (session->>'current_time_seconds')::bigint, prior + coalesce((session->>'time_listened_seconds')::bigint,
        (session->>'pages')::bigint, (session->>'pages_read')::bigint))
        else coalesce((session->>'current_page')::bigint,
        prior + coalesce((session->>'pages_read')::bigint, (session->>'pages')::bigint)) end;
      perform reading_sync.upsert_retained_session(row(btrim(session->>'id', whitespace), origin,
        record_book.id, record_book.format, (session->>'date')::date, pos, start_at, removed)::reading_sync.retained_session);
      if not removed then prior := greatest(prior, pos); end if;
    end loop;
  end loop;
end $$;
revoke all on function reading_sync.retain_snapshot_sessions(jsonb) from public, anon, authenticated;

-- A write and its retained sessions commit together; a stale CAS or a
-- receipt-only retry writes neither. Lock before backfilling the existing rows.
lock table reading_sync.plan in share row exclusive mode;
do $$
declare saved record;
begin
  for saved in select snapshot from reading_sync.saved_plan order by archived_at, id loop
    perform reading_sync.retain_snapshot_sessions(saved.snapshot);
  end loop;
  perform reading_sync.retain_snapshot_sessions(snapshot) from reading_sync.plan;
end $$;

create function reading_sync.capture_reading_sessions() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform reading_sync.retain_snapshot_sessions(new.snapshot);
  return null;
end $$;
revoke all on function reading_sync.capture_reading_sessions() from public, anon, authenticated;
create trigger capture_reading_sessions after insert or update of snapshot on reading_sync.plan
for each row execute function reading_sync.capture_reading_sessions();
-- Direct offline archives never passed through the current-plan trigger.
-- Ordinary rollover archives have a successor and were already captured.
create trigger capture_offline_reading_sessions after insert on reading_sync.saved_plan
for each row when (new.successor is null) execute function reading_sync.capture_reading_sessions();

create function public.read_retained_reading_sessions() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select from reading_sync.owner where uid = (select auth.uid())) then
    raise insufficient_privilege using message = 'Owner sign-in required';
  end if;
  return coalesce((select jsonb_agg(to_jsonb(s) order by date, position, id)
    from reading_sync.retained_session s), '[]'::jsonb);
end $$;
revoke all on function public.read_retained_reading_sessions() from public, anon, authenticated;
grant execute on function public.read_retained_reading_sessions() to authenticated;
commit;
