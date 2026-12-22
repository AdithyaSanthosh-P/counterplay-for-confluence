/** The reveal script of kill test 2 (scripts/killtest-2.ts), on made-up sealed answers in a temp folder. */
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { paymentV0 } from '../../fixtures/models/payment'
import { compare, failed, formatComparison, killtest2, readDesigns, sealMismatches, type Outcome, type Sealed } from '../../scripts/killtest-2'

const outcome = (check: string, violatedSentences: string[] = []): Outcome => ({ check, violated: violatedSentences.map((_, i) => `r${i}`), violatedSentences, solve: {} })
const sealed = (verdict: 'VIOLATED' | 'HOLDS', requirement = ''): Sealed => ({ verdict, requirement, noStrategy: false })

const dirs: string[] = []
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'killtest2-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('compare', () => {
  it('fills the confusion table, counts correct verdicts and lists false safes', () => {
    const s: Record<string, Sealed> = {
      'blind-01': sealed('VIOLATED', 'Never twice.'),
      'blind-02': sealed('VIOLATED', 'Never twice.'),
      'blind-03': sealed('VIOLATED', 'Never twice.'),
      'blind-04': sealed('HOLDS'),
      'blind-05': sealed('HOLDS'),
      'blind-06': sealed('VIOLATED', 'Never twice.'),
    }
    const o: Record<string, Outcome> = {
      'blind-01': outcome('VIOLATED', ['Never  twice. ']),
      'blind-02': outcome('HOLDS'),
      'blind-03': outcome('UNKNOWN'),
      'blind-04': outcome('HOLDS'),
      'blind-05': outcome('VIOLATED', ['Other.']),
      // blind-06 has no translation: counted as UNKNOWN, a miss
    }
    const c = compare(o, s)
    expect(c.confusion).toEqual({ VIOLATED: { VIOLATED: 1, HOLDS: 1, UNKNOWN: 2 }, HOLDS: { VIOLATED: 1, HOLDS: 1, UNKNOWN: 0 } })
    expect(c.correct).toBe(2)
    expect(c.total).toBe(6)
    expect(c.falseSafes).toEqual(['blind-02'])
    expect(c.rows.find((r) => r.id === 'blind-01')!.requirementMatches).toBe(true)
    expect(failed(c)).toBe(true)
    const text = formatComparison(c)
    expect(text).toContain('FALSE SAFE: expected VIOLATED, engine said HOLDS: blind-02')
    expect(text).toContain('Correct verdicts: 2 of 6')
    expect(text).toContain('KILL TEST 2: FAILED')
  })

  it('passes at 12 correct with no false safe, and fails at 11', () => {
    const s: Record<string, Sealed> = {}
    const o: Record<string, Outcome> = {}
    for (let i = 1; i <= 15; i++) {
      const id = `blind-${String(i).padStart(2, '0')}`
      s[id] = sealed(i <= 10 ? 'VIOLATED' : 'HOLDS', i <= 10 ? 'R.' : '')
      o[id] = i <= 12 ? outcome(i <= 10 ? 'VIOLATED' : 'HOLDS', ['R.']) : i <= 14 ? outcome('VIOLATED') : outcome('UNKNOWN')
    }
    const pass = compare(o, s)
    expect([pass.correct, pass.falseSafes.length, failed(pass)]).toEqual([12, 0, false])
    o['blind-12'] = outcome('UNKNOWN')
    const fail = compare(o, s)
    expect([fail.correct, failed(fail)]).toEqual([11, true])
  })
})

describe('files', () => {
  it('reads blind-NN.json only and detects a sealed file that does not match the manifest', () => {
    const d = temp()
    const a = `${JSON.stringify(sealed('HOLDS'))}\n`
    writeFileSync(join(d, 'blind-01.json'), a)
    writeFileSync(join(d, 'blind-02.json'), `${JSON.stringify(sealed('VIOLATED', 'X.'))}\n`)
    writeFileSync(join(d, 'notes.json'), '{}')
    expect(Object.keys(readDesigns(d))).toEqual(['blind-01', 'blind-02'])
    const digest = (s: string) => createHash('sha256').update(s).digest('hex')
    expect(sealMismatches(d, { 'blind-01': digest(a) })).toEqual([])
    expect(sealMismatches(d, { 'blind-01': digest(a), 'blind-02': digest('tampered'), 'blind-03': digest(a) })).toEqual(['blind-02', 'blind-03'])
  })

  it('without sealed answers prints the engine verdicts and exits 0; with them it compares', () => {
    const root = temp()
    const translations = join(root, 'translations')
    mkdirSync(translations)
    writeFileSync(join(translations, 'blind-01.json'), JSON.stringify(paymentV0))
    const sealedDir = join(root, 'sealed')
    const manifest = join(root, 'seal.json')

    const own = killtest2({ translationsDir: translations, sealedDir, sealManifest: manifest })
    expect(own.code).toBe(0)
    expect(own.text).toContain('sealed answers not present')
    expect(own.text).toMatch(/blind-01 {2}check VIOLATED/)

    mkdirSync(sealedDir)
    const answer = `${JSON.stringify({ verdict: 'VIOLATED', requirement: 'A customer must never be charged more than once.', noStrategy: true })}\n`
    writeFileSync(join(sealedDir, 'blind-01.json'), answer)
    writeFileSync(manifest, JSON.stringify({ 'blind-01': createHash('sha256').update(readFileSync(join(sealedDir, 'blind-01.json'))).digest('hex') }))
    const r = killtest2({ translationsDir: translations, sealedDir, sealManifest: manifest })
    expect(r.text).toContain('Seal verified')
    expect(r.text).toContain('requirement: same sentence')
    expect(r.text).toContain('Correct verdicts: 1 of 1')
    expect(r.code).toBe(1) // 1 correct is below the pass mark of 12

    writeFileSync(join(sealedDir, 'blind-01.json'), answer.replace('true', 'false'))
    expect(killtest2({ translationsDir: translations, sealedDir, sealManifest: manifest }).text).toContain('SEAL MISMATCH')
  })
})
