import type { Model, ReplayResult, Schedule, ScheduleStep } from '../src/contract'
import { advance, enabled, initial, permitted, traceStep } from './steps'
import { inspect } from './validation'
import { canonical } from './values'

export { attack } from './attack'
export { check, solve, validate } from './explore'
export { hashModel } from './values'

// Project both sides so a trace can also be passed directly as a schedule.
function key({ kind, actor, transition, timer, message }: ScheduleStep) {
  return canonical({ kind, actor, transition, timer, message })
}

export function replay(model: Model, schedule: Schedule, requirementId: string): ReplayResult {
  if (inspect(model).some(d => d.severity === 'error')) return { status: 'DIVERGED', atStep: 0 }
  let pos = initial(model)
  let atStep = 0
  try {
    for (const step of schedule) {
      const { moves } = enabled(model, pos.state)
      const choice = permitted(model, pos, moves).find(m => key(m) === key(step))
      if (!choice) return { status: 'DIVERGED', atStep }
      pos = advance(model, pos, traceStep(choice, pos.state.now, atStep))
      if (pos.state.inflight.length > 4) return { status: 'DIVERGED', atStep }
      atStep++
    }
    const violated = enabled(model, pos.state).violations.some(q => q.id === requirementId)
    return { status: violated ? 'REPRODUCED' : 'NOT_REPRODUCED', final: pos.state }
  } catch (e) {
    if (!(e instanceof RangeError)) throw e
    return { status: 'DIVERGED', atStep }
  }
}
