import type { Limits } from '@contract'
import type { Compute, DataLayer } from '../data/types'

/** The same checker, with a review's own limits (CR-011) behind every run that does not pass its own. */
export function withLimits(compute: Compute, limits: Limits | undefined): Compute {
  if (!limits) return compute
  return {
    ...compute,
    check: (m, o) => compute.check(m, { ...o, limits: { ...limits, ...o?.limits } }),
    solve: (m, a, o) => compute.solve(m, a, { ...o, limits: { ...limits, ...o?.limits } }),
    attack: (m, o) => compute.attack(m, { ...o, limits: { ...limits, ...o?.limits } }),
  }
}

export const dataWithLimits = (data: DataLayer, limits: Limits | undefined): DataLayer => (limits ? { ...data, compute: withLimits(data.compute, limits) } : data)
