/** The engine output fingerprint (npm run engine:fingerprint): hashing, the line format, the comparison, determinism. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { paymentV0 } from '../../../fixtures/models/payment'
import { compare, corpus, parse, REFERENCE, render, resultsOf, stableJson, type Entry } from './fingerprint'

const e = (key: string, summary: string, hash: string): Entry => ({ key, summary, hash })

describe('engine fingerprint', () => {
  it('hashes values, not key order: keys sorted, undefined properties dropped', () => {
    expect(stableJson({ b: 1, a: { d: undefined, c: [2, { y: 1, x: 0 }] } })).toBe('{"a":{"c":[2,{"x":0,"y":1}]},"b":1}')
    expect(stableJson({ a: 1, b: 2 })).toBe(stableJson({ b: 2, a: 1 }))
  })

  it('render and parse round-trip, and parse ignores lines that are not results (npm banners)', () => {
    const entries = [e('m check', 'HOLDS states=3', '0123456789abcdef'), e('m solve a', 'STRATEGY_EXISTS', 'fedcba9876543210')]
    const text = render(entries)
    expect(parse(`\n> counterplay@0.0.0 engine:fingerprint\n> tsx run.ts\n\n${text}`)).toEqual({ entries, total: parse(text).total })
    expect(parse(text).total).toMatch(/^[0-9a-f]{16}$/)
    expect(render(entries)).toBe(text)
  })

  it('compare reports every changed, added and removed result, and nothing when the output is the same', () => {
    const ref = [e('m check', 'HOLDS', '1111111111111111'), e('m solve a', 'NO_STRATEGY', '2222222222222222'), e('gone attack', 'SURVIVED', '3333333333333333')]
    expect(compare(ref, ref)).toEqual([])
    const now = [e('m check', 'VIOLATED', '4444444444444444'), e('m solve a', 'NO_STRATEGY', '2222222222222222'), e('new check', 'HOLDS', '5555555555555555')]
    expect(compare(ref, now)).toEqual(['changed m check: was HOLDS, now VIOLATED', 'removed gone attack (was SURVIVED)', 'added new check: HOLDS'])
    expect(compare([ref[0]!], [e('m check', 'HOLDS', '9999999999999999')])).toEqual(['changed m check: HOLDS (same summary; traces, captions or other fields differ)'])
  })

  it('covers check, solve, replay of every trace and attack where check holds, and gives the same lines twice', () => {
    const once = resultsOf([{ name: 'v0', model: paymentV0 }])
    expect(once.map((x) => x.key)).toEqual(['v0 check', 'v0 replay check oneCharge', 'v0 replay check paid', 'v0 solve client', 'v0 replay solve client 0', 'v0 replay solve client 1'])
    expect(once.every((x) => !x.key.includes('replay') || x.summary === 'REPRODUCED')).toBe(true)
    expect(once[0]!.summary).toMatch(/^VIOLATED states=\d+ steps=\d+ oneCharge=VIOLATED\/8 paid=VIOLATED\/\d+$/)
    expect(once[1]!.summary).toBe('REPRODUCED')
    expect(resultsOf([{ name: 'v0', model: paymentV0 }])).toEqual(once)
  })

  it('the corpus is fixtures/models, every models/ design and the seed models opened up, by unique name', () => {
    const names = corpus().map((c) => c.name)
    expect(new Set(names).size).toBe(names.length)
    expect(names).toContain('fixtures/payment-retry-v0')
    expect(names).toContain('models/payment-new-key/control')
    expect(names).toContain('opened/rollout/fixed')
    expect(names.filter((n) => n.startsWith('fixtures/'))).toHaveLength(7)
    expect(names.filter((n) => n.startsWith('opened/'))).toHaveLength(10)
  })

  it('the committed reference is well formed: its last line is the hash of its result lines', () => {
    const ref = parse(readFileSync(REFERENCE, 'utf8'))
    expect(ref.entries.length).toBeGreaterThan(100)
    expect(ref.total).toBe(parse(render(ref.entries)).total)
  })
})
