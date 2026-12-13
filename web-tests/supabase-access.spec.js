// Issue #102: static owner-only / private-table checks over supabase/*.sql.
// The behavioural SQL checks live in supabase/test-*.cjs (PGlite).
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '..', 'supabase');
const files = fs.readdirSync(dir).filter(name => name.endsWith('.sql'));
const sql = Object.fromEntries(files.map(name => [name,
  fs.readFileSync(path.join(dir, name), 'utf8').replace(/--.*$/gm, '')]));
const all = Object.values(sql).join('\n');
const partnerFile = 'reading-partner-viewing.sql';
const partnerRPC = 'public.read_partner_reading_library';

const functions = [];
for (const [file, text] of Object.entries(sql)) {
  const re = /create (?:or replace )?function (public\.\w+)\(([^)]*)\)([\s\S]*?)\$\$([\s\S]*?)\$\$/gi;
  for (const [, name, , header, body] of text.matchAll(re)) functions.push({ file, name, header, body });
}

test('private tables live only in reading_sync and are never granted to clients', () => {
  const tables = [...all.matchAll(/create table (\S+)/gi)].map(match => match[1]);
  expect(tables.length).toBeGreaterThan(0);
  for (const table of tables) expect(table, table).toMatch(/^reading_sync\./);
  expect(all).toMatch(/revoke all on schema reading_sync from public, anon, authenticated/i);
  const ownerSQL = Object.entries(sql).filter(([file]) => file !== partnerFile).map(([, text]) => text).join('\n');
  // The one partner migration has a separate, exact grant/policy inventory below.
  for (const grant of ownerSQL.matchAll(/grant [^;]* on (?:schema |all tables in schema |table )?reading_sync[^;]* to ([^;]+);/gi)) {
    expect(grant[1].trim(), grant[0]).toBe('reading_rpc');
  }
  for (const table of tables.filter(name => !/^reading_sync\.(owner|plan)$/.test(name))) {
    expect(all, `${table} RLS`).toMatch(new RegExp(`alter table ${table.replace('.', '\\.')} enable row level security`, 'i'));
    expect(all, `${table} revoke`).toMatch(new RegExp(`revoke all on ${table.replace('.', '\\.')} from public, anon, authenticated`, 'i'));
  }
  for (const policy of ownerSQL.matchAll(/create policy [^;]+/gi)) {
    expect(policy[0]).toMatch(/to reading_rpc\s+using \(reader_id = \(select auth\.uid\(\)\)\)/i);
    expect(policy[0]).toMatch(/with check \(reader_id = \(select auth\.uid\(\)\)\)/i);
  }
});

test('every public RPC is ownership- or explicit-pair-authorized, pinned and authenticated only', () => {
  expect(functions.length).toBeGreaterThan(0);
  for (const { file, name, header, body } of functions) {
    const label = `${file}: ${name}`;
    expect(header, label).toMatch(/security definer set search_path = ''/i);
    if (name === partnerRPC) {
      expect(file).toBe(partnerFile);
      expect(body, label).toMatch(/select case when first_reader = \(select auth\.uid\(\)\) then second_reader else first_reader end\s+into partner from reading_sync\.partner_pair/i);
      expect(body, label).toMatch(/if partner is null then\s+raise insufficient_privilege/i);
    } else {
      expect(body, label).toMatch(/if not exists \(select from reading_sync\.owner where uid = \(select auth\.uid\(\)\)\) then\s+raise insufficient_privilege/i);
    }
    expect(all, label).toMatch(new RegExp(`revoke all on function [^;]*${name.replace('.', '\\.')}\\(`, 'i'));
  }
  for (const [file, text] of Object.entries(sql)) for (const grant of text.matchAll(/grant execute on function [^;]* to ([^;]+);/gi)) {
    expect(grant[1].trim(), grant[0]).toBe(grant[0].includes('auth.uid()')
      ? file === partnerFile ? 'reading_partner' : 'reading_rpc' : 'authenticated');
  }
});

test('all RPCs execute as their non-bypass, non-table-owning reader role', () => {
  const migration = sql['reading-reader-ownership.sql'];
  expect(migration).toMatch(/create role reading_rpc nologin nosuperuser nocreatedb nocreaterole noinherit nobypassrls/i);
  expect(migration).not.toMatch(/alter table [^;]* owner to reading_rpc/i);
  for (const grant of migration.matchAll(/grant reading_rpc to ([^;]+);/gi)) {
    expect(['current_user with admin option', 'current_user with inherit true, set true']).toContain(grant[1].trim());
  }
  for (const name of new Set(functions.map(fn => fn.name))) {
    const partner = name === partnerRPC;
    expect(partner ? sql[partnerFile] : migration, name).toMatch(new RegExp(
      `alter function ${name.replace('.', '\\.')}\\([^;]*\\) owner to ${partner ? 'reading_partner' : 'reading_rpc'};`, 'i'));
  }
});

test('the designated-pair reader has SELECT only, forced RLS and no writer-role membership', () => {
  const partner = sql[partnerFile];
  expect(partner).toMatch(/create role reading_partner nologin nosuperuser nocreatedb nocreaterole noinherit nobypassrls/i);
  expect(all).not.toMatch(/alter table [^;]* owner to reading_partner/i);
  expect(all).not.toMatch(/grant reading_rpc to [^;]*reading_partner/i);
  expect(all).not.toMatch(/grant reading_partner to [^;]*(?:authenticated|anon|reading_rpc)/i);
  expect([...partner.matchAll(/\bgrant [^;]+;/gi)].map(match => match[0].replace(/\s+/g, ' '))).toEqual([
    'grant reading_partner to current_user with admin option;',
    'grant reading_partner to current_user with inherit true, set true;',
    'grant usage on schema reading_sync, auth, public to reading_partner;',
    'grant execute on function auth.uid() to reading_partner;',
    'grant select on reading_sync.partner_pair to reading_partner;',
    "grant select on reading_sync.%I to reading_partner', name);",
    'grant execute on function public.read_partner_reading_library() to authenticated;',
    'grant create on schema public to reading_partner;',
  ]);
  expect(partner).toMatch(/revoke create on schema public from reading_partner/i);
  expect(partner).toMatch(/singleton boolean primary key default true check \(singleton\)/i);
  for (const column of ['first_reader', 'second_reader']) {
    expect(partner).toContain(`${column} uuid not null references reading_sync.owner(uid)`);
  }
  expect(partner).toMatch(/check \(first_reader <> second_reader\)/i);
  expect(partner).toMatch(/alter table reading_sync\.partner_pair force row level security/i);
  expect(sql['reading-reader-ownership.sql']).toMatch(/alter table reading_sync\.%I force row level security/i);
  const policies = [...partner.matchAll(/create policy [^;]+/gi)].map(match => match[0]);
  expect(policies).toHaveLength(2);
  for (const policy of policies) {
    expect(policy).toMatch(/for select to reading_partner/i);
    expect(policy).not.toMatch(/with check/i);
  }
  expect(policies[0]).toMatch(/using \(\(select auth\.uid\(\)\) in \(first_reader, second_reader\)\)/i);
  expect(policies[1]).toMatch(/using \(reader_id in \(\s+select case when first_reader = \(select auth\.uid\(\)\) then second_reader else first_reader end\s+from reading_sync\.partner_pair/i);
  expect(partner).toMatch(/create function public\.read_partner_reading_library\(\) returns jsonb/i);
});

test('the legacy save_plan path cannot bypass archive preservation', () => {
  expect(sql['reading-plan-history.sql']).toMatch(
    /create trigger archive_replaced_plan after insert or update on reading_sync\.plan/i);
  expect(sql['reading-plan.sql']).toMatch(/where [^;]*revision = expected/i);
});

test('cached pre-history builds are refused: save_plan is revoked last, the PWA uses save_reading_plan', () => {
  const text = sql['reading-plan-legacy-block.sql'];
  const create = text.search(/create function public\.save_reading_plan\(/i);
  const revoke = text.search(/revoke all on function public\.save_plan\(uuid,jsonb\) from public, anon, authenticated;/i);
  expect(create).toBeGreaterThan(-1);
  expect(revoke).toBeGreaterThan(create);
  expect(text.slice(revoke)).not.toMatch(/grant /i);
  expect(text).toMatch(/grant execute on function public\.save_reading_plan\(uuid,jsonb\) to authenticated;/i);
  const client = fs.readFileSync(path.join(__dirname, '..', 'web', 'sync.js'), 'utf8');
  expect(client).toMatch(/rpc\('save_reading_plan'/);
  expect(client).not.toMatch(/'save_plan'/);
});
