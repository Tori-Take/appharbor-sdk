/**
 * カートリッジに配る「約束ごとの写し」（`.appharbor/`）を SDK から作る（v0.7.0〜）。
 *
 * 以前は Studio が新規作成のときに手書きの文で作り、スキルは「最新のカートの写し」を
 * 手で差し替えていたため、カートごとに古さがばらばらだった（0.1.1 / 0.4.0 / 無し）。
 * 正本はこの SDK の contract/ と src/ に置き、ここから機械的に作る。
 *
 * 作るもの（すべて参照専用。ビルドには使われない）:
 *   PLATFORM.md   … SDK の README の写し
 *   RULES.md      … contract/RULES.md の写し（設計の鉄則）
 *   SDK-API.ts    … src/index.ts と src/client.ts の写し（関数の形）
 *   SDK-TYPES.ts  … src/types.ts の写し（型）
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const SDK_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

function sdkVersion(root) {
  return JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8')).version
}

/**
 * `.appharbor/` の4ファイルの中身を返す（書き込まない）。
 * @returns {{ version: string, files: Record<string, string> }}
 */
export function buildContractFiles(root = SDK_ROOT) {
  const v = sdkVersion(root)
  const read = (...p) => readFileSync(join(root, ...p), 'utf-8').replace(/\r\n/g, '\n')
  const note = (what) =>
    `@appharbor/sdk@${v} の${what}の写し（参照専用・ビルドには使われない）。\n` +
    ' * 手で直さない。作り直すには: node node_modules/@appharbor/sdk/scripts/write-contract.mjs <カートのフォルダ>'
  return {
    version: v,
    files: {
      'PLATFORM.md':
        `<!--\n  @appharbor/sdk@${v} の README の写し（参照専用）。\n` +
        '  手で直さない。作り直すには: node node_modules/@appharbor/sdk/scripts/write-contract.mjs <カートのフォルダ>\n-->\n\n' +
        read('README.md'),
      'RULES.md':
        `<!-- @appharbor/sdk@${v} の contract/RULES.md の写し。手で直さない -->\n\n` + read('contract', 'RULES.md'),
      'SDK-API.ts':
        `/**\n * ${note('関数の形')}\n */\n\n` +
        "// ========== サーバーサイド（import は '@/sdk'） ==========\n\n" + read('src', 'index.ts').trim() +
        "\n\n// ========== ブラウザサイド（import は '@/sdk/client'） ==========\n\n" + read('src', 'client.ts').trim() + '\n',
      'SDK-TYPES.ts':
        `/**\n * ${note('型')}\n */\n\n` + read('src', 'types.ts'),
    },
  }
}

/**
 * `<cartridgeDir>/.appharbor/` に4ファイルを書く。
 * @returns {{ version: string, written: string[] }}
 */
export function writeContract(cartridgeDir, root = SDK_ROOT) {
  const { version, files } = buildContractFiles(root)
  const out = join(cartridgeDir, '.appharbor')
  mkdirSync(out, { recursive: true })
  const written = []
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(out, name), body, 'utf-8')
    written.push(join(out, name))
  }
  return { version, written }
}
