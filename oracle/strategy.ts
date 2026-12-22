import type {
  Execution, Expr, InformationSetId, Model, Policy, Proof, SolveResult, StrategyEntry, Trace,
} from '../src/contract'
import { canonical, digest, readable } from './values'

export interface Selection {
  index: number
  option: string
  history: Execution
}

interface Point {
  id: InformationSetId
  options: string[]
  prefix: Selection[]
}

export interface Loss {
  choices: Selection[]
  trace: Trace
}

function describe({ history, decision, before, ...trigger }: InformationSetId) {
  return { decision, observation: history, trigger, before }
}

// Test the full Cartesian product, in first-reached set order and declared
// option order. A strategy loses iff it admits at least one bad execution.
// An empty product is the one strategy with no choices.
export function enumerate(points: Point[], losses: Loss[], expired: () => boolean) {
  const digits = points.map(() => 0)
  let winner: string[] | undefined
  do {
    if (expired()) return undefined
    const choices = points.map((point, i) => point.options[digits[i]!]!)
    const loses = losses.some(loss => loss.choices.every(pick => choices[pick.index] === pick.option))
    if (!loses && !winner) winner = choices
    let i = digits.length - 1
    while (i >= 0 && digits[i]! + 1 === points[i]!.options.length) {
      digits[i] = 0
      i--
    }
    if (i < 0) break
    digits[i] = digits[i]! + 1
  } while (true)

  if (!winner) {
    const unavoidable = losses.find(l => !l.choices.length)
    const proof: Proof = unavoidable
      ? { kind: 'unavoidable', trace: unavoidable.trace }
      : dilemma(points, losses, 0)!.proof
    return { verdict: 'NO_STRATEGY', proof } as const
  }
  // Perfect recall fixes the entire sequence of earlier decisions at a
  // point. Only report entries whose prefix the winning strategy allows.
  const reached: StrategyEntry[] = []
  for (const [i, point] of points.entries()) {
    if (point.prefix.every(pick => winner[pick.index] === pick.option)) {
      reached.push({ ...describe(point.id), choose: winner[i]! })
    }
  }
  return { verdict: 'STRATEGY_EXISTS', strategy: reached } as const
}

// After enumeration has established impossibility, extract a witness. Group
// losing runs by the next decision and option along their common choice prefix.
// A direct loss needs no later choice. Otherwise every option at a later
// indistinguishable point must itself have a witness.
function dilemma(points: Point[], losses: Loss[], depth: number): { proof: Proof; witness: Loss } | undefined {
  const indices = new Set(losses.map(l => l.choices[depth]!.index))
  for (const index of indices) {
    const point = points[index]!
    const options: Extract<Proof, { kind: 'dilemma' }>['options'] = []
    let witness: Loss | undefined
    for (const option of point.options) {
      const matches = losses.filter(l => {
        const pick = l.choices[depth]!
        return pick.index === index && pick.option === option
      })
      const direct = matches.find(l => l.choices.length === depth + 1)
      if (direct) {
        witness ??= direct
        options.push({ option, history: direct.choices[depth]!.history,
          outcome: { kind: 'violation', trace: direct.trace } })
      } else {
        const later = dilemma(points, matches, depth + 1)
        if (!later) break
        witness ??= later.witness
        options.push({ option, history: later.witness.choices[depth]!.history, outcome: { kind: 'later', proof: later.proof } })
      }
    }
    if (witness && options.length === point.options.length) {
      return { witness, proof: { kind: 'dilemma', ...describe(point.id), options } }
    }
  }
}

export class Game {
  points: Point[] = []
  losses: Loss[] = []
  private indices = new Map<string, number>()

  record(id: InformationSetId, options: string[], prefix: Selection[]) {
    const key = canonical(id)
    const existing = this.indices.get(key)
    if (existing !== undefined) return existing
    const index = this.points.length
    this.points.push({ id, options, prefix })
    this.indices.set(key, index)
    return index
  }
}

export function policies(model: Model, actor: string, strategy: StrategyEntry[]): SolveResult['policies'] {
  const result: Record<string, Policy[]> = {}
  for (const d of model.decisions.filter(d => d.actor === actor)) {
    const table: Extract<Policy, { kind: 'table' }> = { kind: 'table', entries: [] }
    const rules: Extract<Policy, { kind: 'rules' }> = { kind: 'rules', rules: [] }
    const seen = new Map<string, string>()
    let consistent = true
    for (const entry of strategy.filter(e => e.decision === d.id)) {
      const { observation: history, decision, trigger, before, choose } = entry
      const key = digest({ history, decision, ...trigger, before })
      table.entries.push({ key, choose })

      const message = trigger.message
      const pair = canonical([before, message?.fields ?? {}])
      if (seen.has(pair)) {
        if (seen.get(pair) !== choose) consistent = false
        continue
      }
      seen.set(pair, choose)
      const args: Expr[] = []
      for (const v of model.vars.filter(v => readable(v, actor))) {
        args.push({ op: 'eq', args: [{ var: v.id }, { lit: before[v.id]! }] })
      }
      if (message) {
        for (const { name } of model.messages.find(m => m.id === message.type)!.fields) {
          args.push({ op: 'eq', args: [{ field: name }, { lit: message.fields[name]! }] })
        }
      }
      rules.rules.push({ when: args.length ? { op: 'and', args } : { lit: true }, choose })
    }
    result[d.id] = consistent ? [table, rules] : [table]
  }
  return result
}
