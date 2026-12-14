/**
 * カートリッジのコードが「何を import しているか」を調べる部品（S-3）。
 *
 * 以前は `getAdminSupabase(` という文字の並びを探すだけだったため、
 * 別名 import・動的 import・require・相対パスでホストの内部を読む・
 * @supabase/supabase-js に環境変数のキーを渡す、といった書き方ですり抜けられた。
 *
 * ここでは「import してよい先の一覧（allowlist）」方式に切り替える：
 *   - 一覧に無い先を import したらエラー
 *   - 動的 import / require の引数が文字列でなければエラー（検査できないため）
 *   - 相対 import がカートリッジのフォルダの外に出たらエラー
 * そのうえで dataAccess: "scoped"（マスターキー禁止）のカートリッジには
 *   - getAdminSupabase という名前がコードに出たらエラー（呼び出し・別名 import とも）
 *   - SDK の名前空間 import（import * as x / export * / require / import()）はエラー
 *     （x['getAdmin' + 'Supabase'] のように名前を組み立てて呼べてしまうため）
 *   - process.env を読んだらエラー（NODE_ENV だけは可）
 *
 * 静的な検査なので完全ではない（fetch で外へ送る等は見ない）。根本は scoped の
 * カートリッジにマスターキーが物理的に届かない仕切り。docs は README の「検査の限界」。
 */

/** カートリッジが import してよい SDK の入口 */
export const SDK_SPECIFIERS = new Set([
  '@/sdk', '@/sdk/client',
  '@appharbor/sdk', '@appharbor/sdk/client', '@appharbor/sdk/types',
])

/**
 * 型だけなら読み込んでよい SDK の入口（v0.7.0〜）。
 * 本体は `@/sdk` しかつないでいないため、ここから関数を読むと本番では
 * SDK の見本（呼ぶと throw する）につながる。`/types` は型しか無いので対象外。
 */
export const SDK_PACKAGE_SPECIFIERS = new Set(['@appharbor/sdk', '@appharbor/sdk/client'])

/**
 * ホスト（本体・Studio）の両方が同梱している npm パッケージ。
 * ホスト固有の追加は validateCartridge の opts.allowedPackages で渡す。
 */
export const DEFAULT_ALLOWED_PACKAGES = [
  'react', 'react-dom', 'next',
  'lucide-react', 'clsx', 'tailwind-merge', 'class-variance-authority',
  'xlsx', 'recharts', '@base-ui/react',
]

/** Node 標準のうち、使ってよいもの（ファイル・プロセス・通信を直接触るものは除く） */
export const ALLOWED_NODE_BUILTINS = new Set([
  'crypto', 'path', 'url', 'util', 'buffer', 'events', 'querystring',
  'zlib', 'stream', 'string_decoder', 'assert', 'assert/strict',
  // tests/ の受け入れテスト用
  'test',
])

/**
 * JS/TS のコメントを空白に置き換える（行番号を保つため改行は残す）。
 * 文字列・テンプレート文字列の中の // や /* はコメント扱いしない。
 * 正規表現リテラルは厳密に扱わない（誤検知は「コメントを消し損ねる」側に倒れるだけ）。
 */
export function stripJsComments(code, { blankStrings = false } = {}) {
  let out = ''
  let i = 0
  const n = code.length
  let state = 'code' // code | sq | dq | tpl | line | block
  while (i < n) {
    const c = code[i]
    const d = code[i + 1]
    if (state === 'code') {
      if (c === '/' && d === '/') { state = 'line'; out += '  '; i += 2; continue }
      if (c === '/' && d === '*') { state = 'block'; out += '  '; i += 2; continue }
      if (c === "'") state = 'sq'
      else if (c === '"') state = 'dq'
      else if (c === '`') state = 'tpl'
      out += c; i++; continue
    }
    if (state === 'line') {
      if (c === '\n') { state = 'code'; out += c } else out += ' '
      i++; continue
    }
    if (state === 'block') {
      if (c === '*' && d === '/') { state = 'code'; out += '  '; i += 2; continue }
      out += c === '\n' ? '\n' : ' '
      i++; continue
    }
    // 文字列の中（blankStrings なら中身を空白にする。長さと改行は保つ）
    const keep = (ch) => (!blankStrings || ch === '\n' ? ch : ' ')
    if (c === '\\') { out += keep(c) + (d === undefined ? '' : keep(d)); i += 2; continue }
    if ((state === 'sq' && c === "'") || (state === 'dq' && c === '"') || (state === 'tpl' && c === '`')) { state = 'code'; out += c; i++; continue }
    if ((state === 'sq' || state === 'dq') && c === '\n') state = 'code' // 閉じ忘れの保険
    out += keep(c); i++
  }
  return out
}

const lineOf = (code, index) => code.slice(0, index).split('\n').length

/**
 * import 先を全部集める。
 * @returns {Array<{ spec: string | null, kind: 'static'|'export'|'dynamic'|'require', typeOnly: boolean, namespace: boolean, line: number }>}
 *   spec が null のものは「引数が文字列ではない」動的 import / require
 */
export function collectImports(rawCode) {
  // 文の形は「文字列の中身を空白にした版」で探し（文字列の中の import を拾わないため）、
  // 読み込み先の文字は同じ位置の「コメントだけ消した版」から読む（長さが同じなので位置が揃う）
  const code = stripJsComments(rawCode)
  const shape = stripJsComments(rawCode, { blankStrings: true })
  const found = []
  const specAt = (m, g) => code.slice(m.indices[g][0], m.indices[g][1])
  const at = (m) => lineOf(code, m.index + m[1].length)

  // import ... from 'x' / import type ... from 'x'
  for (const m of shape.matchAll(/(^|[^\w$.])import\s+(type\s+)?([^'"`;()]*?)\s*from\s*(['"])([^'"]*)\4/dg)) {
    const clause = m[3] ?? ''
    found.push({
      spec: specAt(m, 5), kind: 'static',
      typeOnly: !!m[2] || isAllTypeSpecifiers(clause),
      namespace: /\*\s*as\s+[\w$]+/.test(clause), line: at(m),
    })
  }
  // import 'x'（副作用だけの import）
  for (const m of shape.matchAll(/(^|[^\w$.])import\s*(['"])([^'"]*)\2/dg)) {
    found.push({ spec: specAt(m, 3), kind: 'static', typeOnly: false, namespace: false, line: at(m) })
  }
  // export ... from 'x' / export * from 'x'
  for (const m of shape.matchAll(/(^|[^\w$.])export\s+(type\s+)?(\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s*from\s*(['"])([^'"]*)\4/dg)) {
    found.push({ spec: specAt(m, 5), kind: 'export', typeOnly: !!m[2], namespace: m[3].startsWith('*'), line: at(m) })
  }
  // import(...) / require(...)
  for (const m of shape.matchAll(/(^|[^\w$.])(import|require)\s*\(\s*/g)) {
    const from = m.index + m[0].length
    const restShape = shape.slice(from)
    const lit = restShape.match(/^(['"`])([^'"`]*)\1\s*\)/)
    // テンプレート文字列に ${} があれば中身が組み立て式なので「文字列ではない」扱い
    const raw = lit ? code.slice(from + 1, from + 1 + lit[2].length) : null
    const spec = raw !== null && !(lit[1] === '`' && raw.includes('${')) ? raw : null
    found.push({
      spec, kind: m[2] === 'import' ? 'dynamic' : 'require', typeOnly: false,
      // 動的 import / require は名前空間ごと受け取るので namespace 扱い
      namespace: true, line: at(m),
    })
  }
  return found
}

/** `{ type A, type B }` のように全部が type 指定なら true */
function isAllTypeSpecifiers(clause) {
  const m = clause.match(/^\s*\{([^}]*)\}\s*$/)
  if (!m) return false
  const parts = m[1].split(',').map((p) => p.trim()).filter(Boolean)
  return parts.length > 0 && parts.every((p) => p.startsWith('type '))
}

/** パッケージ名（@scope/name か name）を取り出す */
function packageName(spec) {
  const parts = spec.split('/')
  return spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
}

/**
 * 1つの import 先を判定する。
 * @returns {{ ok: true } | { ok: false, rule: string, message: string }}
 */
export function checkImportSpec(imp, ctx) {
  const { spec } = imp
  if (spec === null) {
    return {
      ok: false, rule: 'import:dynamic',
      message: `${imp.kind === 'require' ? 'require' : 'import()'} の引数が文字列ではありません。` +
        '読み込み先を検査できないので、文字列で直接書いてください。',
    }
  }
  for (const prefix of ctx.forbiddenImportPrefixes) {
    if (spec.startsWith(prefix)) {
      return { ok: false, rule: 'forbidden-import', message: `禁止 import: ${spec}（本体/Studio に依存しています。@/sdk 経由に置き換えてください）` }
    }
  }
  if (spec.startsWith('.')) {
    const target = ctx.resolve(spec)
    if (!ctx.isInside(target)) {
      return { ok: false, rule: 'import:outside', message: `相対 import がカートリッジのフォルダの外を指しています: ${spec}` }
    }
    return { ok: true }
  }
  if (SDK_PACKAGE_SPECIFIERS.has(spec) && !imp.typeOnly) {
    return {
      ok: false, rule: 'import:sdk-package',
      message: `${spec} から関数を読み込んでいます。本番（AppHarbor 本体）ではここが中身の無い見本につながり、` +
        `ビルドは通るのに動かすと必ず落ちます。${spec.endsWith('/client') ? '@/sdk/client' : '@/sdk'} から読み込んでください` +
        '（型だけなら `import type` で書けば通ります）。',
    }
  }
  if (SDK_SPECIFIERS.has(spec)) return { ok: true }
  if (spec.startsWith('@/')) {
    return { ok: false, rule: 'forbidden-import', message: `禁止 import: ${spec}（ホストの内部です。@/sdk か @/sdk/client を使ってください）` }
  }
  const bare = spec.startsWith('node:') ? spec.slice(5) : spec
  if (ALLOWED_NODE_BUILTINS.has(bare)) return { ok: true }
  const pkg = packageName(spec)
  if (pkg.startsWith('@supabase/')) {
    if (imp.typeOnly) return { ok: true }
    return {
      ok: false, rule: 'import:supabase-direct',
      message: `${spec} を直接 import しています。DB には @/sdk の createServerSupabase / createBrowserSupabase を使ってください` +
        '（型だけなら `import type` で書けば通ります）。',
    }
  }
  if (ctx.allowedPackages.has(pkg)) return { ok: true }
  return {
    ok: false, rule: 'import:not-allowed',
    message: `import してよい先の一覧に無いパッケージです: ${spec}。` +
      'ホスト（本体・Studio）に同梱されていないと本番で動きません。必要ならホスト側への追加を先に相談してください。',
  }
}

/**
 * dataAccess: "scoped"（マスターキー禁止）のカートリッジだけに効く検査。
 * @returns {Array<{ line: number, rule: string, spec: string, message: string }>}
 */
export function findScopedViolations(rawCode, imports) {
  const code = stripJsComments(rawCode)
  const out = []
  for (const m of code.matchAll(/\bgetAdminSupabase\b/g)) {
    out.push({
      line: lineOf(code, m.index), rule: 'data-access', spec: 'getAdminSupabase',
      message:
        'getAdminSupabase は manifest.dataAccess が "privileged" のカートリッジでのみ使用できます' +
        '（このカートリッジは未指定 = "scoped"）。組織の壁を通る createServerSupabase に置き換えるか、' +
        '社内・信頼済み作者であれば manifest.json に "dataAccess": "privileged" を明記してください。',
    })
  }
  for (const imp of imports) {
    if (imp.namespace && imp.spec && SDK_SPECIFIERS.has(imp.spec) && !imp.typeOnly) {
      out.push({
        line: imp.line, rule: 'data-access', spec: imp.spec,
        message: `SDK を名前空間ごと読み込んでいます（${imp.kind === 'static' ? 'import * as' : imp.kind}）。` +
          'scoped のカートリッジでは、使う関数を名前で import してください（マスターキーの関数を名前を組み立てて呼べるため）。',
      })
    }
  }
  for (const m of code.matchAll(/\bprocess\s*\.\s*env\b(?!\s*\.\s*NODE_ENV\b)/g)) {
    out.push({
      line: lineOf(code, m.index), rule: 'scoped:env', spec: 'process.env',
      message: 'scoped のカートリッジは process.env を読めません（NODE_ENV を除く）。鍵や接続先はホストが持ちます。',
    })
  }
  return out
}

/** 相対 import の解決と「カートリッジの中か」の判定を作る（validate.mjs から使う） */
export function makeResolver(dir, file, { resolve, dirname, sep }) {
  const root = resolve(dir)
  const base = dirname(resolve(file))
  return {
    resolve: (spec) => resolve(base, spec),
    isInside: (target) => target === root || target.startsWith(root + sep),
  }
}
