# AppHarbor マルチテナント設計の鉄則

AppHarbor は B2B マルチテナント SaaS プラットフォームです。
**カートリッジを書く前に必ず読んでください**。

> この文書の正本は `@appharbor/sdk` の `contract/RULES.md` です。カートリッジの `.appharbor/` は
> `node node_modules/@appharbor/sdk/scripts/write-contract.mjs <カートのフォルダ>` で作り直せます
> （手で直さない）。

## 必須ルール

### 0. import は `@/sdk` と `@/sdk/client` から

```ts
import { requireApp, createServerSupabase } from '@/sdk'
import { createBrowserSupabase } from '@/sdk/client'
```

`@appharbor/sdk` から関数を読み込まない。Studio では動くが、**本番（AppHarbor 本体）では中身の無い見本に
つながり、ビルドは通るのに動かすと必ず落ちる**（検査で error）。型だけなら `import type` で可。

### 1. 全テーブルに `organization_id` カラム

```sql
create table if not exists <prefix>_items (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  -- ... その他のカラム
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
```

### 2. 表の鍵（RLS と GRANT）は「まず全部閉じて、要るものだけ開ける」

```sql
alter table <prefix>_items enable row level security;
revoke all on <prefix>_items from anon, authenticated;
grant select, insert, update, delete on <prefix>_items to authenticated;
grant select, insert, update, delete on <prefix>_items to service_role;

-- 読む: 同じ会社の行だけ
create policy <prefix>_items_select on <prefix>_items
  for select to authenticated using (
    organization_id in (select organization_id from profiles where id = auth.uid())
  );
-- 足す・直す・消す: 自分の行だけ（organization_id … and created_by = auth.uid()）
-- 全体は db/schema.sql の見本を参照
```

- `for all`（同じ会社なら何でもできる）は使わない。同じ会社の人がブラウザから他人の行を書き換え・削除できてしまう
- 全部サーバー（getAdminSupabase）で読み書きする作りなら `using (false) with check (false)` の「サーバーだけ」にする

⚠ **`current_setting('app.*')` 系の独自セッション変数 RLS は使わない**。
AppHarbor 本番では permission denied になる (Studio では気づかない)。

### 3. 全クエリで `organization_id` を絞り込む

```ts
const ctx = await requireApp(slug, '<cartridge-id>')
const supabase = await createServerSupabase()   // await を忘れると本番だけで落ちる

// ✅ 正しい
await supabase.from('<prefix>_items')
  .select('*')
  .eq('organization_id', ctx.actor.organizationId)

// ❌ ダメ — テナント越境
await supabase.from('<prefix>_items').select('*')
```

`createServerSupabase()` は RLS ポリシー（ルール2）が実際に効くクライアント。
`.eq('organization_id', ...)` のコード側の絞り込みと合わせて二重の壁になる。

### 4. `manifest.json` の `tables` 配列に作成したテーブル名を全部書く

これを忘れると AppHarbor 本番の「DB セットアップ」が機能しない。

- `appharbor`（`sdkVersion` / `minPlatformVersion`）の欄は**書かない**（v0.7.0 で廃止。どこも読んでいない）
- `navigation[].minRole` は**効かない**（メニューは全員に見える）。隠したい画面は
  `requireApp(slug, '<id>', (role) => role === 'admin')` のようにページ側で確かめる

### 5. `updated_at` の自動更新トリガを付ける

```sql
create trigger <prefix>_items_updated_at
  before update on <prefix>_items
  for each row execute function update_updated_at();
```

### 6. `getAdminSupabase()`（マスターキー）は使わない

`manifest.json` の既定は `"dataAccess": "scoped"`。この状態で `getAdminSupabase()`
（RLS を素通りする管理者権限クライアント）を使うと install 時にエラーになる。
常に `createServerSupabase()` を使うこと。

管理者権限が本当に必要な特殊な操作（他組織をまたぐ集計等）に限り、
`manifest.json` に `"dataAccess": "privileged"` を明記すれば使える。
ただしこれは社内・信頼済み作者向けの例外であり、既定にしないこと。

### 7. `db/seed/` と `tests/scenarios.md` を用意する

- `db/seed/typical.sql` — ふつうの状態（動作確認用に数件のデータ）
- `db/seed/empty.sql` — まっさらな状態（初回起動の見た目確認用）
- `db/seed/edge.sql` — 極端な状態。**別組織のデータを必ず含める**
  （「他組織のデータが見えないこと」を検証するため）
- `tests/scenarios.md` — 受け入れ基準のチェックリスト。★印（組織またぎ）は削らない

Studio の厳格モード（RLS を実際に評価するモード）と組み合わせて、
AI がシード投入→画面確認→SQL直接検証のループを自分で回せるようにするための土台。

## 共通テーブル (定義しない)

以下のテーブルは AppHarbor が提供する。カートリッジで再定義してはいけない:

- `organizations` — 組織
- `profiles` — ユーザープロフィール (auth.users への外部キー)
- `departments` — 部署ツリー
- `apps` — インストール済みアプリ
- `auth.users` — Supabase 認証ユーザー
- `storage.objects` — ファイル保存

## アクター情報

`requireApp` の戻り値で取れる:

```ts
const ctx = await requireApp(slug, '<cartridge-id>')
ctx.actor.id              // profiles.id
ctx.actor.organizationId  // 所属組織 ID
ctx.actor.departmentId    // 所属部署 ID (任意)
ctx.actor.actorName       // 表示名
ctx.actor.email           // メール
ctx.role                  // アプリ内ロール ('viewer' / 'admin' 等)
```

## 本番に出す（固定タグだけ）

1. カートのリポジトリで `manifest.json` の `version` を上げて main に入れる
2. その版のタグ（例 `v0.2.0`）を打つ
3. AppHarbor 本体の `cartridges-registry.yaml` の `ref:`（タグ）と `commit:`（そのタグの40桁）を上げる PR を作る
4. PR の検査が通り、マージされたときだけ本番に入る

カートの main に push しただけでは本番は変わらない。DB の変更（schema.sql）があるときは、
本体の `supabase/migrations/` にも同じ中身のファイルを足す（本体の main に入ると本番 DB に自動で当たる）。
