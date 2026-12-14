#!/usr/bin/env node
// カートリッジの .appharbor/（約束ごとの写し）を、この SDK から作り直す。
// 使い方: node node_modules/@appharbor/sdk/scripts/write-contract.mjs <カートのフォルダ>
import { resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { writeContract } from '../kit/contract.mjs'

const target = process.argv[2]
if (!target) {
  console.error('使い方: node write-contract.mjs <カートのフォルダ>')
  process.exit(1)
}
const dir = resolve(target)
if (!existsSync(resolve(dir, 'manifest.json'))) {
  console.error(`manifest.json がありません（カートのフォルダを指定してください）: ${dir}`)
  process.exit(1)
}
const { version, written } = writeContract(dir)
console.log(`@appharbor/sdk@${version} の写しを書きました:`)
for (const f of written) console.log(`  ${f}`)
