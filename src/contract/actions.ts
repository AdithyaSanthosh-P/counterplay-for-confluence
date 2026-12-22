/**
 * Inputs and outputs of the Rovo actions (T-114, architecture section 4 and Flow B). Compact JSON: verdicts come from
 * the engine; captions are the engine's step text; quotes are the page sentences each step's cards were read from.
 * Frozen with T-114 (later changes only by change requests, CR-nnn).
 */
import type { CheckResult, Limits, RequirementStatus, SolveResult, UnknownCode } from './result'
import type { RegressionStatus } from './api'

/** The page comes from the action's context when there is one; this input is the fallback. */
export interface ActionInput {
  pageId?: string
  /** True when pageId came from the action's pageId input, not from the page the user is on: it may be one the model
   * supplied, so a failure is reported as an id that does not open rather than as a permission problem. */
  pageGiven?: boolean
  /** A page id the agent gave while the user is on another page: the answer stays for the page the user is on and
   * carries pageNote naming this one (review finding #10). */
  otherPage?: string
}

/** Any action's answer may carry this, when the agent named another page than the one the user is on (finding #10). */
export interface PageNote {
  pageNote?: string
}

export interface FindPolicyInput extends ActionInput {
  /** Solve for this actor only; by default every actor that owns a decision, in declaration order, sharing one time budget. */
  actor?: string
}

export interface ActionError {
  error: string
}

export interface CaptionedStep {
  caption: string
  quotes: string[]
}

export interface CheckDesignOutput {
  verdict: CheckResult['verdict']
  /** False when a card's sentence changed on the page: those cards were treated as drafts (contract section 8). */
  current: boolean
  staleCards: string[]
  requirements: { id: string; label: string; status: RequirementStatus }[]
  /** The shortest trace of the first violated requirement. */
  trace?: { requirement: string; steps: CaptionedStep[] }
  unknown?: { code: UnknownCode; detail: string }
  bounds: { actors: number; faultBudget: number; horizon: number; states: number }
  limits: Limits
}

export interface FindPolicyOutput {
  current: boolean
  actors: {
    actor: string
    verdict: SolveResult['verdict']
    /**
     * One per situation, at most 20: the choice, and what the actor sees when it makes it ("Order phase is waiting,
     * Charges made is 0"). seen is set when another choice has the same when: what the actor observed before, in order.
     */
    choices?: { decision: string; choose: string; when: string; seen?: string[] }[]
    /** How many choices beyond the 20 listed. */
    moreChoices?: number
    /** Per option: one history the actor cannot tell from the others, and how that option fails there. */
    dilemma?: {
      decision: string
      at: number
      options: { option: string; history: CaptionedStep[]; outcome: CaptionedStep[]; violates?: string; later?: true }[]
    }
    /** The adversary wins before the actor has any say: the execution that shows it. */
    unavoidable?: { requirement: string; steps: CaptionedStep[] }
    unknown?: { code: UnknownCode; detail: string }
  }[]
}

export interface BreakFixOutput {
  verdict: 'BROKEN' | 'SURVIVED' | 'UNKNOWN'
  smallest?: { label: string; requirement: string; steps: CaptionedStep[] }
  tried: { label: string; verdict: 'HOLDS' | 'VIOLATED' | 'UNKNOWN' }[]
  /** Always present; for SURVIVED it says the design survived the listed attacks and that this is not a proof. */
  note: string
  unknown?: { code: UnknownCode; detail: string }
}

export interface ExplainTraceOutput {
  /** False when the model or a quoted sentence changed since the result was stored: the traces are then stale. */
  current: boolean
  verdict: CheckResult['verdict']
  unknown?: { code: UnknownCode; detail: string }
  traces: { requirement: string; steps: CaptionedStep[] }[]
}

export interface ListRegressionsOutput {
  /** False when the statuses were computed for a model or page text that has changed since. */
  current: boolean
  regressions: { title: string; requirement: string; status: RegressionStatus; statusDetail?: string }[]
}

/** list-reviews (coord ruling 16 Dec): reviews on pages the caller can read. */
export interface ListReviewsInput {
  titleContains?: string
  /** The site's origin, from the action's Confluence context url; links are relative to the site without it. */
  siteUrl?: string
}

export interface ListReviewsOutput {
  /** At most 20; verdict NONE means no check is stored yet. */
  /** pageId is its own field: an outside (MCP) client has no site, so its link is relative (Fable pass F19). */
  reviews: { pageId: string; title: string; verdict: string; link: string }[]
  /** How many more reviews matched beyond the 20 listed. */
  more: number
  /** Present when nothing is listed: what to do next. */
  message?: string
  /** Present when reviews are listed: the verdicts are the stored ones from each design's last check (coord, 17 Dec). */
  note?: string
}

/** read-page: the page's plain text as the caller sees it, for drafting cards from its sentences (T-016, 18 Dec). */
export interface ReadPageOutput {
  pageId: string
  title: string
  version: number
  /** The same plain text the card quotes are matched against (src/shared/anchor.ts), at most 40,000 characters. */
  text: string
  truncated?: true
  note?: string
}

export interface DraftCardsInput extends ActionInput {
  /** A JSON array of ProposedCard (src/contract/api.ts). */
  cards: string
}

export interface DraftCardsOutput {
  proposed: number
  awaitingConfirmation: true
}
