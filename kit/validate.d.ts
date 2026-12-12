export declare const CARTRIDGE_SPEC_VERSION: '1'

export declare function isValidCartridgeId(id: string): boolean
export declare function idToTablePrefix(id: string): string
export declare function isTableNameValid(
  tableName: string,
  cartridgeId: string,
  tablePrefix?: string,
): boolean

export declare const ALLOWED_DIRS: readonly [
  'routes', 'server', 'components', 'db', 'lifecycle', 'assets', 'tests', 'docs',
]
export type AllowedDir = typeof ALLOWED_DIRS[number]

export type ValidationIssue = {
  severity: 'error' | 'warning'
  file?:    string
  line?:    number
  message:  string
  /** 短い分類ラベル（'forbidden-import' / 'data-access' / 'schema:rls-disabled' 等）。任意。 */
  rule?:    string
  /** 具体的な短い値（import 指定子・テーブル名・ポリシー名等）。UI 表示用。任意。 */
  spec?:    string
}

export type ValidationResult = {
  /** issues に error が 0 件なら true */
  ok:        boolean
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  manifest:  any | null
  issues:    ValidationIssue[]
}

export type ValidateCartridgeOptions = {
  /**
   * ホスト固有の禁止 import プレフィックス（ホストの内部モジュールを
   * カートリッジに import させないためのファイアウォール）。
   * 例: 本体は ['@/lib/auth/', '@/core/', '@/lib/supabase/']、
   *     Studio は ['@/lib/', '@/components/', '@/types/', '@/core/', '@/app/']。
   */
  forbiddenImportPrefixes?: string[]
  /**
   * DEFAULT_ALLOWED_PACKAGES に足す、ホスト固有の「import してよい npm パッケージ名」。
   * 一覧に無いパッケージの import はエラーになる。
   */
  allowedPackages?: string[]
  /**
   * 作者の信頼度。省略時は 'external'（厳しい側）。
   * 'internal' のときだけ schema.sql の Storage の置き場づくりが警告どまりになる。
   */
  trust?: 'internal' | 'external'
}

/** ホスト（本体・Studio）の両方が同梱している、import してよい npm パッケージ */
export declare const DEFAULT_ALLOWED_PACKAGES: readonly string[]
/** import してよい Node 標準モジュール（node: を除いた名前） */
export declare const ALLOWED_NODE_BUILTINS: ReadonlySet<string>

/** JS/TS のコメントを空白に置き換える（行番号は保つ）。blankStrings で文字列の中身も空白に */
export declare function stripJsComments(code: string, opts?: { blankStrings?: boolean }): string

export type CollectedImport = {
  /** 読み込み先。動的 import / require の引数が文字列でないときは null */
  spec:      string | null
  kind:      'static' | 'export' | 'dynamic' | 'require'
  typeOnly:  boolean
  namespace: boolean
  line:      number
}
export declare function collectImports(code: string): CollectedImport[]

export type SqlStatement = { text: string, start: number, line: number }
/** SQL を文に分ける（'…' "…" $$…$$ とコメントの中の ; では切らない） */
export declare function splitSqlStatements(sql: string): SqlStatement[]

export type SchemaStatementResult = {
  line:     number
  /** 'create-table' / 'alter-table' / 'create-policy' / 'insert' / 'storage' / 'do' / 'other' など */
  kind:     string
  /** 文の先頭（表示用に短くしたもの） */
  text:     string
  severity: 'ok' | 'warning' | 'error'
  /** 自分の表の外に触る文なら true（Studio の移行はこれを実行しない） */
  outside:  boolean
  /** public. を明示しているか */
  explicitPublic: boolean
  rule?:    string
  message?: string
}
/**
 * schema.sql を文ごとに判定する。
 * @param ctx.prefix テーブル名の頭（末尾の _ 付き。例 "my_"）
 */
export declare function classifySchemaSql(
  sql: string,
  ctx: { prefix: string, trust?: 'internal' | 'external' },
): SchemaStatementResult[]

export declare function validateCartridge(
  dir:  string,
  opts?: ValidateCartridgeOptions,
): ValidationResult
