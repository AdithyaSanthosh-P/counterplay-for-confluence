import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { check, replay, solve } from '../../oracle'
import type { Model } from '../../src/contract'

interface Answer {
  verdict: 'HOLDS' | 'VIOLATED'
  requirement: string
  reason: string
  noStrategy: boolean
  model: Model
}

const ids = Array.from({ length: 15 }, (_, i) => 'blind-' + String(i + 1).padStart(2, '0'))
const file = (path: string) => new URL(path, import.meta.url)
const bytes = (id: string) => readFileSync(file(`sealed/${id}.json`))
const answer = (id: string): Answer => JSON.parse(bytes(id).toString('utf8'))

describe('T-203 blind designs', () => {
  it('has exactly fifteen pairs and the planned mix', () => {
    expect(readdirSync(file('designs/')).sort()).toEqual(ids.map(id => id + '.md'))
    expect(readdirSync(file('sealed/')).sort()).toEqual(ids.map(id => id + '.json'))
    const answers = ids.map(answer)
    expect(answers.filter(a => a.verdict === 'VIOLATED').length).toBe(10)
    expect(answers.filter(a => a.verdict === 'HOLDS').length).toBe(5)
    expect(answers.filter(a => a.noStrategy).length).toBeGreaterThanOrEqual(2)
  })

  // Keep test names and failure output free of answer data, even before the reveal.
  it.each(ids)('%s agrees with the independent oracle', id => {
    const { verdict, requirement, reason, noStrategy, model } = answer(id)
    const page = readFileSync(file(`designs/${id}.md`), 'utf8').replaceAll('\r\n', '\n')
    expect(page.startsWith(`# ${model.title}\n`)).toBe(true)
    const sentences = page.split('\n## Requirements\n')[1]?.trim().split(/\n+/)
    expect(sentences?.length).toBe(model.requirements.length)
    expect(model.requirements.every((r, i) => r.label === sentences?.[i])).toBe(true)
    expect(typeof reason === 'string' && !!reason.trim() && !/[\r\n]/.test(reason)).toBe(true)

    const result = check(model)
    expect(result.unknown?.code).toBeUndefined()
    expect(result.verdict === verdict).toBe(true)
    const broken = result.requirements.filter(r => r.status === 'VIOLATED')
    expect(broken.length === (verdict === 'HOLDS' ? 0 : 1)).toBe(true)
    const sentence = model.requirements.find(r => r.id === broken[0]?.id)?.label ?? ''
    expect(requirement === sentence).toBe(true)
    for (const { trace, id } of broken) {
      expect(trace && replay(model, trace.steps, id).status === 'REPRODUCED').toBe(true)
    }

    const actors = new Set(model.decisions.map(d => d.actor))
    let dilemma = false
    for (const actor of actors) {
      const solved = solve(model, actor)
      expect(solved.unknown?.code).toBeUndefined()
      if (solved.verdict === 'NO_STRATEGY') {
        expect(solved.proof?.kind === 'dilemma').toBe(true)
        dilemma = true
      }
    }
    expect(noStrategy === dilemma).toBe(true)
  })

  it('matches the SHA-256 seal over the original file bytes', () => {
    const seal = JSON.parse(readFileSync(file('seal.json'), 'utf8'))
    expect(Object.keys(seal).sort()).toEqual(ids)
    for (const id of ids) {
      expect(createHash('sha256').update(bytes(id)).digest('hex'), id).toBe(seal[id])
    }
  })
})
