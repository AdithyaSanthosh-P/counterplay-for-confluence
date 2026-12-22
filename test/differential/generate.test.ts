import { Ajv2020 } from 'ajv/dist/2020.js'
import { expect, it } from 'vitest'
import schema from '../../src/contract/model.schema.json'
import { validate } from '../../oracle'
import { generate } from '../../oracle/generate'

it('generates 100 reproducible, structurally distinct, valid models from seed 1', () => {
  const valid = new Ajv2020({ allErrors: true }).compile(schema)
  const models = generate(1, 100)
  expect(models).toHaveLength(100)
  expect(models).toEqual(generate(1, 100))
  expect(generate(2, 1)[0]?.transitions).not.toEqual(models[0]?.transitions)
  expect(new Set(models.map(m => m.id)).size).toBe(100)
  expect(new Set(models.map(({ id, title, ...rest }) => JSON.stringify(rest))).size).toBe(100)
  for (const m of models) {
    expect(valid(m), JSON.stringify(valid.errors)).toBe(true)
    expect(validate(m).filter(d => d.severity === 'error'), m.id).toEqual([])
    expect([2, 3]).toContain(m.actors.length)
    expect([1, 2, 3, 4]).toContain(m.horizon)
    expect([0, 1]).toContain(m.faults.budget)
  }
  expect(new Set(models.map(m => m.actors.length))).toEqual(new Set([2, 3]))
  expect(new Set(models.map(m => m.faults.budget))).toEqual(new Set([0, 1]))
  const decisions = models.filter(m => m.decisions.length > 0).length
  expect(decisions).toBeGreaterThanOrEqual(45)
  expect(decisions).toBeLessThanOrEqual(55)
  for (const kind of ['lose', 'duplicate', 'crash', 'pause'] as const) {
    expect(models.some(m => m.faults.budget && m.faults[kind].length)).toBe(true)
  }
})
