/**
 * db/schema.sql を「文」ごとに分けて、触ってよい相手かを判定する部品（S-5）。
 *
 * カートリッジの schema.sql は本体の supabase/migrations/ に写され、main に入ると
 * 本番DBに管理者の権限で当たる。以前の検査は「自分の表に RLS があるか」しか
 * 見ておらず、他の表への ALTER/DROP/GRANT・SECURITY DEFINER の関数・拡張・
 * Storage の置き場づくりなどが素通りしていた。
 *
 * ここでは書いてよい文の種類を絞り、相手が「自分の頭（prefix）の付いたもの」
 * かどうかを確かめる。一覧に無い種類の文はエラー。
 *
 * Storage の置き場づくり（storage.buckets への INSERT・storage.objects の決まり）
 * だけは、社内（trust: internal）のカートリッジでは警告どまり、社外ではエラー。
 * （2026-12-13 とりさん決定。資材チェッカー・巡視ナビがまだ使っているため）
 *
 * classifySchemaSql の結果は Studio の移行（Stage 2→3）でも使う：
 * outside: true の文（自分の表の外に触る文）は移行で実行しない。
 */

/**
 * SQL を文に分ける。'…' "…" $tag$…$tag$ とコメントの中の ; では切らない。
 * @returns {Array<{ text: string, start: number, line: number }>}
 */
export function splitSqlStatements(sql) {
  const out = []
  let buf = ''
  let start = -1
  let i = 0
  const n = sql.length
  const push = () => {
    const text = buf.trim()
    if (text) out.push({ text, start, line: sql.slice(0, start).split('\n').length })
    buf = ''; start = -1
  }
  while (i < n) {
    const c = sql[i]
    const d = sql[i + 1]
    if (c === '-' && d === '-') { // 行コメント
      while (i < n && sql[i] !== '\n') i++
      buf += ' '
      continue
    }
    if (c === '/' && d === '*') { // ブロックコメント
      const end = sql.indexOf('*/', i + 2)
      i = end === -1 ? n : end + 2
      buf += ' '
      continue
    }
    if (start === -1 && !/\s/.test(c)) start = i
    if (c === "'" || c === '"') {
      let j = i + 1
      while (j < n) {
        if (sql[j] === c && sql[j + 1] === c) { j += 2; continue }
        if (sql[j] === c) break
        j++
      }
      buf += sql.slice(i, j + 1); i = j + 1
      continue
    }
    if (c === '$') {
      const m = sql.slice(i).match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/)
      if (m) {
        const tag = m[0]
        const end = sql.indexOf(tag, i + tag.length)
        const stop = end === -1 ? n : end + tag.length
        buf += sql.slice(i, stop); i = stop
        continue
      }
    }
    if (c === ';') { push(); i++; continue }
    buf += c; i++
  }
  push()
  return out
}

/** 名前の引用符と public. を外して小文字に。ほかのスキーマ名はそのまま残す */
function normName(raw) {
  const s = raw.trim().replace(/"/g, '').toLowerCase()
  return s.startsWith('public.') ? { name: s.slice(7), schema: 'public' }
    : s.includes('.') ? { name: s.split('.').slice(1).join('.'), schema: s.split('.')[0] }
    : { name: s, schema: null }
}

const IDENT = String.raw`(?:"[^"]+"|[A-Za-z_][\w$]*)(?:\s*\.\s*(?:"[^"]+"|[A-Za-z_][\w$]*))?`

/**
 * @param {string} sql コメント付きのままの schema.sql 全文
 * @param {{ prefix: string, trust?: 'internal'|'external' }} ctx prefix は "xxx_"（末尾 _ 付き）
 * @returns {Array<{ line: number, kind: string, text: string, severity: 'ok'|'warning'|'error',
 *                   outside: boolean, explicitPublic: boolean, rule?: string, message?: string }>}
 */
export function classifySchemaSql(sql, ctx) {
  const prefix = ctx.prefix.toLowerCase()
  const internal = ctx.trust === 'internal'
  const own = (n) => n.schema === null || n.schema === 'public' ? n.name.startsWith(prefix) : false
  const results = []

  for (const st of splitSqlStatements(sql)) {
    const text = st.text
    const flat = text.replace(/\s+/g, ' ')
    const low = flat.toLowerCase()
    const r = { line: st.line, kind: 'unknown', text: flat.slice(0, 160), severity: 'ok', outside: false, explicitPublic: /\bpublic\s*\./i.test(text) }
    const fail = (rule, message) => { r.severity = 'error'; r.outside = true; r.rule = rule; r.message = message }
    const notOwn = (what, n) => fail('schema:foreign-object',
      `${what} の相手 "${n.schema ? n.schema + '.' : ''}${n.name}" が自分の頭（${prefix}）の付いたものではありません。` +
      'カートリッジの schema.sql は自分の表だけを作り・変えられます。')
    const storage = (message) => {
      r.kind = 'storage'; r.outside = true; r.rule = 'schema:storage'
      r.severity = internal ? 'warning' : 'error'
      r.message = message + (internal
        ? '（社内のカートリッジなので警告どまり。置き場はいずれ本体側で作る形に移します）'
        : '（社外のカートリッジは Storage の置き場を自分で作れません）')
    }
    const m = (re) => low.match(re) ?? flat.match(new RegExp(re.source, 'i'))
    let mm

    if ((mm = flat.match(new RegExp(String.raw`^create\s+(?:(?:global\s+|local\s+)?(?:temp|temporary|unlogged)\s+)?table\s+(?:if\s+not\s+exists\s+)?(${IDENT})`, 'i')))) {
      r.kind = 'create-table'
      const n = normName(mm[1]); if (!own(n)) notOwn('CREATE TABLE', n)
    } else if ((mm = flat.match(new RegExp(String.raw`^alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(${IDENT})(.*)$`, 'i')))) {
      r.kind = 'alter-table'
      const n = normName(mm[1])
      if (!own(n)) notOwn('ALTER TABLE', n)
      else if (/\bdisable\s+row\s+level\s+security\b|\bno\s+force\s+row\s+level\s+security\b/i.test(mm[2])) {
        fail('schema:rls-disabled', 'RLS を外す ALTER TABLE は書けません。')
      } else if (/\bowner\s+to\b|\bset\s+schema\b/i.test(mm[2])) {
        fail('schema:alter-owner', '表の持ち主・置き場所（スキーマ）を変える ALTER TABLE は書けません。')
      }
    } else if ((mm = flat.match(new RegExp(String.raw`^create\s+(?:unique\s+)?index\s+(?:concurrently\s+)?(?:if\s+not\s+exists\s+)?(?:${IDENT}\s+)?on\s+(?:only\s+)?(${IDENT})`, 'i')))) {
      r.kind = 'create-index'
      const n = normName(mm[1]); if (!own(n)) notOwn('CREATE INDEX', n)
    } else if ((mm = flat.match(new RegExp(String.raw`^drop\s+index\s+(?:concurrently\s+)?(?:if\s+exists\s+)?(${IDENT})`, 'i')))) {
      r.kind = 'drop-index'
      const n = normName(mm[1]); if (!own(n) && !n.name.includes(prefix)) notOwn('DROP INDEX', n)
    } else if ((mm = flat.match(/^drop\s+table\s+(?:if\s+exists\s+)?(.+?)(?:\s+(?:cascade|restrict))?$/i))) {
      r.kind = 'drop-table'
      for (const part of mm[1].split(',')) { const n = normName(part); if (!own(n)) { notOwn('DROP TABLE', n); break } }
    } else if ((mm = flat.match(new RegExp(String.raw`^(create|drop|alter)\s+policy\s+(?:if\s+exists\s+)?(?:"[^"]+"|[\w$]+)\s+on\s+(${IDENT})`, 'i')))) {
      r.kind = `${mm[1].toLowerCase()}-policy`
      const n = normName(mm[2])
      if (n.schema === 'storage') storage('Storage（ファイル置き場）の決まりを schema.sql で作り・消しています。')
      else if (!own(n)) notOwn(`${mm[1].toUpperCase()} POLICY`, n)
    } else if ((mm = flat.match(new RegExp(String.raw`^create\s+(?:or\s+replace\s+)?(?:constraint\s+)?trigger\s+(?:"[^"]+"|[\w$]+)\s+.*?\bon\s+(${IDENT})`, 'i')))) {
      r.kind = 'create-trigger'
      const n = normName(mm[1]); if (!own(n)) notOwn('CREATE TRIGGER', n)
    } else if ((mm = flat.match(new RegExp(String.raw`^drop\s+trigger\s+(?:if\s+exists\s+)?(?:"[^"]+"|[\w$]+)\s+on\s+(${IDENT})`, 'i')))) {
      r.kind = 'drop-trigger'
      const n = normName(mm[1]); if (!own(n)) notOwn('DROP TRIGGER', n)
    } else if ((mm = flat.match(new RegExp(String.raw`^create\s+(?:or\s+replace\s+)?(function|procedure)\s+(${IDENT})`, 'i')))) {
      r.kind = 'create-function'
      const n = normName(mm[2])
      // 本文（$$…$$）の外だけを見て SECURITY DEFINER を探す
      const outsideBody = text.replace(/\$([A-Za-z_]\w*)?\$[\s\S]*?\$\1\$/g, ' ')
      if (!own(n)) {
        fail('schema:foreign-function', `関数 "${n.schema ? n.schema + '.' : ''}${n.name}" の名前に自分の頭（${prefix}）が付いていません。` +
          'ホストや他のカートリッジの同名の関数を上書きしてしまうため、頭を付けてください。')
      } else if (/\bsecurity\s+definer\b/i.test(outsideBody)) {
        fail('schema:security-definer', `関数 "${n.name}" が SECURITY DEFINER（作った人の権限で動く）になっています。` +
          '呼んだ人の権限を越えて表に触れるため、カートリッジでは使えません。')
      }
    } else if ((mm = flat.match(new RegExp(String.raw`^drop\s+(function|procedure)\s+(?:if\s+exists\s+)?(${IDENT})`, 'i')))) {
      r.kind = 'drop-function'
      const n = normName(mm[2]); if (!own(n)) notOwn('DROP FUNCTION', n)
    } else if ((mm = flat.match(/^(grant|revoke)\s+(.+?)\s+on\s+(.+?)\s+(to|from)\s+(.+)$/i))) {
      r.kind = mm[1].toLowerCase()
      const target = mm[3].trim()
      const roles = mm[5].toLowerCase()
      if (/^(schema|database|all\s|tablespace|language|foreign|large|type\s|domain\s)/i.test(target)) {
        fail('schema:grant-scope', `${mm[1].toUpperCase()} の相手（${target}）が表ではありません。カートリッジが権限を変えてよいのは自分の表だけです。`)
      } else {
        const names = target.replace(/^(table|sequence|function)\s+/i, '').split(',').map((s) => normName(s.replace(/\(.*$/, '')))
        const bad = names.find((n) => !own(n))
        if (bad) notOwn(mm[1].toUpperCase(), bad)
        else if (r.kind === 'grant' && /\b(anon|public)\b/.test(roles)) {
          fail('schema:grant-anon', 'ログインしていない人（anon / public）に権限を渡す GRANT は書けません。')
        }
      }
    } else if ((mm = flat.match(new RegExp(String.raw`^insert\s+into\s+(${IDENT})`, 'i')))) {
      r.kind = 'insert'
      const n = normName(mm[1])
      if (n.schema === 'storage') storage('Storage（ファイル置き場）の置き場を schema.sql で作っています。')
      else if (!own(n)) notOwn('INSERT', n)
    } else if ((mm = flat.match(new RegExp(String.raw`^(update|delete\s+from)\s+(?:only\s+)?(${IDENT})`, 'i')))) {
      r.kind = mm[1].toLowerCase().startsWith('update') ? 'update' : 'delete'
      const n = normName(mm[2]); if (!own(n)) notOwn(mm[1].toUpperCase(), n)
    } else if ((mm = flat.match(new RegExp(String.raw`^create\s+(?:or\s+replace\s+)?(?:materialized\s+)?view\s+(?:if\s+not\s+exists\s+)?(${IDENT})`, 'i')))) {
      r.kind = 'create-view'
      const n = normName(mm[1])
      if (!own(n)) notOwn('CREATE VIEW', n)
      else if (!/security_invoker\s*=\s*(true|on)/i.test(flat)) {
        fail('schema:view-invoker', `ビュー "${n.name}" に with (security_invoker = true) がありません。付けないと RLS を素通りします。`)
      }
    } else if ((mm = flat.match(new RegExp(String.raw`^create\s+(?:sequence|type)\s+(?:if\s+not\s+exists\s+)?(${IDENT})`, 'i')))) {
      r.kind = 'create-type'
      const n = normName(mm[1]); if (!own(n)) notOwn('CREATE SEQUENCE/TYPE', n)
    } else if (/^comment\s+on\s/i.test(flat)) {
      r.kind = 'comment'
    } else if ((mm = flat.match(new RegExp(String.raw`^alter\s+publication\s+supabase_realtime\s+add\s+table\s+(.+)$`, 'i')))) {
      r.kind = 'realtime'
      for (const part of mm[1].split(',')) { const n = normName(part); if (!own(n)) { notOwn('ALTER PUBLICATION', n); break } }
    } else if (/^(begin|commit)$/i.test(flat)) {
      r.kind = 'transaction'
    } else if (/^do\s/i.test(flat)) {
      r.kind = 'do'
      const body = flat.toLowerCase()
      const onlyStorage = /\bstorage\.(buckets|objects)\b/.test(body) &&
        !/\b(grant|revoke|alter\s+(table|role|default)|security\s+definer|create\s+(extension|schema|role|function)|execute\s)\b/.test(body)
      if (onlyStorage) storage('DO ブロックの中で Storage（ファイル置き場）の置き場・決まりを作っています。')
      else fail('schema:do-block', 'DO ブロックの中は検査できないため、カートリッジの schema.sql では使えません。')
    } else {
      const head = (m(/^\s*(\w+(?:\s+\w+)?)/) ?? [])[1] ?? flat.slice(0, 20)
      r.kind = 'other'
      fail('schema:statement-not-allowed',
        `カートリッジの schema.sql で使えない種類の文です（${head.toUpperCase()} …）。` +
        '使えるのは自分の表の CREATE/ALTER/DROP TABLE・INDEX・POLICY・TRIGGER・FUNCTION、自分の表への GRANT/REVOKE・INSERT など。')
    }
    results.push(r)
  }
  return results
}
