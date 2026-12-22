/**
 * Payment retries (research.md section 6), the sample design of the judge path (architecture section 11).
 * The models are the worked example of engine-contract section 9 (fixtures/models/payment.ts), on the same page.
 *
 * - failing: v0, no deduplication. check VIOLATED; solve NO_STRATEGY (the demo's dilemma).
 * - fixed: v1 with the retry policy adopted. check HOLDS; attack BROKEN by keyRetention = 2 (9 steps).
 * - variants: v2, the client can look up the charge, with the rules policy solve returns adopted.
 * - proposal: what the sample stores beside v0 (ADR-012): the "Proposed fix" cards as drafts, v0 -> v1.
 */
import type { Card, Model, ProposedCard } from '../src/contract'
import { modelFixtures, paymentPageSentences } from '../fixtures/models/payment'
import { clone, type SeedDesign } from './kit'

const [sends, charges, paid, timeout, network, once, complete, ...fix] = paymentPageSentences

const LISTS = [
  ['params', 'param'],
  ['actors', 'actor'],
  ['vars', 'var'],
  ['messages', 'message'],
  ['timers', 'timer'],
  ['transitions', 'transition'],
  ['decisions', 'decision'],
  ['requirements', 'requirement'],
] as const

/** The cards that turn `before` into `after`, as draft additions and whole-card replacements. Policies are not cards. */
export function proposalBetween(before: Model, after: Model): ProposedCard[] {
  const out: ProposedCard[] = []
  for (const [list, kind] of LISTS) {
    const old = new Map((before[list] as Card[]).map((c) => [c.id, JSON.stringify(c)]))
    for (const c of after[list] as Card[]) {
      const card = clone(c) as Card & { policy?: unknown }
      delete card.policy
      const prev = old.get(c.id)
      if (prev !== undefined && prev === JSON.stringify(card)) continue
      out.push({ kind, op: prev === undefined ? 'add' : 'replace', card: { ...card, status: 'draft' } } as ProposedCard)
    }
  }
  return out
}

export interface PaymentDesign extends SeedDesign {
  proposal: ProposedCard[]
}

const v0 = modelFixtures['payment-retry-v0']!
const v1 = modelFixtures['payment-retry-v1']!

export const payment: PaymentDesign = {
  id: 'payment',
  page: {
    title: 'Payment retry design',
    sections: [
      { paragraphs: [[sends!, charges!, paid!], [timeout!, network!]] },
      { heading: 'Requirements', paragraphs: [[once!, complete!]] },
      { heading: 'Proposed fix', paragraphs: [fix] },
    ],
  },
  failing: v0,
  fixed: modelFixtures['payment-retry-v1-adopted']!,
  variants: [modelFixtures['payment-retry-v2-adopted']!],
  proposal: proposalBetween(v0, v1),
}
