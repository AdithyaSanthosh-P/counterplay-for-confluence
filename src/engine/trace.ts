/**
 * Trace steps, cards and captions: contract section 5.7.
 */
import type { ScheduleStep, State, TraceStep } from '../contract'
import { applyMove, type Applied, type Ctx, type Move } from './semantics'

export function describe(ctx: Ctx, i: number, before: State, mv: Move, applied?: Applied): TraceStep {
  const a = applied ?? applyMove(ctx, before, mv)
  const L = (id: string) => ctx.label.get(id) ?? id
  const step: TraceStep = { i, at: before.now, kind: mv.kind, set: a.set.slice(), sent: a.sent.slice(), cards: [], text: '' }
  const t = mv.t !== undefined ? ctx.transitions[mv.t]! : undefined
  if (mv.actor !== undefined && mv.kind !== 'lose' && mv.kind !== 'duplicate') step.actor = mv.actor
  if (t) step.transition = t.id
  if (mv.decision) step.decision = mv.decision
  if (mv.timer) step.timer = mv.timer
  if (mv.msg) step.message = { type: mv.msg.type, fields: mv.msg.fields, sentAt: mv.msg.sentAt }

  const cards: string[] = []
  const add = (id: string) => {
    if (!cards.includes(id)) cards.push(id)
  }
  if (t) {
    add(t.id)
    if (mv.decision) add(mv.decision)
    if (mv.msg) add(mv.msg.type)
    if (mv.timer) add(mv.timer)
    for (const v of a.written) add(v)
    for (const m of a.sent) add(m.type)
    for (const k of a.timersTouched) add(k)
  } else if (mv.kind === 'lose' || mv.kind === 'duplicate' || mv.kind === 'ignore') add(mv.msg!.type)
  else if (mv.kind === 'expire') add(mv.timer!)
  step.cards = cards

  const actor = mv.actor !== undefined ? L(mv.actor) : ''
  switch (mv.kind) {
    case 'act':
    case 'env':
      step.text = `${actor}: ${L(t!.id)}`
      break
    case 'timeout':
      step.text = `${actor}: ${L(mv.timer!)} fires → ${L(t!.id)}`
      break
    case 'expire':
      step.text = `${actor}: ${L(mv.timer!)} fires, nothing to do`
      break
    case 'deliver':
      step.text = `${actor}: receives ${L(mv.msg!.type)} → ${L(t!.id)}`
      break
    case 'ignore':
      step.text = `${actor}: ignores ${L(mv.msg!.type)}`
      break
    case 'recover':
      step.text = `${actor}: restarts → ${L(t!.id)}`
      break
    case 'recovered':
      step.text = `${actor}: restarts`
      break
    case 'crash':
      step.text = `${actor}: crashes`
      break
    case 'pause':
      step.text = `${actor}: pauses`
      break
    case 'resume':
      step.text = `${actor}: resumes`
      break
    case 'lose':
      step.text = `${L(mv.msg!.type)} is lost`
      break
    case 'duplicate':
      step.text = `${L(mv.msg!.type)} is duplicated`
      break
    case 'tick':
      step.text = `Clock: ${before.now} → ${before.now + 1}`
      break
  }
  return step
}

/** A trace reduced to its choices (contract 5.6). */
export function toSchedule(steps: TraceStep[]): ScheduleStep[] {
  return steps.map((s) => {
    const out: ScheduleStep = { kind: s.kind }
    if (s.actor !== undefined) out.actor = s.actor
    if (s.transition !== undefined) out.transition = s.transition
    if (s.timer !== undefined) out.timer = s.timer
    if (s.message !== undefined) out.message = s.message
    return out
  })
}
