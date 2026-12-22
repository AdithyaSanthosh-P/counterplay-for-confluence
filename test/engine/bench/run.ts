/**
 * T-004 limits benchmark: `npm run bench` (tsx test/engine/bench/run.ts) writes test/engine/bench/report.md.
 *
 * Bundles entry.ts once per environment with esbuild and runs it in a fresh Node process and in headless
 * Chrome (a local file, no server, no network), then measures peak memory in fresh Node processes.
 * Options: --reps N (default 5), --node-only, --no-mem, --chrome <path> (or CHROME_PATH), --render (rewrite
 * report.md from report.json without measuring). The raw numbers go to report.json.
 * Without a Chrome the report says so and gives the Node numbers only.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { cpus, platform, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { DEFAULT_LIMITS } from '../../../src/contract'
import type { BenchReport, Row } from './measure'

type Report = BenchReport & { runtime: string }

const here = dirname(fileURLToPath(import.meta.url))
const GRID = [6, 8, 10, 12]

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

async function bundle(env: string, reps: number): Promise<string> {
  const r = await build({
    entryPoints: [join(here, 'entry.ts')],
    bundle: true,
    format: 'iife',
    platform: 'neutral',
    target: 'es2022',
    write: false,
    logLevel: 'error',
    define: { BENCH_ENV: JSON.stringify(env), BENCH_REPS: String(reps), BENCH_GRID: JSON.stringify(GRID) },
  })
  return r.outputFiles[0]!.text
}

function findChrome(): string | undefined {
  const given = arg('--chrome') ?? process.env.CHROME_PATH
  if (given) return given
  const candidates =
    platform() === 'win32'
      ? [`${process.env['ProgramFiles']}\\Google\\Chrome\\Application\\chrome.exe`, `${process.env['ProgramFiles(x86)']}\\Google\\Chrome\\Application\\chrome.exe`, `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`]
      : platform() === 'darwin'
        ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
        : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
  return candidates.find((p) => existsSync(p))
}

function runNode(dir: string, code: string, args: string[] = []): string {
  const file = join(dir, 'bench-node.js')
  writeFileSync(file, code)
  const r = spawnSync(process.execPath, [file, ...args], { encoding: 'utf8', maxBuffer: 64 << 20 })
  if (r.status !== 0) throw new Error(`node bench failed: ${r.stderr}`)
  return r.stdout
}

interface Mem { op: string; case: string; maxStates: number; verdict: string; unknown?: string; states: number; informationSets: number; ms: number; startMB: number; peakMB: number }

/** Peak memory of one op in a fresh Node process each, for the resolver and consumer limits. */
const MEM_RUNS: [string, string, number][] = [
  ['check', 'leases/failing+', 10_000_000],
  ['check', 'grid-16', 20_000],
  ['check', 'grid-16', 50_000],
  ['check', 'grid-16', 200_000],
  ['solve', 'grid-16', 50_000],
  ['solve', 'grid-16', 200_000],
]

function runChrome(dir: string, code: string, chrome: string): Report {
  const html = join(dir, 'bench.html')
  writeFileSync(html, `<!doctype html><html><body><pre id="out"></pre><script>${code.replaceAll('</script', '<\\/script')}</script></body></html>`)
  const flags = ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--no-pings', `--user-data-dir=${join(dir, 'profile')}`]
  const r = spawnSync(chrome, [...flags, '--dump-dom', pathToFileURL(html).href], { encoding: 'utf8', maxBuffer: 256 << 20 })
  const m = /<pre id="out">([\s\S]*?)<\/pre>/.exec(r.stdout ?? '')
  if (!m || !m[1]) throw new Error(`chrome bench produced no result (status ${r.status}): ${r.stderr?.slice(0, 2000)}`)
  return JSON.parse(m[1].replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&')) as Report
}

// --- report ---------------------------------------------------------------------------------

const ms = (x: number) => (x < 10 ? x.toFixed(1) : Math.round(x).toLocaleString('en-US'))
const n = (x: number) => x.toLocaleString('en-US')
const label = (r: Row) => `${r.op}${r.actor ? `(${r.actor})` : ''}`
const answer = (v: string, u?: string) => (u ? `${v} / ${u}` : v)
const key = (r: Row) => `${r.case}|${label(r)}`

function table(rows: Row[], envs: Report[]): string {
  const head = ['Model', 'Op', 'Answer (unlimited)', 'States', 'Steps', 'Info sets', 'Mutants']
  for (const e of envs) head.push(`${e.env} first ms`, `${e.env} median ms`, `${e.env} answer at browser limits`)
  const lines = [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`]
  for (const r of rows) {
    const cells = [r.case, label(r), answer(r.verdict, r.unknown), n(r.states), n(r.steps), n(r.informationSets), r.mutants === undefined ? '' : String(r.mutants)]
    for (const e of envs) {
      const x = e.rows.find((y) => key(y) === key(r))
      cells.push(x ? ms(x.firstMs) : '', x ? ms(x.medianMs) : '', x ? `${answer(x.browserVerdict, x.browserUnknown)} (${ms(x.browserMs)} ms)` : '')
    }
    lines.push(`| ${cells.join(' | ')} |`)
  }
  return lines.join('\n')
}

function worst(rows: Row[]): Row {
  return rows.reduce((a, b) => (Math.max(b.firstMs, b.medianMs) > Math.max(a.firstMs, a.medianMs) ? b : a))
}

/** The limits this benchmark proposes (change request to L1 for src/contract/result.ts and contract section 6). */
const PROPOSED = {
  browser: { maxStates: 20_000, maxInformationSets: 10_000, maxMs: 2_000 },
  resolver: { maxStates: 50_000, maxInformationSets: 10_000, maxMs: 20_000 },
  consumer: { maxStates: 200_000, maxInformationSets: 40_000, maxMs: 600_000 },
} as const

function proposal(envs: Report[], mems: Mem[]): string[] {
  const out: string[] = ['## Proposed default limits', '']
  out.push('| Where | maxStates | maxInformationSets | maxMs |', '|---|---|---|---|')
  for (const k of ['browser', 'resolver', 'consumer'] as const) {
    const c = DEFAULT_LIMITS[k]
    const p = PROPOSED[k]
    const cell = (a: number, b: number) => (a === b ? n(a) : `${n(a)} → **${n(b)}**`)
    out.push(`| ${k} | ${cell(c.maxStates, p.maxStates)} | ${cell(c.maxInformationSets, p.maxInformationSets)} | ${cell(c.maxMs, p.maxMs)} |`)
  }
  out.push('')
  const realRows = envs.flatMap((e) => e.rows.filter((r) => r.group !== 'grid'))
  const biggest = realRows.reduce((a, r) => (r.op !== 'attack' && r.states > a.states ? r : a))
  const maxIs = Math.max(...realRows.map((r) => r.informationSets))
  out.push('Measured reasons:', '')
  for (const e of envs) {
    const w = worst(e.rows.filter((r) => r.group === 'seed'))
    const g = e.rows.filter((r) => r.group === 'grid')
    const rate = (op: string) => g.filter((r) => r.op === op).reduce((a, r) => a + r.states, 0) / Math.max(1, g.filter((r) => r.op === op).reduce((a, r) => a + r.medianMs, 0))
    out.push(`- ${e.env}: the slowest seed op (${w.case} ${label(w)}) takes ${ms(Math.max(w.firstMs, w.medianMs))} ms, ${Math.round((100 * Math.max(w.firstMs, w.medianMs)) / PROPOSED.browser.maxMs)}% of ${n(PROPOSED.browser.maxMs)} ms. At the grid rate, ${n(DEFAULT_LIMITS.browser.maxStates)} states take ${n(Math.round(DEFAULT_LIMITS.browser.maxStates / rate('check')))} ms of check and ${n(Math.round(DEFAULT_LIMITS.browser.maxStates / rate('solve')))} ms of solve; ${n(PROPOSED.browser.maxStates)} states take ${n(Math.round(PROPOSED.browser.maxStates / rate('check')))} and ${n(Math.round(PROPOSED.browser.maxStates / rate('solve')))} ms.`)
  }
  out.push(`- Browser maxStates: at ${n(DEFAULT_LIMITS.browser.maxStates)} the time limit is reached first, so a large design ends in TIME_LIMIT at a count that depends on the machine and on what else it is running (the calibration table shows the same grid model ending in STATE_LIMIT in one environment and TIME_LIMIT in the other). At ${n(PROPOSED.browser.maxStates)} the state limit is reached first with room for a machine about half as fast, and STATE_LIMIT is the same on every machine. The largest seed model with every knob turned up (${biggest.case} ${label(biggest)}) has ${n(biggest.states)} states, so ${n(PROPOSED.browser.maxStates)} leaves ${(PROPOSED.browser.maxStates / biggest.states).toFixed(1)}x room. Attack keeps its per-mutant state limit and one shared time budget.`)
  out.push(`- maxInformationSets: no seed model, opened or not, has more than ${maxIs}. It stays a backstop; in the consumer it rises with the state limit, because at 200,000 nodes the grid's solve already has ${n(mems.find((m) => m.op === 'solve' && m.maxStates === 200_000)?.informationSets ?? 0)} information sets, so 10,000 would stop the run first.`)
  const m50 = mems.filter((m) => m.maxStates === 50_000)
  const m200 = mems.filter((m) => m.maxStates === 200_000)
  if (m50.length && m200.length) {
    out.push(`- Resolver and actions (20 s, Node): ${n(50_000)} states take ${m50.map((m) => `${ms(m.ms)} ms (${m.op})`).join(', ')} and peak at ${m50.map((m) => `${Math.round(m.peakMB)} MB`).join(' / ')} resident. The time fits; **the memory needs a Forge function with at least 512 MB** (research.md does not give the default; L1 to check \`runtime.memoryMB\` against the function module docs and set it, or lower this limit).`)
    out.push(`- Consumer (600 s, 1,024 MB): ${n(200_000)} states take ${m200.map((m) => `${ms(m.ms)} ms (${m.op})`).join(', ')} and peak at ${m200.map((m) => `${Math.round(m.peakMB)} MB`).join(' / ')}, under half the 1,024 MB. Memory, not time, bounds the deep check: at 2 to 4 KB per state about 250,000 states fit in 1 GB, so architecture section 10's "up to several million states" cannot happen with this engine.`)
  }
  out.push('')
  return out
}

function render(machine: string, envs: Report[], mems: Mem[], chromeNote: string): string {
  const base = envs[0]!
  const seed = base.rows.filter((r) => r.group === 'seed')
  const opened = base.rows.filter((r) => r.group === 'opened')
  const grid = base.rows.filter((r) => r.group === 'grid')
  const lim = DEFAULT_LIMITS.browser
  const out: string[] = []
  out.push('# T-004 limits benchmark', '')
  out.push('Written by `npm run bench` (test/engine/bench/run.ts). Do not edit by hand; run it again.', '')
  out.push(`- Engine: ${base.engine}. ${machine}.`)
  for (const e of envs) out.push(`- ${e.env}: ${e.runtime}`)
  if (chromeNote) out.push(`- ${chromeNote}`)
  out.push(`- Each op runs once in a fresh process (\`first\`), then ${base.reps} more times (\`median\`), then once under the current browser limits (${n(lim.maxStates)} states, ${n(lim.maxInformationSets)} information sets, ${n(lim.maxMs)} ms) with the real clock.`)
  out.push('- The same esbuild bundle (no keepNames, as a production bundle) runs in both environments, on the main thread. `ms` comes from the engine\'s own stats (performance.now).', '')

  out.push('## Acceptance: every seed model answers inside the browser limit', '')
  for (const e of envs) {
    const bad = e.rows.filter((r) => r.group === 'seed' && r.browserVerdict === 'UNKNOWN')
    const w = worst(e.rows.filter((r) => r.group === 'seed'))
    out.push(`- ${e.env}: ${bad.length ? `**FAIL**: ${bad.map((r) => `${r.case} ${label(r)} ${answer(r.browserVerdict, r.browserUnknown)}`).join('; ')}` : `pass, ${e.rows.filter((r) => r.group === 'seed').length} of ${e.rows.filter((r) => r.group === 'seed').length} ops non-UNKNOWN`}. Slowest: ${w.case} ${label(w)}, first ${ms(w.firstMs)} ms, median ${ms(w.medianMs)} ms (${Math.round((100 * Math.max(w.firstMs, w.medianMs)) / lim.maxMs)}% of ${n(lim.maxMs)} ms).`)
  }
  out.push('')
  out.push(...proposal(envs, mems))
  out.push('## Seed models (models/index.ts)', '', table(seed, envs), '')
  out.push('## Opened seed models (horizon 12, two faults, every message losable and duplicable, every actor pausable 2 ticks)', '')
  out.push('The largest these designs get when an author turns every knob up; requirements kept.', '', table(opened, envs), '')
  out.push('## Calibration: how long the count limits take to reach', '')
  out.push(`A synthetic grid (cases.ts), run with the default counts (${n(lim.maxStates)} states, ${n(lim.maxInformationSets)} information sets) and no time limit. \`UNKNOWN / STATE_LIMIT\` there means the state limit was reached, and the ms is how long that took.`, '', table(grid, envs), '')
  out.push('### Throughput', '')
  for (const e of envs) {
    const g = e.rows.filter((r) => r.group === 'grid')
    const rate = (op: string) => {
      const rs = g.filter((r) => r.op === op)
      const st = rs.reduce((a, r) => a + r.states, 0)
      const t = rs.reduce((a, r) => a + r.medianMs, 0)
      return t ? st / t : 0
    }
    const o = e.rows.filter((r) => r.group !== 'grid' && r.op === 'check' && r.states > 1000)
    const orate = o.reduce((a, r) => a + r.states, 0) / Math.max(1, o.reduce((a, r) => a + r.medianMs, 0))
    out.push(`- ${e.env}: check ${ms(rate('check'))} states/ms on the grid, ${ms(orate)} states/ms on the opened seed models; solve ${ms(rate('solve'))} nodes/ms on the grid. At the grid rate, ${n(lim.maxStates)} states take about ${n(Math.round(lim.maxStates / rate('check')))} ms of check and ${n(Math.round(lim.maxStates / rate('solve')))} ms of solve.`)
  }
  out.push('')
  if (mems.length) {
    out.push('## Memory (Node, one fresh process per row)', '')
    out.push('Peak resident set size of the process (`process.resourceUsage().maxRSS`), including Node itself (`start`). The grid\'s states are small (four ints); a seed model\'s states carry more, so the per-state figure for `leases/failing+` is the one to plan with.', '')
    out.push('| Model | Op | maxStates | Answer | States | Info sets | ms | start MB | peak MB | KB per state above start |', '|---|---|---|---|---|---|---|---|---|---|')
    for (const m of mems)
      out.push(`| ${m.case} | ${m.op} | ${n(m.maxStates)} | ${answer(m.verdict, m.unknown)} | ${n(m.states)} | ${n(m.informationSets)} | ${ms(m.ms)} | ${Math.round(m.startMB)} | ${Math.round(m.peakMB)} | ${((1024 * (m.peakMB - m.startMB)) / Math.max(1, m.states)).toFixed(1)} |`)
    out.push('')
  }
  return out.join('\n')
}

async function main(): Promise<void> {
  const out = join(here, 'report.md')
  const raw = join(here, 'report.json')
  if (process.argv.includes('--render')) {
    // Re-render report.md from the last run's report.json, without measuring again.
    const last = JSON.parse(readFileSync(raw, 'utf8')) as { machine: string; envs: Report[]; mems: Mem[]; chromeNote: string }
    writeFileSync(out, render(last.machine, last.envs, last.mems, last.chromeNote) + '\n')
    console.log(`bench: wrote ${out}`)
    return
  }
  const reps = Number(arg('--reps') ?? 5)
  const dir = mkdtempSync(join(tmpdir(), 'counterplay-bench-'))
  mkdirSync(join(dir, 'profile'), { recursive: true })
  const envs: Report[] = []
  console.log('bench: node …')
  const nodeCode = await bundle('node', reps)
  envs.push(JSON.parse(runNode(dir, nodeCode)) as Report)
  const mems: Mem[] = []
  if (!process.argv.includes('--no-mem')) {
    for (const [op, id, size] of MEM_RUNS) {
      console.log(`bench: memory ${op} ${id} ${size} …`)
      mems.push(JSON.parse(runNode(dir, nodeCode, ['mem', op, id, String(size)])) as Mem)
    }
  }
  let chromeNote = ''
  if (!process.argv.includes('--node-only')) {
    const chrome = findChrome()
    if (!chrome) chromeNote = 'Chrome: not found (set CHROME_PATH or pass --chrome); Chrome not measured.'
    else {
      console.log('bench: chrome …')
      envs.push(runChrome(dir, await bundle('chrome', reps), chrome))
    }
  } else chromeNote = 'Chrome: skipped (--node-only).'
  const machine = `CPU: ${cpus()[0]?.model ?? 'unknown'} (${cpus().length} threads), ${platform()}`
  writeFileSync(raw, JSON.stringify({ machine, envs, mems, chromeNote }, null, 1) + '\n')
  writeFileSync(out, render(machine, envs, mems, chromeNote) + '\n')
  console.log(`bench: wrote ${out}`)
}

void main()
