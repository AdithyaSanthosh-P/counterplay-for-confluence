import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { attack, solve } from '../../oracle'
import { checkWithCoverage } from '../../oracle/explore'
import { generate } from '../../oracle/generate'
import { canonical } from '../../oracle/values'
import { DEFAULT_LIMITS, type Engine, type EngineResult, type Model, type StepKind } from '../../src/contract'
import { createEngine } from '../../src/engine/index'

const limits = DEFAULT_LIMITS.browser
const faults = ['lose', 'duplicate', 'crash', 'pause'] as const

// Only mutant order and the order within a history or trace are significant.
export function comparable(result: EngineResult) {
  const { op, verdict } = result
  switch (result.op) {
    case 'check':
      return { op, verdict, requirements: result.requirements.map(({ id, status, trace }) => {
        const kinds = status === 'VIOLATED' ? trace?.steps.map(step => step.kind) : undefined
        return { id, status, length: kinds?.length, kinds }
      }).sort((a, b) => a.id.localeCompare(b.id)) }
    case 'solve':
      return { op, verdict, actor: result.actor, strategy: verdict === 'STRATEGY_EXISTS'
        ? result.strategy?.map(({ decision, observation, trigger, before, choose }) =>
          canonical([{ history: observation, decision, ...trigger, before }, choose])).sort()
        : undefined }
    case 'attack':
      return { op, verdict, attacks: result.attacks.map(a => [a.id, a.verdict]), smallest: result.smallest }
  }
}

function counts(): Record<EngineResult['op'], Record<string, number>> {
  return {
    check: { HOLDS: 0, VIOLATED: 0, UNKNOWN: 0 },
    solve: { STRATEGY_EXISTS: 0, NO_STRATEGY: 0, UNKNOWN: 0 },
    attack: { BROKEN: 0, SURVIVED: 0, UNKNOWN: 0 },
  }
}

interface Disagreement {
  file: string
  model: Model
  oracle: EngineResult
  engine: EngineResult
}

export function runKillTest(seed: number, count: number) {
  const start = performance.now()
  const engine: Engine = createEngine()
  const oracleCounts = counts()
  const engineCounts = counts()
  const steps: Record<StepKind, number> = {
    act: 0, env: 0, timeout: 0, expire: 0, deliver: 0, ignore: 0, recover: 0, recovered: 0,
    resume: 0, lose: 0, duplicate: 0, crash: 0, pause: 0, tick: 0,
  }
  const disagreements: Disagreement[] = []
  for (const [index, model] of generate(seed, count).entries()) {
    function compare(left: EngineResult, right: EngineResult) {
      oracleCounts[left.op][left.verdict]!++
      engineCounts[right.op][right.verdict]!++
      if (isDeepStrictEqual(comparable(left), comparable(right))) return
      const op = left.op === 'solve' ? `solve-${left.actor}` : left.op
      const file = `${seed}-${index + 1}-${op}.json`
      disagreements.push({ file, model, oracle: left, engine: right })
    }

    const { result, kinds } = checkWithCoverage(model, limits)
    for (const kind of kinds) steps[kind]++
    const checked = engine.check(model, limits)
    compare(result, checked)
    for (const actor of new Set(model.decisions.map(d => d.actor))) {
      if (!model.faults.crash.includes(actor)) compare(solve(model, actor, limits), engine.solve(model, actor, limits))
    }
    if (result.verdict === 'HOLDS' || checked.verdict === 'HOLDS') {
      compare(attack(model, limits), engine.attack(model, limits))
    }
  }
  return { seed, count, oracle: oracleCounts, engine: engineCounts, steps, disagreements,
    ms: Math.round(performance.now() - start) }
}

type Run = ReturnType<typeof runKillTest>

export function writeReport(run: Run, out: string) {
  mkdirSync(out, { recursive: true })
  const dir = join(out, 'disagreements')
  if (run.disagreements.length) mkdirSync(dir, { recursive: true })
  const lines = [
    '# Kill test 1', '',
    `Seed ${run.seed}, ${run.count} generated models, ${run.ms} ms for generation and comparison.`,
    `Both implementations used the browser limits of ${limits.maxStates} states, ${limits.maxInformationSets} information sets and ${limits.maxMs} ms.`,
    'Each eligible decision owner gets one solve. Both sides run attack when either check returns HOLDS.', '',
    '## Verdicts', '',
    '| Operation | Verdict | Oracle | Engine |', '| --- | --- | ---: | ---: |',
  ]
  for (const op of ['check', 'solve', 'attack'] as const) {
    for (const [verdict, n] of Object.entries(run.oracle[op])) {
      lines.push(`| ${op} | ${verdict} | ${n} | ${run.engine[op][verdict]} |`)
    }
  }
  lines.push('', '## Coverage', '',
    'Each model counts once per step kind taken on any path of its original oracle check. Mutants are excluded.', '',
    '| Step kind | Fault | Models |', '| --- | --- | ---: |')
  for (const [kind, n] of Object.entries(run.steps)) {
    lines.push(`| ${kind} | ${faults.some(f => f === kind) ? 'yes' : ''} | ${n} |`)
  }
  lines.push('', `## Disagreements (${run.disagreements.length})`, '',
    '| File | Classification | Contract and finding |', '| --- | --- | --- |')
  if (!run.disagreements.length) lines.push('| None | — | — |')
  for (const { file, ...data } of run.disagreements) {
    writeFileSync(join(dir, file), JSON.stringify(data, null, 2) + '\n')
    lines.push(`| [${file}](disagreements/${file}) | UNCLASSIFIED | Pending review |`)
  }
  writeFileSync(join(out, 'report.md'), lines.join('\n') + '\n')
}
