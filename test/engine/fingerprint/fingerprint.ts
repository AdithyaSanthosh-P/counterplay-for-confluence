/**
 * The engine's output fingerprint, so an engine change can show "same output" with one command:
 *   npm run engine:fingerprint                       prints it
 *   npm run engine:fingerprint -- --compare [file]   reports every result that differs from file (default: reference.txt)
 *   npm run engine:fingerprint -- --write <file>     also writes it to file
 *
 * Over fixtures/models, every models/ design and the seed models opened up (bench/cases.ts), it runs check, solve
 * for each actor that owns a decision, attack where check holds, and replay of every trace they return (check traces
 * on the model, solve proof traces on the model without the solved actor's policies, attack traces on their mutant).
 * Limits are the defaults (the browser's); the clock is frozen, so the time limit never decides and the output does
 * not depend on the machine. Each result is one line: the hash of its canonical JSON with stats.ms removed, its name,
 * a short summary. The last line hashes every result line.
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Model, Proof, Trace } from '../../../src/contract'
import { createEngine, toSchedule } from '../../../src/engine'
import { buildMutants } from '../../../src/engine/attack'
import { newKeyPattern, seedDesigns } from '../../../models'
import { opened } from '../bench/cases'

export interface Named {
  name: string
  model: Model
}

export interface Entry {
  key: string
  summary: string
  hash: string
}

export const REFERENCE = fileURLToPath(new URL('./reference.txt', import.meta.url))
const FIXTURES = fileURLToPath(new URL('../../../fixtures/models', import.meta.url))
const HEADER = '# Engine output fingerprint (npm run engine:fingerprint). One line per result: hash, result, summary.'

const engine = createEngine({ clock: () => 0 })

/** JSON with object keys sorted and undefined properties dropped, so only values decide the hash. */
export function stableJson(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map((y) => (y === undefined ? 'null' : stableJson(y))).join(',')}]`
  if (x !== null && typeof x === 'object') {
    const o = x as Record<string, unknown>
    const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort()
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(',')}}`
  }
  return JSON.stringify(x)
}

const hash = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 16)

export function corpus(): Named[] {
  const out: Named[] = []
  for (const f of readdirSync(FIXTURES).filter((x) => x.endsWith('.json')).sort())
    out.push({ name: `fixtures/${f.slice(0, -'.json'.length)}`, model: JSON.parse(readFileSync(join(FIXTURES, f), 'utf8')) as Model })
  for (const d of seedDesigns) {
    out.push({ name: `models/${d.id}/failing`, model: d.failing }, { name: `models/${d.id}/fixed`, model: d.fixed })
    for (const v of d.variants ?? []) out.push({ name: `models/${d.id}/variant:${v.id}`, model: v })
  }
  out.push({ name: `models/${newKeyPattern.id}/design`, model: newKeyPattern.design }, { name: `models/${newKeyPattern.id}/control`, model: newKeyPattern.control })
  for (const d of seedDesigns) out.push({ name: `opened/${d.id}/failing`, model: opened(d.failing) }, { name: `opened/${d.id}/fixed`, model: opened(d.fixed) })
  return out
}

function proofTraces(p: Proof | undefined, out: Trace[] = []): Trace[] {
  if (!p) return out
  if (p.kind === 'unavoidable') out.push(p.trace)
  else for (const o of p.options) o.outcome.kind === 'violation' ? out.push(o.outcome.trace) : proofTraces(o.outcome.proof, out)
  return out
}

const unknownOf = (r: { unknown?: { code: string } }): string => (r.unknown ? `/${r.unknown.code}` : '')
const withoutMs = <T extends { stats: { ms: number } }>(r: T): T => ({ ...r, stats: { ...r.stats, ms: 0 } })

export function resultsOf(models: Named[]): Entry[] {
  const out: Entry[] = []
  const add = (key: string, summary: string, result: unknown) => out.push({ key, summary, hash: hash(stableJson(result)) })
  const replayed = (key: string, m: Model, t: Trace) => {
    const r = engine.replay(m, toSchedule(t.steps), t.requirement)
    add(key, r.atStep === undefined ? r.status : `${r.status}@${r.atStep}`, r)
  }
  for (const { name, model } of models) {
    const c = engine.check(model)
    const reqs = c.requirements.map((q) => `${q.id}=${q.status}${q.trace ? `/${q.trace.steps.length}` : ''}`)
    add(`${name} check`, [`${c.verdict}${unknownOf(c)}`, `states=${c.stats.states}`, `steps=${c.stats.steps}`, ...reqs].join(' '), withoutMs(c))
    for (const q of c.requirements) if (q.trace) replayed(`${name} replay check ${q.id}`, model, q.trace)
    for (const actor of model.actors.map((a) => a.id).filter((a) => model.decisions.some((d) => d.actor === a))) {
      const s = engine.solve(model, actor)
      add(`${name} solve ${actor}`, `${s.verdict}${unknownOf(s)} states=${s.stats.states} infoSets=${s.stats.informationSets}`, withoutMs(s))
      const free = JSON.parse(JSON.stringify(model)) as Model
      for (const d of free.decisions) if (d.actor === actor) delete d.policy
      proofTraces(s.proof).forEach((t, i) => replayed(`${name} replay solve ${actor} ${i}`, free, t))
    }
    if (c.verdict === 'HOLDS') {
      const a = engine.attack(model)
      const violated = a.attacks.filter((x) => x.verdict === 'VIOLATED').length
      add(`${name} attack`, `${a.verdict}${unknownOf(a)} smallest=${a.smallest ?? '-'} violated=${violated}/${a.attacks.length}`, withoutMs(a))
      const mutants = new Map(buildMutants(model).map((x) => [x.id, x.model]))
      for (const at of a.attacks) if (at.trace) replayed(`${name} replay attack ${at.id}`, mutants.get(at.id)!, at.trace)
    }
  }
  return out
}

const line = (x: Entry): string => `${x.hash}\t${x.key}\t${x.summary}`

export function render(entries: Entry[]): string {
  const lines = entries.map(line)
  return `${HEADER}\n${lines.join('\n')}\nfingerprint ${hash(lines.join('\n'))} (${entries.length} results)\n`
}

/** Result lines and the total; any other line (a comment, an npm banner) is ignored. */
export function parse(text: string): { entries: Entry[]; total?: string } {
  const entries: Entry[] = []
  let total: string | undefined
  for (const l of text.split(/\r?\n/)) {
    const m = /^([0-9a-f]{16})\t([^\t]+)\t(.*)$/.exec(l)
    if (m) entries.push({ hash: m[1]!, key: m[2]!, summary: m[3]! })
    const t = /^fingerprint ([0-9a-f]{16}) /.exec(l)
    if (t) total = t[1]!
  }
  return total === undefined ? { entries } : { entries, total }
}

/** Every result that differs: changed, then removed (both in reference order), then added. Empty when the output is the same. */
export function compare(ref: Entry[], now: Entry[]): string[] {
  const was = new Map(ref.map((x) => [x.key, x]))
  const is = new Map(now.map((x) => [x.key, x]))
  const out: string[] = []
  for (const x of ref) {
    const y = is.get(x.key)
    if (!y) out.push(`removed ${x.key} (was ${x.summary})`)
    else if (y.hash !== x.hash)
      out.push(y.summary === x.summary ? `changed ${x.key}: ${x.summary} (same summary; traces, captions or other fields differ)` : `changed ${x.key}: was ${x.summary}, now ${y.summary}`)
  }
  for (const y of now) if (!was.has(y.key)) out.push(`added ${y.key}: ${y.summary}`)
  return out
}
