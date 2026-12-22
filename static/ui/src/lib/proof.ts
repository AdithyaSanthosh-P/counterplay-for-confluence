import type { Execution } from '@contract'

export interface HistoryItem {
  kind: 'step' | 'clock'
  text: string
  /** The deciding actor did not take part in this step, so it cannot have seen it. */
  hidden: boolean
}

const OBSERVED = new Set(['act', 'env', 'timeout', 'deliver', 'recover'])

/** A history in words, with the steps the actor cannot see marked and runs of clock ticks folded into one line. */
export function describeHistory(history: Execution, actorId: string): HistoryItem[] {
  const items: HistoryItem[] = []
  let run: { from: number; to: number } | null = null
  const flush = () => {
    if (run) items.push({ kind: 'clock', text: `Clock: ${run.from} → ${run.to}`, hidden: false })
    run = null
  }
  for (const s of history.steps) {
    if (s.kind === 'tick') {
      run = run ? { from: run.from, to: s.at + 1 } : { from: s.at, to: s.at + 1 }
      continue
    }
    flush()
    items.push({ kind: 'step', text: s.text, hidden: !(OBSERVED.has(s.kind) && s.actor === actorId) })
  }
  flush()
  return items
}
