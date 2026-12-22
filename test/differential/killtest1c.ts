import { isDeepStrictEqual } from 'node:util'
import { attack, check, solve } from '../../oracle'
import { generate1c, type Kind } from '../../oracle/generate1c'
import { DEFAULT_LIMITS, type EngineResult, type Limits, type SolveResult } from '../../src/contract'
import { createEngine } from '../../src/engine/index'
import { comparable1b } from './killtest1b'
import { verifySolution } from './verifySolution'

const { consumer, browser } = DEFAULT_LIMITS
// Isolate the state cutoff from the browser's shorter clock and smaller information-set budget.
const capped = { ...consumer, maxStates: browser.maxStates }

function comparable(result: EngineResult) {
  const answer = comparable1b(result)
  if (result.op !== 'attack') return answer
  return { ...answer, witnesses: result.attacks.map(({ trace }) =>
    trace && [trace.requirement, trace.steps.map(s => s.kind)]) }
}

export function compareAnswers(oracle: EngineResult, engine: EngineResult) {
  if (!isDeepStrictEqual(comparable(oracle), comparable(engine))) return 'answer'
  // The oracle unfolds executions, so only distinct nodes and information sets
  // are comparable. In particular an extra successor can leave solve UNKNOWN.
  // An attack aggregates separate searches. Report the raw totals separately
  // because §5.5 does not say whether to include the original check.
  if (oracle.op !== 'attack' && (oracle.stats.states !== engine.stats.states ||
      oracle.stats.informationSets !== engine.stats.informationSets)) return 'counts'
}

function answer(result: EngineResult) {
  const { limits, stats, diagnostics, ...rest } = result
  return rest
}

export function limitChange(low: EngineResult, high: EngineResult) {
  if (isDeepStrictEqual(answer(low), answer(high))) return 'same'
  // A timeout can leave a partial list of attacks. A mutant that already
  // had a verdict must keep it, even when the overall UNKNOWN resolves.
  if (low.op === 'attack' && high.op === 'attack' && low.attacks.some((a, i) =>
    a.verdict !== 'UNKNOWN' && !isDeepStrictEqual(a, high.attacks[i]))) return 'different'
  if (low.verdict === 'UNKNOWN' && high.verdict !== 'UNKNOWN') return 'resolved'
  return 'different'
}

export function boundaryError(kind: Kind, full: EngineResult, low: EngineResult) {
  if (kind !== 'below' && kind !== 'above') return
  const expected = browser.maxStates + (kind === 'above' ? 1 : -1)
  if (full.stats.states !== expected || full.verdict === 'UNKNOWN') return 'Expected a verdict at ' + expected
  // §6 permits a slow machine to time out below the cap. Still report it,
  // and require a conclusive result in the separate state-only comparison.
  if (kind === 'below' && low.limits.maxMs === browser.maxMs && low.stats.states < expected &&
      low.verdict === 'UNKNOWN' && low.unknown?.code === 'TIME_LIMIT') return
  if (low.stats.states !== Math.min(expected, browser.maxStates)) return 'Wrong cutoff'
  if (kind === 'below') {
    if (limitChange(low, full) !== 'same') return 'Changed answer below the cap'
  } else if (low.verdict !== 'UNKNOWN' || low.unknown?.code !== 'STATE_LIMIT' ||
      (low.op === 'check' && low.requirements.some(r => r.status !== 'UNKNOWN'))) {
    return 'Expected UNKNOWN STATE_LIMIT'
  }
}

interface Comparison {
  id: string
  kind: Kind
  reference: EngineResult
  full: EngineResult
  limited: EngineResult
  web: EngineResult
  difference?: 'answer' | 'counts'
}

export function runKillTest1c(seed: number) {
  const started = performance.now()
  const engine = createEngine()
  const samples = generate1c(seed)
  const results: Comparison[] = []
  const failures: string[] = []
  const certificates = { proofs: 0, strategies: 0, failed: 0, dilemmas: 0, unavoidable: 0, later: 0 }
  for (const { kind, model } of samples) {
    const id = model.id
    function compare(reference: EngineResult, run: (limits: Limits) => EngineResult) {
      const full = run(consumer)
      const limited = run(capped)
      const web = run(browser)
      const label = id + ' ' + full.op
      const difference = compareAnswers(reference, full)
      results.push({ id, kind, reference, full, limited, web, difference })
      if (kind === 'budget 3' || kind === 'range-error class') {
        const code = kind === 'budget 3' ? 'INVALID_MODEL' : 'RANGE_ERROR'
        if (reference.verdict !== 'UNKNOWN' || reference.unknown?.code !== code ||
            (reference.op === 'check' && reference.requirements.some(q => q.status !== 'UNKNOWN'))) {
          failures.push(label + ' oracle missed ' + code)
        }
      } else if (reference.verdict === 'UNKNOWN') failures.push(label + ' incomplete oracle')
      for (const [name, low] of [['40k', limited], ['browser', web]] as const) {
        const problem = boundaryError(kind, full, low)
        if (problem) failures.push(label + ' ' + name + ' ' + problem)
      }
      if (limitChange(limited, full) === 'different') failures.push(label + ' answer changed with state cap')
      if (limitChange(web, full) === 'different' && web.verdict !== full.verdict) {
        failures.push(label + ' conflicting browser verdict')
      }
      // A byte-for-byte identical proof or policy only needs one replay.
      // Verify any different answer at either lower limit independently too.
      const certified: SolveResult[] = []
      for (const result of [full, limited, web]) {
        if (result.op !== 'solve' || result.verdict === 'UNKNOWN') continue
        if (certified.some(previous => limitChange(previous, result) === 'same')) continue
        try {
          const proof = verifySolution(model, result, consumer)
          certified.push(result)
          if (result.verdict === 'NO_STRATEGY') certificates.proofs++
          else certificates.strategies++
          certificates.unavoidable += proof.unavoidable
          certificates.dilemmas += proof.dilemmas
          certificates.later += proof.later
        } catch (error) {
          certificates.failed++
          failures.push(label + ' certificate: ' + String(error))
        }
      }
      return full
    }

    const reference = check(model, consumer)
    if (kind === 'delivery' && (reference.stats.states < 5000 || reference.stats.states > browser.maxStates)) {
      failures.push(id + ' outside the 5000–40000 state band')
    }
    const checked = compare(reference, limits => engine.check(model, limits))
    for (const actor of new Set(model.decisions.map(d => d.actor))) {
      compare(solve(model, actor, consumer), limits => engine.solve(model, actor, limits))
    }
    if (reference.verdict === 'HOLDS' || checked.verdict === 'HOLDS') {
      compare(attack(model, consumer), limits => engine.attack(model, limits))
    }
    console.error(id, reference.stats.states, 'states', Math.round((performance.now() - started) / 1000), 's')
  }
  if (!certificates.proofs || !certificates.strategies) failures.push('Missing proof or strategy coverage')
  for (const verdict of ['BROKEN', 'SURVIVED']) {
    if (!results.some(r => r.reference.verdict === verdict)) failures.push('Missing ' + verdict + ' attack')
  }
  return { seed, count: samples.length, results, failures, certificates, ms: Math.round(performance.now() - started) }
}

function summary(result: EngineResult) {
  const code = result.unknown ? ' / ' + result.unknown.code : ''
  return result.verdict + code
}

export function report1c(run: ReturnType<typeof runKillTest1c>) {
  const { results, certificates: c } = run
  const checks = results.filter(r => r.full.op === 'check')
  const largest = checks.reduce((a, b) => a.reference.stats.states > b.reference.stats.states ? a : b)
  const differences = results.filter(r => r.difference)
  const lines = [
    '# Kill test 1c', '',
    `Seed ${run.seed}, ${run.count} models, ${run.ms} ms. The largest check was ${largest.id} at ${largest.reference.stats.states} states.`,
    'Both sides used 200,000 states, 40,000 information sets and 600,000 ms.',
    'One solve per deciding actor. Attack if either check holds. State counts below are from the independent oracle.',
    '', '| Model | States | Engine check | Engine solve | Engine attack |',
    '| --- | ---: | --- | --- | --- |',
  ]
  for (const { id, reference, full } of checks) {
    const outcomes = (op: string) => results.filter(r => r.id === id && r.full.op === op)
      .map(r => summary(r.full)).join(', ') || '—'
    lines.push(`| ${id} | ${reference.stats.states} | ${summary(full)} | ${outcomes('solve')} | ${outcomes('attack')} |`)
  }
  lines.push('')
  for (const { id, reference, full } of results) {
    if (full.op !== 'attack') continue
    const original = checks.find(check => check.id === id)!.full.stats.states
    lines.push(`- ${id} tested ${full.attacks.length} mutants. The engine counted ${full.stats.states} states, ` +
      `the oracle counted ${reference.stats.states} across mutants and the original check had ${original}.`)
  }
  lines.push('', `${c.proofs} proofs and ${c.strategies} strategies certified, ${c.failed} failures. ` +
    `${c.unavoidable} unavoidable, ${c.dilemmas} dilemmas, ${c.later} later outcomes. Identical certificates across limits counted once.`,
    '', `## Consumer disagreements (${differences.length} of ${results.length} operations)`, '')
  for (const kind of new Set(checks.map(r => r.kind))) {
    const group = differences.filter(r => r.kind === kind)
    lines.push(`- ${kind} — ${group.length} (${group.filter(r => r.difference === 'counts').length} counts only)`)
  }
  for (const { id, reference, full, difference } of differences) {
    const describe = (r: EngineResult) => summary(r) + ' at ' + r.stats.states + ' states' +
      (r.op === 'check' ? ' [' + r.requirements.map(q => q.status).join(', ') + ']' : '')
    lines.push(`- ${id} ${full.op} (${difference}) — oracle ${describe(reference)}, engine ${describe(full)}`)
  }
  lines.push('', '## Engine at 40,000 vs 200,000 states', '')
  for (const tier of ['limited', 'web'] as const) {
    const name = tier === 'limited' ? 'State cap only' : `Browser defaults (${browser.maxInformationSets.toLocaleString('en-US')} information sets and ${browser.maxMs.toLocaleString('en-US')} ms)`
    const changes = results.filter(r => limitChange(r[tier], r.full) !== 'same')
    lines.push(`${name} — ${changes.length} changed answers.`, '')
    for (const row of changes) {
      const low = row[tier]
      const high = row.full
      lines.push(`- ${row.id} ${high.op} — ${summary(low)} → ${summary(high)}`)
      if (low.op === 'attack' && high.op === 'attack') {
        for (const a of high.attacks) {
          const before = low.attacks.find(b => b.id === a.id)?.verdict
          if (before !== a.verdict) lines.push(`  - ${a.id} — ${before ?? 'missing'} → ${a.verdict}`)
        }
      }
    }
    lines.push('')
  }
  lines.push(`${run.failures.length} additional failures.`, ...run.failures)
  return lines.join('\n')
}
