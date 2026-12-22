/**
 * T-004: times check, solve and attack on the bench cases. Environment-agnostic: Node (run.ts) and
 * Chrome (browser.ts) both call runBench and get the same rows, so the two can be compared line by line.
 *
 * Every op runs once unlimited (to learn its true size and cost), `reps` more times for a median, and once
 * under DEFAULT_LIMITS.browser with the real clock (the acceptance criterion: a non-UNKNOWN answer there).
 * Grid cases run with the default counts and no time limit instead of unlimited (see COUNTS_ONLY).
 */
import { DEFAULT_LIMITS, type Limits, type Model } from '../../../src/contract'
import { createEngine } from '../../../src/engine'
import { benchCases, type BenchCase } from './cases'

export interface Row {
  case: string
  group: BenchCase['group']
  op: 'check' | 'solve' | 'attack'
  actor?: string
  verdict: string
  unknown?: string
  states: number
  steps: number
  informationSets: number
  /** Attack only: mutants tried. */
  mutants?: number
  /** First run in this process (closest to a user's first click), then the median and max of the repeats. */
  firstMs: number
  medianMs: number
  maxMs: number
  /** The answer under DEFAULT_LIMITS.browser. */
  browserVerdict: string
  browserUnknown?: string
  browserMs: number
}

export interface BenchReport {
  env: string
  engine: string
  reps: number
  rows: Row[]
}

export const UNLIMITED: Limits = { maxStates: 10_000_000, maxInformationSets: 10_000_000, maxMs: 600_000 }

/** Grid runs keep the default counts with no time limit: they measure how long the count limits take to reach. */
export const COUNTS_ONLY: Limits = { ...DEFAULT_LIMITS.browser, maxMs: 600_000 }

const median = (xs: number[]) => {
  const s = xs.slice().sort((a, b) => a - b)
  return s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2
}

type Op = { op: Row['op']; actor?: string; run: (limits: Limits) => { verdict: string; unknown?: { code: string }; stats: { states: number; steps: number; informationSets: number; ms: number }; attacks?: unknown[] } }

function opsFor(engine: ReturnType<typeof createEngine>, c: BenchCase): Op[] {
  const m: Model = c.model
  const ops: Op[] = [{ op: 'check', run: (l) => engine.check(m, l) }]
  for (const a of m.actors) if (m.decisions.some((d) => d.actor === a.id)) ops.push({ op: 'solve', actor: a.id, run: (l) => engine.solve(m, a.id, l) })
  // Attack takes a design whose check holds (5.5); the grid is a calibration model, not a design.
  if (c.group !== 'grid' && engine.check(m, UNLIMITED).verdict === 'HOLDS') ops.push({ op: 'attack', run: (l) => engine.attack(m, l) })
  return ops
}

export function runBench(opts: { env: string; reps: number; gridSizes: number[]; groups?: BenchCase['group'][] }): BenchReport {
  const engine = createEngine()
  const rows: Row[] = []
  for (const c of benchCases(opts.gridSizes)) {
    if (opts.groups && !opts.groups.includes(c.group)) continue
    const measure = c.group === 'grid' ? COUNTS_ONLY : UNLIMITED
    for (const o of opsFor(engine, c)) {
      const first = o.run(measure)
      const times = [first.stats.ms]
      for (let i = 0; i < opts.reps; i++) times.push(o.run(measure).stats.ms)
      const b = o.run({ ...DEFAULT_LIMITS.browser })
      const row: Row = {
        case: c.id,
        group: c.group,
        op: o.op,
        verdict: first.verdict,
        states: first.stats.states,
        steps: first.stats.steps,
        informationSets: first.stats.informationSets,
        firstMs: first.stats.ms,
        medianMs: median(times.slice(1).length ? times.slice(1) : times),
        maxMs: Math.max(...times),
        browserVerdict: b.verdict,
        browserMs: b.stats.ms,
      }
      if (o.actor) row.actor = o.actor
      if (first.unknown) row.unknown = first.unknown.code
      if (first.attacks) row.mutants = first.attacks.length
      if (b.unknown) row.browserUnknown = b.unknown.code
      rows.push(row)
    }
  }
  return { env: opts.env, engine: engine.version, reps: opts.reps, rows }
}
