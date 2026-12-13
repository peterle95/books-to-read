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
  for (const grant of all.matchAll(/grant [^;]* on (?:schema |all tables in schema |table )?reading_sync[^;]* to ([^;]+);/gi)) {
    expect(grant[1].trim(), grant[0]).toBe('reading_rpc');
  }
  for (const table of tables.filter(name => !/^reading_sync\.(owner|plan)$/.test(name))) {
    expect(all, `${table} RLS`).toMatch(new RegExp(`alter table ${table.replace('.', '\\.')} enable row level security`, 'i'));
    expect(all, `${table} revoke`).toMatch(new RegExp(`revoke all on ${table.replace('.', '\\.')} from public, anon, authenticated`, 'i'));
  }
  for (const policy of all.matchAll(/create policy [^;]+/gi)) {
    expect(policy[0]).toMatch(/to reading_rpc\s+using \(reader_id = \(select auth\.uid\(\)\)\)/i);
    expect(policy[0]).toMatch(/with check \(reader_id = \(select auth\.uid\(\)\)\)/i);
  }
});

test('every public RPC is owner-only, pinned and executable by authenticated only', () => {
  expect(functions.length).toBeGreaterThan(0);
  for (const { file, name, header, body } of functions) {
    const label = `${file}: ${name}`;
    expect(header, label).toMatch(/security definer set search_path = ''/i);
    expect(body, label).toMatch(/if not exists \(select from reading_sync\.owner where uid = \(select auth\.uid\(\)\)\) then\s+raise insufficient_privilege/i);
    expect(all, label).toMatch(new RegExp(`revoke all on function [^;]*${name.replace('.', '\\.')}\\(`, 'i'));
  }
  for (const grant of all.matchAll(/grant execute on function [^;]* to ([^;]+);/gi)) {
    expect(grant[1].trim(), grant[0]).toBe(grant[0].includes('auth.uid()') ? 'reading_rpc' : 'authenticated');
  }
});

test('all RPCs execute as the non-bypass, non-table-owning reader role', () => {
  const migration = sql['reading-reader-ownership.sql'];
  expect(migration).toMatch(/create role reading_rpc nologin nosuperuser nocreatedb nocreaterole noinherit nobypassrls/i);
  expect(migration).not.toMatch(/alter table [^;]* owner to reading_rpc/i);
  for (const grant of migration.matchAll(/grant reading_rpc to ([^;]+);/gi)) {
    expect(grant[1].trim()).toBe('current_user with admin option');
  }
  for (const name of new Set(functions.map(fn => fn.name))) {
    expect(migration, name).toMatch(new RegExp(`alter function ${name.replace('.', '\\.')}\\([^;]*\\) owner to reading_rpc;`, 'i'));
  }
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
