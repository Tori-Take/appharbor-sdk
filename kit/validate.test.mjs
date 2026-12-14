// kit の検査のテスト（node --test kit/）。外部依存なし。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { validateCartridge, collectImports, classifySchemaSql, splitSqlStatements } from './validate.mjs'

function makeCart({ code = '', sql = '', manifest = {} }) {
  const dir = mkdtempSync(join(tmpdir(), 'kit-test-'))
  mkdirSync(join(dir, 'routes'))
  mkdirSync(join(dir, 'db'))
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    spec_version: '1', id: 'test-cart', version: '0.1.0', name: 't', appharbor: '>=1',
    permissions: [{ id: 'v', label: 'v', default: true }], tables: ['test_cart_items'], ...manifest,
  }))
  writeFileSync(join(dir, 'routes', 'page.tsx'), code)
  writeFileSync(join(dir, 'db', 'schema.sql'), sql || `
    create table if not exists test_cart_items (id uuid primary key, organization_id uuid not null);
    alter table test_cart_items enable row level security;
    create policy test_cart_items_select on test_cart_items for select
      using (organization_id = (auth.jwt() ->> 'organization_id')::uuid);
  `)
  return dir
}

function rules(dir, opts) {
  try {
    return validateCartridge(dir, opts).issues.filter((i) => i.severity === 'error').map((i) => i.rule)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('正しいカートリッジは通る', () => {
  const dir = makeCart({ code: `
    import { requireApp, createServerSupabase } from '@/sdk'
    import type { SupabaseClient } from '@supabase/supabase-js'
    import { useState } from 'react'
    import Link from 'next/link'
    import { randomUUID } from 'node:crypto'
    import { Foo } from './Foo'
    const s = "import x from 'evil'"
    const env = process.env.NODE_ENV
    // getAdminSupabase() はコメントなので無視
  ` })
  assert.deepEqual(rules(dir), [])
})

test('S-3: scoped ですり抜けの書き方を止める', () => {
  const dir = makeCart({ code: `
    import { getAdminSupabase as gas } from '@/sdk'
    import * as sdk from '@appharbor/sdk'
    import admin from '../../lib/supabase/admin'
    import { createClient } from '@supabase/supabase-js'
    import cp from 'child_process'
    const m = await import('@/sdk')
    const n = await import(name)
    const r = require(\`\${x}\`)
    const k = process.env.SUPABASE_SERVICE_ROLE_KEY
  ` })
  const r = rules(dir)
  for (const rule of ['data-access', 'import:outside', 'import:supabase-direct', 'import:not-allowed', 'import:dynamic', 'scoped:env']) {
    assert.ok(r.includes(rule), `${rule} が出ていない: ${r.join(',')}`)
  }
})

test('privileged は getAdminSupabase と process.env を使える（import の一覧は効く）', () => {
  const dir = makeCart({
    manifest: { dataAccess: 'privileged' },
    code: `import { getAdminSupabase } from '@/sdk'\nconst k = process.env.X\nimport cp from 'child_process'`,
  })
  assert.deepEqual(rules(dir), ['import:not-allowed'])
})

test('collectImports は文字列・コメントの中を拾わず、行番号が正しい', () => {
  const found = collectImports(`// import a from 'x'\nconst s = "import b from 'y'"\nimport c from 'z'\n`)
  assert.deepEqual(found.map((f) => [f.spec, f.line]), [['z', 3]])
})

test('splitSqlStatements は $$ と文字列の中の ; で切らない', () => {
  const st = splitSqlStatements(`create function a() returns void as $$ begin; end; $$ language plpgsql;\ninsert into t values ('a;b');`)
  assert.equal(st.length, 2)
  assert.equal(st[1].line, 2)
})

test('S-5: 自分の表の外に触る文を止める', () => {
  const sql = `
    alter table public.profiles add column x int;
    alter table test_cart_items disable row level security;
    drop table profiles;
    grant all on test_cart_items to anon;
    grant usage on schema public to anon;
    create or replace function test_cart_x() returns void language sql security definer as $$ select 1 $$;
    create or replace function update_updated_at() returns trigger language plpgsql as $$ begin return new; end $$;
    create extension if not exists http;
    create policy p on public.profiles for update using (true);
    alter default privileges in schema public grant all on tables to anon;
    do $$ begin execute 'drop table profiles'; end $$;
    select cron.schedule('x', '* * * * *', 'delete from profiles');
    create view test_cart_v as select * from profiles;
    update apps set status = 'x';
    insert into apps (app_id) values ('x');
  `
  const res = classifySchemaSql(sql, { prefix: 'test_cart_', trust: 'internal' })
  assert.equal(res.length, 15)
  for (const r of res) assert.equal(r.severity, 'error', `止まっていない: ${r.text}`)
})

test('S-5: 自分の表への普通の文は通る', () => {
  const sql = `
    create table if not exists test_cart_items (id uuid primary key);
    alter table test_cart_items enable row level security;
    create index if not exists test_cart_items_idx on test_cart_items (id);
    drop policy if exists test_cart_items_select on test_cart_items;
    create policy test_cart_items_select on test_cart_items for select using (true);
    revoke all on test_cart_items from anon, authenticated;
    grant select (id) on test_cart_items to authenticated;
    create or replace function test_cart_touch() returns trigger language plpgsql as $$ begin return new; end $$;
    drop trigger if exists t on test_cart_items;
    create trigger t before update on test_cart_items for each row execute function test_cart_touch();
    insert into test_cart_items (id) values (gen_random_uuid());
    create view test_cart_v with (security_invoker = true) as select * from test_cart_items;
  `
  const res = classifySchemaSql(sql, { prefix: 'test_cart_' })
  for (const r of res) assert.equal(r.severity, 'ok', `${r.text}: ${r.message}`)
  assert.ok(res.every((r) => !r.outside))
})

test('S-5: Storage の置き場づくりは社内なら警告、社外ならエラー', () => {
  const sql = `insert into storage.buckets (id, name, public) values ('b', 'b', false);
    drop policy if exists p on storage.objects;`
  const internal = classifySchemaSql(sql, { prefix: 'test_cart_', trust: 'internal' })
  const external = classifySchemaSql(sql, { prefix: 'test_cart_' })
  assert.deepEqual(internal.map((r) => r.severity), ['warning', 'warning'])
  assert.deepEqual(external.map((r) => r.severity), ['error', 'error'])
  assert.ok(internal.every((r) => r.outside))
})

function warnRules(dir, opts) {
  try {
    return validateCartridge(dir, opts).issues.filter((i) => i.severity === 'warning').map((i) => i.rule)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('C 高9: @appharbor/sdk から関数を読むと error（型だけ・@/sdk は通る）', () => {
  assert.deepEqual(rules(makeCart({ code: `import { requireApp } from '@appharbor/sdk'` })), ['import:sdk-package'])
  assert.deepEqual(rules(makeCart({ code: `import { createBrowserSupabase } from '@appharbor/sdk/client'` })), ['import:sdk-package'])
  assert.deepEqual(rules(makeCart({ code: `import type { Actor } from '@appharbor/sdk'\nimport type { AppContext } from '@appharbor/sdk/types'\nimport { requireApp } from '@/sdk'` })), [])
})

test('C ⑧: manifest.appharbor が無くても通る', () => {
  assert.deepEqual(rules(makeCart({ manifest: { appharbor: undefined } })), [])
})

test('C 中9・⑨: GRANT が無い／auth.jwt() の決まりは警告、標準形は警告なし', () => {
  const w = warnRules(makeCart({}))
  assert.ok(w.includes('schema:grant'), w.join(','))
  assert.ok(w.includes('schema:policy-jwt'), w.join(','))
  const ok = warnRules(makeCart({ sql: `
    create table if not exists test_cart_items (id uuid primary key, organization_id uuid not null);
    alter table test_cart_items enable row level security;
    revoke all on test_cart_items from anon, authenticated;
    grant select, insert, update, delete on test_cart_items to authenticated;
    create policy test_cart_items_select on test_cart_items for select to authenticated
      using (organization_id in (select organization_id from profiles where id = auth.uid()));
  ` }))
  assert.ok(!ok.includes('schema:grant') && !ok.includes('schema:policy-jwt'), ok.join(','))
})

test('C 中6: navigation の minRole は警告', () => {
  const w = warnRules(makeCart({ manifest: { navigation: [{ label: '管理', path: 'admin', minRole: 'admin' }] } }))
  assert.ok(w.includes('manifest:min-role'), w.join(','))
})

test('C 中8: 約束ごとの写しを4つ作る', async () => {
  const { buildContractFiles } = await import('./contract.mjs')
  const { version, files } = buildContractFiles()
  assert.match(version, /^\d+\.\d+\.\d+$/)
  assert.deepEqual(Object.keys(files).sort(), ['PLATFORM.md', 'RULES.md', 'SDK-API.ts', 'SDK-TYPES.ts'])
  assert.ok(files['RULES.md'].includes("from '@/sdk'"))
  assert.ok(!files['RULES.md'].includes('auth.jwt()'))
})
