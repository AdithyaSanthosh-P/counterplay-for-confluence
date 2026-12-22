import {
  DEFAULT_LIMITS, RESULT_SCHEMA,
  type CheckResult, type Diagnostic, type Execution, type Limits, type Model, type SolveResult,
  type StepKind, type Trace, type TraceStep, type UnknownCode,
} from '../src/contract'
import { advance, enabled, information, initial, options, permitted, traceStep, type Move, type Position } from './steps'
import { enumerate, Game, policies, type Selection } from './strategy'
import { inspect } from './validation'
import { cards, hashModel } from './values'

type Envelope = Omit<CheckResult, 'op' | 'verdict' | 'requirements'>
const priority: UnknownCode[] = [
  'INVALID_MODEL', 'UNSUPPORTED_SOLVE', 'RANGE_ERROR', 'INFLIGHT_OVERFLOW', 'ZENO',
  'STATE_LIMIT', 'INFORMATION_SET_LIMIT', 'TIME_LIMIT', 'DRAFT_CARDS', 'NO_ATTACKS',
]

export function run(model: Model, overrides?: Partial<Limits>) {
  const started = performance.now()
  const diagnostics = inspect(model)
  const error = diagnostics.find(d => d.severity === 'error')
  const result: Envelope = {
    schema: RESULT_SCHEMA, engine: 'oracle/1', modelHash: hashModel(model),
    provisional: cards(model).some(c => c?.status === 'draft'),
    limits: { ...DEFAULT_LIMITS.resolver, ...overrides }, diagnostics,
    stats: { states: 0, steps: 0, informationSets: 0, longestTrace: 0, ms: 0 },
  }
  function incomplete(code: UnknownCode, detail: string, trace?: Execution) {
    if (!result.unknown || priority.indexOf(code) < priority.indexOf(result.unknown.code)) {
      result.unknown = { code, detail, ...(trace && { trace }) }
    }
  }
  if (error) incomplete('INVALID_MODEL', error.message)
  if (result.provisional) incomplete('DRAFT_CARDS', 'One or more cards are unconfirmed')
  function expired() {
    if (performance.now() - started < result.limits.maxMs) return false
    incomplete('TIME_LIMIT', 'Time limit reached')
    return true
  }
  function finish() {
    result.stats.ms = Math.round(performance.now() - started)
    return result
  }
  return { result, incomplete, expired, finish }
}

interface Path extends Position {
  parent?: Path
  step?: TraceStep
  depth: number
  physical: string
  choices: Selection[]
  moves: Move[]
}

function execution(path: Path, attempted?: TraceStep): Execution {
  const steps: TraceStep[] = []
  for (let p: Path | undefined = path; p?.step; p = p.parent) steps.push(p.step)
  steps.reverse()
  if (attempted) steps.push(attempted)
  return { final: path.state, steps }
}

// A projected cycle can span edges from different histories, even if no
// single execution repeats a physical state. Test the union of the edges.
function cyclic(edges: Map<string, Set<string>>) {
  const incoming = new Map<string, number>()
  for (const [from, targets] of edges) {
    if (!incoming.has(from)) incoming.set(from, 0)
    for (const to of targets) incoming.set(to, (incoming.get(to) ?? 0) + 1)
  }
  const roots = [...incoming.keys()].filter(key => !incoming.get(key))
  for (const key of roots) {
    for (const to of edges.get(key) ?? []) {
      const count = incoming.get(to)! - 1
      incoming.set(to, count)
      if (!count) roots.push(to)
    }
  }
  return roots.length < incoming.size
}

function explore(model: Model, overrides?: Partial<Limits>, actor?: string) {
  const context = run(model, overrides)
  const { result, expired, incomplete } = context
  const { diagnostics, stats, limits } = result
  const game = new Game()
  const traces = new Map<string, Trace>()
  const kinds = new Set<StepKind>()
  const env = { suppressed: new Set<string>(), changed: new Set<string>(), selfLoops: new Set<string>() }
  const output = { ...context, game, traces, kinds, env }
  if (result.unknown?.code === 'INVALID_MODEL') return output
  if (actor !== undefined && (!model.actors.some(a => a.id === actor) || model.faults.crash.includes(actor))) {
    incomplete('UNSUPPORTED_SOLVE', 'Choose an existing actor that cannot crash')
    return output
  }

  const distinct = new Set<string>()
  const reached = new Set<string>()
  const edges = new Map<string, Set<string>>()
  let limited = false
  let frontier: Path[] = []

  // Count distinct nodes for §6, but never use membership to skip an
  // execution. Only a cycle on this very path stops further unfolding.
  function create(pos: Position, choices: Selection[], parent?: Path, step?: TraceStep) {
    // initial and advance construct records in declaration order, never add
    // variable keys and keep inflight sorted. Within this model their JSON
    // is already stable. External hashes still require canonical key order.
    const physical = JSON.stringify(pos.state)
    if (step?.kind === 'env') {
      const fired = physical === parent?.physical ? env.selfLoops : env.changed
      fired.add(step.transition!)
    }
    // Even if the next history would exceed the node limit, the step
    // can already close a cycle on the physical projection (§6).
    if (parent && parent.state.now === pos.state.now) {
      const targets = edges.get(parent.physical) ?? new Set()
      targets.add(physical)
      edges.set(parent.physical, targets)
    }
    const key = physical + JSON.stringify(pos.histories)
    if (distinct.size >= limits.maxStates && !distinct.has(key)) {
      incomplete('STATE_LIMIT', 'State limit reached')
      limited = true
      return
    }
    distinct.add(key)
    stats.states = distinct.size
    const depth = parent ? parent.depth + 1 : 0
    stats.longestTrace = Math.max(stats.longestTrace, depth)
    for (let p = parent; p && p.state.now === pos.state.now; p = p.parent) {
      if (p.physical === physical) return
    }

    const path: Path = { ...pos, choices, physical, depth, parent, step, moves: [] }
    function report(e: RangeError, move?: Move) {
      incomplete('RANGE_ERROR', e.message, execution(path, move && traceStep(move, pos.state.now, depth)))
    }
    const { moves, violations } = enabled(model, pos.state, report, env.suppressed)
    if (violations.length) {
      const end = execution(path)
      for (const q of violations) {
        if (!traces.has(q.id)) traces.set(q.id, { ...end, requirement: q.id })
      }
      if (actor) game.losses.push({ choices, trace: { ...end, requirement: violations[0]!.id } })
    } else if (moves.length) {
      path.moves = permitted(model, pos, moves, actor, diagnostics, report)
      frontier.push(path)
    }
  }

  create(initial(model, actor), [])
  search: while (frontier.length) {
    const layer = frontier
    frontier = []
    for (const path of layer) {
      if (expired()) break search
      for (const move of path.moves) {
        if (move.transition) reached.add(move.transition)
        let choices = path.choices
        if (actor && move.actor === actor && move.decision) {
          const d = model.decisions.find(d => d.id === move.decision)!
          const index = game.record(information(model, path, move), options(d, move, path.moves), choices)
          if (index >= limits.maxInformationSets) {
            incomplete('INFORMATION_SET_LIMIT', 'Information set limit reached')
            break search
          }
          stats.informationSets = game.points.length
          choices = [...choices, { index, option: move.transition!, history: execution(path) }]
        }
        const step = traceStep(move, path.state.now, path.depth)
        stats.steps++
        let next: Position
        try {
          next = advance(model, path, step)
        } catch (e) {
          if (!(e instanceof RangeError)) throw e
          incomplete('RANGE_ERROR', e.message, execution(path, step))
          continue
        }
        if (next.state.inflight.length > 4) {
          incomplete('INFLIGHT_OVERFLOW', 'More than four messages in flight', execution(path, step))
          continue
        }
        kinds.add(step.kind)
        create(next, choices, path, step)
        if (limited) break search
      }
    }
  }
  if (cyclic(edges)) incomplete('ZENO', 'A physical state cycle is reachable within one instant')
  if (!result.unknown || result.unknown.code === 'DRAFT_CARDS') {
    for (const t of model.transitions) {
      if (!reached.has(t.id)) diagnostics.push({ severity: 'warning', code: 'UNREACHABLE_TRANSITION',
        cards: [t.id], message: 'Transition is unreachable' })
    }
  }
  return output
}

export function validate(model: Model): Diagnostic[] {
  return explore(model).result.diagnostics.filter(d => d.code !== 'OPEN_DECISION' && d.code !== 'POLICY_GAP')
}

export function check(model: Model, limits?: Partial<Limits>): CheckResult {
  return checkWithCoverage(model, limits).result
}

// Include successful steps on all paths, even when no witness uses them.
export function checkWithCoverage(model: Model, limits?: Partial<Limits>) {
  const { traces, finish, kinds, env } = explore(model, limits)
  const result = finish()
  const status = result.unknown ? 'UNKNOWN' : 'HOLDS'
  const requirements: CheckResult['requirements'] = []
  if (Array.isArray(model?.requirements)) {
    for (const q of model.requirements) {
      if (typeof q?.id !== 'string') continue
      const id = q.id
      const trace = traces.get(id)
      requirements.push(trace ? { id, status: 'VIOLATED', trace } : { id, status })
    }
  }
  const checked: CheckResult = { ...result, op: 'check', verdict: traces.size ? 'VIOLATED' : status, requirements }
  // CR-009: an incomplete search can still have a witness for every requirement.
  if (checked.verdict === 'VIOLATED' && !requirements.some(q => q.status === 'UNKNOWN')) delete checked.unknown
  return { result: checked, kinds, env }
}

export function solve(model: Model, actor: string, limits?: Partial<Limits>): SolveResult {
  const { result, game, expired, finish } = explore(model, limits, actor)
  const answer = result.unknown ? undefined : enumerate(game.points, game.losses, expired)
  if (!answer) return { ...finish(), op: 'solve', actor, verdict: 'UNKNOWN' }
  const adopted = answer.strategy && policies(model, actor, answer.strategy)
  return { ...finish(), op: 'solve', actor, ...answer, ...(adopted && { policies: adopted }) }
}
