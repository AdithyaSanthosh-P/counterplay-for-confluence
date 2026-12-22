/**
 * Writes the JSON form of the seed designs in models/*.ts: models/<id>/page.adf.json, failing.json, fixed.json and
 * variant-<model id>.json, plus models/payment/proposal.json, the cards the sample proposes beside v0 (ADR-012), and
 * models/payment-new-key/{page.adf,design,control}.json, the second attack's pattern.
 * expected.json is written by `npm run models:expected` from the engine (scripts/models-verify.ts). Run with `npm run models:build`.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { seedDesigns } from '../models'
import { adfPage } from '../models/kit'
import { payment } from '../models/payment'
import { newKeyPattern } from '../models/newkey'

const json = (x: unknown) => `${JSON.stringify(x, null, 2)}\n`

/** Repo-relative path → file content. */
export function renderModels(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const d of seedDesigns) {
    out[`models/${d.id}/page.adf.json`] = json(adfPage(d.page))
    out[`models/${d.id}/failing.json`] = json(d.failing)
    out[`models/${d.id}/fixed.json`] = json(d.fixed)
    for (const v of d.variants ?? []) out[`models/${d.id}/variant-${v.id}.json`] = json(v)
  }
  out['models/payment/proposal.json'] = json(payment.proposal)
  const nk = newKeyPattern
  out[`models/${nk.id}/page.adf.json`] = json(adfPage(nk.page))
  out[`models/${nk.id}/design.json`] = json(nk.design)
  out[`models/${nk.id}/control.json`] = json(nk.control)
  return out
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  const root = fileURLToPath(new URL('..', import.meta.url))
  for (const [path, content] of Object.entries(renderModels())) {
    mkdirSync(dirname(`${root}${path}`), { recursive: true })
    writeFileSync(`${root}${path}`, content)
  }
  console.log(`wrote ${seedDesigns.length} seed designs`)
}
