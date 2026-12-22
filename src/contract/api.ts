/**
 * Resolver names and request/response types shared by the Custom UI and the backend.
 * First draft; freezes with task T-110 (later changes only by change requests, CR-nnn).
 */
import type { Actor, Decision, MessageType, Model, Param, Requirement, Timer, Transition, Var } from './model'
import type { AttackResult, CheckResult, Limits, Schedule, SolveResult } from './result'

export const RESOLVERS = {
  listReviews: 'listReviews',
  getReview: 'getReview',
  saveModel: 'saveModel',
  deleteReview: 'deleteReview',
  getAudit: 'getAudit',
  getSettings: 'getSettings',
  saveSettings: 'saveSettings',
  previewSample: 'previewSample',
  loadSample: 'loadSample',
  removeSample: 'removeSample',
  createRegression: 'createRegression',
  listRegressions: 'listRegressions',
  rerunRegressions: 'rerunRegressions',
  startDeepCheck: 'startDeepCheck',
  getJob: 'getJob',
  listPatterns: 'listPatterns',
  startFromPattern: 'startFromPattern',
  discardProposal: 'discardProposal',
  listJiraTargets: 'listJiraTargets',
  pinExecution: 'pinExecution',
} as const
export type ResolverName = keyof typeof RESOLVERS

/**
 * How a read ended. NOT_VISIBLE: the user cannot read the page. NOT_FOUND: no review exists.
 * Never collapse the two.
 */
export type Access = 'OK' | 'NOT_FOUND' | 'NOT_VISIBLE'

/** Contract section 8. */
export type Freshness = 'CURRENT' | 'NEEDS_RECONFIRM'

export type RegressionStatus =
  /** The saved schedule still reproduces the violation. */
  | 'FAILING'
  /** It no longer reproduces and the requirement holds. */
  | 'GUARDED'
  /** It no longer reproduces, but the requirement is still violated by another trace. */
  | 'RESHAPED'
  | 'UNKNOWN'

export interface Regression {
  id: string
  pageId: string
  title: string
  requirement: string
  schedule: Schedule
  recordedModelHash: string
  recordedPageVersion: number
  issueId?: string
  issueKey?: string
  status: RegressionStatus
  /** Why the status is UNKNOWN, when there is a known reason (review findings #1 and #2). */
  statusDetail?: string
  lastRun: string
  /** Hash of the model the status was computed on; a reader shows UNKNOWN when the stored model differs (finding #1). */
  lastRunModelHash?: string
}

export interface StoredResults {
  check?: CheckResult
  /** Keyed by the deciding actor's id. */
  solve?: Record<string, SolveResult>
  attack?: AttackResult
}

export interface Review {
  access: Access
  pageId: string
  pageTitle?: string
  /** Page version the stored cards were last confirmed against. */
  pageVersion?: number
  model?: Model
  revision?: number
  updatedAt?: string
  updatedBy?: string
  /** Verdicts computed by the backend, never taken from the browser. */
  results?: StoredResults
  regressions?: Regression[]
  /** Proposed cards waiting for confirmation (ADR-012). Also present with access NOT_FOUND: drafts on a page with no
   * review yet, which then carry base. */
  proposal?: Proposal
  /** The limits every browser runs with: saved settings over DEFAULT_LIMITS.browser, maxMs at most the resolver's (CR-011). */
  limits?: Limits
  canEdit?: boolean
  jiraConnected?: boolean
  /** Contract section 8: ids of the cards whose quote no longer resolves on the page as the caller reads it now (the
   * same staleCardIds() the byline and the Jira panel use). [] when the page text cannot be read, then pageTextUnread. */
  staleCardIds?: string[]
  /** The page text could not be read just now, so staleness is unknown; show no HOLDS or GUARDED as current. */
  pageTextUnread?: true
}

export interface ReviewSummary {
  pageId: string
  pageTitle: string
  verdict: CheckResult['verdict'] | 'NONE'
  updatedAt: string
  isSample: boolean
}

export interface SaveModelRequest {
  pageId: string
  pageVersion: number
  model: Model
  /** Revision the edit was based on; a mismatch is rejected instead of overwriting. */
  baseRevision: number
}
export type SaveModelResponse =
  | { ok: true; revision: number; results: StoredResults; regressions: Regression[] }
  | { ok: false; reason: 'CONFLICT' | 'INVALID_MODEL' | 'NOT_VISIBLE' | 'READ_ONLY'; detail: string }

export interface AuditEntry {
  at: string
  accountId: string
  action: 'saveModel' | 'adoptPolicy' | 'createRegression' | 'loadSample' | 'removeSample' | 'deleteReview'
  cardIds: string[]
  hashBefore?: string
  hashAfter?: string
}

/** getReview, getAudit, listRegressions and startFromPattern take a page id; getAudit pages by cursor. */
export interface PageRequest {
  pageId: string
  cursor?: string
}

export interface AuditPage {
  access: Access
  /** Oldest first. */
  entries: AuditEntry[]
  cursor?: string
}

/** What a regression shows to someone who cannot read the design page, and what the Jira issue property holds. */
export type RegressionSummary = Pick<Regression, 'id' | 'title' | 'requirement' | 'status' | 'statusDetail' | 'lastRun'>

export interface RegressionsView {
  access: Access
  /** Present only when access is OK. */
  pageId?: string
  pageTitle?: string
  designStatus?: CheckResult['verdict'] | 'NONE'
  /** Full regressions (with schedules) only when access is OK; otherwise summaries. */
  regressions: Array<Regression | RegressionSummary>
}

export interface PatternInfo {
  id: string
  title: string
  description: string
}

export interface StartFromPatternRequest {
  pageId: string
  patternId: string
}
export type StartFromPatternResponse =
  | { ok: true; pageId: string; revision: number }
  | { ok: false; reason: 'NOT_VISIBLE' | 'READ_ONLY' | 'NOT_FOUND' | 'CONFLICT'; detail: string }

/** Settings are not secrets: everyone may read them; canEdit says whether this caller may change them (a Confluence admin). */
export type SettingsResponse = { ok: true; settings: Settings; canEdit: boolean }
export type SaveSettingsResponse = { ok: true } | { ok: false; reason: 'NOT_ADMIN' | 'INVALID'; detail: string }

/** One proposed change to a review's cards (ADR-012). */
export type ProposedCard =
  | { kind: 'param'; op: 'add' | 'replace'; card: Param }
  | { kind: 'actor'; op: 'add' | 'replace'; card: Actor }
  | { kind: 'var'; op: 'add' | 'replace'; card: Var }
  | { kind: 'message'; op: 'add' | 'replace'; card: MessageType }
  | { kind: 'timer'; op: 'add' | 'replace'; card: Timer }
  | { kind: 'transition'; op: 'add' | 'replace'; card: Transition }
  | { kind: 'decision'; op: 'add' | 'replace'; card: Decision }
  | { kind: 'requirement'; op: 'add' | 'replace'; card: Requirement }

/**
 * Cards proposed for a review but not in its model (ADR-012): the sample's "Proposed fix", or the agent's draft-cards.
 * Stored at proposal:{pageId}. Every card has status 'draft'; 'add' uses a new id, 'replace' the id of the card it replaces.
 * Confirming a card merges it into the model with status 'confirmed', one card at a time, through saveModel; a card merged
 * without the user's confirm stays 'draft', so check stays provisional. Never merged against another revision.
 */
export interface Proposal {
  pageId: string
  cards: ProposedCard[]
  /** 0 when the page has no review yet (drafting on a blank page, coord ruling 17 Dec). */
  basedOnRevision: number
  /**
   * Only when the page has no review yet: the model the cards go into, built by the backend with schema, id, horizon
   * and faults at their defaults and no cards. Confirm applies the confirmed cards to it, then saveModel with
   * baseRevision 0.
   */
  base?: Model
  source: 'sample' | 'agent'
  createdAt: string
  createdBy: string
}

/** Drops the waiting proposal the caller saw. createdAt is that proposal's createdAt; a different stored proposal (a new draft since) is not dropped. */
export interface DiscardProposalRequest {
  pageId: string
  createdAt: string
}
export type DiscardProposalResponse = { ok: true } | { ok: false; reason: 'NOT_VISIBLE' | 'READ_ONLY' | 'CONFLICT'; detail: string }

export interface Settings {
  jiraProjectId?: string
  issueTypeId?: string
  limits?: Partial<Limits>
}

/** Everything the sample created, so removal deletes exactly this. */
export interface SampleLedger {
  /** The account that loaded the sample; it may remove it even without edit rights on the page. */
  loadedBy?: string
  pageIds: string[]
  issueKeys: string[]
  regressionIds: string[]
  commentIds: string[]
}

/** What loading the sample would create, or what removing it will delete (exactly the ledger). Open to anyone. */
export type SamplePreview =
  | { ok: true; exists: false; willCreate: { pageTitle: string; space: 'personal' | 'first writable'; jira: 'nothing' } }
  | { ok: true; exists: true; willDelete: SampleLedger }
  | { ok: false; reason: 'NO_SPACE'; detail: string }

export type LoadSampleResponse =
  | { ok: true; pageId: string }
  | { ok: false; reason: 'EXISTS' | 'NO_SPACE' | 'FAILED'; detail: string }

export type RemoveSampleResponse =
  | { ok: true; removed: SampleLedger }
  /** FAILED keeps what is left in the ledger, so removing again resumes. */
  | { ok: false; reason: 'NOT_ALLOWED' | 'NONE' | 'FAILED'; detail: string; remaining?: SampleLedger }

export interface CreateRegressionRequest {
  pageId: string
  title: string
  requirement: string
  schedule: Schedule
  /** Omit to keep the test in Confluence only. */
  jira?: { projectId: string; issueTypeId: string } | { issueKey: string }
}

/** T-113: how saving a regression test went. The test is always in Confluence when ok; jira says what happened there. */
export type CreateRegressionResponse =
  | { ok: true; regression: Regression; jira: 'NONE' | 'CREATED' | 'ATTACHED' | 'FAILED'; detail?: string }
  | { ok: false; reason: 'INVALID' | 'NOT_VISIBLE' | 'READ_ONLY' | 'NOT_FOUND' | 'NOT_REPRODUCED'; detail: string }

/** jiraBehind: issues whose marker could not be updated; their statuses are older than the ones returned. */
export type RerunRegressionsResponse =
  | { ok: true; regressions: Regression[]; jiraBehind?: string[] }
  | { ok: false; reason: 'NOT_VISIBLE' | 'NOT_FOUND' | 'READ_ONLY'; detail: string }

/**
 * The Jira issue entity property 'counterplay' (architecture section 6): only what someone who can see the issue may
 * see, so no page title, schedule or model. The page is named only after the page check.
 */
export interface RegressionMarker {
  pageId: string
  tests: RegressionSummary[]
}

/** listJiraTargets: the projects the caller may create issues in, or one project's issue types. */
export interface JiraTargetsRequest {
  projectId?: string
}
export type JiraTargetsResponse =
  | { ok: true; projects?: { id: string; key: string; name: string }[]; issueTypes?: { id: string; name: string }[] }
  | { ok: false; reason: 'NO_JIRA'; detail: string }

/** listRegressions from the Jira panel: by issue key. */
export interface IssueRequest {
  issueKey: string
}

/** Deep check (T-115, CR-013). The engine reports no progress counts during a run, so a job reports elapsed time only. */
export type DeepCheckOp = 'check' | 'solve' | 'attack'

export interface DeepCheckJob {
  id: string
  pageId: string
  op: DeepCheckOp
  actor?: string
  state: 'queued' | 'running' | 'done' | 'failed'
  startedBy: string
  queuedAt: string
  startedAt?: string
  finishedAt?: string
  /** Hash of the model when the job was queued; the result carries the hash of the model it ran on. */
  modelHash: string
  /** The design's freshness (hash, marked when a card was draft) when the job was asked for; the run ends if it differs. */
  freshKey?: string
  limits: Limits
  result?: CheckResult | SolveResult | AttackResult
  /** The full result did not fit in one KVS value, so `result` is the compact form; `dropped` says what it leaves out. */
  compact?: true
  dropped?: string[]
  error?: string
}

export interface StartDeepCheckRequest {
  pageId: string
  op: DeepCheckOp
  actor?: string
}
export type StartDeepCheckResponse =
  | { ok: true; jobId: string }
  | { ok: false; reason: 'NOT_VISIBLE' | 'NOT_FOUND' | 'INVALID' | 'FAILED'; detail: string }

export interface GetJobRequest {
  jobId: string
}
export type GetJobResponse =
  | { ok: true; job: DeepCheckJob & { elapsedMs: number } }
  | { ok: false; reason: 'NOT_VISIBLE' | 'NOT_FOUND'; detail: string }

/**
 * T-207: pin the execution that breaks a requirement to the page as inline comments (coord OK 17 Dec). Without confirm
 * it only previews: every sentence and the exact comment text; sentences no longer on the page are named in notOnPage
 * and never sent. With confirm it creates them as the caller; created lists the comment ids, [] when the same execution
 * of the same design is already pinned. A failure part way still lists what was created.
 * The preview carries previewHash; a confirm must send it back, and is refused with CHANGED ('The design changed since
 * the preview; preview again') when the design or the planned comments are no longer what was previewed, so a comment
 * nobody saw is never posted (coord ruling 17 Dec). Only confirm === true confirms.
 */
export interface PinExecutionRequest {
  pageId: string
  requirement: string
  confirm?: true
  /** Required with confirm: the previewHash of the preview being confirmed. */
  previewHash?: string
}
export type PinExecutionResponse =
  | { ok: true; comments: { sentence: string; text: string }[]; previewHash: string; notOnPage?: string[]; created?: string[]; detail?: string }
  | { ok: false; reason: 'NOT_VISIBLE' | 'NOT_FOUND' | 'NOT_CHECKED' | 'NO_TRACE' | 'CHANGED' | 'READ_ONLY' | 'FAILED'; detail: string; created?: string[] }
