/**
 * The data layer used outside Forge: fixture designs, pages and stored results, and the real engine
 * (src/engine) for every answer computed on screen. It never makes up a verdict.
 */
import type { AuditEntry, Card, CheckResult, Limits, Model, Proposal, ProposedCard, Regression, Review, ReviewSummary, SampleLedger, SaveModelRequest, SaveModelResponse, Schedule, Settings, PinExecutionResponse, SourceRef } from '@contract'
import { DEFAULT_LIMITS } from '@contract'
import { validate } from '@engine/validate'
import { createEngineCompute } from '../engine/compute'
import { workerForcedOff } from '../engine/switch'
import { resolveQuote } from '@shared/anchor'
import type { AdfNode } from '@shared/anchor'
import { adfToPage } from '../lib/doc'
import { SCENARIO_PAGE_IDS } from './devConfig'
import type { DevConfig, ScenarioId } from './devConfig'
import { DataError } from './types'
import type { Capabilities, Compute, ComputeOptions, DataLayer, PatternInfo, RegressionsView } from './types'

const resultFiles = import.meta.glob('../../../../fixtures/results/*.json') as Record<string, () => Promise<{ default: { model: string; result: unknown } }>>
const modelFiles = import.meta.glob('../../../../fixtures/models/*.json') as Record<string, () => Promise<{ default: Model }>>
const pageFiles = import.meta.glob('../../../../fixtures/pages/payment-retry.adf.json') as Record<string, () => Promise<{ default: Parameters<typeof adfToPage>[0] }>>

const byName = <T>(files: Record<string, () => Promise<{ default: T }>>, name: string): (() => Promise<{ default: T }>) | undefined =>
  Object.entries(files).find(([path]) => path.endsWith(`/${name}.json`))?.[1]

async function loadResult<T>(name: string): Promise<T> {
  const load = byName(resultFiles, name)
  if (!load) throw new DataError(`No fixture named ${name}`, 'CP-FX-0404')
  return (await load()).default.result as T
}
/** The 'limit' design is the unfixed design under another id, checked with a state limit of 10 (as its stored result was). */
async function loadModel(id: string): Promise<Model> {
  const file = id === 'payment-retry-v0-limit' ? 'payment-retry-v0' : id
  const load = byName(modelFiles, file)
  if (!load) throw new DataError(`No fixture model ${id}`, 'CP-FX-0405')
  return { ...structuredClone((await load()).default), id }
}
const limitsFor = (m: Model): Limits => (m.id === 'payment-retry-v0-limit' ? { ...DEFAULT_LIMITS.browser, maxStates: 10 } : DEFAULT_LIMITS.browser)

/** The five seed families (models/), offered as patterns. Ids follow models/index.ts. */
const FAMILIES = ['payment', 'leases', 'outbox', 'cache', 'rollout'] as const
const familyModels = import.meta.glob('../../../../models/*/failing.json') as Record<string, () => Promise<{ default: Model }>>
const familyPages = import.meta.glob('../../../../models/*/page.adf.json') as Record<string, () => Promise<{ default: Parameters<typeof adfToPage>[0] }>>
const ofFamily = <T,>(files: Record<string, () => Promise<{ default: T }>>, id: string) => Object.entries(files).find(([p]) => p.includes(`/models/${id}/`))![1]

/** The sample page's "Proposed fix" (ADR-012): draft cards beside the model, written by models/payment. */
const proposalFile = import.meta.glob('../../../../models/payment/proposal.json') as Record<string, () => Promise<{ default: ProposedCard[] }>>
/** What the reviewer agent drafts on a blank page: every card of the scenario's design, as proposals on an empty skeleton. */
async function draftProposal(pageId: string, modelId: string): Promise<Proposal & { base: Model }> {
  const m = await loadModel(modelId)
  const base: Model = { ...m, params: [], actors: [], vars: [], messages: [], timers: [], transitions: [], decisions: [], requirements: [], faults: { budget: 1, lose: [], duplicate: [], crash: [], pause: [] } }
  const kinds = [['param', m.params], ['actor', m.actors], ['var', m.vars], ['message', m.messages], ['timer', m.timers], ['transition', m.transitions], ['decision', m.decisions], ['requirement', m.requirements]] as const
  const cards = kinds.flatMap(([kind, list]) => (list as Card[]).map((c) => ({ kind, op: 'add', card: { ...structuredClone(c), status: 'draft' } }) as ProposedCard))
  return { pageId, cards, basedOnRevision: 0, source: 'agent', createdAt: '2026-12-17T08:00:00Z', createdBy: 'reviewer-0002', base }
}

async function sampleProposal(pageId: string, basedOnRevision: number): Promise<Proposal> {
  const cards = structuredClone((await Object.values(proposalFile)[0]!()).default)
  return { pageId, cards, basedOnRevision, source: 'sample', createdAt: '2026-12-16T09:30:00Z', createdBy: 'sample' }
}

interface Scenario {
  pageId: string
  title: string
  isSample: boolean
  model: string
  check: string
}

const SCENARIO_TABLE: Record<ScenarioId, Scenario> = {
  v0: { pageId: SCENARIO_PAGE_IDS.v0, title: 'Payment retry design (Counterplay sample)', isSample: true, model: 'payment-retry-v0', check: 'check-v0-violated' },
  v1: { pageId: SCENARIO_PAGE_IDS.v1, title: 'Payment retry with deduplication', isSample: false, model: 'payment-retry-v1-adopted', check: 'check-v1-holds' },
  limit: { pageId: SCENARIO_PAGE_IDS.limit, title: 'Checkout timeout (too large to finish)', isSample: false, model: 'payment-retry-v0-limit', check: 'check-v0-unknown-state-limit' },
}
const ORDER: ScenarioId[] = ['v0', 'v1', 'limit']

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const never = <T,>() => new Promise<T>(() => {})

/**
 * Regression tests saved against the sample design (violated). Guarded needs a design that holds (review finding #2), so the
 * test whose own requirement holds reads Unknown here; the Guarded example lives on the fixed design (v1).
 */
function sampleRegressions(schedules: Record<string, Schedule>): Regression[] {
  const base = { pageId: 'page-sample', recordedModelHash: '0'.repeat(63) + '1', recordedPageVersion: 1, lastRun: '2026-12-16T09:30:00Z' }
  return [
    { ...base, id: 'reg-1', title: 'Customer charged twice after a lost confirmation', requirement: 'oneCharge', schedule: schedules.oneCharge ?? [], issueKey: 'CP-1', status: 'FAILING' },
    { ...base, id: 'reg-2', title: 'Order not charged when the request is lost', requirement: 'paid', schedule: schedules.paid ?? [], issueKey: 'CP-2', status: 'UNKNOWN', statusDetail: 'another requirement fails first; fix it, then rerun this test' },
    { ...base, id: 'reg-3', title: 'Charged twice once the provider forgets the key', requirement: 'oneCharge', schedule: schedules.oneCharge ?? [], issueKey: 'CP-3', status: 'RESHAPED' },
    { ...base, id: 'reg-4', title: 'Duplicate confirmation after a pause', requirement: 'paid', schedule: [], issueKey: 'CP-4', status: 'UNKNOWN', statusDetail: 'not checked since the last save' },
  ]
}

/** The fixed design (v1, holds, not provisional): the sample's first test, now stopped by the fix. */
function fixedRegressions(schedules: Record<string, Schedule>): Regression[] {
  return [
    { pageId: SCENARIO_PAGE_IDS.v1, recordedModelHash: '0'.repeat(63) + '2', recordedPageVersion: 1, lastRun: '2026-12-16T09:30:00Z', id: 'reg-v1-1', title: 'Customer charged twice after a lost confirmation', requirement: 'oneCharge', schedule: schedules.oneCharge ?? [], issueKey: 'CP-1', status: 'GUARDED' },
  ]
}

/** The backend's regressionOutcome (src/backend/resolvers/review.ts), for the preview's saves. */
function outcome(replayed: string, check: CheckResult, requirement: string): Pick<Regression, 'status' | 'statusDetail'> {
  if (replayed === 'REPRODUCED') return { status: 'FAILING' }
  if (replayed === 'ERROR') return { status: 'UNKNOWN' }
  const r = check.requirements.find((x) => x.id === requirement)
  if (r?.status === 'VIOLATED') return { status: 'RESHAPED' }
  if (r?.status === 'HOLDS' && check.verdict === 'HOLDS' && !check.provisional) return { status: 'GUARDED' }
  if (r?.status === 'HOLDS' && check.verdict === 'VIOLATED') return { status: 'UNKNOWN', statusDetail: 'another requirement fails first; fix it, then rerun this test' }
  return { status: 'UNKNOWN' }
}

export interface FixtureOptions {
  /** Pretend latency; tests pass 0. */
  delayMs?: number
  /** The engine runner; tests may pass one. */
  engine?: Compute
}

/** The preview's 'stale' state edits one sentence on the page, as an author would: the quote of the design's last constant. */
function editedSentence(quote: string): string {
  return `${quote.slice(0, -1)}, unless told otherwise${quote.slice(-1)}`
}
function editText(node: AdfNode, quote: string): AdfNode {
  if (node.type === 'text' && node.text?.includes(quote)) return { ...node, text: node.text.replace(quote, editedSentence(quote)) }
  return node.content ? { ...node, content: node.content.map((n) => editText(n, quote)) } : node
}
const cardsIn = (m: Model): Card[] => [...m.params, ...m.actors, ...m.vars, ...m.messages, ...m.timers, ...m.transitions, ...m.decisions, ...m.requirements]

export function createFixtureData(dev: DevConfig, opts: FixtureOptions = {}): DataLayer {
  const delay = opts.delayMs ?? 350
  const started = new Set<string>()
  /** Pages a review was started on from a pattern, and which pattern: the preview shows that pattern's page. */
  const patternOn = new Map<string, string>()
  const discarded = new Set<string>()
  /** What a drafted page's proposal holds after its first save: the cards not confirmed, at revision 1, or nothing. */
  const draftLeft = new Map<string, Proposal | undefined>()
  /** Deep checks queued in this preview: each poll moves one step, queued, running, then done. */
  const jobs = new Map<string, { pageId: string; queuedAt: number; polls: number }>()
  /** Regression tests saved in this preview, by page. */
  const savedTests = new Map<string, Regression[]>()
  /** A page's tests as its last save left them: every save replays them all, as the backend does. */
  const replayedTests = new Map<string, Regression[]>()
  /** Pins made in this preview: page, requirement and revision to the comment ids. */
  const pins = new Map<string, string[]>()
  /** A page's tests before any save in this preview: the fixture's, with their recorded schedules, and those saved here. */
  const testsOf = async (s: Scenario): Promise<Regression[]> =>
    replayedTests.get(s.pageId) ?? [
      ...(s.isSample ? sampleRegressions(await traceSchedules(await loadResult<CheckResult>(s.check))) : []),
      ...(s.pageId === SCENARIO_PAGE_IDS.v1 ? fixedRegressions(await traceSchedules(await loadResult<CheckResult>(SCENARIO_TABLE.v0.check))) : []),
      ...(savedTests.get(s.pageId) ?? []),
    ]
  let nextIssue = 5
  /** Whether the sample design exists: not yet in the empty state, until it is loaded. */
  let sampleThere = dev.state !== 'empty'

  /** Applies the loading and error dev states to a primary call. */
  async function gated<T>(fn: () => Promise<T> | T): Promise<T> {
    if (delay) await sleep(delay)
    if (dev.state === 'loading') return never<T>()
    if (dev.state === 'error') throw new DataError('The fixture data layer was told to fail.', 'CP-FX-0500')
    return fn()
  }

  const scenarioFor = (pageId: string): Scenario =>
    Object.values(SCENARIO_TABLE).find((s) => s.pageId === pageId) ?? SCENARIO_TABLE[dev.scenario]

  /** The design page. In the 'stale' state one quoted sentence has been edited on it, so that card's quote no longer resolves. */
  async function pageOf(pageId: string) {
    const family = patternOn.get(pageId)
    // The 'text-unread' state: reading the page text fails, here as on the backend (contract section 8).
    if (dev.state === 'text-unread') throw new DataError('The page text could not be read just now.', 'fixture-text-unread')
    let doc = (await (family ? ofFamily(familyPages, family) : Object.values(pageFiles)[0]!)()).default as AdfNode
    if (dev.state === 'stale' && !family) {
      const original = await loadModel(scenarioFor(pageId).model)
      const card = original.params.at(-1) ?? original.actors[0]!
      for (const ref of card.source ?? []) doc = editText(doc, ref.quote)
    }
    return adfToPage(doc)
  }

  let settings: Settings = dev.state === 'not-configured' ? {} : { jiraProjectId: 'fixture-project', limits: DEFAULT_LIMITS.browser }
  const audit = new Map<string, AuditEntry[]>([
    [
      SCENARIO_PAGE_IDS.v0,
      [
        { at: '2026-12-16T09:00:00Z', accountId: 'sample-admin-0001', action: 'loadSample', cardIds: [], hashAfter: 'a1b2c3d4e5f60718' },
        { at: '2026-12-16T09:20:00Z', accountId: 'reviewer-0002', action: 'saveModel', cardIds: ['charges'], hashBefore: 'a1b2c3d4e5f60718', hashAfter: '9f8e7d6c5b4a3921' },
        // Saving a test changes no design: the backend records no hashes for it.
        { at: '2026-12-16T09:10:00Z', accountId: 'reviewer-0002', action: 'createRegression', cardIds: [] },
      ],
    ],
  ])
  const hasSample = () => sampleThere

  const visible = (): ScenarioId[] => {
    if (dev.state === 'empty') return sampleThere ? ['v0'] : []
    const base: ScenarioId[] = dev.state === 'no-permission' ? ['v0', 'v1'] : ORDER
    return sampleThere ? base : base.filter((id) => id !== 'v0')
  }
  /** What the sample created: its page and the Jira issues of its regression tests. */
  const ledger = (): SampleLedger => ({ pageIds: [SCENARIO_PAGE_IDS.v0], issueKeys: ['CP-1', 'CP-2', 'CP-3', 'CP-4'], regressionIds: ['reg-1', 'reg-2', 'reg-3', 'reg-4'], commentIds: [] })

  async function summaries(): Promise<ReviewSummary[]> {
    return Promise.all(
      visible().map(async (id) => {
        const s = SCENARIO_TABLE[id]
        const check = await loadResult<CheckResult>(s.check)
        return { pageId: s.pageId, pageTitle: s.title, verdict: check.verdict, updatedAt: '2026-12-16T09:30:00Z', isSample: s.isSample }
      }),
    )
  }

  /** The real engine, in a worker (or on the main thread where none starts). */
  const engine = opts.engine ?? createEngineCompute({ limitsFor, forceMainThread: workerForcedOff() })
  /** Saved edits, per page: what the backend's KVS holds in Forge. */
  const saved = new Map<string, { model: Model; revision: number }>()

  const compute: Compute = {
    validate: (model) => engine.validate(model),
    async check(model, o: ComputeOptions = {}) {
      if (dev.state === 'checking') {
        // Progress that keeps moving and never finishes, so the "checking" state can be seen.
        const started = Date.now()
        return new Promise<CheckResult>((_, reject) => {
          const timer = setInterval(() => o.onProgress?.({ elapsedMs: Date.now() - started }), 250)
          o.signal?.addEventListener('abort', () => {
            clearInterval(timer)
            reject(new DOMException('The check was stopped.', 'AbortError'))
          })
        })
      }
      if (delay) await sleep(delay)
      return engine.check(model, o)
    },
    async solve(model, actor, o) {
      if (delay) await sleep(delay)
      return engine.solve(model, actor, o)
    },
    async attack(model, o) {
      if (delay) await sleep(delay)
      return engine.attack(model, o)
    },
    replay: (model, schedule, requirement, o) => engine.replay(model, schedule, requirement, o),
  }

  return {
    mode: 'fixtures',
    viewerId: 'reviewer-0002',
    compute,

    async capabilities(): Promise<Capabilities> {
      return { rovoEnabled: dev.state !== 'rovo-off', jiraConnected: dev.state !== 'jira-off', configured: dev.state !== 'not-configured' }
    },

    async getSettings() {
      // The backend answers everyone with the settings in force, and whether this caller may change them (its admin check).
      return { ok: true, settings: structuredClone(settings), canEdit: dev.admin }
    },

    async saveSettings(next) {
      if (delay) await sleep(delay)
      if (!dev.admin) return { ok: false, reason: 'NOT_ADMIN', detail: 'Only site admins can change settings.' }
      const l = next.limits
      if (l && ((l.maxStates ?? 1) < 1 || (l.maxMs ?? 1) < 1)) return { ok: false, reason: 'INVALID', detail: 'Limits must be positive.' }
      settings = structuredClone(next)
      return { ok: true }
    },

    getAudit: (pageId) => gated(async () => ({ access: 'OK' as const, entries: hasSample() || pageId !== SCENARIO_PAGE_IDS.v0 ? audit.get(pageId) ?? [] : [] })),

    async previewSample() {
      if (hasSample()) return { ok: true, exists: true, willDelete: ledger() }
      return { ok: true, exists: false, willCreate: { pageTitle: SCENARIO_TABLE.v0.title, space: 'personal', jira: 'nothing' } }
    },

    listReviews: () => gated(summaries),

    getReview: (pageId) =>
      gated(async (): Promise<Review & { limits?: Limits }> => {
        const s = scenarioFor(pageId)
        if (dev.state === 'no-permission') return { access: 'NOT_VISIBLE', pageId }
        const drafting = dev.state === 'drafted' || dev.state === 'drafted-read-only'
        if (drafting && !saved.has(s.pageId)) {
          const canEdit = dev.state === 'drafted'
          return discarded.has(s.pageId) ? { access: 'NOT_FOUND', pageId, pageVersion: 1, canEdit } : { access: 'NOT_FOUND', pageId, pageVersion: 1, canEdit, proposal: await draftProposal(s.pageId, s.model) }
        }
        if (dev.state === 'empty' && !started.has(s.pageId) && !(sampleThere && s.isSample)) return { access: 'NOT_FOUND', pageId }
        const stored = saved.get(s.pageId)
        const model = stored?.model ?? (await loadModel(s.model))
        const revision = stored?.revision ?? 1
        // The preview's section 8 states: one card's sentence gone from the page, or the page text unreadable.
        const pageText = dev.state === 'stale' ? (await pageOf(s.pageId)).text : ''
        const stale =
          dev.state === 'stale'
            ? {
                // As the backend's freshness(): every card with a quote that no longer resolves on the page text.
                ids: cardsIn(model).filter((c) => (c.source ?? []).some((ref) => resolveQuote(pageText, ref) === null)).map((c) => c.id),
                detail: 'a sentence this design relies on changed on the page',
              }
            : dev.state === 'text-unread'
              ? { ids: [], detail: 'the page text could not be read just now' }
              : undefined
        const check = stored ? await engine.check(model) : await loadResult<CheckResult>(s.check)
        // The stale-proposal state shows a proposal made against an older revision (it must be rebased, never merged silently).
        const proposal = drafting
          ? discarded.has(s.pageId)
            ? undefined
            : draftLeft.has(s.pageId)
              ? draftLeft.get(s.pageId)
              : await draftProposal(s.pageId, s.model)
          : s.isSample && !patternOn.has(s.pageId) && !discarded.has(s.pageId) ? await sampleProposal(s.pageId, dev.state === 'stale-proposal' ? revision - 1 : revision) : undefined
        return {
          access: 'OK',
          pageId: s.pageId,
          // A review started from a pattern sits on the page that pattern describes in the preview.
          pageTitle: patternOn.has(s.pageId) ? model.title : s.title,
          pageVersion: 1,
          model,
          revision,
          proposal,
          updatedAt: '2026-12-16T09:30:00Z',
          results: { check },
          regressions: (await testsOf(s)).map((g) => (g.status === 'GUARDED' && stale ? { ...g, status: 'UNKNOWN' as const, statusDetail: stale.detail } : g)),
          // Contract section 8, as the backend's staleness(): the cards whose quote no longer resolves on the page now.
          staleCardIds: stale?.ids ?? [],
          ...(dev.state === 'text-unread' ? { pageTextUnread: true as const } : {}),
          limits: limitsFor(model),
          canEdit: dev.state !== 'read-only' && dev.state !== 'drafted-read-only',
          jiraConnected: dev.state !== 'jira-off',
        }
      }),

    async startDeepCheck(req) {
      if (delay) await sleep(delay)
      if (dev.state === 'no-permission') return { ok: false, reason: 'NOT_VISIBLE', detail: 'You cannot read this page.' }
      const id = `job-${jobs.size + 1}`
      jobs.set(id, { pageId: req.pageId, queuedAt: Date.now(), polls: 0 })
      return { ok: true, jobId: id }
    },

    async getJob(jobId) {
      if (delay) await sleep(delay)
      const j = jobs.get(jobId)
      if (!j) return { ok: false, reason: 'NOT_FOUND', detail: 'No such job.' }
      const s = scenarioFor(j.pageId)
      const model = saved.get(s.pageId)?.model ?? (await loadModel(s.model))
      const state = (['queued', 'running', 'done'] as const)[Math.min(j.polls++, 2)]!
      const job = {
        id: jobId,
        pageId: j.pageId,
        op: 'check' as const,
        state,
        startedBy: 'reviewer-0002',
        queuedAt: new Date(j.queuedAt).toISOString(),
        modelHash: '0'.repeat(64),
        limits: DEFAULT_LIMITS.consumer,
        elapsedMs: Date.now() - j.queuedAt,
        // The preview runs the same engine with the consumer's limits; the backend does this on the server.
        ...(state === 'done' ? { result: await engine.check(model, { limits: DEFAULT_LIMITS.consumer }) } : {}),
      }
      return { ok: true, job }
    },

    async createRegression(req) {
      if (delay) await sleep(delay)
      if (dev.state === 'no-permission') return { ok: false, reason: 'NOT_VISIBLE', detail: 'You cannot read this page.' }
      if (dev.state === 'read-only') return { ok: false, reason: 'READ_ONLY', detail: 'You can view this page but not edit it.' }
      if (!req.title.trim() || req.title.length > 200) return { ok: false, reason: 'INVALID', detail: 'title must be 1 to 200 characters' }
      const s = scenarioFor(req.pageId)
      const model = saved.get(s.pageId)?.model ?? (await loadModel(s.model))
      const run = await engine.replay(model, req.schedule, req.requirement)
      if (run.status !== 'REPRODUCED') return { ok: false, reason: 'NOT_REPRODUCED', detail: 'This execution does not break the requirement on the design as it is now, so there is nothing to save.' }
      const regression: Regression = {
        id: `reg-saved-${(savedTests.get(s.pageId)?.length ?? 0) + 1}`,
        pageId: s.pageId,
        title: req.title.trim(),
        requirement: req.requirement,
        schedule: req.schedule,
        recordedModelHash: '0'.repeat(64),
        recordedPageVersion: 1,
        status: 'FAILING',
        lastRun: new Date().toISOString(),
      }
      let jira: 'NONE' | 'CREATED' | 'ATTACHED' | 'FAILED' = 'NONE'
      let detail: string | undefined
      if (req.jira && dev.state === 'jira-off') {
        jira = 'FAILED'
        detail = 'The test is saved in Confluence. Jira did not take it: Jira is not connected.'
      } else if (req.jira && 'issueKey' in req.jira) {
        jira = 'ATTACHED'
        regression.issueKey = req.jira.issueKey
      } else if (req.jira) {
        jira = 'CREATED'
        regression.issueKey = `CP-${nextIssue++}`
      }
      savedTests.set(s.pageId, [...(savedTests.get(s.pageId) ?? []), regression])
      if (replayedTests.has(s.pageId)) replayedTests.set(s.pageId, [...replayedTests.get(s.pageId)!, regression])
      return { ok: true, regression, jira, ...(detail ? { detail } : {}) }
    },

    async rerunRegressions(pageId) {
      if (delay) await sleep(delay)
      if (dev.state === 'no-permission') return { ok: false, reason: 'NOT_VISIBLE', detail: 'You cannot read this page.' }
      const review = await this.getReview(pageId)
      // The preview keeps each test's recorded status; the backend replays every one on the stored design.
      return { ok: true, regressions: (review.regressions ?? []).map((r) => ({ ...r, lastRun: new Date().toISOString() })) }
    },

    async listJiraTargets(projectId) {
      if (delay) await sleep(delay)
      if (dev.state === 'jira-off') return { ok: false, reason: 'NO_JIRA', detail: 'Jira is not connected to this site.' }
      if (projectId) return { ok: true, issueTypes: projectId === '10000' ? [{ id: '10001', name: 'Bug' }, { id: '10002', name: 'Task' }] : [] }
      return { ok: true, projects: [{ id: '10000', key: 'CP', name: 'Checkout platform' }] }
    },

    async discardProposal(req) {
      if (delay) await sleep(delay)
      if (dev.state === 'no-permission') return { ok: false, reason: 'NOT_VISIBLE', detail: 'You cannot read this page.' }
      if (dev.state === 'read-only' || dev.state === 'drafted-read-only') return { ok: false, reason: 'READ_ONLY', detail: 'You can view this page but not edit it.' }
      // As the backend: no proposal waiting is ok; one other than the caller saw (or none named) is a CONFLICT and stays.
      const waiting = (await this.getReview(req.pageId)).proposal
      if (!waiting) return { ok: true }
      if (typeof req.createdAt !== 'string' || req.createdAt !== waiting.createdAt) return { ok: false, reason: 'CONFLICT', detail: 'The proposal changed since you opened it; reload.' }
      discarded.add(req.pageId)
      return { ok: true }
    },

    async saveModel(req: SaveModelRequest): Promise<SaveModelResponse> {
      if (delay) await sleep(delay)
      if (dev.state === 'read-only' || dev.state === 'drafted-read-only') return { ok: false, reason: 'READ_ONLY', detail: 'You can view this page but not edit it.' }
      // A drafted page has no review yet: the first save is at revision 0, and a second first save is a CONFLICT.
      const current = saved.get(req.pageId)?.revision ?? (dev.state === 'drafted' ? 0 : 1)
      if (req.baseRevision !== current) return { ok: false, reason: 'CONFLICT', detail: `The design was saved by someone else (revision ${current}) after you opened revision ${req.baseRevision}.` }
      const errors = validate(req.model).filter((d) => d.severity === 'error')
      if (errors.length) return { ok: false, reason: 'INVALID_MODEL', detail: errors.map((d) => d.message).join(' ') }
      const model = structuredClone(req.model)
      saved.set(req.pageId, { model, revision: current + 1 })
      // As the backend: the first save of a drafted page keeps the cards it did not confirm (by card id), at revision 1 and
      // without the base; when every card was confirmed the proposal is dropped.
      if (dev.state === 'drafted' && current === 0 && !discarded.has(req.pageId)) {
        const draft = await draftProposal(req.pageId, scenarioFor(req.pageId).model)
        const ids = new Set([...model.params, ...model.actors, ...model.vars, ...model.messages, ...model.timers, ...model.transitions, ...model.decisions, ...model.requirements].map((c) => c.id))
        const { base: _base, ...rest } = draft
        const left = draft.cards.filter((pc) => !ids.has(pc.card.id))
        draftLeft.set(req.pageId, left.length ? { ...rest, cards: left, basedOnRevision: 1 } : undefined)
      }
      const check = await engine.check(model)
      // As the backend (review.ts): every test of the page is replayed on the saved design, and its status follows.
      const tests: Regression[] = []
      for (const g of await testsOf(scenarioFor(req.pageId))) {
        let replayed: string
        try {
          replayed = (await engine.replay(model, g.schedule, g.requirement)).status
        } catch {
          replayed = 'ERROR'
        }
        const { statusDetail: _old, ...rest } = g
        tests.push({ ...rest, ...outcome(replayed, check, g.requirement), lastRun: new Date().toISOString() })
      }
      replayedTests.set(req.pageId, tests)
      return { ok: true, revision: current + 1, results: { check }, regressions: tests }
    },

    /** As the backend (src/backend/resolvers/pins.ts): the stored check's trace, each step on its main card's sentences. */
    async pinExecution(req) {
      if (delay) await sleep(delay)
      if (dev.state === 'no-permission') return { ok: false, reason: 'NOT_VISIBLE', detail: 'You cannot read this page.' }
      const s = scenarioFor(req.pageId)
      const stored = saved.get(s.pageId)
      const model = stored?.model ?? (await loadModel(s.model))
      const check = stored ? await engine.check(model) : await loadResult<CheckResult>(s.check)
      const broken = check.requirements.find((r) => r.id === req.requirement && r.status === 'VIOLATED' && r.trace)
      if (!broken?.trace) return { ok: false, reason: 'NO_TRACE', detail: 'The checker found no execution that breaks this requirement, so there is nothing to pin.' }
      const text = (await this.getPage(s.pageId)).text
      const label = model.requirements.find((r) => r.id === req.requirement)?.label ?? req.requirement
      const all = [...model.params, ...model.actors, ...model.vars, ...model.messages, ...model.timers, ...model.transitions, ...model.decisions, ...model.requirements]
      const groups = new Map<string, { start: number; end: number; steps: { n: number; caption: string }[] }>()
      const notOnPage: string[] = []
      broken.trace.steps.forEach((st, i) => {
        const main = st.cards[0] ?? st.actor
        for (const ref of (all.find((c) => c.id === main)?.source ?? []) as SourceRef[]) {
          const at = resolveQuote(text, ref)
          if (!at) {
            if (!notOnPage.includes(ref.quote)) notOnPage.push(ref.quote)
            continue
          }
          const g = groups.get(`${at.start}:${at.end}`) ?? { ...at, steps: [] }
          if (!g.steps.some((x) => x.n === i + 1)) g.steps.push({ n: i + 1, caption: st.text })
          groups.set(`${at.start}:${at.end}`, g)
        }
      })
      const comments = [...groups.values()].slice(0, 8).map(({ start, end, steps }) => {
        const n = steps.map((x) => x.n)
        const which = n.length === 1 ? `step ${n[0]}` : `steps ${n.slice(0, -1).join(', ')} and ${n.at(-1)}`
        return { sentence: text.slice(start, end), text: `Counterplay: ${which} of the execution that breaks "${label}": ${steps.map((x) => x.caption).join('; ')}.` }
      })
      const key = `${s.pageId}:${req.requirement}:${stored?.revision ?? 1}`
      const previewHash = String([...JSON.stringify([key, comments])].reduce((h, c) => (Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0), 2166136261))
      const already = pins.has(key) ? { detail: 'Already pinned to this page' } : {}
      if (req.confirm !== true) return { ok: true, comments, previewHash, ...(notOnPage.length ? { notOnPage } : {}), ...already }
      if (req.previewHash !== previewHash) return { ok: false, reason: 'CHANGED', detail: 'The design changed since the preview; preview again' }
      if (pins.has(key)) return { ok: true, comments, previewHash, created: [], detail: 'Already pinned to this page' }
      if (!comments.length) return { ok: true, comments, previewHash, created: [], detail: 'Nothing to pin: none of these sentences are on the page now' }
      const created = comments.map((_, i) => `comment-${pins.size + 1}-${i + 1}`)
      pins.set(key, created)
      return { ok: true, comments, previewHash, created } satisfies PinExecutionResponse
    },

    getPage: pageOf,

    async listPatterns(): Promise<PatternInfo[]> {
      return Promise.all(
        FAMILIES.map(async (id) => {
          const model = (await ofFamily(familyModels, id)()).default
          const page = adfToPage((await ofFamily(familyPages, id)()).default)
          return { id, title: model.title, description: page.blocks.find((b) => b.kind === 'p')?.text ?? '' }
        }),
      )
    },

    /** As the backend does: the pattern's failing design, every card a draft with no sentence (src/backend/resolvers/review.ts). */
    async startFromPattern(pageId, patternId) {
      if (delay) await sleep(delay)
      if (dev.state === 'read-only') return { ok: false, reason: 'READ_ONLY', detail: 'You cannot edit this page.' }
      if (!(FAMILIES as readonly string[]).includes(patternId)) return { ok: false, reason: 'NOT_FOUND', detail: `No pattern ${patternId}.` }
      const s = scenarioFor(pageId)
      if (saved.has(s.pageId) || dev.state !== 'empty') return { ok: false, reason: 'CONFLICT', detail: 'This page already has a review.' }
      const model = structuredClone((await ofFamily(familyModels, patternId)()).default)
      for (const list of [model.params, model.actors, model.vars, model.messages, model.timers, model.transitions, model.decisions, model.requirements])
        for (const c of list) {
          c.status = 'draft'
          delete c.source
        }
      saved.set(s.pageId, { model, revision: 1 })
      started.add(s.pageId)
      patternOn.set(s.pageId, patternId)
      return { ok: true, pageId: s.pageId, revision: 1 }
    },

    async openReviewer() {},
    async openPage() {},
    async openIssue() {},

    async loadSample() {
      if (delay) await sleep(delay)
      if (hasSample()) return { ok: false, reason: 'EXISTS', detail: 'The sample is already loaded.' }
      sampleThere = true
      return { ok: true, pageId: SCENARIO_TABLE.v0.pageId }
    },

    async removeSample() {
      if (delay) await sleep(delay)
      if (!hasSample()) return { ok: false, reason: 'NONE', detail: 'No sample is loaded.' }
      const removed = ledger()
      sampleThere = false
      return { ok: true, removed }
    },

    listRegressions: (where) =>
      gated(async (): Promise<RegressionsView> => {
        if (dev.state === 'empty') return { access: 'OK', regressions: [] }
        const s = SCENARIO_TABLE.v0
        const regs = sampleRegressions(await traceSchedules(await loadResult<CheckResult>(s.check)))
        // Without page access only what the Jira issue property holds: no schedule, no page id.
        if (dev.state === 'no-permission') return { access: 'NOT_VISIBLE', designStatus: 'VIOLATED', regressions: regs.map(({ id, title, requirement, status, lastRun }) => ({ id, title, requirement, status, lastRun })), pageTitle: s.title }
        return { access: 'OK', pageId: where.pageId ?? s.pageId, pageTitle: s.title, designStatus: 'VIOLATED', regressions: regs }
      }),
  }
}

/** A schedule is a trace reduced to its choices (contract 5.6). */
async function traceSchedules(check: CheckResult): Promise<Record<string, Schedule>> {
  const out: Record<string, Schedule> = {}
  for (const r of check.requirements) {
    if (!r.trace) continue
    out[r.id] = r.trace.steps.map((s) => ({
      kind: s.kind,
      ...(s.actor ? { actor: s.actor } : {}),
      ...(s.transition ? { transition: s.transition } : {}),
      ...(s.timer ? { timer: s.timer } : {}),
      ...(s.message ? { message: s.message } : {}),
    }))
  }
  return out
}
