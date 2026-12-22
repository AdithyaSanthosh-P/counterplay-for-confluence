/**
 * T-103: the published numbers of every seed design. `npm run models:expected` writes models/<id>/expected.json from
 * the engine; `npm run models:verify` runs the engine and the oracle on every model and compares both with those files
 * (the oracle on everything but state counts, which are the engine's own). Any mismatch exits non-zero.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import type { AttackResult, CheckResult, Model, SolveResult } from '../src/contract'
import { ENGINE_VERSION, engine } from '../src/engine'
import { newKeyPattern, seedDesigns } from '../models'

interface Impl {
  check(m: Model): CheckResult
  solve(m: Model, actor: string): SolveResult
  attack(m: Model): AttackResult
}

export interface Summary {
  role: string
  check: { verdict: string; states?: number; requirements: { id: string; status: string; traceLength?: number }[] }
  solve?: { actor: string; verdict: string }[]
  attack?: { verdict: string; smallest?: string; smallestLength?: number; attacks: { id: string; verdict: string }[] }
}

/** Every model of every seed design and pattern, by design id, with its role. */
export function seedModels(): { design: string; role: string; model: Model }[] {
  const out: { design: string; role: string; model: Model }[] = []
  for (const d of seedDesigns) {
    out.push({ design: d.id, role: 'failing', model: d.failing }, { design: d.id, role: 'fixed', model: d.fixed })
    for (const v of d.variants ?? []) out.push({ design: d.id, role: 'variant', model: v })
  }
  out.push({ design: newKeyPattern.id, role: 'design', model: newKeyPattern.design }, { design: newKeyPattern.id, role: 'control', model: newKeyPattern.control })
  return out
}

/** What a design states: check always; solve for each actor that owns a decision; attack when check holds. */
export function summarize(impl: Impl, role: string, model: Model, withStates: boolean): Summary {
  const c = impl.check(model)
  const out: Summary = {
    role,
    check: {
      verdict: c.verdict,
      ...(withStates ? { states: c.stats.states } : {}),
      requirements: c.requirements.map((q) => ({ id: q.id, status: q.status, ...(q.trace ? { traceLength: q.trace.steps.length } : {}) })),
    },
  }
  const deciders = model.actors.map((a) => a.id).filter((a) => model.decisions.some((x) => x.actor === a))
  if (deciders.length) out.solve = deciders.map((actor) => ({ actor, verdict: impl.solve(model, actor).verdict }))
  if (c.verdict === 'HOLDS') {
    const a = impl.attack(model)
    const smallest = a.attacks.find((x) => x.id === a.smallest)
    out.attack = {
      verdict: a.verdict,
      ...(a.smallest ? { smallest: a.smallest, smallestLength: smallest?.trace?.steps.length } : {}),
      attacks: a.attacks.map((x) => ({ id: x.id, verdict: x.verdict })),
    }
  }
  return out
}

export interface Expected {
  engine: string
  models: Record<string, Summary>
}

export function expectedFromEngine(): Record<string, Expected> {
  const out: Record<string, Expected> = {}
  for (const { design, role, model } of seedModels()) {
    out[design] ??= { engine: ENGINE_VERSION, models: {} }
    out[design]!.models[model.id] = summarize(engine, role, model, true)
  }
  return out
}

const fileOf = (design: string) => new URL(`../models/${design}/expected.json`, import.meta.url)
export const readExpected = (design: string): Expected => JSON.parse(readFileSync(fileOf(design), 'utf8')) as Expected
const json = (x: unknown) => `${JSON.stringify(x, null, 2)}\n`
const withoutStates = (s: Summary): Summary => ({ ...s, check: { ...s.check, states: undefined } })

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain && process.argv.includes('--write')) {
  for (const [design, expected] of Object.entries(expectedFromEngine())) writeFileSync(fileOf(design), json(expected))
  console.log('wrote expected.json from the engine for', Object.keys(expectedFromEngine()).join(', '))
} else if (isMain) {
  let bad = 0
  for (const { design, role, model } of seedModels()) {
    const want = readExpected(design).models[model.id]
    const e = JSON.stringify(summarize(engine, role, model, true))
    const o = JSON.stringify(withoutStates(summarize(oracle as unknown as Impl, role, model, false)))
    const okE = e === JSON.stringify(want)
    const okO = want !== undefined && o === JSON.stringify(withoutStates(want))
    if (!okE || !okO) bad++
    console.log(`${okE && okO ? 'ok      ' : 'MISMATCH'} ${design} ${model.id} (${role}): engine ${okE ? 'agrees' : e}; oracle ${okO ? 'agrees' : o}`)
  }
  console.log(bad ? `${bad} models disagree with expected.json` : 'every model: engine and oracle agree with expected.json')
  if (bad) process.exitCode = 1
}

import * as oracle from '../oracle'
