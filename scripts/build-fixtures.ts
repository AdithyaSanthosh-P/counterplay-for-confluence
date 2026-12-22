/**
 * Writes the JSON form of the TypeScript fixtures, for consumers that cannot import TypeScript
 * (the UI's development data layer, the oracle). Run with `npm run fixtures:build`.
 * The contract test fails when the JSON on disk is out of date.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { modelFixtures, paymentPageSentences } from '../fixtures/models/payment'
import { resultFixtures } from '../fixtures/results'
import { trapFixtures } from '../fixtures/models/trap'

const json = (x: unknown) => `${JSON.stringify(x, null, 2)}\n`

/** Repo-relative path → file content. */
export function renderFixtures(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, model] of Object.entries({ ...modelFixtures, ...trapFixtures })) out[`fixtures/models/${name}.json`] = json(model)
  for (const [name, f] of Object.entries(resultFixtures)) {
    out[`fixtures/results/${name}.json`] = json({
      model: f.model.id,
      result: f.result,
    })
  }
  const [sends, charges, paid, timeout, network, once, complete, ...fix] = paymentPageSentences
  out['fixtures/pages/payment-retry.md'] = [
    '# Payment retry design',
    '',
    [sends, charges, paid].join(' '),
    '',
    [timeout, network].join(' '),
    '',
    '## Requirements',
    '',
    [once, complete].join(' '),
    '',
    '## Proposed fix',
    '',
    fix.join(' '),
    '',
  ].join('\n')
  // The same page as Atlassian Document Format, the body Confluence returns; one sentence is bold, to carry a mark.
  const text = (t: string, marks?: { type: string }[]) => ({ type: 'text', text: t, ...(marks ? { marks } : {}) })
  const heading = (level: number, t: string) => ({ type: 'heading', attrs: { level }, content: [text(t)] })
  const paragraph = (...content: object[]) => ({ type: 'paragraph', content })
  out['fixtures/pages/payment-retry.adf.json'] = json({
    type: 'doc',
    version: 1,
    content: [
      heading(1, 'Payment retry design'),
      paragraph(text(`${sends} `), text(charges!, [{ type: 'strong' }]), text(` ${paid}`)),
      paragraph(text([timeout, network].join(' '))),
      heading(2, 'Requirements'),
      paragraph(text([once, complete].join(' '))),
      heading(2, 'Proposed fix'),
      paragraph(text(fix.join(' '))),
    ],
  })
  return out
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  const root = fileURLToPath(new URL('..', import.meta.url))
  for (const [path, content] of Object.entries(renderFixtures())) {
    const file = `${root}${path}`
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, content)
    console.log(`wrote ${path}`)
  }
}
