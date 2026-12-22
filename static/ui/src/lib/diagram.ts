/** Lays a trace out as a time-space diagram: lanes, one row per step, arrows for messages. Pure. */
import type { Model, TraceStep } from '@contract'
import { makeLabeler } from './labels'

export interface Lane {
  id: string
  label: string
}

export interface Row {
  /** Step index. */
  i: number
  /** Clock before the step. */
  at: number
  isTick: boolean
  /** First row of its instant: the only row that writes the clock value. */
  showClock: boolean
}

export type Fate = 'delivered' | 'lost' | 'ignored' | 'inflight'

export interface Arrow {
  type: string
  label: string
  fromLane: string
  toLane: string
  fromRow: number
  /** The row where it was delivered, lost or ignored; null while still in flight. */
  toRow: number | null
  fate: Fate
  /** This arrow is the extra copy a duplication created. */
  isCopy: boolean
  /** A duplication step copied this one. */
  duplicated: boolean
  sentAt: number
}

export interface DiagramEvent {
  row: number
  lane: string
  label: string
  kind: TraceStep['kind']
}

export interface Diagram {
  lanes: Lane[]
  rows: Row[]
  arrows: Arrow[]
  events: DiagramEvent[]
}

const FIXED: Partial<Record<TraceStep['kind'], string>> = {
  crash: 'Crashes',
  pause: 'Pauses',
  resume: 'Resumes',
  recovered: 'Restarts',
  expire: 'Timer fires',
  ignore: 'Ignores a message',
}

export function buildDiagram(model: Model, steps: TraceStep[]): Diagram {
  const L = makeLabeler(model)
  const lanes = model.actors.map((a) => ({ id: a.id, label: a.label }))
  const rows: Row[] = steps.map((s, i) => ({ i, at: s.at, isTick: s.kind === 'tick', showClock: i === 0 || steps[i - 1]!.at !== s.at }))
  const arrows: Arrow[] = []
  const events: DiagramEvent[] = []
  const pending: Arrow[] = []

  steps.forEach((s, i) => {
    for (const sent of s.sent) {
      const m = model.messages.find((x) => x.id === sent.type)
      const a: Arrow = {
        type: sent.type,
        label: L.label(sent.type),
        fromLane: m?.from ?? s.actor ?? '',
        toLane: m?.to ?? '',
        fromRow: i,
        toRow: null,
        fate: 'inflight',
        isCopy: false,
        duplicated: false,
        sentAt: s.at,
      }
      arrows.push(a)
      pending.push(a)
    }
    const m = s.message
    if (m && (s.kind === 'deliver' || s.kind === 'lose' || s.kind === 'ignore' || s.kind === 'duplicate')) {
      // Prefer an original over a copy so a duplicated message resolves the original first.
      const at = pending.findIndex((p) => p.type === m.type && p.sentAt === m.sentAt)
      const p = at >= 0 ? pending[at]! : undefined
      if (p && s.kind === 'duplicate') {
        p.duplicated = true
        const copy: Arrow = { ...p, isCopy: true, duplicated: false }
        arrows.push(copy)
        pending.push(copy)
      } else if (p) {
        p.toRow = i
        p.fate = s.kind === 'deliver' ? 'delivered' : s.kind === 'lose' ? 'lost' : 'ignored'
        pending.splice(at, 1)
      }
    }
    const lane = s.actor ?? (s.kind === 'ignore' && s.message ? model.messages.find((x) => x.id === s.message!.type)?.to : undefined)
    if (lane && s.kind !== 'tick') {
      const label = FIXED[s.kind] ?? (s.transition ? L.label(s.transition) : s.text)
      events.push({ row: i, lane, label, kind: s.kind })
    }
  })

  return { lanes, rows, arrows, events }
}
