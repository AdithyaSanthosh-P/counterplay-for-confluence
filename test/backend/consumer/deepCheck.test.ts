import { describe, expect, it } from 'vitest'
import type { AttackResult, CheckResult, Limits, Model, Proof, SolveResult } from '../../../src/contract'
import { DEFAULT_LIMITS } from '../../../src/contract'
import { compactResult, createDeepCheck, MAX_JOB_BYTES, STALE_CLAIM_MS, type DeepCheckBody, type DeepCheckEngine, type DeepCheckJob } from '../../../src/backend/consumer/deepCheck'
import { keys, type ModelRecord } from '../../../src/backend/store/keys'
import { MemoryKv } from '../../../src/backend/store/memory'
import { createEngine } from '../../../src/engine'
import { paymentV0 } from '../../../fixtures/models/payment'
import { resultFixtures } from '../../../fixtures/results'
import { grid } from '../../engine/bench/cases'

// T-115: the deep check. A resolver queues a job, the consumer runs the engine with the consumer's limits and writes
// the job record; every delivery after the first changes nothing.

const PAGE = '1001'
const ALICE = { accountId: 'alice' }
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T
const violated = resultFixtures['check-v0-violated']!.result as CheckResult

function setup(model: Model = paymentV0, engineOverride?: Partial<DeepCheckEngine>) {
  const kv = new MemoryKv()
  const visible = new Set([PAGE])
  const pushed: { body: DeepCheckBody }[] = []
  const calls: { op: string; limits?: Partial<Limits> }[] = []
  let ms = Date.parse('2026-12-16T10:00:00.000Z')
  let ids = 0
  let pushFails = false
  const fake: DeepCheckEngine = {
    check: (_m, limits) => (calls.push({ op: 'check', limits }), clone(violated)),
    solve: (_m, _a, limits) => (calls.push({ op: 'solve', limits }), clone(violated) as never),
    attack: (_m, limits) => (calls.push({ op: 'attack', limits }), clone(violated) as never),
    hashModel: (m) => `hash-of-${m.id}`,
    ...engineOverride,
  }
  const dc = createDeepCheck({
    kv,
    engine: fake,
    queue: {
      push: async (ev) => {
        if (pushFails) throw new Error('queue unavailable')
        pushed.push(clone(ev))
        return { jobId: 'forge-job-1' }
      },
    },
    pageInfo: async (id) => (visible.has(id) ? { title: 'Payment retry', version: 7, canEdit: false } : null),
    now: () => new Date(ms).toISOString(),
    newId: () => `job-${++ids}`,
  })
  const seed = async () => kv.set<ModelRecord>(keys.model(PAGE), { model, pageVersion: 7, revision: 3, updatedAt: '2026-12-16T09:00:00.000Z', updatedBy: 'alice' })
  return {
    kv, dc, pushed, calls, visible, seed,
    advance: (n: number) => (ms += n),
    failPush: () => (pushFails = true),
    job: (id: string) => kv.get<DeepCheckJob>(keys.job(id)),
  }
}

describe('startDeepCheck', () => {
  it('needs a page the caller can read: nothing is queued or stored otherwise', async () => {
    const t = setup()
    await t.seed()
    t.visible.clear()
    expect(await t.dc.startDeepCheck(ALICE, { pageId: PAGE, op: 'check' })).toMatchObject({ ok: false, reason: 'NOT_VISIBLE' })
    expect(await t.dc.startDeepCheck(ALICE, { pageId: '../x', op: 'check' })).toMatchObject({ ok: false, reason: 'NOT_VISIBLE' })
    expect(t.pushed).toEqual([])
    expect(t.kv.size()).toBe(1)
  })

  it('needs a stored review, a known op, and for solve an actor of the model', async () => {
    const t = setup()
    expect(await t.dc.startDeepCheck(ALICE, { pageId: PAGE, op: 'check' })).toMatchObject({ ok: false, reason: 'NOT_FOUND' })
    await t.seed()
    expect(await t.dc.startDeepCheck(ALICE, { pageId: PAGE, op: 'replay' as never })).toMatchObject({ ok: false, reason: 'INVALID' })
    expect(await t.dc.startDeepCheck(ALICE, { pageId: PAGE, op: 'solve' })).toMatchObject({ ok: false, reason: 'INVALID' })
    expect(await t.dc.startDeepCheck(ALICE, { pageId: PAGE, op: 'solve', actor: 'nobody' })).toMatchObject({ ok: false, reason: 'INVALID' })
    expect(t.pushed).toEqual([])
  })

  it('writes the job as queued before pushing its id, and returns that id', async () => {
    const t = setup()
    await t.seed()
    const r = await t.dc.startDeepCheck(ALICE, { pageId: PAGE, op: 'solve', actor: 'client' })
    expect(r).toEqual({ ok: true, jobId: 'job-1' })
    expect(t.pushed).toEqual([{ body: { jobId: 'job-1', pageId: PAGE, op: 'solve', actor: 'client' } }])
    expect(await t.job('job-1')).toEqual({
      id: 'job-1', pageId: PAGE, op: 'solve', actor: 'client', state: 'queued', startedBy: 'alice',
      queuedAt: '2026-12-16T10:00:00.000Z', modelHash: 'hash-of-payment-retry-v0', freshKey: 'hash-of-payment-retry-v0', limits: DEFAULT_LIMITS.consumer,
    })
  })

  it('marks the job failed when the queue refuses the push', async () => {
    const t = setup()
    await t.seed()
    t.failPush()
    expect(await t.dc.startDeepCheck(ALICE, { pageId: PAGE, op: 'check' })).toMatchObject({ ok: false, reason: 'FAILED' })
    expect(await t.job('job-1')).toMatchObject({ state: 'failed' })
  })
})

describe('the consumer', () => {
  async function queued(op: 'check' | 'solve' | 'attack' = 'check', t = setup()) {
    await t.seed()
    await t.dc.startDeepCheck(ALICE, { pageId: PAGE, op, ...(op === 'solve' ? { actor: 'client' } : {}) })
    return t
  }

  it('runs the engine op with the consumer limits, writing running first and then done with the result', async () => {
    const t = await queued('check')
    const written: string[] = []
    const set = t.kv.set.bind(t.kv)
    t.kv.set = async (key, value, options) => {
      if (key === keys.job('job-1')) written.push(`${(value as DeepCheckJob).state}${t.calls.length ? ' after engine' : ''}`)
      return set(key, value, options)
    }
    t.advance(5)
    await t.dc.consume({ body: t.pushed[0]!.body, eventId: 'e1' })
    expect(written).toEqual(['running', 'done after engine'])
    expect(t.calls).toEqual([{ op: 'check', limits: DEFAULT_LIMITS.consumer }])
    const job = (await t.job('job-1'))!
    expect(job.state).toBe('done')
    expect(job.result).toEqual(violated)
    expect(job.startedAt).toBe('2026-12-16T10:00:00.005Z')
    expect(job.finishedAt).toBe('2026-12-16T10:00:00.005Z')
  })

  it('runs solve for the actor and attack, each once', async () => {
    for (const op of ['solve', 'attack'] as const) {
      const t = await queued(op)
      await t.dc.consume({ body: t.pushed[0]!.body, eventId: 'e1' })
      expect(t.calls.map((c) => c.op)).toEqual([op])
      expect((await t.job('job-1'))!.state).toBe('done')
    }
  })

  it('a second delivery of a finished job runs nothing and changes nothing', async () => {
    const t = await queued()
    await t.dc.consume({ body: t.pushed[0]!.body, eventId: 'e1' })
    const done = await t.job('job-1')
    t.advance(60_000)
    await t.dc.consume({ body: t.pushed[0]!.body, eventId: 'e1', retryContext: { retryCount: 1 } })
    await t.dc.consume({ body: t.pushed[0]!.body, eventId: 'e2' })
    expect(t.calls).toHaveLength(1)
    expect(await t.job('job-1')).toEqual(done)
  })

  it('a delivery while another run holds the claim runs nothing', async () => {
    const t = await queued()
    await t.kv.set(`${keys.job('job-1')}:claim`, { at: '2026-12-16T10:00:00.000Z', eventId: 'e1' })
    t.advance(60_000)
    await t.dc.consume({ body: t.pushed[0]!.body, eventId: 'e1', retryContext: { retryCount: 1 } })
    expect(t.calls).toEqual([])
    expect((await t.job('job-1'))!.state).toBe('queued')
  })

  it('a retry after a run that died (claim older than the function can live) marks the job failed and does not rerun', async () => {
    const t = await queued()
    await t.kv.set(`${keys.job('job-1')}:claim`, { at: '2026-12-16T10:00:00.000Z', eventId: 'e1' })
    await t.kv.set(keys.job('job-1'), { ...(await t.job('job-1'))!, state: 'running', startedAt: '2026-12-16T10:00:00.000Z' })
    t.advance(STALE_CLAIM_MS + 1)
    await t.dc.consume({ body: t.pushed[0]!.body, eventId: 'e1', retryContext: { retryCount: 1 } })
    expect(t.calls).toEqual([])
    const job = (await t.job('job-1'))!
    expect(job.state).toBe('failed')
    expect(job.error).toMatch(/time or memory/)
    expect(job.result).toBeUndefined()
  })

  it('a finished result is never overwritten, even by a retry that read the job before the run finished', async () => {
    const t = await queued()
    await t.dc.consume({ body: t.pushed[0]!.body, eventId: 'e1' })
    const done = await t.job('job-1')
    // The retry's first read saw the job still running (the original run finished just after).
    const get = t.kv.get.bind(t.kv)
    let first = true
    t.kv.get = async <T,>(key: string) => {
      if (key === keys.job('job-1') && first) {
        first = false
        return { ...done!, state: 'running', result: undefined, finishedAt: undefined } as T
      }
      return get<T>(key)
    }
    t.advance(STALE_CLAIM_MS + 1)
    await t.dc.consume({ body: t.pushed[0]!.body, eventId: 'e1', retryContext: { retryCount: 1 } })
    expect(await t.job('job-1')).toEqual(done)
    expect(t.calls).toHaveLength(1)
  })

  it('an engine error marks the job failed, and a retry does not rerun it', async () => {
    const t = setup(paymentV0, { check: () => { throw new Error('boom') } })
    await queued('check', t)
    await t.dc.consume({ body: t.pushed[0]!.body, eventId: 'e1' })
    expect(await t.job('job-1')).toMatchObject({ state: 'failed', error: expect.stringContaining('boom') })
    await t.dc.consume({ body: t.pushed[0]!.body, eventId: 'e1', retryContext: { retryCount: 1 } })
    expect(await t.job('job-1')).toMatchObject({ state: 'failed', error: expect.stringContaining('boom') })
  })

  it('a check result too large for one KVS value is kept in compact form: verdict, statuses, violated traces, unknown code and detail', async () => {
    const big = clone(violated)
    big.unknown = { code: 'STATE_LIMIT', detail: 'Stopped.', trace: { steps: Array.from({ length: 3000 }, () => clone(violated.requirements[0]!.trace!.steps[0]!)), final: violated.requirements[0]!.trace!.final } }
    const t = setup(paymentV0, { check: () => big })
    await queued('check', t)
    await t.dc.consume({ body: t.pushed[0]!.body, eventId: 'e1' })
    const job = (await t.job('job-1'))!
    expect(job.state).toBe('done')
    expect(job.compact).toBe(true)
    expect(job.dropped).toEqual(['the trace of the unknown reason'])
    const r = job.result as CheckResult
    expect(r.verdict).toBe(big.verdict)
    expect(r.requirements).toEqual(big.requirements)
    expect(r.unknown).toEqual({ code: 'STATE_LIMIT', detail: 'Stopped.' })
  })

  it('a solve result keeps the verdict, rules policies and the first dilemma; drops the strategy list, tables and deeper dilemmas', () => {
    const v1 = clone(resultFixtures['solve-v1-strategy']!.result as SolveResult)
    const c = compactResult(v1)
    expect(c.dropped).toEqual(['the strategy list', 'table policies'])
    const r = c.result as SolveResult
    expect(r.verdict).toBe('STRATEGY_EXISTS')
    expect(r.strategy).toBeUndefined()
    expect(r.policies!.onTimeout!.map((p) => p.kind)).toEqual(['rules'])
    const v0 = clone(resultFixtures['solve-v0-no-strategy']!.result as SolveResult)
    const top = v0.proof as Extract<Proof, { kind: 'dilemma' }>
    const nested: Proof = { ...top, options: [{ ...top.options[0]!, outcome: { kind: 'later', proof: clone(top) } }, top.options[1]!] }
    const k = compactResult({ ...v0, proof: nested })
    expect(k.dropped).toEqual(['proof options below the first dilemma'])
    const kp = (k.result as SolveResult).proof as Extract<Proof, { kind: 'dilemma' }>
    expect(kp.options.map((o) => o.history)).toEqual(top.options.map((o) => o.history))
    expect(kp.options[0]!.outcome).toEqual({ kind: 'later', proof: { ...top, options: [] } })
    expect(kp.options[1]).toEqual(top.options[1])
    expect(compactResult(v0).dropped).toEqual([])
    expect(compactResult(v0).result).toEqual(v0)
  })

  it('an attack result keeps every mutant with its verdict and the smallest attack trace', () => {
    const a = clone(resultFixtures['attack-v1-broken']!.result as AttackResult)
    const c = compactResult(a)
    const r = c.result as AttackResult
    expect(r.attacks.map((x) => [x.id, x.verdict])).toEqual(a.attacks.map((x) => [x.id, x.verdict]))
    expect(r.attacks.find((x) => x.id === a.smallest)!.trace).toEqual(a.attacks.find((x) => x.id === a.smallest)!.trace)
    expect(r.attacks.filter((x) => x.trace).map((x) => x.id)).toEqual([a.smallest])
    expect(c.dropped).toEqual(['the traces of attacks other than the smallest'])
    expect(r.verdict).toBe(a.verdict)
    expect(r.smallest).toBe(a.smallest)
  })

  it('a result too large even in compact form is stored as failed, never truncated', async () => {
    const big = clone(violated)
    big.diagnostics = [{ severity: 'info', code: 'X', cards: [], message: 'x'.repeat(MAX_JOB_BYTES) }]
    const t = setup(paymentV0, { check: () => big })
    await queued('check', t)
    await t.dc.consume({ body: t.pushed[0]!.body, eventId: 'e1' })
    const job = (await t.job('job-1'))!
    expect(job.state).toBe('failed')
    expect(job.error).toMatch(/too large to store/)
    expect(job.result).toBeUndefined()
  })

  // Review finding #7: a run that died between the claim and the running mark left the job queued for good.
  it('marks the job running in the same step as the claim, before anything else is read', async () => {
    const t = await queued()
    const seen: string[] = []
    const get = t.kv.get.bind(t.kv)
    t.kv.get = (async (key: string) => {
      if (key === keys.model(PAGE)) seen.push((await get<DeepCheckJob>(keys.job('job-1')))!.state)
      return get(key)
    }) as typeof t.kv.get
    await t.dc.consume({ body: t.pushed[0]!.body, eventId: 'e1' })
    expect(seen).toEqual(['running'])
  })

  it('getJob: a job still queued under a claim older than any run can live reads failed, never queued', async () => {
    const t = await queued()
    t.advance(STALE_CLAIM_MS + 1)
    // With no claim this is a job that never started (code review 18 Dec); with a stale claim, a run that died.
    expect(await t.dc.getJob(ALICE, { jobId: 'job-1' })).toMatchObject({ ok: true, job: { state: 'failed', error: expect.stringMatching(/never started/) } })
    await t.kv.set(`${keys.job('job-1')}:claim`, { at: '2026-12-16T10:00:00.000Z', eventId: 'e1' })
    expect(await t.dc.getJob(ALICE, { jobId: 'job-1' })).toMatchObject({ ok: true, job: { state: 'failed', error: expect.stringMatching(/time or memory/) } })
  })

  it('a review deleted before the run marks the job failed', async () => {
    const t = await queued()
    await t.kv.delete(keys.model(PAGE))
    await t.dc.consume({ body: t.pushed[0]!.body, eventId: 'e1' })
    expect(t.calls).toEqual([])
    expect(await t.job('job-1')).toMatchObject({ state: 'failed' })
  })

  it('ignores a body that is not a deep-check job, and a job id that was never queued', async () => {
    const t = await queued()
    await t.dc.consume({ body: { jobId: '../../model:1001', pageId: PAGE, op: 'check' }, eventId: 'e1' })
    await t.dc.consume({ body: { hello: 'world' }, eventId: 'e2' })
    await t.dc.consume({ body: { jobId: 'job-99', pageId: PAGE, op: 'check' }, eventId: 'e3' })
    expect(t.calls).toEqual([])
    expect(await t.job('job-99')).toBeUndefined()
  })

  it('runs the job as queued, not as the event says: the page and op come from the stored job', async () => {
    const t = await queued('check')
    await t.dc.consume({ body: { ...t.pushed[0]!.body, op: 'attack', pageId: '2002' }, eventId: 'e1' })
    expect(t.calls.map((c) => c.op)).toEqual(['check'])
  })
})

describe('getJob', () => {
  it('NOT_FOUND for an unknown id, NOT_VISIBLE once the caller cannot read the page', async () => {
    const t = setup()
    await t.seed()
    expect(await t.dc.getJob(ALICE, { jobId: 'job-1' })).toMatchObject({ ok: false, reason: 'NOT_FOUND' })
    expect(await t.dc.getJob(ALICE, { jobId: '../model:1001' })).toMatchObject({ ok: false, reason: 'NOT_FOUND' })
    await t.dc.startDeepCheck(ALICE, { pageId: PAGE, op: 'check' })
    t.visible.clear()
    expect(await t.dc.getJob(ALICE, { jobId: 'job-1' })).toMatchObject({ ok: false, reason: 'NOT_VISIBLE' })
  })

  it('shows elapsed time that moves while running, and the result when done', async () => {
    const t = setup()
    await t.seed()
    await t.dc.startDeepCheck(ALICE, { pageId: PAGE, op: 'check' })
    expect(await t.dc.getJob(ALICE, { jobId: 'job-1' })).toMatchObject({ ok: true, job: { state: 'queued', elapsedMs: 0 } })
    await t.kv.set(keys.job('job-1'), { ...(await t.job('job-1'))!, state: 'running', startedAt: '2026-12-16T10:00:00.000Z' })
    t.advance(2_000)
    expect(await t.dc.getJob(ALICE, { jobId: 'job-1' })).toMatchObject({ ok: true, job: { state: 'running', elapsedMs: 2_000 } })
    t.advance(2_000)
    expect(await t.dc.getJob(ALICE, { jobId: 'job-1' })).toMatchObject({ ok: true, job: { state: 'running', elapsedMs: 4_000 } })
    t.advance(STALE_CLAIM_MS)
    expect(await t.dc.getJob(ALICE, { jobId: 'job-1' })).toMatchObject({ ok: true, job: { state: 'failed', error: expect.stringMatching(/time or memory/) } })
    await t.kv.set(keys.job('job-1'), { ...(await t.job('job-1'))!, state: 'queued' })
    await t.dc.consume({ body: t.pushed[0]!.body, eventId: 'e1' })
    const r = await t.dc.getJob(ALICE, { jobId: 'job-1' })
    expect(r).toMatchObject({ ok: true, job: { state: 'done', result: violated } })
  })
})

// Code review 18 Dec: a job pushed but never claimed (the event was dropped, or the consumer died before its claim)
// stayed "queued" and the UI polled for ever; any reader could also stack 15-minute runs by asking again.
describe('a deep check that never starts, and asking again', () => {
  it('reports a job queued longer than any function can live, with no claim, as failed', async () => {
    const t = setup()
    await t.seed()
    await t.dc.startDeepCheck(ALICE, { pageId: PAGE, op: 'check' })
    t.advance(STALE_CLAIM_MS - 1)
    expect(await t.dc.getJob(ALICE, { jobId: 'job-1' })).toMatchObject({ ok: true, job: { state: 'queued' } })
    t.advance(2)
    expect(await t.dc.getJob(ALICE, { jobId: 'job-1' })).toMatchObject({ ok: true, job: { state: 'failed', error: expect.stringMatching(/never started/) } })
  })

  it('gives back the job already queued or running for the same page, operation and design, instead of a second one', async () => {
    const t = setup()
    await t.seed()
    expect(await t.dc.startDeepCheck(ALICE, { pageId: PAGE, op: 'check' })).toEqual({ ok: true, jobId: 'job-1' })
    expect(await t.dc.startDeepCheck({ accountId: 'bob' }, { pageId: PAGE, op: 'check' })).toEqual({ ok: true, jobId: 'job-1' })
    await t.kv.set(keys.job('job-1'), { ...(await t.job('job-1'))!, state: 'running', startedAt: '2026-12-16T10:00:00.000Z' })
    expect(await t.dc.startDeepCheck(ALICE, { pageId: PAGE, op: 'check' })).toEqual({ ok: true, jobId: 'job-1' })
    expect(t.pushed).toHaveLength(1)
    // Another operation is another job.
    expect(await t.dc.startDeepCheck(ALICE, { pageId: PAGE, op: 'attack' })).toEqual({ ok: true, jobId: 'job-2' })
  })

  it('starts a new job once the earlier one finished or died, or the design changed', async () => {
    const t = setup()
    await t.seed()
    await t.dc.startDeepCheck(ALICE, { pageId: PAGE, op: 'check' })
    await t.dc.consume({ body: t.pushed[0]!.body, eventId: 'e1' })
    expect(await t.dc.startDeepCheck(ALICE, { pageId: PAGE, op: 'check' })).toEqual({ ok: true, jobId: 'job-2' })
    t.advance(STALE_CLAIM_MS + 1)
    expect(await t.dc.startDeepCheck(ALICE, { pageId: PAGE, op: 'check' })).toEqual({ ok: true, jobId: 'job-3' })
    const rec = (await t.kv.get<ModelRecord>(keys.model(PAGE)))!
    await t.kv.set(keys.model(PAGE), { ...rec, model: { ...rec.model, id: 'other' } })
    expect(await t.dc.startDeepCheck(ALICE, { pageId: PAGE, op: 'check' })).toEqual({ ok: true, jobId: 'job-4' })
  })
})

describe('T-115 acceptance: a model that is STATE_LIMIT in the browser gets an answer from the consumer', () => {
  it('grid-10 (43,923 states): STATE_LIMIT at browser limits, HOLDS from the deep check with the real engine', async () => {
    const engine = createEngine()
    const big = grid(10)
    const browser = engine.check(big, DEFAULT_LIMITS.browser)
    expect(browser.unknown?.code === 'STATE_LIMIT' || browser.unknown?.code === 'TIME_LIMIT').toBe(true)
    expect(createEngine({ clock: () => 0 }).check(big, DEFAULT_LIMITS.browser).unknown?.code).toBe('STATE_LIMIT')
    const t = setup(big, engine)
    await t.seed()
    await t.dc.startDeepCheck(ALICE, { pageId: PAGE, op: 'check' })
    await t.dc.consume({ body: t.pushed[0]!.body, eventId: 'e1' })
    const job = (await t.job('job-1'))!
    expect(job.state).toBe('done')
    expect(job.result!.verdict).toBe('HOLDS')
    expect(job.result!.stats.states).toBe(43_923)
    expect(job.result!.limits).toEqual(DEFAULT_LIMITS.consumer)
  }, 60_000)
})

// Codex review, ruling (6): a deep check runs only on the design it was asked for (hash plus draft or not).
describe('a design changed after the deep check was asked for', () => {
  const CHANGED = 'The design changed since this deep check was asked for; run it again'
  async function askThenChange(change: (m: Model) => void) {
    const t = setup()
    await t.seed()
    await t.dc.startDeepCheck(ALICE, { pageId: PAGE, op: 'check' })
    const rec = (await t.kv.get<ModelRecord>(keys.model(PAGE)))!
    change(rec.model)
    await t.kv.set(keys.model(PAGE), rec)
    await t.dc.consume({ body: t.pushed[0]!.body, eventId: 'e1' })
    return t
  }

  it('ends the job without a result when the model changed', async () => {
    const t = await askThenChange((m) => (m.id = 'another-design'))
    expect(await t.job('job-1')).toMatchObject({ state: 'failed', error: CHANGED })
    expect((await t.job('job-1'))!.result).toBeUndefined()
    expect(t.calls).toEqual([])
  })

  it('ends the job without a result when a card went back to draft (same hash)', async () => {
    const t = await askThenChange((m) => (m.transitions[0]!.status = 'draft'))
    expect(await t.job('job-1')).toMatchObject({ state: 'failed', error: CHANGED })
    expect(t.calls).toEqual([])
  })
})
