/**
 * solve(model, actor): is there any correct policy for this actor? (contract 5.3 and 5.4)
 *
 * 1. Explore the game graph forward: nodes carry the actor's observation history, and each
 *    decision point of the actor is one edge with a child per enabled option.
 * 2. Backward induction: lost(node) and won(information set), memoised. The graph is acyclic
 *    once ZENO is excluded, and every option adds an event to the history, so an information
 *    set never depends on itself.
 * 3. A strategy (first winning option, reached sets in first-reached order) or a proof.
 */
import { RESULT_SCHEMA, type Execution, type Expr, type Limits, type Model, type Policy, type Proof, type SolveResult, type StrategyEntry, type Trace, type Value } from '../contract'
import { canonicalJson, hashModel } from './canonical'
import { decisionDiagnostics, emptyStats, ENGINE_VERSION, hasDraft, incompleteCodes, resolveLimits, tableActors, type Clock } from './check'
import { executionAlong, explore, pathTo, type Edge, type Exploration, type InfoSet } from './explore'
import { compile, type Move } from './semantics'
import { validate } from './validate'

interface Hop {
  from: number
  move: Move
  to: number
}

function allExecutions(p: Proof, out: Execution[] = []): Execution[] {
  if (p.kind === 'unavoidable') out.push(p.trace)
  else
    for (const o of p.options) {
      out.push(o.history)
      if (o.outcome.kind === 'violation') out.push(o.outcome.trace)
      else allExecutions(o.outcome.proof, out)
    }
  return out
}

export function solve(model: Model, actor: string, limitsIn: Partial<Limits> | undefined, clock: Clock): SolveResult {
  const t0 = clock()
  const limits = resolveLimits(limitsIn)
  const diags = validate(model)
  const result: SolveResult = {
    schema: RESULT_SCHEMA,
    engine: ENGINE_VERSION,
    modelHash: '',
    op: 'solve',
    provisional: false,
    verdict: 'UNKNOWN',
    actor,
    diagnostics: diags,
    stats: emptyStats(),
    limits,
  }
  const finish = (): SolveResult => {
    result.stats.ms = clock() - t0
    return result
  }
  if (diags.some((d) => d.severity === 'error')) {
    try {
      result.modelHash = hashModel(model)
    } catch {
      result.modelHash = ''
    }
    result.unknown = { code: 'INVALID_MODEL', detail: `The model has ${diags.filter((d) => d.severity === 'error').length} validation error(s).` }
    return finish()
  }
  result.modelHash = hashModel(model)
  result.provisional = hasDraft(model)
  if (!model.actors.some((a) => a.id === actor)) {
    result.unknown = { code: 'UNSUPPORTED_SOLVE', detail: `There is no actor "${actor}" in the model.` }
    return finish()
  }
  if (model.faults.crash.includes(actor)) {
    const label = model.actors.find((a) => a.id === actor)!.label
    result.unknown = { code: 'UNSUPPORTED_SOLVE', detail: `"${label}" may crash, and solve assumes the deciding actor never forgets.` }
    return finish()
  }

  const ctx = compile(model)
  const tracked = [actor, ...tableActors(model, actor).filter((a) => a !== actor)]
  const x = explore(ctx, { tracked, solveActor: actor, limits, clock, t0, recordEdges: true })
  result.diagnostics = [...diags, ...decisionDiagnostics(model, x)]
  result.stats = { states: x.states.length, steps: x.steps, informationSets: x.infoSets.length, longestTrace: 0, ms: 0 }
  const problems = incompleteCodes(x, limits, false)
  if (problems.length) {
    const first = problems[0]!
    result.unknown = { code: first.code, detail: first.detail }
    if (first.trace) {
      result.unknown.trace = first.trace
      result.stats.longestTrace = first.trace.steps.length
    }
    return finish()
  }

  const g = new Game(x, model, actor)
  if (!g.lost(0)) {
    if (result.provisional) {
      result.unknown = { code: 'DRAFT_CARDS', detail: 'A strategy exists, but some cards are still drafts; confirm them for a verdict.' }
      return finish()
    }
    result.verdict = 'STRATEGY_EXISTS'
    const { strategy, policies } = g.strategy()
    result.strategy = strategy
    result.policies = policies
    return finish()
  }
  if (result.provisional) {
    result.unknown = { code: 'DRAFT_CARDS', detail: 'No strategy was found, but some cards are still drafts; confirm them for a verdict.' }
    return finish()
  }
  result.verdict = 'NO_STRATEGY'
  result.proof = g.proof()
  result.stats.longestTrace = Math.max(0, ...allExecutions(result.proof).map((e) => e.steps.length))
  return finish()
}

/** Backward induction over an explored game graph. */
class Game {
  private lostMemo: Int8Array
  /** Per information set: -2 not computed, -1 not won, else index into the decision's options. */
  private wonMemo: Int32Array
  private distMemo = new Map<number, { d: number; edge: number }>()
  private advMemo = new Map<number, { d: number; edge: number }>()
  private options: Map<string, string[]>

  constructor(
    private x: Exploration,
    private model: Model,
    private actor: string,
  ) {
    this.lostMemo = new Int8Array(x.states.length).fill(-1)
    this.wonMemo = new Int32Array(x.infoSets.length).fill(-2)
    this.options = new Map(model.decisions.map((d) => [d.id, d.options]))
  }

  private optionChild(edge: Extract<Edge, { kind: 'dec' }>, option: string): number | undefined {
    const o = edge.options.find((p) => this.x.ctx.transitions[p.move.t!]!.id === option)
    return o?.child
  }

  private decEdge(p: { node: number; edge: number }): Extract<Edge, { kind: 'dec' }> {
    return this.x.edges[p.node]![p.edge] as Extract<Edge, { kind: 'dec' }>
  }

  lost(n: number): boolean {
    const memo = this.lostMemo[n]!
    if (memo === 1) return true
    if (memo === 0) return false
    if (memo === 2) throw new Error('solve: cycle in the game graph')
    this.lostMemo[n] = 2
    let lost = this.x.violated[n]!.length > 0
    if (!lost)
      for (const e of this.x.edges[n]!) {
        if (e.kind === 'adv' ? e.child >= 0 && this.lost(e.child) : !this.won(e.infoSet)) {
          lost = true
          break
        }
      }
    this.lostMemo[n] = lost ? 1 : 0
    return lost
  }

  /** The index (in the decision's options) of the first option that wins at every point, or -1. */
  choice(i: number): number {
    const memo = this.wonMemo[i]!
    if (memo !== -2) return memo
    const info = this.x.infoSets[i]!
    const opts = this.options.get(info.decision)!
    let found = -1
    for (let k = 0; k < opts.length && found < 0; k++) {
      const ok = info.points.every((p) => {
        const child = this.optionChild(this.decEdge(p), opts[k]!)
        return child !== undefined && child >= 0 && !this.lost(child)
      })
      if (ok) found = k
    }
    this.wonMemo[i] = found
    return found
  }

  won(i: number): boolean {
    return this.choice(i) >= 0
  }

  // --- strategy -----------------------------------------------------------------------------

  strategy(): { strategy: StrategyEntry[]; policies: Record<string, Policy[]> } {
    const x = this.x
    const reached: number[] = []
    const seenSet = new Set<number>()
    const seen = new Uint8Array(x.states.length)
    const queue = [0]
    seen[0] = 1
    for (let q = 0; q < queue.length; q++) {
      for (const e of x.edges[queue[q]!]!) {
        let child: number
        if (e.kind === 'adv') child = e.child
        else {
          if (!seenSet.has(e.infoSet)) {
            seenSet.add(e.infoSet)
            reached.push(e.infoSet)
          }
          child = this.optionChild(e, this.options.get(e.decision)![this.choice(e.infoSet)]!)!
        }
        if (child >= 0 && !seen[child]) {
          seen[child] = 1
          queue.push(child)
        }
      }
    }
    const strategy: StrategyEntry[] = reached.map((i) => {
      const info = x.infoSets[i]!
      return {
        decision: info.decision,
        observation: x.histories.events(info.history),
        trigger: this.trigger(info),
        before: info.before,
        choose: this.options.get(info.decision)![this.choice(i)]!,
      }
    })
    const policies: Record<string, Policy[]> = {}
    for (const d of this.model.decisions) {
      if (d.actor !== this.actor) continue
      const mine = reached.filter((i) => x.infoSets[i]!.decision === d.id)
      const list: Policy[] = [{ kind: 'table', entries: mine.map((i) => ({ key: x.infoSets[i]!.key, choose: this.options.get(d.id)![this.choice(i)]! })) }]
      const rules = this.rulesPolicy(d.id, mine)
      if (rules) list.push(rules)
      policies[d.id] = list
    }
    return { strategy, policies }
  }

  private trigger(info: InfoSet): StrategyEntry['trigger'] {
    const t: StrategyEntry['trigger'] = { via: info.via, at: info.at }
    if (info.message) t.message = info.message
    if (info.timer !== undefined) t.timer = info.timer
    return t
  }

  /** A rules policy when the choice depends on the snapshot and message fields alone (5.4). */
  private rulesPolicy(decision: string, sets: number[]): Policy | undefined {
    if (!sets.length) return undefined
    const x = this.x
    const order: string[] = []
    const chosen = new Map<string, { info: InfoSet; choose: string }>()
    for (const i of sets) {
      const info = x.infoSets[i]!
      const k = canonicalJson([info.before, info.message?.fields ?? {}])
      const choose = this.options.get(decision)![this.choice(i)]!
      const prev = chosen.get(k)
      if (prev) {
        if (prev.choose !== choose) return undefined
        continue
      }
      chosen.set(k, { info, choose })
      order.push(k)
    }
    const readable = x.ctx.readable[this.actor]!
    return {
      kind: 'rules',
      rules: order.map((k) => {
        const { info, choose } = chosen.get(k)!
        const tests: Expr[] = readable.map((v) => ({ op: 'eq', args: [{ var: v }, { lit: info.before[v] as Value }] }))
        if (info.message) for (const f of x.ctx.msgFieldTypes[info.message.type]!) tests.push({ op: 'eq', args: [{ field: f.name }, { lit: info.message.fields[f.name] as Value }] })
        return { when: tests.length ? { op: 'and', args: tests } : { lit: true }, choose }
      }),
    }
  }

  // --- proof --------------------------------------------------------------------------------

  /** Shortest way for the adversary to win from a lost node: 0 at a violation or a lost decision edge. */
  private dist(n: number): { d: number; edge: number } {
    const got = this.distMemo.get(n)
    if (got) return got
    let best = { d: this.x.violated[n]!.length ? 0 : Infinity, edge: -1 }
    if (best.d !== 0) {
      this.x.edges[n]!.forEach((e, k) => {
        let d = Infinity
        if (e.kind === 'dec') d = this.won(e.infoSet) ? Infinity : 0
        else if (e.child >= 0 && this.lost(e.child)) d = 1 + this.dist(e.child).d
        if (d < best.d) best = { d, edge: k }
      })
    }
    this.distMemo.set(n, best)
    return best
  }

  /** Shortest path to a violation using adversary steps only (the actor gets no say), or Infinity. */
  private advDist(n: number): { d: number; edge: number } {
    const got = this.advMemo.get(n)
    if (got) return got
    let best = { d: this.x.violated[n]!.length ? 0 : Infinity, edge: -1 }
    if (best.d !== 0) {
      this.x.edges[n]!.forEach((e, k) => {
        if (e.kind !== 'adv' || e.child < 0) return
        const d = 1 + this.advDist(e.child).d
        if (d < best.d) best = { d, edge: k }
      })
    }
    this.advMemo.set(n, best)
    return best
  }

  /**
   * Follows the adversary's win from `n`. If the adversary can reach a violation on its own, the
   * shortest such path; otherwise the shortest path to a lost decision point of the actor.
   */
  private force(n: number): { hops: Hop[]; end: { node: number } | { node: number; infoSet: number } } {
    const hops: Hop[] = []
    if (this.advDist(n).d < Infinity) {
      for (;;) {
        const b = this.advDist(n)
        if (b.edge < 0) return { hops, end: { node: n } }
        const e = this.x.edges[n]![b.edge] as Extract<Edge, { kind: 'adv' }>
        hops.push({ from: n, move: e.move, to: e.child })
        n = e.child
      }
    }
    for (;;) {
      const b = this.dist(n)
      if (b.edge < 0) return { hops, end: { node: n } }
      const e = this.x.edges[n]![b.edge]!
      if (e.kind === 'dec') return { hops, end: { node: n, infoSet: e.infoSet } }
      hops.push({ from: n, move: e.move, to: e.child })
      n = e.child
    }
  }

  private hopsTo(n: number): Hop[] {
    const path = pathTo(this.x, n)
    const out: Hop[] = []
    for (let k = 1; k < path.length; k++) out.push({ from: path[k - 1]!, move: this.x.move[path[k]!]!, to: path[k]! })
    return out
  }

  private traceAlong(hops: Hop[]): Trace {
    const ex = executionAlong(this.x, hops)
    const last = hops.length ? hops[hops.length - 1]!.to : 0
    const req = this.model.requirements[this.x.violated[last]![0]!]!
    return { requirement: req.id, ...ex }
  }

  proof(): Proof {
    const f = this.force(0)
    if (!('infoSet' in f.end)) return { kind: 'unavoidable', trace: this.traceAlong(f.hops) }
    return this.dilemma(f.end.infoSet)
  }

  private dilemma(i: number): Proof {
    const x = this.x
    const info = x.infoSets[i]!
    const enabled = new Set(this.decEdge(info.points[0]!).options.map((o) => x.ctx.transitions[o.move.t!]!.id))
    const options = this.options.get(info.decision)!.filter((o) => enabled.has(o))
    return {
      kind: 'dilemma',
      decision: info.decision,
      observation: x.histories.events(info.history),
      trigger: this.trigger(info),
      before: info.before,
      options: options.map((option) => {
        // The first point (in discovery order) where this option loses.
        let at: { node: number; edge: number } | undefined
        let child = -1
        for (const p of info.points) {
          const c = this.optionChild(this.decEdge(p), option)
          if (c !== undefined && c >= 0 && this.lost(c)) {
            at = p
            child = c
            break
          }
        }
        if (!at) throw new Error('solve: a lost information set with a winning option')
        const prefix = this.hopsTo(at.node)
        const history = executionAlong(x, prefix)
        if (!prefix.length) history.final = x.states[0]!
        const move = this.decEdge(at).options.find((o) => x.ctx.transitions[o.move.t!]!.id === option)!.move
        const f = this.force(child)
        const hops = [...prefix, { from: at.node, move, to: child }, ...f.hops]
        const outcome = 'infoSet' in f.end ? { kind: 'later' as const, proof: this.dilemma(f.end.infoSet) } : { kind: 'violation' as const, trace: this.traceAlong(hops) }
        return { option, history, outcome }
      }),
    }
  }
}
