/**
 * The data layer every screen talks to. Two implementations: fixtures (outside Forge) and Forge
 * (`invoke` resolvers plus a Web Worker, task T-126). Screens never import either directly.
 */
import type { PageDoc } from '../lib/doc'
import type {
  Access,
  AttackResult,
  CheckResult,
  Diagnostic,
  Limits,
  Model,
  Regression,
  ReplayResult,
  Schedule,
  Review,
  ReviewSummary,
  GetJobResponse,
  StartDeepCheckRequest,
  StartDeepCheckResponse,
  CreateRegressionRequest,
  PinExecutionRequest,
  PinExecutionResponse,
  CreateRegressionResponse,
  JiraTargetsResponse,
  RerunRegressionsResponse,
  DiscardProposalRequest,
  DiscardProposalResponse,
  AuditPage,
  LoadSampleResponse,
  RemoveSampleResponse,
  SamplePreview,
  SaveModelRequest,
  SaveModelResponse,
  SaveSettingsResponse,
  SettingsResponse,
  StartFromPatternResponse,
  Settings,
  SolveResult,
} from '@contract'

export interface Capabilities {
  /** `rovo.isEnabled()` in Forge. */
  rovoEnabled: boolean
  jiraConnected: boolean
  /** False until a Jira project has been chosen. */
  configured: boolean
}

export type { RegressionsView } from '@contract'
import type { RegressionsView } from '@contract'

export interface PatternInfo {
  id: string
  title: string
  description: string
}

/** How far a running operation has got: elapsed time only, since the engine reports no counts while it runs (CR-013). */
export interface Progress {
  elapsedMs: number
}

export interface ComputeOptions {
  /** What this run may use (the review's own limits from getReview, CR-011); anything missing falls back to the defaults. */
  limits?: Partial<Limits>
  /** Called repeatedly while an operation runs, so a slow one never looks stuck. */
  onProgress?: (p: Progress) => void
  signal?: AbortSignal
}

export interface Compute {
  validate(model: Model): Promise<Diagnostic[]>
  check(model: Model, opts?: ComputeOptions): Promise<CheckResult>
  solve(model: Model, actor: string, opts?: ComputeOptions): Promise<SolveResult>
  attack(model: Model, opts?: ComputeOptions): Promise<AttackResult>
  /** Replays a saved regression schedule on a model (contract 5.6). */
  replay(model: Model, schedule: Schedule, requirement: string, opts?: ComputeOptions): Promise<ReplayResult>
}

export interface DataLayer {
  mode: 'forge' | 'fixtures'
  /** The signed-in account (Forge context), so a row from your own account can say "you". */
  viewerId?: string
  capabilities(): Promise<Capabilities>
  /** Admins only; anyone else gets NOT_ADMIN. */
  getSettings(): Promise<SettingsResponse>
  saveSettings(settings: Settings): Promise<SaveSettingsResponse>
  /** Who changed which cards on a page, oldest first. */
  getAudit(pageId: string): Promise<AuditPage>
  /** What loading the sample will create, or exactly what removing it will delete. */
  previewSample(): Promise<SamplePreview>
  listReviews(): Promise<ReviewSummary[]>
  getReview(pageId: string): Promise<Review>
  /** Stores the card set; the backend validates, audits and recomputes the verdict itself. */
  saveModel(req: SaveModelRequest): Promise<SaveModelResponse>
  /** Deletes the cards proposed for a page; the design itself is not touched. */
  /** Drops the waiting proposal the caller saw (its createdAt); a different stored proposal answers CONFLICT. */
  discardProposal(req: DiscardProposalRequest): Promise<DiscardProposalResponse>
  /** The design page for the doc pane. */
  getPage(pageId: string): Promise<PageDoc>
  listPatterns(): Promise<PatternInfo[]>
  /** Creates the review from a pattern; resolves to the page id to open. */
  startFromPattern(pageId: string, patternId: string): Promise<StartFromPatternResponse>
  loadSample(): Promise<LoadSampleResponse>
  removeSample(): Promise<RemoveSampleResponse>
  /** Opens Rovo chat with the reviewer agent. Only offered when `capabilities().rovoEnabled`. */
  openReviewer(prompt?: string): Promise<void>
  /** Queues a check on the server with the consumer's larger limits (T-115); it runs on the stored design. */
  startDeepCheck(req: StartDeepCheckRequest): Promise<StartDeepCheckResponse>
  getJob(jobId: string): Promise<GetJobResponse>
  /** Saves a failing execution as a regression test (T-113): always in Confluence, and in Jira when asked. */
  createRegression(req: CreateRegressionRequest): Promise<CreateRegressionResponse>
  /** T-207: without confirm, the comments a pin would post (nothing written); with confirm and the preview's hash, posts them. */
  pinExecution(req: PinExecutionRequest): Promise<PinExecutionResponse>
  /** Replays every saved test of a page on its design as it is now. */
  rerunRegressions(pageId: string): Promise<RerunRegressionsResponse>
  /** The Jira projects the user may create issues in, or one project's issue types. */
  listJiraTargets(projectId?: string): Promise<JiraTargetsResponse>
  listRegressions(where: { pageId?: string; issueKey?: string }): Promise<RegressionsView>
  /** Opens the design page (in Jira: a new tab on the same site). */
  openPage(pageId: string): Promise<void>
  /** Opens a Jira issue on the same site, in a new tab. */
  openIssue(issueKey: string): Promise<void>
  compute: Compute
}

/** The limits the backend says this review's browser runs with (CR-011). Absent on an older backend: the defaults then apply. */
export const reviewLimits = (review: Review): Limits | undefined => (review as Review & { limits?: Limits }).limits

/** A failure that carries an id the user can quote. */
export class DataError extends Error {
  constructor(
    message: string,
    readonly errorId: string,
  ) {
    super(message)
    this.name = 'DataError'
  }
}

