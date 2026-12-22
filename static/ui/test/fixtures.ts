/** The engine fixtures, typed, for tests. */
import type { AttackResult, CheckResult, Model, SolveResult } from '@contract'
import { adfToPage } from '../src/lib/doc'
import checkV0 from '../../../fixtures/results/check-v0-violated.json'
import solveV0 from '../../../fixtures/results/solve-v0-no-strategy.json'
import solveV1 from '../../../fixtures/results/solve-v1-strategy.json'
import solveV2 from '../../../fixtures/results/solve-v2-strategy.json'
import attackV1 from '../../../fixtures/results/attack-v1-broken.json'
import modelV0 from '../../../fixtures/models/payment-retry-v0.json'
import modelV1Adopted from '../../../fixtures/models/payment-retry-v1-adopted.json'
import pageAdf from '../../../fixtures/pages/payment-retry.adf.json'

export const v0 = modelV0 as unknown as Model
export const v1Adopted = modelV1Adopted as unknown as Model
export const check0 = checkV0.result as unknown as CheckResult
export const solve0 = solveV0.result as unknown as SolveResult
export const solve1 = solveV1.result as unknown as SolveResult
export const solve2 = solveV2.result as unknown as SolveResult
export const attack1 = attackV1.result as unknown as AttackResult
export const page = adfToPage(pageAdf as never)

/** oneCharge: 8 steps; the decision is step index 6. paid: 11 steps; the decision is step index 5. */
export const oneChargeTrace = check0.requirements.find((r) => r.id === 'oneCharge')!.trace!
export const paidTrace = check0.requirements.find((r) => r.id === 'paid')!.trace!
export const smallestAttackTrace = attack1.attacks.find((a) => a.id === attack1.smallest)!.trace!
