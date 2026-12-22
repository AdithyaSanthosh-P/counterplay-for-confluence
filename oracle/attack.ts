import type { Attack, AttackResult, Limits, Model, Mutation, Trace } from '../src/contract'
import { check, run } from './explore'
import { evaluate } from './values'

function* mutants(model: Model) {
  function mutant(id: string, change: Mutation, edit: (m: Model) => void) {
    const m = structuredClone(model)
    edit(m)
    return { id, change, model: m }
  }

  for (const [i, p] of model.params.entries()) {
    for (const to of p.domain ?? []) {
      if (to === p.value) continue
      yield mutant(`param:${p.id}=${to}`, { kind: 'param', param: p.id, from: p.value, to },
        m => { m.params[i]!.value = to })
    }
  }
  for (const [i, message] of model.messages.entries()) {
    const from = evaluate(message.maxDelay, model) as number
    const to = from + 1
    if (to <= 4) yield mutant(`maxDelay:${message.id}=${to}`, { kind: 'maxDelay', message: message.id, from, to },
      m => { m.messages[i]!.maxDelay = { lit: to } })
  }
  for (const fault of ['lose', 'duplicate'] as const) {
    for (const { id: message } of model.messages) {
      if (model.faults[fault].includes(message)) continue
      const kind = fault === 'lose' ? 'addLose' : 'addDuplicate'
      yield mutant(`${fault}:${message}`, { kind, message }, m => {
        m.faults[fault].push(message)
        m.faults.budget ||= 1
      })
    }
  }
  for (const { id: actor } of model.actors) {
    if (model.faults.crash.includes(actor)) continue
    yield mutant(`crash:${actor}`, { kind: 'addCrash', actor }, m => {
      m.faults.crash.push(actor)
      m.faults.budget ||= 1
    })
  }
  for (const { id: actor } of model.actors) {
    if (model.faults.pause.some(p => p.actor === actor)) continue
    yield mutant(`pause:${actor}`, { kind: 'addPause', actor, maxTicks: 1 }, m => {
      m.faults.pause.push({ actor, maxTicks: 1 })
      m.faults.budget ||= 1
    })
  }
  const from = model.faults.budget
  if (from < 2) yield mutant(`budget=${from + 1}`, { kind: 'budget', from, to: from + 1 }, m => { m.faults.budget++ })
}

export function attack(model: Model, limits?: Partial<Limits>): AttackResult {
  const { result, incomplete, finish } = run(model, limits)
  const attacks: Attack[] = []
  if (result.unknown?.code === 'INVALID_MODEL') return { ...finish(), op: 'attack', verdict: 'UNKNOWN', attacks }

  // §9 also asks for the trap's mutants with a policy already known to fail.
  // Only a concrete witness on a mutant can make the attack BROKEN.
  let smallest: string | undefined
  let shortest = Infinity
  for (const { id, change, model: changed } of mutants(model)) {
    const { verdict, requirements, unknown, stats } = check(changed, limits)
    result.stats.states += stats.states
    result.stats.steps += stats.steps
    result.stats.informationSets += stats.informationSets
    result.stats.longestTrace = Math.max(result.stats.longestTrace, stats.longestTrace)
    if (unknown) incomplete(unknown.code, `${id} — ${unknown.detail}`, unknown.trace)
    let trace: Trace | undefined
    for (const q of requirements) {
      if (q.trace && (!trace || q.trace.steps.length < trace.steps.length)) trace = q.trace
    }
    if (trace && trace.steps.length < shortest) {
      shortest = trace.steps.length
      smallest = id
    }
    attacks.push({ id, change, label: id, verdict, ...(trace && { trace }) })
  }
  if (!attacks.length) {
    const message = 'Every weakening is already present in the model'
    incomplete('NO_ATTACKS', message)
    result.diagnostics.push({ severity: 'info', code: 'NO_ATTACKS', cards: [], message })
  }
  const verdict = smallest ? 'BROKEN' : result.unknown ? 'UNKNOWN' : 'SURVIVED'
  return { ...finish(), op: 'attack', verdict, attacks, ...(smallest && { smallest }) }
}
