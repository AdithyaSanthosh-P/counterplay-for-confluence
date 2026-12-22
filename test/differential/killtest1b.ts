import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { attack, solve } from '../../oracle'
import { checkWithCoverage } from '../../oracle/explore'
import { generate1b } from '../../oracle/generate1b'
import {
  DEFAULT_LIMITS, type EngineResult, type Model, type StepKind, type UnknownCode,
} from '../../src/contract'
import { createEngine } from '../../src/engine/index'
import { comparable } from './killtest1'
import { verifySolution } from './verifySolution'

// Kill test 1 retains the status and shortest witness of every requirement,
// including VIOLATED requirements in an otherwise incomplete check.
export function comparable1b(result: EngineResult) {
  return { ...comparable(result), code: result.unknown?.code }
}

// An overall VIOLATED verdict can still have UNKNOWN requirements.
export function hasUnknown(result: EngineResult) {
  return result.verdict === 'UNKNOWN' ||
    (result.op === 'check' && result.requirements.some(q => q.status === 'UNKNOWN'))
}

function counts() {
  return {
    check: { HOLDS: 0, VIOLATED: 0, UNKNOWN: 0 },
    solve: { STRATEGY_EXISTS: 0, NO_STRATEGY: 0, UNKNOWN: 0 },
    attack: { BROKEN: 0, SURVIVED: 0, UNKNOWN: 0 },
    unknown: {
      INVALID_MODEL: 0, UNSUPPORTED_SOLVE: 0, RANGE_ERROR: 0, INFLIGHT_OVERFLOW: 0, ZENO: 0,
      STATE_LIMIT: 0, INFORMATION_SET_LIMIT: 0, TIME_LIMIT: 0, DRAFT_CARDS: 0, NO_ATTACKS: 0,
    } satisfies Record<UnknownCode, number>,
    mixed: 0,
  }
}

function tally(rows: ReturnType<typeof counts>, result: EngineResult) {
  if (result.op === 'check') {
    rows.check[result.verdict]++
    if (result.requirements.some(q => q.status === 'VIOLATED') &&
        result.requirements.some(q => q.status === 'UNKNOWN')) rows.mixed++
  } else if (result.op === 'solve') rows.solve[result.verdict]++
  else rows.attack[result.verdict]++
  if (result.verdict === 'UNKNOWN' && result.unknown) rows.unknown[result.unknown.code]++
}

interface Disagreement {
  file: string
  model: Model
  oracle: EngineResult
  engine: EngineResult
  failure?: string
}

export function runKillTest1b(seed: number | number[], count: number) {
  const seeds = Array.isArray(seed) ? seed : [seed]
  const engine = createEngine()
  const oracleCounts = counts()
  const engineCounts = counts()
  const steps: Record<StepKind, number> = {
    act: 0, env: 0, timeout: 0, expire: 0, deliver: 0, ignore: 0, recover: 0, recovered: 0,
    resume: 0, lose: 0, duplicate: 0, crash: 0, pause: 0, tick: 0,
  }
  const env = { idempotent: 0, toggle: 0, option: 0 }
  const proofs = { noStrategy: 0, strategies: 0, failures: 0, unavoidable: 0, dilemmas: 0,
    histories: 0, traces: 0, later: 0 }
  const disagreements: Disagreement[] = []
  const pending: Disagreement[] = []
  for (const n of seeds) {
    for (const [i, sample] of generate1b(n, count).entries()) {
      const { model } = sample
      const limits = { ...DEFAULT_LIMITS.browser, ...sample.limits }
      const { result, kinds, env: reached } = checkWithCoverage(model, limits)
      for (const kind of kinds) steps[kind]++
      if (reached.suppressed.has('mark') && reached.changed.has('mark')) env.idempotent++
      if (reached.changed.has('toggle') && result.unknown?.code === 'ZENO') env.toggle++
      if (reached.selfLoops.has('wait') && result.unknown?.code === 'ZENO') env.option++

      function compare(left: EngineResult, right: EngineResult) {
        tally(oracleCounts, left)
        tally(engineCounts, right)
        let failure: string | undefined
        if (right.op === 'solve' && right.verdict !== 'UNKNOWN') {
          if (right.verdict === 'NO_STRATEGY') proofs.noStrategy++
          else proofs.strategies++
          try {
            const verified = verifySolution(model, right, limits)
            proofs.unavoidable += verified.unavoidable
            proofs.dilemmas += verified.dilemmas
            proofs.histories += verified.histories
            proofs.traces += verified.traces
            proofs.later += verified.later
          } catch (error) {
            proofs.failures++
            failure = error instanceof Error ? error.message : String(error)
          }
        }
        if ([left, right].some(r => hasUnknown(r) && !r.unknown?.code)) {
          failure ??= 'Missing unknown.code'
        }
        if ([left, right].some(r => r.op === 'check' && !hasUnknown(r) && 'unknown' in r)) {
          failure ??= 'Unexpected unknown on a check with no unknown requirements'
        }
        if (!failure && isDeepStrictEqual(comparable1b(left), comparable1b(right))) return
        const op = left.op === 'solve' ? `solve-${left.actor}` : left.op
        const file = `${n}-${i + 1}-${op}.json`
        // Require an actual suppressed edge in the original exploration and
        // the old ZENO result. Never exempt a failed proof or policy check.
        const waiting = !failure && reached.suppressed.size > 0 &&
          right.unknown?.code === 'ZENO' && left.unknown?.code !== 'ZENO'
        const group = waiting ? pending : disagreements
        group.push({ file, model, oracle: left, engine: right, failure })
      }

      const checked = engine.check(model, limits)
      compare(result, checked)
      for (const actor of new Set(model.decisions.map(d => d.actor))) {
        compare(solve(model, actor, limits), engine.solve(model, actor, limits))
      }
      if (result.verdict === 'HOLDS' || checked.verdict === 'HOLDS') {
        compare(attack(model, limits), engine.attack(model, limits))
      }
    }
  }
  return { seeds, count, oracle: oracleCounts, engine: engineCounts, steps, env, proofs, disagreements, pending }
}

type Run = ReturnType<typeof runKillTest1b>

const requiredCodes = [
  'INVALID_MODEL', 'UNSUPPORTED_SOLVE', 'RANGE_ERROR', 'INFLIGHT_OVERFLOW', 'ZENO',
  'STATE_LIMIT', 'INFORMATION_SET_LIMIT', 'DRAFT_CARDS', 'NO_ATTACKS',
] as const

export function missingCoverage(run: Run) {
  const missing: string[] = []
  if (!run.steps.expire) missing.push('expire')
  if (!run.steps.recover) missing.push('recover')
  for (const [kind, hits] of Object.entries(run.env)) if (!hits) missing.push(kind)
  for (const side of ['oracle', 'engine'] as const) {
    const row = run[side]
    for (const code of requiredCodes) if (!row.unknown[code]) missing.push(side + ' ' + code)
    if (row.attack.SURVIVED < 3) missing.push(side + ' SURVIVED (at least 3)')
    if (!row.mixed) missing.push(side + ' VIOLATED with UNKNOWN')
  }
  return missing
}

function summary(result: EngineResult) {
  const code = result.unknown?.code
  return result.verdict + (code ? ' (' + code + ')' : '')
}

export function writeReport1b(run: Run, out: string) {
  const { seeds, count, oracle, engine, proofs, steps, env } = run
  const limits = DEFAULT_LIMITS.browser
  const lines = [
    '# Kill test 1b', '',
    `Seeds ${seeds.join(', ')} with ${count} models each (${seeds.length * count} total).`,
    `Both sides used limits of ${limits.maxStates} states, ${limits.maxInformationSets} information sets and ${limits.maxMs} ms.`,
    'State limit cases used maxStates = 1. Information set limit cases used maxInformationSets = 1.',
    'Each decision owner gets one solve, including actors in faults.crash. Both sides attack when either check returns HOLDS.', '',
    '## Verdicts', '',
    '| Operation | Verdict | Oracle | Engine |', '| --- | --- | ---: | ---: |',
  ]
  for (const op of ['check', 'solve', 'attack'] as const) {
    const other: Record<string, number> = engine[op]
    for (const [verdict, n] of Object.entries(oracle[op])) {
      lines.push(`| ${op} | ${verdict} | ${n} | ${other[verdict]} |`)
    }
  }
  lines.push('', '## Coverage', '',
    'Each step or env case counts once per original oracle check that reached it. Mutants are excluded.', '',
    '| Step or case | Models |', '| --- | ---: |')
  for (const [kind, n] of Object.entries(steps)) lines.push(`| ${kind} | ${n} |`)
  lines.push(`| Standalone env changed, then suppressed | ${env.idempotent} |`,
    `| Standalone env flag toggle with ZENO | ${env.toggle} |`,
    `| Env decision self-loop with ZENO | ${env.option} |`, '',
    'Codes count operations with an overall UNKNOWN verdict. Mixed checks count separately.',
    'TIME_LIMIT is excluded from required coverage because it depends on machine speed.', '',
    '| Outcome | Oracle | Engine |', '| --- | ---: | ---: |')
  for (const code of Object.keys(oracle.unknown) as UnknownCode[]) {
    lines.push(`| ${code} | ${oracle.unknown[code]} | ${engine.unknown[code]} |`)
  }
  lines.push(`| VIOLATED and UNKNOWN requirements together | ${oracle.mixed} | ${engine.mixed} |`,
    `| SURVIVED | ${oracle.attack.SURVIVED} | ${engine.attack.SURVIVED} |`, '',
    '## Independent proof checks', '',
    '| Engine result or replay | Count |', '| --- | ---: |',
    `| NO_STRATEGY proofs checked | ${proofs.noStrategy} |`,
    `| Unavoidable proofs | ${proofs.unavoidable} |`,
    `| Dilemmas including nested ones | ${proofs.dilemmas} |`,
    `| Later outcomes | ${proofs.later} |`,
    `| Option histories replayed | ${proofs.histories} |`,
    `| Violation traces replayed | ${proofs.traces} |`,
    `| STRATEGY_EXISTS results checked for HOLDS and no POLICY_GAP | ${proofs.strategies} |`,
    `| Failed proof or policy checks | ${proofs.failures} |`, '')
  const directory = 'disagreements-1b'
  mkdirSync(out, { recursive: true })
  function list(differences: Disagreement[]) {
    if (!differences.length) {
      lines.push('None.', '')
      return
    }
    mkdirSync(join(out, directory), { recursive: true })
    lines.push('| Model and operation | Oracle | Engine | Classification |', '| --- | --- | --- | --- |')
    for (const { file, ...data } of differences) {
      writeFileSync(join(out, directory, file), JSON.stringify(data, null, 2) + '\n')
      const link = `[${file}](${directory}/${file})`
      const detail = data.failure ? ' — ' + data.failure.split('\n')[0]!.replaceAll('|', '\\|') : ''
      lines.push('| ' + [link, summary(data.oracle), summary(data.engine) + detail, 'UNCLASSIFIED'].join(' | ') + ' |')
    }
    lines.push('')
  }
  lines.push(`## Disagreements (${run.disagreements.length})`, '',
    'Each file contains the model and both results. Counts are per operation and exclude the CR-008 section.', '')
  list(run.disagreements)
  lines.push('## CR-008 pending in the engine', '',
    `${run.pending.length} differing operations where the oracle suppressed a reachable standalone env step and the engine reported ZENO.`, '')
  list(run.pending)
  const report = lines.join('\n')
  writeFileSync(join(out, 'report-1b.md'), report)
  return report
}
