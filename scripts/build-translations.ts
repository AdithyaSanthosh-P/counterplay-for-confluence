/**
 * Kill test 2 (T-203): writes test/blind/translations/blind-NN.json from the card sets in test/blind/translations/src/.
 * Each card set must validate with no errors. Run with `npm run translations:build [blind-NN ...]`.
 */
import { readdirSync, writeFileSync } from 'node:fs'
import type { Model } from '../src/contract'
import { validate } from '../src/engine'

const dir = new URL('../test/blind/translations/', import.meta.url)
const only = process.argv.slice(2)
const ids = readdirSync(new URL('src/', dir))
  .filter((f) => /^blind-\d\d\.ts$/.test(f))
  .map((f) => f.slice(0, -3))
  .filter((id) => only.length === 0 || only.includes(id))

let failed = false
for (const id of ids) {
  const { model } = (await import(new URL(`src/${id}.ts`, dir).href)) as { model: Model }
  const diags = validate(model)
  for (const d of diags) console.log(`${id}: ${d.severity} ${d.code} [${d.cards.join(', ')}] ${d.message}`)
  if (diags.some((d) => d.severity === 'error')) {
    failed = true
    continue
  }
  writeFileSync(new URL(`${id}.json`, dir), `${JSON.stringify(model, null, 2)}\n`)
  console.log(`${id}: written`)
}
process.exit(failed ? 1 : 0)
