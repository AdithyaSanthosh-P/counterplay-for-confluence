/**
 * Deep check (T-115, architecture flow C). A resolver queues a job; the `deep-check` consumer runs the engine with
 * the consumer's limits (DEFAULT_LIMITS.consumer, CR-010) and writes the job record `job:{jobId}`.
 *
 * Forge delivers queue events at least once (async-events-api: retries on runtime error, timeout or out of memory),
 * so the consumer is idempotent by job id:
 * - the job record is written as `queued` before the push, so the consumer never runs ahead of it;
 * - the run is claimed with `job:{jobId}:claim` (failIfExists); a delivery that finds the claim runs nothing;
 * - a finished job (`done` or `failed`) is never run again or overwritten;
 * - a retry that finds a claim older than the function can live marks the job failed (the run died of time or memory)
 *   instead of running it again.
 *
 * A result too large for one KVS value is stored in compact form (compactResult); only if even that does not fit is
 * the job failed. Nothing that could change what a verdict says is dropped.
 *
 * The engine has no progress callback, so progress is the state and its times only (getJob adds elapsedMs); no counts
 * are reported until the result. Every verdict in a job is the engine's own.
 */
import type { AttackResult, CheckResult, Engine, Limits, Policy, Proof, SolveResult } from '../../contract'
import { DEFAULT_LIMITS } from '../../contract'
import { freshKey, freshnessOf, type PageInfo } from '../resolvers/review'
import { isPageId, keys, type ModelRecord } from '../store/keys'
import type { KvStore } from '../store/kv'

export type DeepCheckOp = 'check' | 'solve' | 'attack'
const OPS: DeepCheckOp[] = ['check', 'solve', 'attack']

/** The queue event body: only the job id is trusted; page, op and actor are read from the stored job. */
export interface DeepCheckBody {
  jobId: string
  pageId: string
  op: DeepCheckOp
  actor?: string
}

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
  /** The full result did not fit in one KVS value, so `result` is the compact form (compactResult); `dropped` says what it leaves out. */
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

/** The slice of `new Queue({ key: 'deep-check' })` from @forge/events that is used. */
export interface DeepCheckQueue {
  push(event: { body: DeepCheckBody }): Promise<{ jobId: string }>
}

/** The parts of an AsyncEvent (@forge/events) the consumer reads. */
export interface DeepCheckEvent {
  body: unknown
  eventId?: string
  retryContext?: { retryCount: number }
}

export type DeepCheckEngine = Pick<Engine, 'check' | 'solve' | 'attack' | 'hashModel'>

export interface DeepCheckDeps {
  kv: KvStore
  engine: DeepCheckEngine
  queue: DeepCheckQueue
  pageInfo(pageId: string): Promise<PageInfo | null>
  now(): string
  /** A fresh, unguessable job id (crypto.randomUUID in the Forge wiring). */
  newId(): string
}

export interface Caller {
  accountId: string
}

/** A claim older than the longest a Forge function can run (timeoutSeconds 900) belongs to a run that died. */
export const STALE_CLAIM_MS = 900_000
/** Below the KVS value limit (240 KiB, architecture section 6), with room for the record around the result. */
export const MAX_JOB_BYTES = 200 * 1024

const DIED = 'The deep check stopped before it finished: it ran out of time or memory.'
const NEVER_STARTED = 'The deep check never started; run it again.'
const JOB_ID = /^[A-Za-z0-9_-]{1,100}$/
const claimKey = (jobId: string) => `${keys.job(jobId)}:claim`
const bytes = (x: unknown) => new TextEncoder().encode(JSON.stringify(x)).length
const finished = (j: DeepCheckJob) => j.state === 'done' || j.state === 'failed'
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

type AnyResult = CheckResult | SolveResult | AttackResult

/** A dilemma kept whole at its own level; any later dilemma below it keeps its place but loses its options. */
function firstDilemma(p: Proof): Proof {
  if (p.kind !== 'dilemma') return p
  return {
    ...p,
    options: p.options.map((o) => (o.outcome.kind === 'later' && o.outcome.proof.kind === 'dilemma' ? { ...o, outcome: { kind: 'later' as const, proof: { ...o.outcome.proof, options: [] } } } : o)),
  }
}

/**
 * The compact form of a result too large for one KVS value. It keeps everything a verdict says: the verdict, every
 * requirement's status, unknown's code and detail, the trace of each violated requirement, for attack every mutant
 * with its verdict and the smallest attack's trace, for solve the first dilemma of the proof and any rules policy.
 * It drops what can be recomputed in the browser: unknown's trace, the other attacks' traces, the strategy list,
 * table policies and proof options below the first dilemma.
 */
export function compactResult(r: AnyResult): { result: AnyResult; dropped: string[] } {
  const dropped: string[] = []
  const unknown = r.unknown ? { code: r.unknown.code, detail: r.unknown.detail } : undefined
  if (r.unknown?.trace) dropped.push('the trace of the unknown reason')
  const base = { ...r, ...(unknown ? { unknown } : {}) }
  if (r.op === 'check') return { result: base as CheckResult, dropped }
  if (r.op === 'attack') {
    if (r.attacks.some((a) => a.trace && a.id !== r.smallest)) dropped.push('the traces of attacks other than the smallest')
    return { result: { ...(base as AttackResult), attacks: r.attacks.map((a) => (a.id === r.smallest || !a.trace ? a : (({ trace: _t, ...rest }) => rest)(a))) }, dropped }
  }
  const out = { ...(base as SolveResult) }
  if (r.strategy) {
    delete out.strategy
    dropped.push('the strategy list')
  }
  if (r.policies) {
    const rules: Record<string, Policy[]> = {}
    for (const [k, ps] of Object.entries(r.policies)) {
      const keep = ps.filter((p) => p.kind === 'rules')
      if (keep.length) rules[k] = keep
    }
    if (Object.values(r.policies).some((ps) => ps.some((p) => p.kind === 'table'))) dropped.push('table policies')
    out.policies = rules
  }
  if (r.proof) {
    out.proof = firstDilemma(r.proof)
    if (JSON.stringify(out.proof) !== JSON.stringify(r.proof)) dropped.push('proof options below the first dilemma')
  }
  return { result: out, dropped }
}

export function createDeepCheck(d: DeepCheckDeps) {
  const elapsed = (j: DeepCheckJob) => {
    const from = j.startedAt ?? j.queuedAt
    const to = j.finishedAt ?? d.now()
    return j.state === 'queued' ? 0 : Math.max(0, Date.parse(to) - Date.parse(from))
  }

  /** Writes a final state unless the job already has one. */
  async function finish(jobId: string, patch: Pick<DeepCheckJob, 'state'> & Partial<DeepCheckJob>): Promise<void> {
    const job = await d.kv.get<DeepCheckJob>(keys.job(jobId))
    if (!job || finished(job)) return
    await d.kv.set<DeepCheckJob>(keys.job(jobId), { ...job, ...patch, finishedAt: d.now() })
  }

  /** The job as a reader should see it: a run that cannot still be alive is failed, never "running" or "queued". */
  async function shown(jobId: string, job: DeepCheckJob): Promise<DeepCheckJob & { elapsedMs: number }> {
    const failed = (error: string) => ({ ...job, state: 'failed' as const, error, elapsedMs: elapsed(job) })
    // A run older than any Forge function can live died without a retry to record it: say so, never "running".
    if (job.state === 'running' && elapsed(job) > STALE_CLAIM_MS) return failed(DIED)
    if (job.state === 'queued') {
      const held = await d.kv.get<{ at: string }>(claimKey(jobId))
      // Claimed but never marked running, by a run older than any function can live: it died (finding #7).
      if (held && Date.parse(d.now()) - Date.parse(held.at) > STALE_CLAIM_MS) return failed(DIED)
      // Never claimed for longer than any function can live: the event was lost or the consumer died first.
      if (!held && Date.parse(d.now()) - Date.parse(job.queuedAt) > STALE_CLAIM_MS) return failed(NEVER_STARTED)
    }
    return { ...job, elapsedMs: elapsed(job) }
  }

  return {
    async startDeepCheck(caller: Caller, req: StartDeepCheckRequest): Promise<StartDeepCheckResponse> {
      if (!isPageId(req?.pageId) || !(await d.pageInfo(req.pageId))) return { ok: false, reason: 'NOT_VISIBLE', detail: 'You cannot read this page.' }
      const stored = await d.kv.get<ModelRecord>(keys.model(req.pageId))
      if (!stored) return { ok: false, reason: 'NOT_FOUND', detail: 'This page has no review to check.' }
      if (!OPS.includes(req.op)) return { ok: false, reason: 'INVALID', detail: 'A deep check runs check, solve or attack.' }
      if (req.op === 'solve' && !stored.model.actors.some((a) => a.id === req.actor)) {
        return { ok: false, reason: 'INVALID', detail: 'Choose the actor to find a policy for.' }
      }
      const fresh = freshKey(freshnessOf(d.engine, stored.model))
      // One job per page, operation and design: asking again, by anyone, gives back the one queued or running (code review 18 Dec).
      const activeKey = keys.activeJob(req.pageId, req.op, req.op === 'solve' ? req.actor : undefined)
      const activeId = await d.kv.get<string>(activeKey)
      const active = activeId ? await d.kv.get<DeepCheckJob>(keys.job(activeId)) : undefined
      if (activeId && active && active.freshKey === fresh) {
        const now = await shown(activeId, active)
        if (now.state === 'queued' || now.state === 'running') return { ok: true, jobId: activeId }
      }
      const id = d.newId()
      const job: DeepCheckJob = {
        id,
        pageId: req.pageId,
        op: req.op,
        ...(req.op === 'solve' ? { actor: req.actor } : {}),
        state: 'queued',
        startedBy: caller.accountId,
        queuedAt: d.now(),
        modelHash: d.engine.hashModel(stored.model),
        freshKey: fresh,
        limits: { ...DEFAULT_LIMITS.consumer },
      }
      if (!(await d.kv.set(keys.job(id), job, { failIfExists: true }))) return { ok: false, reason: 'FAILED', detail: 'Could not start the deep check; try again.' }
      await d.kv.set(activeKey, id)
      try {
        await d.queue.push({ body: { jobId: id, pageId: job.pageId, op: job.op, ...(job.actor !== undefined ? { actor: job.actor } : {}) } })
      } catch (e) {
        await finish(id, { state: 'failed', error: `The deep check could not be queued: ${message(e)}` })
        return { ok: false, reason: 'FAILED', detail: 'The deep check could not be queued; try again.' }
      }
      return { ok: true, jobId: id }
    },

    async getJob(_caller: Caller, req: GetJobRequest): Promise<GetJobResponse> {
      const job = typeof req?.jobId === 'string' && JOB_ID.test(req.jobId) ? await d.kv.get<DeepCheckJob>(keys.job(req.jobId)) : undefined
      if (!job) return { ok: false, reason: 'NOT_FOUND', detail: 'No such deep check.' }
      if (!(await d.pageInfo(job.pageId))) return { ok: false, reason: 'NOT_VISIBLE', detail: 'You cannot read this page.' }
      return { ok: true, job: await shown(req.jobId, job) }
    },

    /** The `deep-check` consumer: one delivery of a queue event. */
    async consume(event: DeepCheckEvent): Promise<void> {
      const body = event?.body as Partial<DeepCheckBody> | undefined
      if (!body || typeof body.jobId !== 'string' || !JOB_ID.test(body.jobId)) return
      const jobId = body.jobId
      const job = await d.kv.get<DeepCheckJob>(keys.job(jobId))
      if (!job || finished(job)) return

      const claim = { at: d.now(), eventId: event.eventId ?? null }
      if (!(await d.kv.set(claimKey(jobId), claim, { failIfExists: true }))) {
        const held = await d.kv.get<{ at: string }>(claimKey(jobId))
        if (held && Date.parse(claim.at) - Date.parse(held.at) > STALE_CLAIM_MS) {
          await finish(jobId, { state: 'failed', error: DIED })
        }
        return
      }

      // Running is written right after the claim, before anything else is read, so a run cannot die leaving a claimed
      // job that still says queued (review finding #7); getJob reports one that did as failed.
      await d.kv.set<DeepCheckJob>(keys.job(jobId), { ...job, state: 'running', startedAt: d.now() })
      const stored = await d.kv.get<ModelRecord>(keys.model(job.pageId))
      if (!stored) return finish(jobId, { state: 'failed', error: 'The review was deleted before the deep check ran.' })
      // Only the design that was asked about is checked; a result for a later one would be read as its verdict (Codex 6).
      if (job.freshKey !== undefined && job.freshKey !== freshKey(freshnessOf(d.engine, stored.model))) {
        return finish(jobId, { state: 'failed', error: 'The design changed since this deep check was asked for; run it again' })
      }

      let result: CheckResult | SolveResult | AttackResult
      try {
        const m = stored.model
        result = job.op === 'solve' ? d.engine.solve(m, job.actor!, job.limits) : job.op === 'attack' ? d.engine.attack(m, job.limits) : d.engine.check(m, job.limits)
      } catch (e) {
        return finish(jobId, { state: 'failed', error: `The engine stopped with an error: ${message(e)}` })
      }
      if (bytes(result) <= MAX_JOB_BYTES) return finish(jobId, { state: 'done', result })
      const small = compactResult(result)
      const size = bytes(small.result)
      if (size <= MAX_JOB_BYTES) return finish(jobId, { state: 'done', result: small.result, compact: true, dropped: small.dropped })
      await finish(jobId, { state: 'failed', error: `The result is too large to store, even without its proof details (${Math.ceil(size / 1024)} KB; at most ${MAX_JOB_BYTES / 1024} KB).` })
    },
  }
}
