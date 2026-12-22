/**
 * Kill test 2 reveal (T-203): `npm run killtest:2`.
 *
 * Runs the engine on every translation in test/blind/translations/blind-NN.json: check, and solve for each actor that
 * owns a decision. If test/blind/sealed/ exists, verifies each sealed file against test/blind/seal.json (when present),
 * compares verdicts by design id, prints a confusion table and the false safes (expected VIOLATED, engine HOLDS), and
 * exits 1 on any false safe, any seal mismatch or fewer than 12 correct verdicts. UNKNOWN is a miss.
 * Without test/blind/sealed/ it prints 'sealed answers not present' and the engine's own verdicts.
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DEFAULT_LIMITS, type Model } from '../src/contract'
import { engine } from '../src/engine'
import { collapseWhitespace } from '../src/shared/anchor'

export const PASS_MARK = 12
const DESIGN = /^blind-\d\d\.json$/

export interface Sealed {
  verdict: 'VIOLATED' | 'HOLDS'
  /** The sentence of the requirement that breaks, verbatim; empty for HOLDS. */
  requirement: string
  noStrategy: boolean
}

export interface Outcome {
  check: string
  /** Ids of the violated requirements. */
  violated: string[]
  /** The sentences the violated requirement cards quote. */
  violatedSentences: string[]
  solve: Record<string, string>
  unknown?: string
}

/** The engine on one card set: check, and solve for each actor that owns a decision. */
export function runDesign(model: Model): Outcome {
  const limits = DEFAULT_LIMITS.consumer
  const c = engine.check(model, limits)
  const violated = c.requirements.filter((r) => r.status === 'VIOLATED').map((r) => r.id)
  const violatedSentences = model.requirements.filter((r) => violated.includes(r.id)).flatMap((r) => (r.source ?? []).map((s) => s.quote))
  const solve: Record<string, string> = {}
  for (const a of model.actors) if (model.decisions.some((d) => d.actor === a.id)) solve[a.id] = engine.solve(model, a.id, limits).verdict
  return { check: c.verdict, violated, violatedSentences, solve, ...(c.unknown ? { unknown: c.unknown.code } : {}) }
}

/** The JSON files `blind-NN.json` of a folder, by design id. */
export function readDesigns<T>(dir: string): Record<string, T> {
  const out: Record<string, T> = {}
  for (const f of readdirSync(dir).filter((x) => DESIGN.test(x)).sort()) out[f.slice(0, -5)] = JSON.parse(readFileSync(join(dir, f), 'utf8')) as T
  return out
}

/** Design ids whose sealed file is missing or does not hash to the digest in the seal manifest. */
export function sealMismatches(sealedDir: string, manifest: Record<string, string>): string[] {
  const bad: string[] = []
  for (const [id, digest] of Object.entries(manifest)) {
    const file = join(sealedDir, `${id}.json`)
    if (!existsSync(file) || createHash('sha256').update(readFileSync(file)).digest('hex') !== digest) bad.push(id)
  }
  return bad
}

const ENGINE_VERDICTS = ['VIOLATED', 'HOLDS', 'UNKNOWN'] as const
const sameSentence = (a: string, b: string) => collapseWhitespace(a).trim() === collapseWhitespace(b).trim()

export interface Row {
  id: string
  expected: 'VIOLATED' | 'HOLDS'
  engine: string
  correct: boolean
  /** For an expected VIOLATED: the engine reports the sealed requirement sentence as violated. */
  requirementMatches?: boolean
  noStrategy: boolean
  solve: Record<string, string>
}

export interface Comparison {
  rows: Row[]
  /** confusion[expected][engine verdict]; a design with no translation counts under UNKNOWN. */
  confusion: Record<'VIOLATED' | 'HOLDS', Record<(typeof ENGINE_VERDICTS)[number], number>>
  correct: number
  total: number
  falseSafes: string[]
}

export function compare(outcomes: Record<string, Outcome>, sealed: Record<string, Sealed>): Comparison {
  const confusion = { VIOLATED: { VIOLATED: 0, HOLDS: 0, UNKNOWN: 0 }, HOLDS: { VIOLATED: 0, HOLDS: 0, UNKNOWN: 0 } }
  const rows: Row[] = []
  for (const id of Object.keys(sealed).sort()) {
    const s = sealed[id]!
    const o = outcomes[id]
    const verdict = o?.check ?? 'MISSING'
    const bucket = verdict === 'VIOLATED' || verdict === 'HOLDS' ? verdict : 'UNKNOWN'
    confusion[s.verdict][bucket] += 1
    rows.push({
      id,
      expected: s.verdict,
      engine: verdict,
      correct: verdict === s.verdict,
      ...(s.verdict === 'VIOLATED' && o ? { requirementMatches: o.violatedSentences.some((q) => sameSentence(q, s.requirement)) } : {}),
      noStrategy: s.noStrategy,
      solve: o?.solve ?? {},
    })
  }
  return {
    rows,
    confusion,
    correct: rows.filter((r) => r.correct).length,
    total: rows.length,
    falseSafes: rows.filter((r) => r.expected === 'VIOLATED' && r.engine === 'HOLDS').map((r) => r.id),
  }
}

export function failed(c: Comparison): boolean {
  return c.falseSafes.length > 0 || c.correct < PASS_MARK
}

const solveText = (s: Record<string, string>) => Object.entries(s).map(([a, v]) => `${a}: ${v}`).join(', ') || '-'

export function formatComparison(c: Comparison): string {
  const lines: string[] = []
  lines.push('Confusion table (rows: expected; columns: engine)', '')
  lines.push(`${'expected'.padEnd(10)}${ENGINE_VERDICTS.map((v) => v.padStart(10)).join('')}`)
  for (const e of ['VIOLATED', 'HOLDS'] as const) lines.push(`${e.padEnd(10)}${ENGINE_VERDICTS.map((v) => String(c.confusion[e][v]).padStart(10)).join('')}`)
  lines.push('', 'Per design')
  for (const r of c.rows) {
    const req = r.requirementMatches === undefined ? '' : r.requirementMatches ? '  requirement: same sentence' : '  requirement: DIFFERENT sentence'
    lines.push(`  ${r.id}  expected ${r.expected.padEnd(8)}  engine ${r.engine.padEnd(8)}  ${r.correct ? 'correct' : 'MISS   '}${req}  noStrategy expected: ${r.noStrategy}  solve: ${solveText(r.solve)}`)
  }
  lines.push('', `Correct verdicts: ${c.correct} of ${c.total} (pass mark ${PASS_MARK})`)
  if (c.falseSafes.length) {
    lines.push(
      '',
      '!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!',
      `!!! FALSE SAFE: expected VIOLATED, engine said HOLDS: ${c.falseSafes.join(', ')}`,
      '!!! A failing design was reported as safe: the kill test fails.',
      '!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!',
    )
  } else lines.push('False safes: none')
  lines.push('', failed(c) ? 'KILL TEST 2: FAILED' : 'KILL TEST 2: PASSED')
  return lines.join('\n')
}

export function formatOwn(outcomes: Record<string, Outcome>): string {
  const lines = ['sealed answers not present', '', 'Engine verdicts on the translations']
  for (const [id, o] of Object.entries(outcomes))
    lines.push(`  ${id}  check ${o.check.padEnd(8)}  violated: ${o.violated.join(', ') || '-'}  solve: ${solveText(o.solve)}${o.unknown ? `  unknown: ${o.unknown}` : ''}`)
  return lines.join('\n')
}

export interface RunOptions {
  translationsDir: string
  sealedDir: string
  /** Path of the seal manifest; verified only if the file exists. */
  sealManifest: string
}

/** The whole reveal: the text to print and the exit code. */
export function killtest2(opt: RunOptions): { text: string; code: number } {
  const models = readDesigns<Model>(opt.translationsDir)
  const outcomes: Record<string, Outcome> = {}
  for (const [id, m] of Object.entries(models)) outcomes[id] = runDesign(m)
  if (!existsSync(opt.sealedDir)) return { text: formatOwn(outcomes), code: 0 }

  const lines: string[] = []
  let code = 0
  if (existsSync(opt.sealManifest)) {
    const bad = sealMismatches(opt.sealedDir, JSON.parse(readFileSync(opt.sealManifest, 'utf8')) as Record<string, string>)
    if (bad.length) {
      lines.push(`!!! SEAL MISMATCH: these sealed answers do not match ${opt.sealManifest}: ${bad.join(', ')}`, '')
      code = 1
    } else lines.push('Seal verified: every sealed answer matches its digest.', '')
  } else lines.push(`Seal manifest not found (${opt.sealManifest}); sealed answers NOT verified.`, '')

  const c = compare(outcomes, readDesigns<Sealed>(opt.sealedDir))
  lines.push(formatComparison(c))
  return { text: lines.join('\n'), code: failed(c) ? 1 : code }
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  const blind = fileURLToPath(new URL('../test/blind/', import.meta.url))
  const { text, code } = killtest2({ translationsDir: join(blind, 'translations'), sealedDir: join(blind, 'sealed'), sealManifest: join(blind, 'seal.json') })
  console.log(text)
  process.exit(code)
}
