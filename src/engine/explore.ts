/**
 * Breadth-first exploration of nodes (contract sections 3, 5.1, 5.2 and 6).
 * A node is a state plus the observation history of every tracked actor. The queue is the
 * node array itself (index-based), the seen-map is keyed by a canonical string, and each node
 * keeps the first predecessor that discovered it.
 */
import type { Decision, Execution, Limits, ObsEvent, State, Value } from '../contract'
import { canonicalJson, sha256Hex } from './canonical'
import { EvalRangeError, evalExpr } from './expr'
import { applyMove, enumerate, fieldsJson, initialState, observe, readableSnapshot, stateKey, testRequirements, viaOf, type Ctx, type Move } from './semantics'
import { describe } from './trace'

export interface ExploreOptions {
  /** Actors whose observation histories are part of a node's identity. */
  tracked: string[]
  /** Under solve: this actor's decisions become decision edges and its stored policies are ignored. */
  solveActor?: string
  limits: Limits
  clock: () => number
  /** Clock value the time limit counts from. */
  t0: number
  /** Keep the full edge list of every node (solve needs the game graph). */
  recordEdges: boolean
}

export interface DecisionOption {
  move: Move
  /** Child node, or -1 when the successor was not created (range error, overflow, limit). */
  child: number
}

export type Edge =
  | { kind: 'adv'; move: Move; child: number }
  | { kind: 'dec'; infoSet: number; decision: string; options: DecisionOption[] }

export interface InfoSet {
  key: string
  /** Canonical JSON of the information-set identifier. */
  json: string
  decision: string
  history: number
  via: ObsEvent['via']
  message?: { type: string; fields: Record<string, Value> }
  timer?: string
  at: number
  before: Record<string, Value>
  /** Decision points, in discovery order: node and edge index. */
  points: { node: number; edge: number }[]
}

export interface Problem {
  code: 'RANGE_ERROR' | 'INFLIGHT_OVERFLOW'
  detail: string
  node: number
  /** The attempted step; absent when the problem is in a requirement predicate at `node`. */
  move?: Move
}

export interface Exploration {
  ctx: Ctx
  states: State[]
  parent: number[]
  move: (Move | null)[]
  hist: number[][]
  violated: number[][]
  edges: Edge[][]
  firstViolation: (number | undefined)[]
  rangeError?: Problem
  overflow?: Problem
  zeno: boolean
  stateLimit: boolean
  timeLimit: boolean
  infoSetLimit: boolean
  openDecisions: Set<string>
  policyGaps: Set<string>
  steps: number
  infoSets: InfoSet[]
  histories: Histories
}

/**
 * A short key equal exactly when two events of one model are equal. The transition fixes the actor, `via` and the
 * timer, so the event is the transition, the clock, the message fields, and the before and after values of the
 * actor's readable vars.
 */
function eventKey(ctx: Ctx, ev: ObsEvent): string {
  const t = ctx.transIndex.get(ev.transition)!
  const vars = ctx.readable[ctx.transitions[t]!.actor]!
  const out: number[] = [t, ev.at]
  for (const v of vars) out.push(ctx.varCode[ctx.varIndex.get(v)!]!(ev.before[v]!))
  for (const v of vars) out.push(ctx.varCode[ctx.varIndex.get(v)!]!(ev.after[v]!))
  // Every code here is small (indices, the clock up to 12, values within a 17-wide range), so one unit each.
  const k = String.fromCharCode(...out)
  return ev.message ? k + fieldsJson(ev.message.fields) : k
}

/** Interned observation histories. Id 0 is the empty history. */
export class Histories {
  parent: number[] = [-1]
  event: (ObsEvent | null)[] = [null]
  json: string[] = ['[]']
  private ids = new Map<string, number>()

  /** With the model's context, events are matched by a short key; without it, by their canonical JSON. */
  constructor(private readonly ctx?: Ctx) {}

  extend(h: number, ev: ObsEvent): number {
    const k = `${h}|${this.ctx ? eventKey(this.ctx, ev) : canonicalJson(ev)}`
    const got = this.ids.get(k)
    if (got !== undefined) return got
    const ej = canonicalJson(ev)
    const id = this.parent.length
    this.parent.push(h)
    this.event.push(ev)
    const pj = this.json[h]!
    this.json.push(pj === '[]' ? `[${ej}]` : `${pj.slice(0, -1)},${ej}]`)
    this.ids.set(k, id)
    return id
  }

  events(h: number): ObsEvent[] {
    const out: ObsEvent[] = []
    for (let x = h; x > 0; x = this.parent[x]!) out.push(this.event[x]!)
    return out.reverse()
  }
}

/** Canonical JSON of a flat record of values (keys sorted by UTF-16 code unit), as canonicalJson gives it. */
function flatJson(r: Record<string, Value>): string {
  const keys = Object.keys(r).sort()
  let s = '{'
  for (let i = 0; i < keys.length; i++) s += (i ? ',' : '') + JSON.stringify(keys[i]) + ':' + JSON.stringify(r[keys[i]!])
  return s + '}'
}

/** Canonical JSON of an information-set identifier (contract 5.3), built around an interned history. */
export function infoSetJson(historyJson: string, decision: string, via: string, at: number, before: Record<string, Value>, message?: { type: string; fields: Record<string, Value> }, timer?: string): string {
  // Keys in UTF-16 order: at, before, decision, history, message, timer, via; message keys: fields, type.
  let s = `{"at":${at},"before":${flatJson(before)},"decision":${JSON.stringify(decision)},"history":${historyJson}`
  if (message) s += `,"message":{"fields":${fieldsJson(message.fields)},"type":${JSON.stringify(message.type)}}`
  if (timer !== undefined) s += `,"timer":${JSON.stringify(timer)}`
  return s + `,"via":${JSON.stringify(via)}}`
}

/** True when the directed graph has a cycle (iterative three-colour DFS). */
function hasCycle(adj: number[][]): boolean {
  const n = adj.length
  const colour = new Uint8Array(n)
  const stack: number[] = []
  const pos: number[] = []
  for (let r = 0; r < n; r++) {
    if (colour[r]) continue
    stack.push(r)
    pos.push(0)
    colour[r] = 1
    while (stack.length) {
      const v = stack[stack.length - 1]!
      const i = pos[pos.length - 1]!
      const out = adj[v]!
      if (i < out.length) {
        pos[pos.length - 1] = i + 1
        const w = out[i]!
        if (colour[w] === 1) return true
        if (colour[w] === 0) {
          colour[w] = 1
          stack.push(w)
          pos.push(0)
        }
      } else {
        colour[v] = 2
        stack.pop()
        pos.pop()
      }
    }
  }
  return false
}

/** Table policies by decision id (key to option), skipping the solved actor's own decisions. */
export function tablesOf(ctx: Ctx, solveActor?: string): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>()
  for (const d of ctx.model.decisions) if (d.policy?.kind === 'table' && d.actor !== solveActor) out.set(d.id, new Map(d.policy.entries.map((e) => [e.key, e.choose])))
  return out
}

/** The option a stored policy names at a decision point, or null when it names none. */
function policyChoice(ctx: Ctx, d: Decision, s: State, mv: Move, historyJson: (actor: string) => string, tables: Map<string, Map<string, string>>): string | null {
  const p = d.policy!
  if (p.kind === 'rules') {
    for (const r of p.rules) {
      try {
        if (evalExpr(r.when, { vals: s.vals, params: ctx.params, now: s.now, fields: mv.msg?.fields }) === true) return r.choose
      } catch (e) {
        if (!(e instanceof EvalRangeError)) throw e
        return null
      }
    }
    return null
  }
  const json = infoSetJson(historyJson(d.actor), d.id, viaOf(mv.kind)!, s.now, readableSnapshot(ctx, d.actor, s), mv.msg ? { type: mv.msg.type, fields: mv.msg.fields } : undefined, mv.timer)
  return tables.get(d.id)!.get(sha256Hex(json)) ?? null
}

export interface Selection {
  /** Moves to follow (standalone steps and the options policies allow). Decision options of the solved actor are not in it. */
  keep: { has(mv: Move): boolean }
  /** Under solve: first option move of each decision point of the solved actor, mapped to all its options. */
  decisionEdges: Map<Move, Move[]>
  gaps: string[]
  open: string[]
}

const KEEP_ALL = { has: () => true }
const NO_EDGES: Map<Move, Move[]> = new Map()

/**
 * Who picks what (contract section 4 and 5.2): groups decision options by occurrence and applies
 * stored policies. A policy that names no enabled option leaves every option open (POLICY_GAP).
 */
export function selectMoves(ctx: Ctx, s: State, moves: Move[], historyJson: (actor: string) => string, tables: Map<string, Map<string, string>>, solveActor?: string): Selection {
  // Standalone moves are always kept; only decision options are filtered, so only they are recorded.
  if (!moves.some((mv) => mv.decision)) return { keep: KEEP_ALL, decisionEdges: NO_EDGES, gaps: [], open: [] }
  // Options of one decision for one occurrence form a group; groups keep the order of their first option.
  const groups: Move[][] = []
  const kept = new Set<Move>()
  for (const mv of moves) {
    if (!mv.decision) continue
    const g = groups.find((x) => x[0]!.decision === mv.decision && x[0]!.occ === mv.occ)
    if (g) g.push(mv)
    else groups.push([mv])
  }
  const keep = { add: (m: Move) => kept.add(m) }
  const sel: Selection = { keep: { has: (m) => !m.decision || kept.has(m) }, decisionEdges: new Map(), gaps: [], open: [] }
  for (const g of groups) {
    const d = ctx.decisionOf.get(ctx.transitions[g[0]!.t!]!.id)!
    if (d.actor === solveActor) {
      sel.decisionEdges.set(g[0]!, g)
      continue
    }
    if (d.policy) {
      const choice = policyChoice(ctx, d, s, g[0]!, historyJson, tables)
      const picked = g.find((m) => ctx.transitions[m.t!]!.id === choice)
      if (picked) keep.add(picked)
      else {
        sel.gaps.push(d.id)
        for (const m of g) keep.add(m)
      }
    } else {
      if (g.length >= 2) sel.open.push(d.id)
      for (const m of g) keep.add(m)
    }
  }
  return sel
}

export function explore(ctx: Ctx, opt: ExploreOptions): Exploration {
  const histories = new Histories(ctx)
  const tableMaps = tablesOf(ctx, opt.solveActor)
  const trackedIndex = new Map(opt.tracked.map((a, i) => [a, i]))
  const solveIdx = opt.solveActor !== undefined ? trackedIndex.get(opt.solveActor) : undefined

  const x: Exploration = {
    ctx,
    states: [],
    parent: [],
    move: [],
    hist: [],
    violated: [],
    edges: [],
    firstViolation: ctx.model.requirements.map(() => undefined),
    zeno: false,
    stateLimit: false,
    timeLimit: false,
    infoSetLimit: false,
    openDecisions: new Set(),
    policyGaps: new Set(),
    steps: 0,
    infoSets: [],
    histories,
  }
  // A node is a state plus the tracked histories: first the state's id (by its key), then the histories within it.
  const stateIds = new Map<string, number>()
  // With no tracked actors a node is its state, so the state's id is enough.
  const tracking = opt.tracked.length > 0
  const nodesOfState: Map<number | string, number>[] = []
  const nodeOfState: number[] = []
  const projAdj: number[][] = []
  const nodeStateId: number[] = []
  const infoSetIds = new Map<string, number>()
  // CR-005: nodes whose state has a requirement predicate that raised a range error; they get no successors.
  const unevaluable = new Set<number>()
  let nextZenoCheck = 1024

  const histKey = (h: number[]): number | string => (h.length === 0 ? 0 : h.length === 1 ? h[0]! : h.join(','))

  const create = (s: State, h: number[], sk: string, parent: number, mv: Move | null, known?: number): number => {
    const id = x.states.length
    x.states.push(s)
    x.parent.push(parent)
    x.move.push(mv)
    x.hist.push(h)
    if (opt.recordEdges) x.edges.push([])
    let sid = known ?? stateIds.get(sk)
    if (sid === undefined) {
      sid = projAdj.length
      stateIds.set(sk, sid)
      projAdj.push([])
      if (tracking) nodesOfState.push(new Map())
      else nodeOfState.push(id)
    }
    nodeStateId.push(sid)
    if (tracking) nodesOfState[sid]!.set(histKey(h), id)
    const rt = testRequirements(ctx, s)
    x.violated.push(rt.violated)
    for (const r of rt.violated) if (x.firstViolation[r] === undefined) x.firstViolation[r] = id
    if (rt.error) {
      x.rangeError ??= { code: 'RANGE_ERROR', detail: rt.error, node: id }
      unevaluable.add(id)
    }
    return id
  }

  const s0 = initialState(ctx)
  create(s0, opt.tracked.map(() => 0), stateKey(ctx, s0), -1, null)

  let stop = false
  for (let i = 0; i < x.states.length && !stop; i++) {
    if (opt.clock() - opt.t0 > opt.limits.maxMs) {
      x.timeLimit = true
      break
    }
    if (x.violated[i]!.length || unevaluable.has(i)) continue
    const s = x.states[i]!
    const moves = enumerate(ctx, s)

    const sel = selectMoves(ctx, s, moves, (actor) => histories.json[x.hist[i]![trackedIndex.get(actor)!]!]!, tableMaps, opt.solveActor)
    for (const d of sel.gaps) x.policyGaps.add(d)
    for (const d of sel.open) x.openDecisions.add(d)
    const keep = sel.keep
    const decEdgeAt = sel.decisionEdges

    const successor = (mv: Move): number => {
      x.steps++
      const ap = applyMove(ctx, s, mv)
      if (ap.error) {
        const p: Problem = { code: ap.error.code, detail: ap.error.detail, node: i, move: mv }
        if (ap.error.code === 'RANGE_ERROR') x.rangeError ??= p
        else x.overflow ??= p
        return -1
      }
      let h = x.hist[i]!
      if (mv.t !== undefined && trackedIndex.has(ctx.transitions[mv.t]!.actor)) {
        const a = ctx.transitions[mv.t]!.actor
        const ev = observe(ctx, a, s, mv, ap.state)!
        h = h.slice()
        h[trackedIndex.get(a)!] = histories.extend(h[trackedIndex.get(a)!]!, ev)
      }
      const sk = stateKey(ctx, ap.state)
      const sid = stateIds.get(sk)
      let child = sid === undefined ? undefined : tracking ? nodesOfState[sid]!.get(histKey(h)) : nodeOfState[sid]
      if (child === undefined) {
        if (x.states.length >= opt.limits.maxStates) {
          x.stateLimit = true
          stop = true
          return -1
        }
        child = create(ap.state, h, sk, i, mv, sid)
      }
      if (mv.kind !== 'tick') projAdj[nodeStateId[i]!]!.push(nodeStateId[child]!)
      return child
    }

    for (const mv of moves) {
      if (stop) break
      if (mv.decision) {
        const g = decEdgeAt.get(mv)
        if (g) {
          // A decision point of the solved actor: one edge, one child per option.
          const d = mv.decision
          const hj = histories.json[x.hist[i]![solveIdx!]!]!
          const before = readableSnapshot(ctx, opt.solveActor!, s)
          const message = mv.msg ? { type: mv.msg.type, fields: mv.msg.fields } : undefined
          const via = viaOf(mv.kind)!
          const json = infoSetJson(hj, d, via, s.now, before, message, mv.timer)
          let is = infoSetIds.get(json)
          if (is === undefined) {
            if (x.infoSets.length >= opt.limits.maxInformationSets) {
              x.infoSetLimit = true
              stop = true
              break
            }
            is = x.infoSets.length
            infoSetIds.set(json, is)
            const info: InfoSet = { key: sha256Hex(json), json, decision: d, history: x.hist[i]![solveIdx!]!, via, at: s.now, before, points: [] }
            if (message) info.message = message
            if (mv.timer !== undefined) info.timer = mv.timer
            x.infoSets.push(info)
          }
          const options: DecisionOption[] = []
          for (const om of g) {
            if (stop) break
            options.push({ move: om, child: successor(om) })
          }
          if (opt.recordEdges) {
            x.infoSets[is]!.points.push({ node: i, edge: x.edges[i]!.length })
            x.edges[i]!.push({ kind: 'dec', infoSet: is, decision: d, options })
          }
          continue
        }
        if (!keep.has(mv)) continue
      }
      const child = successor(mv)
      if (opt.recordEdges && !stop) x.edges[i]!.push({ kind: 'adv', move: mv, child })
    }

    // With tracked histories a loop in one instant creates nodes without end, so look for a
    // cycle on the state projection as the node count doubles, not only at the end.
    if (opt.tracked.length && x.states.length >= nextZenoCheck) {
      nextZenoCheck *= 2
      if (hasCycle(projAdj)) {
        x.zeno = true
        break
      }
    }
  }
  if (!x.zeno && hasCycle(projAdj)) x.zeno = true
  return x
}

/** Node indices from the initial node to `node`. */
export function pathTo(x: Exploration, node: number): number[] {
  const out: number[] = []
  for (let n = node; n >= 0; n = x.parent[n]!) out.push(n)
  return out.reverse()
}

/** The execution along first predecessors to `node`, optionally followed by one attempted step. */
export function executionTo(x: Exploration, node: number, extra?: Move): Execution {
  const path = pathTo(x, node)
  const steps = []
  for (let k = 1; k < path.length; k++) steps.push(describe(x.ctx, k - 1, x.states[path[k - 1]!]!, x.move[path[k]!]!))
  if (extra) steps.push(describe(x.ctx, steps.length, x.states[node]!, extra))
  return { steps, final: x.states[node]! }
}

/** An execution that follows explicit (node, move) hops from the initial node. */
export function executionAlong(x: Exploration, hops: { from: number; move: Move; to: number }[]): Execution {
  const steps = hops.map((h, k) => describe(x.ctx, k, x.states[h.from]!, h.move))
  const last = hops.length ? hops[hops.length - 1]!.to : 0
  return { steps, final: x.states[last]! }
}
