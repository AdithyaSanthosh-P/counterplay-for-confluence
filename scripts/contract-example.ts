/**
 * T-001: the worked example of engine-contract section 9, and the history-merging trap, run on both implementations.
 * Prints expected, engine and oracle side by side; exits non-zero on any mismatch. Run with `npm run contract:example`.
 */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import type { AttackResult, CheckResult, Expr, Model, SolveResult, Trace } from '../src/contract'
import { engine } from '../src/engine'
import * as oracle from '../oracle'
import { modelFixtures } from '../fixtures/models/payment'

interface Impl {
  check(m: Model): CheckResult
  solve(m: Model, actor: string): SolveResult
  attack(m: Model): AttackResult
}

const model = (name: string) => modelFixtures[name]!
/** Both trap variants are read from the shared JSON, so both implementations run on the same file. */
const shared = (name: string): Model => JSON.parse(readFileSync(new URL(`../fixtures/models/${name}.json`, import.meta.url), 'utf8')) as Model
const steps = (t?: Trace) => (t ? t.steps.map((s) => (s.transition ? `${s.kind}:${s.transition}` : s.kind)).join(' ') : 'none')
const req = (r: CheckResult, id: string) => r.requirements.find((q) => q.id === id)
const eqTests = (e: Expr): string[] =>
  'op' in e && e.op === 'and' ? e.args.flatMap(eqTests) : 'op' in e && e.op === 'eq' && 'var' in e.args[0] && 'lit' in e.args[1] ? [`${e.args[0].var}=${e.args[1].lit}`] : []

/** CR-008 (section 4 notes, section 6): a standalone env transition that changes nothing is not a step; a toggle still loops. */
function envLoop(id: string, toggles: boolean): Model {
  const card = (cid: string) => ({ id: cid, label: cid, status: 'confirmed' as const })
  return {
    schema: 'counterplay.model/1',
    id,
    title: id,
    horizon: 2,
    params: [],
    actors: [card('a')],
    vars: [{ ...card('x'), scope: 'a', type: { kind: 'bool' }, init: false, readers: [], writers: [], durable: true }],
    messages: [],
    timers: [],
    transitions: [{ ...card('touch'), actor: 'a', trigger: { on: 'env' }, guard: { lit: true }, effects: [{ set: 'x', to: toggles ? { op: 'not', args: [{ var: 'x' }] } : { var: 'x' } }] }],
    decisions: [],
    faults: { budget: 0, lose: [], duplicate: [], crash: [], pause: [] },
    requirements: [{ ...card('fine'), kind: 'safety', predicate: { lit: true } }],
  }
}
const verdictAndCode = (r: CheckResult) => `${r.verdict}${r.unknown ? ` ${r.unknown.code}` : ''}`

/** Each row: what section 9 states, and how to read it off a result. */
const rows: { name: string; expected: string; run(impl: Impl): string }[] = [
  { name: 'v0 check', expected: 'VIOLATED', run: (i) => i.check(model('payment-retry-v0')).verdict },
  {
    name: 'v0 oneCharge',
    expected: 'VIOLATED: act:start deliver:charge lose tick tick tick timeout:retry deliver:charge',
    run: (i) => { const q = req(i.check(model('payment-retry-v0')), 'oneCharge'); return `${q?.status}: ${steps(q?.trace)}` },
  },
  {
    name: 'v0 paid',
    expected: 'VIOLATED: act:start lose tick tick tick timeout:stop tick tick tick tick tick',
    run: (i) => { const q = req(i.check(model('payment-retry-v0')), 'paid'); return `${q?.status}: ${steps(q?.trace)}` },
  },
  {
    name: 'v0 solve',
    expected: 'NO_STRATEGY dilemma onTimeout at 3: retry violates oneCharge, stop violates paid',
    run: (i) => {
      const s = i.solve(model('payment-retry-v0'), 'client')
      const p = s.proof
      if (p?.kind !== 'dilemma') return `${s.verdict} ${p?.kind ?? 'no proof'}`
      const opts = p.options.map((o) => `${o.option} ${o.outcome.kind === 'violation' ? `violates ${o.outcome.trace.requirement}` : 'later'}`)
      return `${s.verdict} dilemma ${p.decision} at ${p.trigger.at}: ${opts.join(', ')}`
    },
  },
  {
    name: 'v1 solve',
    expected: 'STRATEGY_EXISTS: retry',
    run: (i) => { const s = i.solve(model('payment-retry-v1'), 'client'); return `${s.verdict}: ${[...new Set(s.strategy?.map((e) => e.choose))].join(' ')}` },
  },
  { name: 'v1 adopted check', expected: 'HOLDS', run: (i) => i.check(model('payment-retry-v1-adopted')).verdict },
  {
    name: 'v1 attack',
    expected: 'BROKEN smallest param:keyRetention=2: act:start deliver:charge lose tick tick env:forget tick timeout:retry deliver:charge',
    run: (i) => { const a = i.attack(model('payment-retry-v1-adopted')); return `${a.verdict} smallest ${a.smallest}: ${steps(a.attacks.find((x) => x.id === a.smallest)?.trace)}` },
  },
  {
    name: 'v1 attack budget=2',
    expected: 'VIOLATED paid in 13, stop at 6',
    run: (i) => {
      const t = i.attack(model('payment-retry-v1-adopted')).attacks.find((x) => x.id === 'budget=2')
      const stop = t?.trace?.steps.find((s) => s.transition === 'stop')
      return `${t?.verdict} ${t?.trace?.requirement} in ${t?.trace?.steps.length}, stop at ${stop?.at}`
    },
  },
  {
    name: 'v1 attack, mutants holding',
    expected: '8 of 10',
    run: (i) => { const a = i.attack(model('payment-retry-v1-adopted')); return `${a.attacks.filter((x) => x.verdict === 'HOLDS').length} of ${a.attacks.length}` },
  },
  {
    name: 'v2 solve',
    expected: 'STRATEGY_EXISTS: charges=0 retry; charges=1 stop',
    run: (i) => {
      const s = i.solve(model('payment-retry-v2'), 'client')
      const rules = s.policies?.onTimeout?.find((p) => p.kind === 'rules')
      const text = rules?.kind === 'rules' ? rules.rules.map((r) => `${eqTests(r.when).filter((t) => t.startsWith('charges=')).join(' ')} ${r.choose}`).join('; ') : 'no rules policy'
      return `${s.verdict}: ${text}`
    },
  },
  { name: 'v2 adopted check', expected: 'HOLDS', run: (i) => i.check(model('payment-retry-v2-adopted')).verdict },
  { name: 'trap (hard) check', expected: 'VIOLATED', run: (i) => i.check(shared('history-trap-hard')).verdict },
  { name: 'trap (hard) solve', expected: 'NO_STRATEGY', run: (i) => i.solve(shared('history-trap-hard'), 'guesser').verdict },
  { name: 'trap (holding) check', expected: 'HOLDS', run: (i) => i.check(shared('history-trap-holding')).verdict },
  { name: 'CR-008 env that changes nothing', expected: 'HOLDS', run: (i) => verdictAndCode(i.check(envLoop('cr008-idempotent-env', false))) },
  { name: 'CR-008 env that toggles a flag', expected: 'UNKNOWN ZENO', run: (i) => verdictAndCode(i.check(envLoop('cr008-env-toggle', true))) },
  {
    name: 'trap (holding) attack',
    expected: 'BROKEN smallest param:ambiguity=1',
    run: (i) => { const a = i.attack(shared('history-trap-holding')); return `${a.verdict} smallest ${a.smallest}` },
  },
]

export interface Row {
  name: string
  expected: string
  engine: string
  oracle: string
  ok: boolean
}

export function runExample(): Row[] {
  const run = (r: (typeof rows)[number], impl: Impl) => {
    try {
      return r.run(impl)
    } catch (e) {
      return `threw: ${(e as Error).message}`
    }
  }
  return rows.map((r) => {
    const e = run(r, engine)
    const o = run(r, oracle as Impl)
    return { name: r.name, expected: r.expected, engine: e, oracle: o, ok: e === r.expected && o === r.expected }
  })
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  const result = runExample()
  for (const r of result) {
    console.log(`${r.ok ? 'ok      ' : 'MISMATCH'} ${r.name}`)
    console.log(`         expected ${r.expected}`)
    if (!r.ok) console.log(`         engine   ${r.engine}\n         oracle   ${r.oracle}`)
  }
  const bad = result.filter((r) => !r.ok).length
  console.log(`${result.length - bad}/${result.length} rows agree with section 9 on both implementations`)
  if (bad) process.exitCode = 1
}
