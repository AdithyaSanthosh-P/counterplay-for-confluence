/**
 * T-004: the one entry bundled for both environments. run.ts bundles it with esbuild (no keepNames, as a
 * production bundle would be) and runs the same bundle in a fresh Node process and in headless Chrome.
 * In Chrome the report goes into <pre id="out">; in Node it is printed to stdout.
 *
 * In Node, `node bench.js mem <check|solve> <case> <maxStates>` instead runs one op in this fresh process and
 * prints its peak resident memory, for the resolver and consumer limits.
 */
import { createEngine } from '../../../src/engine'
import { benchCases } from './cases'
import { runBench } from './measure'

declare const BENCH_ENV: string
declare const BENCH_REPS: number
declare const BENCH_GRID: number[]

const g = globalThis as unknown as {
  document?: { getElementById(id: string): { textContent: string } | null }
  navigator?: { userAgent: string }
  process?: { version: string; argv: string[]; resourceUsage(): { maxRSS: number }; stdout: { write(s: string): void } }
}

function mem(op: string, id: string, maxStates: number): string {
  const c = benchCases([16]).find((x) => x.id === id)!
  const engine = createEngine()
  const limits = { maxStates, maxInformationSets: 10_000_000, maxMs: 600_000 }
  const startKB = g.process!.resourceUsage().maxRSS
  const actor = c.model.decisions[0]?.actor
  const r = op === 'solve' ? engine.solve(c.model, actor!, limits) : engine.check(c.model, limits)
  const peakKB = g.process!.resourceUsage().maxRSS
  return JSON.stringify({ op, case: id, maxStates, verdict: r.verdict, unknown: r.unknown?.code, states: r.stats.states, informationSets: r.stats.informationSets, ms: r.stats.ms, startMB: startKB / 1024, peakMB: peakKB / 1024 })
}

const argv = g.process?.argv ?? []
if (argv[2] === 'mem') g.process!.stdout.write(mem(argv[3]!, argv[4]!, Number(argv[5])))
else {
  const runtime = g.document ? g.navigator!.userAgent : `Node ${g.process!.version}`
  const json = JSON.stringify({ ...runBench({ env: BENCH_ENV, reps: BENCH_REPS, gridSizes: BENCH_GRID }), runtime })
  if (g.document) g.document.getElementById('out')!.textContent = json
  else g.process!.stdout.write(json)
}
