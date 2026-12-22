/**
 * Core resolvers (T-110). Every resolver checks that the caller can read the page before anything else, and every
 * verdict it stores is computed here by the engine, never taken from the request.
 */
import type {
  AuditEntry,
  AuditPage,
  Card,
  CheckResult,
  Engine,
  Limits,
  Model,
  PageRequest,
  DiscardProposalRequest,
  DiscardProposalResponse,
  PatternInfo,
  Proposal,
  ProposedCard,
  Regression,
  RegressionStatus,
  RegressionsView,
  Review,
  ReviewSummary,
  SampleLedger,
  SaveModelRequest,
  SaveModelResponse,
  SaveSettingsResponse,
  Settings,
  SettingsResponse,
  StartFromPatternRequest,
  StartFromPatternResponse,
  StoredResults,
} from '../../contract'
import { DEFAULT_LIMITS } from '../../contract'
import { freshness as anchorFreshness } from '../../shared/anchor'
import { schemaErrors } from '../schema'
import { isPageId, keys, type ModelRecord } from '../store/keys'
import { listAll, type KvStore } from '../store/kv'

export type ReviewEngine = Pick<Engine, 'validate' | 'check' | 'replay' | 'hashModel'>

/** The page as the caller sees it; null when the caller cannot read it (or it does not exist: Confluence answers the same). */
export interface PageInfo {
  title: string
  version: number
  canEdit: boolean
}

export interface Pattern extends PatternInfo {
  model: Model
}

export interface ReviewDeps {
  kv: KvStore
  engine: ReviewEngine
  pageInfo(pageId: string): Promise<PageInfo | null>
  isAdmin(): Promise<boolean>
  now(): string
  patterns?: Pattern[]
  /** T-113: after a save replays the page's regressions, update their Jira issue markers. A failure never fails the save. */
  afterReplay?(pageId: string, regressions: Regression[]): Promise<unknown>
  /** The page's plain text as the caller sees it (src/shared/anchor.ts), or null when it cannot be read; contract section 8. */
  pageText?(pageId: string): Promise<string | null>
  /** T-207: the first save marks the page so the byline chip shows there. A failure never fails the save. */
  markPage?(pageId: string): Promise<unknown>
}

export interface Caller {
  accountId: string
}

interface RevisionClaim {
  by: string
  at: string
}
const STALE_CLAIM_MS = 60_000
/** Below the KVS value limit (240 KiB, architecture section 6), with room for the record around the value. */
const MAX_VALUE_BYTES = 200 * 1024
const LIST_PARALLEL = 8
const bytes = (x: unknown) => new TextEncoder().encode(JSON.stringify(x)).length

/**
 * The limits for a check in a resolver or a Rovo action: the saved settings may lower them, never raise them. Settings
 * allow up to 200,000 states for the browser, but a resolver has 512 MB and 25 seconds (code review, 18 Dec).
 */
export function resolverLimits(saved: Partial<Limits> | undefined): Limits {
  const r = DEFAULT_LIMITS.resolver
  const s = saved ?? {}
  return {
    maxStates: Math.min(s.maxStates ?? r.maxStates, r.maxStates),
    maxInformationSets: Math.min(s.maxInformationSets ?? r.maxInformationSets, r.maxInformationSets),
    maxMs: Math.min(s.maxMs ?? r.maxMs, r.maxMs),
  }
}

const cardsOf = (m: Model): Card[] => [
  ...m.params, ...m.actors, ...m.vars, ...m.messages, ...m.timers, ...m.transitions, ...m.decisions, ...m.requirements,
]

/** JSON with sorted keys, so a card whose properties were merely reordered does not count as changed. */
function canonical(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(canonical).join(',')}]`
  if (x && typeof x === 'object') {
    const o = x as Record<string, unknown>
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`
  }
  return JSON.stringify(x)
}

const LIST_OF = { param: 'params', actor: 'actors', var: 'vars', message: 'messages', timer: 'timers', transition: 'transitions', decision: 'decisions', requirement: 'requirements' } as const

/** A proposed card is in the model once the model holds the same card, status aside (the workspace's isMerged rule). */
function isMerged(model: Model, pc: ProposedCard): boolean {
  const have = (model[LIST_OF[pc.kind]] as Card[]).find((c) => c.id === pc.card.id)
  return !!have && canonical({ ...have, status: '' }) === canonical({ ...pc.card, status: '' })
}

/** Ids of cards added, changed or removed: the new model's order first, then removed cards in the old order. */
function changedCards(before: Model | undefined, after: Model): string[] {
  const old = new Map((before ? cardsOf(before) : []).map((c) => [c.id, canonical(c)]))
  const now = new Set(cardsOf(after).map((c) => c.id))
  return [...cardsOf(after).filter((c) => old.get(c.id) !== canonical(c)).map((c) => c.id), ...[...old.keys()].filter((id) => !now.has(id))]
}

export type Replayed = 'REPRODUCED' | 'NOT_REPRODUCED' | 'DIVERGED' | 'ERROR'

export const NOT_CHECKED = 'not checked since the last save'
export const FAILS_FIRST = 'another requirement fails first; fix it, then rerun this test'

export type RegressionOutcome = { status: RegressionStatus; statusDetail?: string }

/**
 * FAILING needs the replay. GUARDED needs the requirement to hold in a check of the whole design that HOLDS and is not
 * provisional: violated states are absorbing, so a requirement can read HOLDS only because another one fails first
 * (finding #2). check is null when the stored check was computed for another model (finding #1).
 */
export function regressionOutcome(replayed: Replayed, check: CheckResult | null, requirement: string): RegressionOutcome {
  if (replayed === 'REPRODUCED') return { status: 'FAILING' }
  if (replayed === 'ERROR') return { status: 'UNKNOWN' }
  if (!check) return { status: 'UNKNOWN', statusDetail: NOT_CHECKED }
  const r = check.requirements.find((x) => x.id === requirement)
  if (r?.status === 'VIOLATED') return { status: 'RESHAPED' }
  if (r?.status === 'HOLDS' && check.verdict === 'HOLDS' && !check.provisional) return { status: 'GUARDED' }
  if (r?.status === 'HOLDS' && check.verdict === 'VIOLATED') return { status: 'UNKNOWN', statusDetail: FAILS_FIRST }
  return { status: 'UNKNOWN' }
}

/** A regression after a run: the new outcome replaces any earlier detail. */
export function afterRun(g: Regression, outcome: RegressionOutcome, lastRun: string, lastRunModelHash: string): Regression {
  const { statusDetail: _old, ...rest } = g
  return { ...rest, ...outcome, lastRun, lastRunModelHash }
}

/**
 * What a stored result or test status must have been computed for to stand: the model's hash, and whether the model
 * had a draft card. hashModel leaves out card status, but a draft card changes the verdict (contract 5.2), so the hash
 * alone would let a HOLDS stand after a card went back to draft (finding A).
 */
export interface Freshness {
  hash: string
  draft: boolean
}

export const hasDraft = (m: Model): boolean => cardsOf(m).some((c) => c.status === 'draft')

export function freshnessOf(engine: Pick<Engine, 'hashModel'>, model: Model): Freshness {
  return { hash: engine.hashModel(model), draft: hasDraft(model) }
}

/** The string a test's lastRunModelHash and the pin key carry: the hash, marked when the model had a draft card. */
export const freshKey = (f: Freshness): string => (f.draft ? `${f.hash}:draft` : f.hash)

/** A stored engine result stands for the model only when its hash and its provisional flag both match. */
export function isFor(r: { modelHash: string; provisional?: boolean } | null | undefined, f: Freshness): boolean {
  return !!r && r.modelHash === f.hash && !!r.provisional === f.draft
}

/** The stored check, only when it was computed for this model (finding #1, finding A). */
export function checkFor(check: CheckResult | null | undefined, f: Freshness): CheckResult | null {
  return check && isFor(check, f) ? check : null
}

/** The design's status for a reader: the stored verdict when it is for this model, UNKNOWN when it is not. */
export function designStatusOf(check: CheckResult | null | undefined, f: Freshness): CheckResult['verdict'] | 'NONE' {
  if (!check) return 'NONE'
  return isFor(check, f) ? check.verdict : 'UNKNOWN'
}

/** A test's stored status stands only for the model it was last replayed on. */
export function asOf(g: Regression, f: Freshness): Regression {
  return g.lastRunModelHash === freshKey(f) ? g : { ...g, status: 'UNKNOWN', statusDetail: NOT_CHECKED }
}

export const PROPOSAL_WAITING = 'A proposal is waiting in the review; confirm or discard it first.'

export const STALE_SENTENCE = 'a sentence this design relies on changed on the page'

/** Contract section 8: the cards whose quote no longer resolves on the page text. */
export function staleCardIds(model: Model, pageText: string): string[] {
  return anchorFreshness({ resultModelHash: '', storedModelHash: '', model, pageText }).staleCardIds
}

/**
 * A stored view of a page whose sentences changed (contract section 8): stale cards count as drafts, which downgrades
 * HOLDS to UNKNOWN; a violated requirement stays violated (5.2). A test reads GUARDED only on a design that holds.
 */
export function onStalePage(g: Regression, detail: string = STALE_SENTENCE): Regression {
  return g.status === 'GUARDED' ? { ...g, status: 'UNKNOWN', statusDetail: detail } : g
}
export const PAGE_UNREAD = 'the page text could not be read just now'

/**
 * Contract section 8 for a stored view: which cards are stale on the page text, whether the text could be read, and the
 * detail a GUARDED test then reads UNKNOWN with (none when the view stands).
 */
export function staleness(model: Model, pageText: string | null): { staleCardIds: string[]; unread: boolean; detail?: string } {
  if (pageText === null) return { staleCardIds: [], unread: true, detail: PAGE_UNREAD }
  const ids = staleCardIds(model, pageText)
  return { staleCardIds: ids, unread: false, ...(ids.length ? { detail: STALE_SENTENCE } : {}) }
}

export function staleDesignStatus(status: CheckResult['verdict'] | 'NONE'): CheckResult['verdict'] | 'NONE' {
  return status === 'HOLDS' ? 'UNKNOWN' : status
}

const NUMERIC_ID = /^[0-9]{1,20}$/
const LIMIT_KEYS = ['maxStates', 'maxInformationSets', 'maxMs']
/** What the settings form allows (l3, coord 17 Dec): a browser check past 200,000 states or 20 seconds would freeze the page. */
const LIMIT_BOUNDS: Record<string, [number, number]> = {
  maxStates: [1000, 200_000],
  maxMs: [1000, 20_000],
  maxInformationSets: [1, DEFAULT_LIMITS.consumer.maxInformationSets],
}

function settingsError(x: unknown): string | null {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return 'settings must be an object'
  const o = x as Record<string, unknown>
  for (const k of Object.keys(o)) if (!['jiraProjectId', 'issueTypeId', 'limits'].includes(k)) return `unknown setting ${k}`
  for (const k of ['jiraProjectId', 'issueTypeId']) {
    if (o[k] !== undefined && !(typeof o[k] === 'string' && NUMERIC_ID.test(o[k] as string))) return `${k} must be a numeric id`
  }
  if (o.limits !== undefined) {
    if (!o.limits || typeof o.limits !== 'object' || Array.isArray(o.limits)) return 'limits must be an object'
    for (const [k, n] of Object.entries(o.limits)) {
      if (!LIMIT_KEYS.includes(k)) return `unknown limit ${k}`
      if (!Number.isSafeInteger(n) || (n as number) < 1) return `${k} must be a positive whole number`
      const [lo, hi] = LIMIT_BOUNDS[k] ?? [1, Number.MAX_SAFE_INTEGER]
      if ((n as number) < lo || (n as number) > hi) return `${k} must be from ${lo.toLocaleString('en')} to ${hi.toLocaleString('en')}`
    }
  }
  return null
}

export function createReviewResolvers(d: ReviewDeps) {
  const visible = (pageId: unknown) => (isPageId(pageId) ? d.pageInfo(pageId) : Promise.resolve(null))
  const settings = async () => (await d.kv.get<Settings>(keys.settings)) ?? {}
  /** CR-011: saved settings over the browser defaults; maxMs never above the resolver's. */
  const browserLimits = async () => {
    const l = { ...DEFAULT_LIMITS.browser, ...(await settings()).limits }
    return { ...l, maxMs: Math.min(l.maxMs, DEFAULT_LIMITS.resolver.maxMs) }
  }
  const regressionsOf = async (pageId: string) => (await listAll<Regression>(d.kv, keys.regressionPrefix(pageId))).map((x) => x.value)

  /** The stored results computed for this model; one computed for another model is left out (finding #1). */
  async function storedResults(pageId: string, f: Freshness): Promise<StoredResults> {
    const [check, solve, attack] = await Promise.all([
      d.kv.get<StoredResults['check']>(keys.result(pageId, 'check')),
      d.kv.get<StoredResults['solve']>(keys.result(pageId, 'solve')),
      d.kv.get<StoredResults['attack']>(keys.result(pageId, 'attack')),
    ])
    const solves = Object.entries(solve ?? {}).filter(([, r]) => isFor(r, f))
    return {
      ...(isFor(check, f) ? { check } : {}),
      ...(solves.length ? { solve: Object.fromEntries(solves) } : {}),
      ...(isFor(attack, f) ? { attack } : {}),
    }
  }

  /**
   * A claim older than a minute was left by a save that failed before writing the model (the caller has already seen
   * the stored model still at revision - 1). Exactly one later save takes it over: the one that creates the takeover
   * key for that claim's time.
   */
  async function takeOverStaleClaim(pageId: string, revision: number, claim: RevisionClaim): Promise<boolean> {
    const old = await d.kv.get<Partial<RevisionClaim>>(keys.revisionClaim(pageId, revision))
    if (!old?.at || !(Date.parse(claim.at) - Date.parse(old.at) > STALE_CLAIM_MS)) return false
    if (!(await d.kv.set(keys.revisionTakeover(pageId, revision, old.at), { by: claim.by }, { failIfExists: true }))) return false
    await d.kv.set(keys.revisionClaim(pageId, revision), claim)
    return true
  }

  /**
   * The first save of a page whose drafts waited on a blank page (coord ruling 17 Dec): the cards it did not confirm stay
   * proposed, now against this revision and without the base, since they were drafted from the same page text.
   */
  async function carryBlankProposal(pageId: string, model: Model, revision: number) {
    const waiting = await d.kv.get<Proposal>(keys.proposal(pageId))
    if (!waiting?.base) return
    const { base: _base, ...rest } = waiting
    // Dropped only when the model holds the card as proposed, not merely a card with its id (Codex f).
    const cards = waiting.cards.filter((pc) => !isMerged(model, pc))
    if (cards.length) await d.kv.set<Proposal>(keys.proposal(pageId), { ...rest, cards, basedOnRevision: revision })
    else await d.kv.delete(keys.proposal(pageId))
  }

  /** Schema, validate, claim the next revision, store, audit, recompute check, replay regressions. Page access already checked. */
  async function store(caller: Caller, pageId: string, pageVersion: number, model: Model, baseRevision: number): Promise<SaveModelResponse> {
    let errors = schemaErrors(model)
    if (!errors.length) {
      try {
        errors = d.engine.validate(model).filter((x) => x.severity === 'error').map((x) => x.message)
      } catch (e) {
        errors = [`the model could not be read: ${(e as Error).message}`]
      }
    }
    if (errors.length) return { ok: false, reason: 'INVALID_MODEL', detail: errors.join('; ') }

    const prev = await d.kv.get<ModelRecord>(keys.model(pageId))
    const current = prev?.revision ?? 0
    if (baseRevision !== current) return { ok: false, reason: 'CONFLICT', detail: `The review changed (revision ${current}); reload before saving.` }
    const revision = current + 1
    const at = d.now()

    // Everything that can fail or run long happens before the first write, so a failed save leaves nothing behind and
    // the next save is not refused (code review, 18 Dec). Only the writes and the Jira and page reads come after.
    let check = d.engine.check(model, resolverLimits((await settings()).limits))
    if (bytes(check) > MAX_VALUE_BYTES && check.unknown?.trace) check = { ...check, unknown: { code: check.unknown.code, detail: check.unknown.detail } }
    if (bytes(check) > MAX_VALUE_BYTES) {
      return { ok: false, reason: 'INVALID_MODEL', detail: `The check result for this design is too large to store (${Math.ceil(bytes(check) / 1024)} KB; at most ${MAX_VALUE_BYTES / 1024} KB). Split the design or remove requirements.` }
    }
    const record: ModelRecord = { model, pageVersion, revision, updatedAt: at, updatedBy: caller.accountId, marked: true }
    if (bytes(record) > MAX_VALUE_BYTES) {
      return { ok: false, reason: 'INVALID_MODEL', detail: `This design is too large to store (${Math.ceil(bytes(record) / 1024)} KB; at most ${MAX_VALUE_BYTES / 1024} KB). Split it into smaller designs.` }
    }
    const hashAfter = d.engine.hashModel(model)
    const f: Freshness = { hash: hashAfter, draft: hasDraft(model) }
    const regressions: Regression[] = (await regressionsOf(pageId)).map((g) => {
      let replayed: Replayed
      try {
        replayed = d.engine.replay(model, g.schedule, g.requirement).status
      } catch {
        replayed = 'ERROR'
      }
      return afterRun(g, regressionOutcome(replayed, checkFor(check, f), g.requirement), at, freshKey(f))
    })

    const claim: RevisionClaim = { by: caller.accountId, at }
    if (!(await d.kv.set(keys.revisionClaim(pageId, revision), claim, { failIfExists: true })) && !(await takeOverStaleClaim(pageId, revision, claim))) {
      return { ok: false, reason: 'CONFLICT', detail: 'Someone else saved this review at the same moment; reload before saving.' }
    }

    // Any save of a page not yet marked tries the byline marker, so one failure does not hide the chip for good.
    let marked = prev?.marked === true
    if (!marked && d.markPage) {
      try {
        await d.markPage(pageId)
        marked = true
      } catch {
        // The chip does not show on this page yet; the review itself is saved, and the next save tries again.
      }
    }
    const { marked: _m, ...unmarked } = record
    await d.kv.set<ModelRecord>(keys.model(pageId), marked ? record : unmarked)
    if (!prev) await carryBlankProposal(pageId, model, revision)
    // Confirm all saves every proposed card; the proposal it leaves would refuse the next draft (coord, 17 Dec).
    const waiting = await d.kv.get<Proposal>(keys.proposal(pageId))
    if (waiting?.cards.every((pc) => isMerged(model, pc))) await d.kv.delete(keys.proposal(pageId))
    const entry: AuditEntry = {
      at,
      accountId: caller.accountId,
      action: 'saveModel',
      cardIds: changedCards(prev?.model, model),
      ...(prev ? { hashBefore: d.engine.hashModel(prev.model) } : {}),
      hashAfter,
    }
    await d.kv.set(keys.audit(pageId, at, caller.accountId), entry)
    await d.kv.set(keys.result(pageId, 'check'), check)
    for (const g of regressions) await d.kv.set(keys.regression(pageId, g.id), g)
    if (regressions.length && d.afterReplay) {
      try {
        await d.afterReplay(pageId, regressions)
      } catch {
        // The issue marker is behind until the next save or rerun; the save itself stands.
      }
    }
    // The response follows section 8 like getReview, so a save on a stale page cannot bring Guarded back (Codex 3).
    const st = d.pageText ? staleness(model, await d.pageText(pageId)) : null
    const shown = st?.detail ? regressions.map((g) => onStalePage(g, st.detail)) : regressions
    return { ok: true, revision, results: await storedResults(pageId, f), regressions: shown }
  }

  return {
    /** Every stored review whose page the caller can read, with its stored verdict. */
    async listReviews(_caller: Caller): Promise<ReviewSummary[]> {
      const sample = new Set((await d.kv.get<SampleLedger>(keys.sample))?.pageIds ?? [])
      const records = new Map((await listAll<ModelRecord>(d.kv, keys.modelPrefix)).map(({ key, value }) => [key.slice(keys.modelPrefix.length), value]))
      // The prefix query lagged a fresh write on the demo site while get did not, so the sample's pages are read by key.
      for (const pageId of sample) {
        if (records.has(pageId) || !isPageId(pageId)) continue
        const rec = await d.kv.get<ModelRecord>(keys.model(pageId))
        if (rec) records.set(pageId, rec)
      }
      const summary = async ([pageId, value]: [string, ModelRecord]): Promise<ReviewSummary | null> => {
        const page = await visible(pageId)
        if (!page) return null
        const check = await d.kv.get<CheckResult>(keys.result(pageId, 'check'))
        const verdict = designStatusOf(check, freshnessOf(d.engine, value.model))
        return { pageId, pageTitle: page.title, verdict, updatedAt: value.updatedAt, isSample: sample.has(pageId) }
      }
      // Eight pages at a time: one after another passed Forge's 25 s at about 60 reviews (code review, 18 Dec).
      const entries = [...records]
      const out: (ReviewSummary | null)[] = []
      for (let i = 0; i < entries.length; i += LIST_PARALLEL) out.push(...(await Promise.all(entries.slice(i, i + LIST_PARALLEL).map(summary))))
      return out.filter((x): x is ReviewSummary => x !== null)
    },

    async getReview(_caller: Caller, req: PageRequest): Promise<Review> {
      const page = await visible(req.pageId)
      if (!page) return { access: 'NOT_VISIBLE', pageId: req.pageId }
      const rec = await d.kv.get<ModelRecord>(keys.model(req.pageId))
      const proposal = await d.kv.get<Proposal>(keys.proposal(req.pageId))
      if (!rec) {
        // Drafts may wait on a page with no review yet; the page version is what the first save is made against.
        return { access: 'NOT_FOUND', pageId: req.pageId, pageTitle: page.title, pageVersion: page.version, canEdit: page.canEdit, limits: await browserLimits(), ...(proposal ? { proposal } : {}) }
      }
      const f = freshnessOf(d.engine, rec.model)
      const st = d.pageText ? staleness(rec.model, await d.pageText(req.pageId)) : null
      const regressions = (await regressionsOf(req.pageId)).map((g) => asOf(g, f))
      return {
        access: 'OK',
        pageId: req.pageId,
        pageTitle: page.title,
        pageVersion: rec.pageVersion,
        model: rec.model,
        revision: rec.revision,
        updatedAt: rec.updatedAt,
        updatedBy: rec.updatedBy,
        results: await storedResults(req.pageId, f),
        regressions: st?.detail ? regressions.map((g) => onStalePage(g, st.detail)) : regressions,
        ...(proposal ? { proposal } : {}),
        limits: await browserLimits(),
        canEdit: page.canEdit,
        ...(st ? { staleCardIds: st.staleCardIds, ...(st.unread ? { pageTextUnread: true as const } : {}) } : {}),
      }
    },

    async saveModel(caller: Caller, req: SaveModelRequest): Promise<SaveModelResponse> {
      const page = await visible(req.pageId)
      if (!page) return { ok: false, reason: 'NOT_VISIBLE', detail: 'You cannot read this page.' }
      if (!page.canEdit) return { ok: false, reason: 'READ_ONLY', detail: 'You cannot edit this page.' }
      return store(caller, req.pageId, req.pageVersion, req.model, req.baseRevision)
    },

    async getAudit(_caller: Caller, req: PageRequest): Promise<AuditPage> {
      if (!(await visible(req.pageId))) return { access: 'NOT_VISIBLE', entries: [] }
      const page = await d.kv.list<AuditEntry>(keys.auditPrefix(req.pageId), { limit: 100, cursor: req.cursor })
      return { access: 'OK', entries: page.items.map((x) => x.value), ...(page.cursor ? { cursor: page.cursor } : {}) }
    },

    /** By page; the Jira panel's path by issue key is regressionsForIssue (regressions.ts). */
    async listRegressions(_caller: Caller, req: PageRequest): Promise<RegressionsView> {
      const page = await visible(req.pageId)
      if (!page) return { access: 'NOT_VISIBLE', regressions: [] }
      const rec = await d.kv.get<ModelRecord>(keys.model(req.pageId))
      if (!rec) return { access: 'NOT_FOUND', pageId: req.pageId, pageTitle: page.title, designStatus: 'NONE', regressions: [] }
      const check = await d.kv.get<CheckResult>(keys.result(req.pageId, 'check'))
      const f = freshnessOf(d.engine, rec.model)
      const designStatus = designStatusOf(check, f)
      const tests = (await regressionsOf(req.pageId)).map((g) => asOf(g, f))
      // Contract section 8, as on the Jira panel (coord ruling 17 Dec).
      const st = d.pageText ? staleness(rec.model, await d.pageText(req.pageId)) : null
      if (!st?.detail) return { access: 'OK', pageId: req.pageId, pageTitle: page.title, designStatus, regressions: tests }
      return {
        access: 'OK',
        pageId: req.pageId,
        pageTitle: page.title,
        designStatus: staleDesignStatus(designStatus),
        regressions: tests.map((g) => onStalePage(g, st.detail)),
      }
    },

    /** Drops the waiting proposal (ADR-012), after its cards were confirmed into the model or rejected. */
    async discardProposal(_caller: Caller, req: DiscardProposalRequest): Promise<DiscardProposalResponse> {
      const page = await visible(req.pageId)
      if (!page) return { ok: false, reason: 'NOT_VISIBLE', detail: 'You cannot read this page.' }
      if (!page.canEdit) return { ok: false, reason: 'READ_ONLY', detail: 'You cannot edit this page.' }
      const waiting = await d.kv.get<Proposal>(keys.proposal(req.pageId))
      if (!waiting) return { ok: true }
      // Only the proposal the caller saw: a draft made since, or a request that does not say which, is kept (Codex 10).
      if (typeof req.createdAt !== 'string' || req.createdAt !== waiting.createdAt) {
        return { ok: false, reason: 'CONFLICT', detail: 'The proposal changed since you opened it; reload.' }
      }
      await d.kv.delete(keys.proposal(req.pageId))
      return { ok: true }
    },

    async listPatterns(): Promise<PatternInfo[]> {
      return (d.patterns ?? []).map(({ id, title, description }) => ({ id, title, description }))
    },

    /** A new review from a pattern: its cards arrive as drafts with no sentences, for the author to anchor and confirm. */
    async startFromPattern(caller: Caller, req: StartFromPatternRequest): Promise<StartFromPatternResponse> {
      const page = await visible(req.pageId)
      if (!page) return { ok: false, reason: 'NOT_VISIBLE', detail: 'You cannot read this page.' }
      if (!page.canEdit) return { ok: false, reason: 'READ_ONLY', detail: 'You cannot edit this page.' }
      const pattern = d.patterns?.find((x) => x.id === req.patternId)
      if (!pattern) return { ok: false, reason: 'NOT_FOUND', detail: `No pattern ${req.patternId}.` }
      if (await d.kv.get(keys.model(req.pageId))) return { ok: false, reason: 'CONFLICT', detail: 'This page already has a review.' }
      // The first save would carry a waiting proposal over and drop its cards whose ids a pattern card shares (finding D).
      if (await d.kv.get(keys.proposal(req.pageId))) return { ok: false, reason: 'CONFLICT', detail: PROPOSAL_WAITING }
      const model = structuredClone(pattern.model)
      for (const c of cardsOf(model)) {
        c.status = 'draft'
        delete c.source
      }
      const res = await store(caller, req.pageId, page.version, model, 0)
      if (res.ok) return { ok: true, pageId: req.pageId, revision: res.revision }
      return { ok: false, reason: res.reason === 'CONFLICT' ? 'CONFLICT' : 'NOT_FOUND', detail: res.detail }
    },

    /** Everyone reads the settings in force (coord, 17 Dec); only an admin may change them. */
    async getSettings(_caller: Caller): Promise<SettingsResponse> {
      return { ok: true, settings: await settings(), canEdit: await d.isAdmin() }
    },

    async saveSettings(_caller: Caller, next: Settings): Promise<SaveSettingsResponse> {
      if (!(await d.isAdmin())) return { ok: false, reason: 'NOT_ADMIN', detail: 'Only a site admin can change the settings.' }
      const error = settingsError(next)
      if (error) return { ok: false, reason: 'INVALID', detail: error }
      await d.kv.set(keys.settings, next)
      return { ok: true }
    },
  }
}
