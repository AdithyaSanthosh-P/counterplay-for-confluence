import type { CheckResult, Model } from '@contract'

/**
 * One line of what a verdict is about: the bounds, never "proven". From the model given: in the workspace that is the design
 * as edited, not as loaded (review-fixes-6 (3)).
 */
export function boundsLine(m: Model, result?: CheckResult): string {
  const faults = m.faults.budget
  const parts = [`${m.actors.length} actors`, `up to ${faults} ${faults === 1 ? 'fault' : 'faults'}`, `${m.horizon} ticks`]
  if (result && result.stats.states > 0) parts.push(`${result.stats.states.toLocaleString()} states explored`)
  return parts.join(', ')
}
