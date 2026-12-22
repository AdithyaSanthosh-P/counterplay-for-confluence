/** The five seed designs, in research.md section 6 order. Payments reuse the worked example of fixtures/models/payment.ts. */
import { cache } from './cache'
import type { SeedDesign } from './kit'
import { leases } from './leases'
import { outbox } from './outbox'
import { payment } from './payment'
import { rollout } from './rollout'

export const seedDesigns: SeedDesign[] = [payment, leases, outbox, cache, rollout]

/** Patterns with their own page that are not seed families: the second attack on payments. */
export { newKeyPattern } from './newkey'
