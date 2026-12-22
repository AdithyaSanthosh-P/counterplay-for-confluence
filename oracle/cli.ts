import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import type { Model } from '../src/contract'
import { generate } from './generate'
import { attack, check, solve, validate } from './index'
import { trap } from './models/trap'

function payment(version: string): Model {
  const path = new URL(`../fixtures/models/payment-retry-${version}.json`, import.meta.url)
  return JSON.parse(readFileSync(path, 'utf8'))
}

function example() {
  const rows: { operation: string; expected: string; oracle: string; result: string }[] = []
  function compare(operation: string, expected: string, oracle: string) {
    rows.push({ operation, expected, oracle, result: expected === oracle ? 'PASS' : 'FAIL' })
  }

  const v0 = payment('v0')
  const start = check(v0)
  compare('v0 check', 'VIOLATED', start.verdict)
  for (const [id, length] of [['oneCharge', 8], ['paid', 11]] as const) {
    const q = start.requirements.find(q => q.id === id)
    compare(`v0 ${id}`, `VIOLATED in ${length}`, `${q?.status} in ${q?.trace?.steps.length}`)
  }
  const lost = solve(v0, 'client')
  const p = lost.proof
  compare('v0 solve', 'NO_STRATEGY onTimeout at 3', p?.kind === 'dilemma'
    ? `${lost.verdict} ${p.decision} at ${p.trigger.at}` : lost.verdict)

  for (const version of ['v1', 'v2']) {
    const s = solve(payment(version), 'client')
    const choices = s.strategy?.map(e => version === 'v1' ? e.choose : `${e.before.charges}=${e.choose}`)
    compare(`${version} solve`, version === 'v1' ? 'STRATEGY_EXISTS retry' : 'STRATEGY_EXISTS 0=retry 1=stop',
      [s.verdict, ...(choices ?? [])].join(' '))
    const adopted = payment(`${version}-adopted`)
    compare(`${version} adopted check`, 'HOLDS', check(adopted).verdict)
    if (version === 'v1') {
      const r = attack(adopted)
      compare('v1 attack', 'BROKEN param:keyRetention=2', `${r.verdict} ${r.smallest}`)
      for (const [id, length] of [['param:keyRetention=2', 9], ['budget=2', 13]] as const) {
        const a = r.attacks.find(a => a.id === id)
        compare(id, `VIOLATED in ${length}`, `${a?.verdict} in ${a?.trace?.steps.length}`)
      }
      compare('v1 holding mutants', '8 of 10', `${r.attacks.filter(a => a.verdict === 'HOLDS').length} of ${r.attacks.length}`)
    }
  }
  compare('trap check', 'VIOLATED', check(trap).verdict)
  compare('trap solve', 'NO_STRATEGY', solve(trap, 'a').verdict)
  compare('trap attack', 'BROKEN', attack(trap).verdict)
  console.table(rows)
  const passed = rows.filter(r => r.result === 'PASS').length
  console.log(`${passed}/${rows.length} expectations passed`)
  if (passed !== rows.length) process.exitCode = 1
}

function generateFiles(seed: number, count: number, out?: string) {
  const models = generate(seed, count)
  for (const model of models) {
    const error = validate(model).find(d => d.severity === 'error')
    if (error) throw new Error(`${model.id} failed validation. ${error.message}`)
  }
  if (out) {
    mkdirSync(out, { recursive: true })
    for (const model of models) {
      writeFileSync(join(out, model.id + '.json'), JSON.stringify(model, null, 2) + '\n')
    }
  }
  const decisions = models.filter(m => m.decisions.length).length
  const faults = (['lose', 'duplicate', 'crash', 'pause'] as const).map(kind =>
    `${kind}=${models.filter(m => m.faults.budget && m.faults[kind].length).length}`)
  console.log(`Seed ${seed}, ${models.length} valid models, ${decisions} with decisions, enabled faults ${faults.join(' ')}`)
}

const [command, ...args] = process.argv.slice(2)
if (command === 'example' && !args.length) example()
else if (command === 'killtest1c') {
  const { values } = parseArgs({ args, options: { seed: { type: 'string' } } })
  const { runKillTest1c, report1c } = await import('../test/differential/killtest1c')
  const run = runKillTest1c(Number(values.seed))
  console.log(report1c(run))
  if (run.failures.length || run.results.some(row => row.difference)) process.exitCode = 1
} else if (command === 'killtest1b') {
  const { values } = parseArgs({ args, options: {
    seed: { type: 'string', multiple: true }, count: { type: 'string' }, out: { type: 'string' },
  } })
  if (!values.seed?.length || !values.count) throw Error('Expected --seed N --count M [--out DIR]')
  const { missingCoverage, runKillTest1b, writeReport1b } = await import('../test/differential/killtest1b')
  const run = runKillTest1b(values.seed.map(Number), Number(values.count))
  console.log(writeReport1b(run, values.out ?? 'test/differential'))
  const missing = missingCoverage(run)
  if (missing.length) console.error('Missing coverage for ' + missing.join(', '))
  if (missing.length || run.disagreements.length || run.pending.length) process.exitCode = 1
} else if (command === 'generate' || command === 'killtest') {
  const { values } = parseArgs({ args, options: {
    seed: { type: 'string' }, count: { type: 'string' }, out: { type: 'string' },
  } })
  const seed = Number(values.seed)
  const count = Number(values.count)
  if (command === 'generate') generateFiles(seed, count, values.out)
  else {
    const { runKillTest, writeReport } = await import('../test/differential/killtest1')
    const out = values.out ?? 'test/differential'
    const run = runKillTest(seed, count)
    writeReport(run, out)
    console.log(`Seed ${seed}, ${count} models, ${run.disagreements.length} disagreements in ${run.ms} ms. See ${join(out, 'report.md')}`)
    if (run.disagreements.length) process.exitCode = 1
  }
} else {
  console.error('Usage: oracle/cli.ts example | killtest1c --seed N | (generate | killtest | killtest1b) --seed N --count M [--out DIR]')
  process.exitCode = 1
}
