# @appharbor/sdk

AppHarbor カートリッジ開発用 SDK の **契約（インターフェース・型定義）** パッケージ。

カートリッジのコードは **`@/sdk` / `@/sdk/client` から** import する（本体・Studio の両方がここをつないでいる）。

```ts
import { requireApp, createServerSupabase, type Actor } from '@/sdk'
import { createBrowserSupabase } from '@/sdk/client'
```

> ⚠ `@appharbor/sdk` から関数を import しない。Studio では動くが、本番（AppHarbor 本体）では
> このパッケージの見本（呼ぶと throw する）につながり、**ビルドは通るのに動かすと落ちる**（検査で error）。
> このパッケージを依存に入れるのは、型の補完・検査（`/kit`）・約束ごとの写し（`/contract`）のため。

---

## 役割

このパッケージは **型と関数シグネチャだけ** を提供します。
実際の実装はホスト環境が提供します:

| ホスト | 実装 |
|---|---|
| **AppHarbor Studio**（カートリッジ開発環境） | PGlite + Cookie ベースのモック実装 |
| **AppHarbor Studio (Vercel デプロイ版)** | 本番 Supabase の `studio` スキーマ実装 |
| **AppHarbor 本番** | 本番 Supabase の `public` スキーマ実装 |

カートリッジは `@/sdk` だけを意識すれば、3 環境すべてで同じコードが動きます。

---

## インストール

```json
{
  "dependencies": {
    "@appharbor/sdk": "github:Tori-Take/appharbor-sdk#v0.7.0"
  }
}
```

必ずタグで固定する（`#main` にしない）。単独で型の検査をするときは `tsconfig.json` で
`"@/sdk": ["./node_modules/@appharbor/sdk/src/index.ts"]`・`"@/sdk/client": ["./node_modules/@appharbor/sdk/src/client.ts"]` をつなぐ。

---

## 公開 API

### サーバーサイド (`@/sdk`)

| 関数 | 用途 |
|---|---|
| `requireApp(slug, appId, gate?)` | カートリッジページの認証 + ロールチェック（弾くときは本体では 404） |
| `requireActor(slug, minRole?)` | 組織メンバー認証（API ルート向け） |
| `getAppRole(args)` | 特定ユーザーのアプリ内ロール取得 |
| `createServerSupabase()` | **ふつうはこれ**。ログイン中の人の権限で動く（RLS が効く）。**`await` 必須**（忘れると本番だけで落ちる） |
| `notify(input)` | 組織・部署・個人へのお知らせ |
| `getAdminSupabase()` | マスターキー（RLS を素通り）。`manifest.json` に `"dataAccess": "privileged"` を書いたカートだけ（社内・信頼済み作者向けの例外） |

### ブラウザサイド (`@/sdk/client`)

| 関数 | 用途 |
|---|---|
| `createBrowserSupabase()` | クライアントコンポーネント用 Supabase クライアント |
| `<BackToAppHarbor />` | 全画面アプリで「本体に戻る」導線（manifest `fullscreen: true` 時は必須） |

### 型 (`@/sdk`、または `import type` で `@appharbor/sdk/types`)

```ts
import type {
  Actor,                  // ユーザーコンテキスト
  AppContext,             // requireApp の戻り値
  OrgRole,                // 'member' | 'dept-admin' | 'org-admin'
  RequireActorResult,     // requireActor の戻り値
  GetAppRoleArgs,         // getAppRole の引数

  // テーブル行の型（読み取り用）
  OrganizationRow,
  ProfileRow,
  DepartmentRow,
  AppRow,

  // manifest.json
  CartridgeManifest,
  CartridgePermission,
  CartridgeNavItem,
} from '@/sdk'
```

---

## 使い方

### Server Action

```ts
'use server'
import { requireApp, createServerSupabase } from '@/sdk'

export async function createItemAction(slug: string, formData: FormData) {
  const ctx = await requireApp(slug, 'my-cartridge')
  const supabase = await createServerSupabase()

  await supabase.from('my_items').insert({
    organization_id: ctx.actor.organizationId,
    name: formData.get('name'),
  })
}
```

### サーバーコンポーネント

```tsx
import { requireApp, createServerSupabase } from '@/sdk'

export default async function Page({ params }: {
  params: Promise<{ slug: string }>
}) {
  const { slug } = await params
  const ctx = await requireApp(slug, 'my-cartridge')
  const supabase = await createServerSupabase()

  const { data } = await supabase
    .from('my_items')
    .select('*')
    .eq('organization_id', ctx.actor.organizationId)

  return <div>{/* ... */}</div>
}
```

### クライアントコンポーネント

```tsx
'use client'
import { useState } from 'react'
import { createBrowserSupabase } from '@/sdk/client'

export function UploadButton() {
  const supabase = createBrowserSupabase()
  // ...
}
```

### 全画面表示（任意）

`manifest.json` に `fullscreen: true` を指定すると、本体の chrome（ヘッダー / サイドバー / ボトムナビ）を隠して全画面表示します。全画面では本体メニューが出ないため、`@/sdk/client` の `<BackToAppHarbor />` を最低 1 箇所必ず置いてください（Studio の規約チェックで必須）。

```tsx
'use client'
import { BackToAppHarbor } from '@/sdk/client'

export default function Page() {
  return (
    <main>
      <BackToAppHarbor />
      {/* ゲーム本体など */}
    </main>
  )
}
```

---

## 約束ごとの写し（`.appharbor/`）

カートリッジに置く参照用の4ファイル（`PLATFORM.md`・`RULES.md`・`SDK-API.ts`・`SDK-TYPES.ts`）は、この SDK から作る。
正本は `contract/RULES.md` と `src/`。手で直さない。

```bash
node node_modules/@appharbor/sdk/scripts/write-contract.mjs <カートのフォルダ>
```

プログラムからは `import { writeContract } from '@appharbor/sdk/contract'`（Studio の新規作成が使う）。

---

## カートリッジ検査（`@appharbor/sdk/kit`）

本体と Studio が共通で使う検査エンジン。`validateCartridge(dir, opts)` がエラー・警告の一覧を返す。

```js
import { validateCartridge } from '@appharbor/sdk/kit'
const r = validateCartridge('cartridges/my-cart', {
  forbiddenImportPrefixes: ['@/lib/auth/'],  // ホストの内部
  allowedPackages: ['zod'],                  // ホスト固有の、import してよいパッケージ
  trust: 'internal',                         // 省略時は 'external'（厳しい側）
})
```

### v0.6.0 で足した検査（セキュリティ点検 S-3・S-5）

- **import は一覧方式**：SDK の入口・カートリッジの中への相対 import・ホスト同梱のパッケージ
  （`DEFAULT_ALLOWED_PACKAGES` ＋ `allowedPackages`）・安全な Node 標準（`ALLOWED_NODE_BUILTINS`）だけ。
  動的 import / require の引数が文字列でないもの、フォルダの外への相対 import、
  `@supabase/*` の直接 import（`import type` は可）はエラー
- **scoped（マスターキー禁止）**：`getAdminSupabase` という名前（別名 import も）・SDK の名前空間 import・
  `process.env`（`NODE_ENV` を除く）はエラー
- **schema.sql は文ごと**（`classifySchemaSql`）：自分の頭（prefix）の付いたものへの
  CREATE/ALTER/DROP・GRANT/REVOKE・INSERT 等だけ。ほかの表への変更・RLS を外す・SECURITY DEFINER・
  頭の無い関数名・anon への GRANT・拡張・既定の権限・DO ブロック・一覧に無い文はエラー。
  Storage の置き場づくりは `trust: 'internal'` なら警告、それ以外はエラー

### v0.7.0 で足した検査（作る仕組みをそろえる C）

- `@appharbor/sdk` / `@appharbor/sdk/client` から関数を import すると **error**（`import:sdk-package`）。`@/sdk` を使う
- `schema.sql` の表に `REVOKE … FROM anon` と `GRANT … TO authenticated`（または service_role）が無ければ警告（`schema:grant`）
- RLS がログイン証（`auth.jwt()`）の会社を見ていたら警告（`schema:policy-jwt`）。標準は
  `organization_id in (select organization_id from profiles where id = auth.uid())`
- `navigation[].minRole` は効かないので警告（`manifest:min-role`）
- manifest の `appharbor`（`sdkVersion` / `minPlatformVersion`）は廃止。無くてもエラーにしない

### 検査の限界

静的な検査なので、`fetch` で外へ送る・実行時に組み立てた値で振る舞いを変える、などは見ない。
scoped のカートリッジを本当に守るのは、マスターキーが物理的に届かない仕切り（別プロセス・別の環境変数）。
検査はその手前の網。

---

## 注意

- このパッケージを直接実行しても**動きません**（スタブが throw します）。
- ホスト環境（Studio / AppHarbor）に組み込まれて初めて動作します。
- カートリッジ開発時の **TypeScript 型補完用** として利用してください。

---

## 関連リポジトリ

- [Tori-Take/cartridge-template](https://github.com/Tori-Take/cartridge-template) — カートリッジ雛形
- [Tori-Take/cart-patrol-navi](https://github.com/Tori-Take/cart-patrol-navi) — 実用カートリッジ例
- [Tori-Take/AppHarborStudio](https://github.com/Tori-Take/AppHarborStudio) — Studio （実装提供側）

---

## ライセンス

MIT
