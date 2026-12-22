import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import type { CheckResult, Diagnostic, Limits, Model, Proposal, Regression, ReplayResult, Schedule } from '../../src/contract'
import { DEFAULT_LIMITS } from '../../src/contract'
import { createReviewResolvers, type PageInfo, type ReviewEngine } from '../../src/backend/resolvers/review'
import { keys } from '../../src/backend/store/keys'
import { MemoryKv } from '../../src/backend/store/memory'
import { paymentV0 } from '../../fixtures/models/payment'
import { resultFixtures } from '../../fixtures/results'
import { adfToText, type AdfNode } from '../../src/shared/anchor'

// T-110: every resolver checks page read permission first; a stored verdict is always the backend's own computation.

const PAGE = '1001'
const pageText = adfToText(JSON.parse(readFileSync(new URL('../../fixtures/pages/payment-retry.adf.json', import.meta.url), 'utf8')) as AdfNode)
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T
const violated = resultFixtures['check-v0-violated']!.result as CheckResult
const holds = resultFixtures['check-v1-holds']!.result as CheckResult
const hasDraftCard = (m: Model) =>
  [...m.params, ...m.actors, ...m.vars, ...m.messages, ...m.timers, ...m.transitions, ...m.decisions, ...m.requirements].some((c) => c.status === 'draft')
const allIds = (m: Model) =>
  [...m.params, ...m.actors, ...m.vars, ...m.messages, ...m.timers, ...m.transitions, ...m.decisions, ...m.requirements].map((c) => c.id)

function setup() {
  const kv = new MemoryKv()
  const pages = new Map<string, PageInfo>([[PAGE, { title: 'Payment retry', version: 7, canEdit: true }]])
  const calls = { check: [] as { model: Model; limits?: Partial<Limits> }[], replay: [] as string[] }
  const engine = {
    diagnostics: [] as Diagnostic[],
    checkResult: violated,
    checkThrows: false,
    replayStatus: {} as Record<string, ReplayResult['status']>,
  }
  const fake: ReviewEngine = {
    validate: () => engine.diagnostics,
    // Like the engine, a result names the hash of the model it was computed for.
    check: (model, limits) => {
      calls.check.push({ model, limits })
      if (engine.checkThrows) throw new Error('the resolver ran out of time')
      const r = clone(engine.checkResult)
      return { ...r, modelHash: fake.hashModel(model), provisional: r.provisional || hasDraftCard(model) }
    },
    replay: (_model, _schedule, requirement) => (calls.replay.push(requirement), { status: engine.replayStatus[requirement] ?? 'NOT_REPRODUCED' }),
    hashModel: (model) => `hash-of-${model.id}-${model.horizon}`,
  }
  let admin = true
  let t = 0
  const synced: { pageId: string; ids: string[] }[] = []
  const sync = { fails: false }
  const marked: string[] = []
  const mark = { fails: false }
  const page = { text: pageText as string | null }
  const r = createReviewResolvers({
    pageText: async () => page.text,
    markPage: async (pageId) => {
      marked.push(pageId)
      if (mark.fails) throw new Error('Confluence answered 500')
    },
    afterReplay: async (pageId, regs) => {
      synced.push({ pageId, ids: regs.map((g) => g.id) })
      if (sync.fails) throw new Error('Jira is down')
    },
    kv,
    engine: fake,
    pageInfo: async (id) => pages.get(id) ?? null,
    isAdmin: async () => admin,
    patterns: [{ id: 'payment-retry', title: 'Payment retry', description: 'Retry or stop after a timeout.', model: paymentV0 }],
    now: () => new Date(Date.UTC(2026, 11, 16, 10, 0, t++)).toISOString(),
  })
  return { kv, pages, calls, engine, r, synced, sync, marked, mark, page, setAdmin: (a: boolean) => (admin = a) }
}

const user = { accountId: 'acc-1' }
const save = (over: Partial<{ pageId: string; pageVersion: number; model: Model; baseRevision: number }> = {}) => ({
  pageId: PAGE,
  pageVersion: 7,
  model: clone(paymentV0),
  baseRevision: 0,
  ...over,
})
const schedule: Schedule = [{ kind: 'act', transition: 'start' }]
const regression = (id: string, requirement: string): Regression => ({
  id, pageId: PAGE, title: id, requirement, schedule, recordedModelHash: 'h0', recordedPageVersion: 6, status: 'FAILING', lastRun: '2026-12-15T00:00:00.000Z',
})

let s: ReturnType<typeof setup>
beforeEach(() => {
  s = setup()
})

describe('getReview', () => {
  it('is NOT_VISIBLE for a page the user cannot read, and leaks nothing stored for it', async () => {
    await s.r.saveModel(user, save())
    s.pages.delete(PAGE)
    expect(await s.r.getReview(user, { pageId: PAGE })).toEqual({ access: 'NOT_VISIBLE', pageId: PAGE })
  })

  it('is NOT_VISIBLE for a malformed page id, so no other key can be addressed', async () => {
    expect(await s.r.getReview(user, { pageId: '1001:x' })).toEqual({ access: 'NOT_VISIBLE', pageId: '1001:x' })
  })

  it('is NOT_FOUND, with the title, when the page is readable but has no review', async () => {
    expect(await s.r.getReview(user, { pageId: PAGE })).toEqual({ access: 'NOT_FOUND', pageId: PAGE, pageTitle: 'Payment retry', pageVersion: 7, canEdit: true, limits: DEFAULT_LIMITS.browser })
  })

  it('returns the proposal beside the model, and never to someone who cannot read the page', async () => {
    await s.r.saveModel(user, save())
    const proposal = { pageId: PAGE, cards: [{ kind: 'param' as const, op: 'replace' as const, card: { ...clone(paymentV0.params[0]!), value: 4, status: 'draft' as const } }], basedOnRevision: 1, source: 'sample' as const, createdAt: 'x', createdBy: 'acc-1' }
    await s.kv.set(keys.proposal(PAGE), proposal)
    expect((await s.r.getReview(user, { pageId: PAGE })).proposal).toEqual(proposal)
    s.pages.delete(PAGE)
    expect((await s.r.getReview(user, { pageId: PAGE })).proposal).toBeUndefined()
  })

  it('gives every reader the effective browser limits: saved settings over the defaults, maxMs clamped (CR-011)', async () => {
    await s.r.saveModel(user, save())
    expect((await s.r.getReview(user, { pageId: PAGE })).limits).toEqual(DEFAULT_LIMITS.browser)
    // Stored before the bounds existed (saveSettings now refuses maxMs over 20,000); the clamp still applies.
    await s.kv.set(keys.settings, { limits: { maxStates: 5000, maxMs: 90000 } })
    s.setAdmin(false)
    expect((await s.r.getReview(user, { pageId: PAGE })).limits).toEqual({ ...DEFAULT_LIMITS.browser, maxStates: 5000, maxMs: DEFAULT_LIMITS.resolver.maxMs })
    expect((await s.r.getReview(user, { pageId: '1001:x' })).limits).toBeUndefined()
  })

  it('returns the stored review, its results and its regressions', async () => {
    await s.r.saveModel(user, save())
    const review = await s.r.getReview(user, { pageId: PAGE })
    expect(review).toMatchObject({ access: 'OK', pageId: PAGE, pageTitle: 'Payment retry', pageVersion: 7, revision: 1, updatedBy: 'acc-1', canEdit: true })
    expect(review.model).toEqual(paymentV0)
    expect(review.results?.check).toEqual({ ...violated, modelHash: 'hash-of-payment-retry-v0-8' })
    expect(review.regressions).toEqual([])
  })
})

describe('saveModel', () => {
  it('refuses a page the user cannot read, and writes nothing', async () => {
    s.pages.delete(PAGE)
    expect(await s.r.saveModel(user, save())).toMatchObject({ ok: false, reason: 'NOT_VISIBLE' })
    expect(s.kv.size()).toBe(0)
  })

  it('refuses a user who cannot edit the page, and writes nothing', async () => {
    s.pages.set(PAGE, { title: 'Payment retry', version: 7, canEdit: false })
    expect(await s.r.saveModel(user, save())).toMatchObject({ ok: false, reason: 'READ_ONLY' })
    expect(s.kv.size()).toBe(0)
  })

  it('refuses a model with a validation error, and writes nothing', async () => {
    s.engine.diagnostics = [{ severity: 'error', code: 'UNKNOWN_REF', cards: ['start'], message: 'unknown var' }]
    expect(await s.r.saveModel(user, save())).toMatchObject({ ok: false, reason: 'INVALID_MODEL' })
    expect(s.kv.size()).toBe(0)
  })

  it('runs the JSON Schema before the engine, so a model the engine passes can still be refused', async () => {
    const bad = clone(paymentV0)
    bad.horizon = 13
    expect(await s.r.saveModel(user, save({ model: bad }))).toMatchObject({ ok: false, reason: 'INVALID_MODEL' })
    expect(s.kv.size()).toBe(0)
  })

  it('saves despite warnings', async () => {
    s.engine.diagnostics = [{ severity: 'warning', code: 'UNREACHABLE', cards: ['stop'], message: 'never fires' }]
    expect(await s.r.saveModel(user, save())).toMatchObject({ ok: true, revision: 1 })
  })

  it('stores the verdict the backend computed, never one sent with the request', async () => {
    const forged = { ...save(), results: { check: { ...holds } } } as ReturnType<typeof save>
    expect(await s.r.saveModel(user, forged)).toMatchObject({ ok: true, revision: 1 })
    expect(s.calls.check).toHaveLength(1)
    expect(s.calls.check[0]!.model).toEqual(paymentV0)
    expect(await s.kv.get(keys.result(PAGE, 'check'))).toEqual({ ...violated, modelHash: 'hash-of-payment-retry-v0-8' })
    expect((await s.r.getReview(user, { pageId: PAGE })).results?.check?.verdict).toBe('VIOLATED')
  })

  it('checks with the resolver limits, overridden by the saved settings', async () => {
    await s.r.saveSettings(user, { limits: { maxStates: 1234 } })
    await s.r.saveModel(user, save())
    expect(s.calls.check[0]!.limits).toEqual({ ...DEFAULT_LIMITS.resolver, maxStates: 1234 })
  })

  // Code review 18 Dec: settings allow 200,000 states for the browser; the resolver runs in 512 MB and was measured at 50k.
  it('never lets the settings raise any resolver limit, only lower it', async () => {
    await s.kv.set(keys.settings, { limits: { maxStates: 200_000, maxInformationSets: 40_000, maxMs: 1000 } })
    await s.r.saveModel(user, save())
    expect(s.calls.check[0]!.limits).toEqual({ ...DEFAULT_LIMITS.resolver, maxMs: 1000 })
  })

  it('writes nothing when the check fails, so the next save is not refused', async () => {
    s.engine.checkThrows = true
    await expect(s.r.saveModel(user, save())).rejects.toThrow()
    expect(s.kv.size()).toBe(0)
    s.engine.checkThrows = false
    expect(await s.r.saveModel(user, save())).toMatchObject({ ok: true, revision: 1 })
  })

  it('refuses, writing nothing, a check result too large for one stored value', async () => {
    s.engine.checkResult = { ...violated, diagnostics: [{ severity: 'info', code: 'big', cards: [], message: 'x'.repeat(250 * 1024) }] }
    const r = await s.r.saveModel(user, save())
    expect(r).toMatchObject({ ok: false, reason: 'INVALID_MODEL' })
    expect(!r.ok && r.detail).toMatch(/too large to store/)
    expect(s.kv.size()).toBe(0)
  })

  it('refuses, writing nothing, a design too large for one stored value', async () => {
    const big = clone(paymentV0)
    big.requirements[0]!.note = 'x'.repeat(250 * 1024)
    const r = await s.r.saveModel(user, save({ model: big }))
    expect(r).toMatchObject({ ok: false, reason: 'INVALID_MODEL' })
    expect(!r.ok && r.detail).toMatch(/too large to store/)
    expect(s.kv.size()).toBe(0)
  })

  it('never lets the settings raise the resolver time limit past 20 seconds', async () => {
    await s.kv.set(keys.settings, { limits: { maxMs: 60000, maxStates: 99 } })
    await s.r.saveModel(user, save())
    expect(s.calls.check[0]!.limits).toEqual({ ...DEFAULT_LIMITS.resolver, maxStates: 99, maxMs: 20000 })
  })

  it('takes over a revision claim left by a save that failed more than a minute ago', async () => {
    await s.kv.set(keys.revisionClaim(PAGE, 1), { by: 'crashed', at: '2026-12-16T09:58:00.000Z' })
    expect(await s.r.saveModel(user, save())).toMatchObject({ ok: true, revision: 1 })
    expect(await s.kv.get(keys.revisionClaim(PAGE, 1))).toMatchObject({ by: 'acc-1' })
  })

  it('does not take over a claim younger than a minute, nor the same stale claim twice', async () => {
    await s.kv.set(keys.revisionClaim(PAGE, 1), { by: 'busy', at: '2026-12-16T09:59:30.000Z' })
    expect(await s.r.saveModel(user, save())).toMatchObject({ ok: false, reason: 'CONFLICT' })
    await s.kv.set(keys.revisionClaim(PAGE, 1), { by: 'crashed', at: '2026-12-16T09:50:00.000Z' })
    await s.kv.set(keys.revisionTakeover(PAGE, 1, '2026-12-16T09:50:00.000Z'), { by: 'another-saver' })
    expect(await s.r.saveModel(user, save())).toMatchObject({ ok: false, reason: 'CONFLICT' })
    expect(await s.kv.get(keys.model(PAGE))).toBeUndefined()
  })

  it('rejects an edit based on an old revision instead of overwriting', async () => {
    await s.r.saveModel(user, save())
    expect(await s.r.saveModel(user, save({ baseRevision: 0 }))).toMatchObject({ ok: false, reason: 'CONFLICT' })
    expect(await s.r.saveModel(user, save({ baseRevision: 1 }))).toMatchObject({ ok: true, revision: 2 })
  })

  it('rejects the second of two saves racing on the same revision', async () => {
    await s.kv.set(keys.revisionClaim(PAGE, 1), { by: 'someone-else' })
    expect(await s.r.saveModel(user, save())).toMatchObject({ ok: false, reason: 'CONFLICT' })
    expect(await s.kv.get(keys.model(PAGE))).toBeUndefined()
  })

  it('appends an audit entry naming the changed cards and the hashes before and after', async () => {
    await s.r.saveModel(user, save())
    const edited = clone(paymentV0)
    edited.horizon = 9
    edited.params[0]!.value = 4
    await s.r.saveModel(user, save({ model: edited, baseRevision: 1 }))
    const audit = await s.r.getAudit(user, { pageId: PAGE })
    expect(audit.access).toBe('OK')
    expect(audit.entries.map((e) => [e.action, e.accountId, e.cardIds, e.hashBefore, e.hashAfter])).toEqual([
      ['saveModel', 'acc-1', allIds(paymentV0), undefined, 'hash-of-payment-retry-v0-8'],
      ['saveModel', 'acc-1', ['retryTimeout'], 'hash-of-payment-retry-v0-8', 'hash-of-payment-retry-v0-9'],
    ])
  })

  it('replays every saved regression and sets its status from the replay and the new check', async () => {
    for (const [id, req] of [['r1', 'oneCharge'], ['r2', 'paid'], ['r3', 'oneCharge'], ['r4', 'gone']] as const) {
      await s.kv.set(keys.regression(PAGE, id), regression(id, req))
    }
    s.engine.replayStatus = { oneCharge: 'NOT_REPRODUCED', paid: 'REPRODUCED', gone: 'DIVERGED' }
    s.engine.checkResult = { ...holds, requirements: [{ id: 'oneCharge', status: 'HOLDS' }, { id: 'paid', status: 'HOLDS' }] }
    const res = await s.r.saveModel(user, save())
    const at = '2026-12-16T10:00:00.000Z'
    expect(res.ok && res.regressions.map((g) => [g.id, g.status, g.lastRun, g.lastRunModelHash])).toEqual([
      ['r1', 'GUARDED', at, 'hash-of-payment-retry-v0-8'],
      ['r2', 'FAILING', at, 'hash-of-payment-retry-v0-8'],
      ['r3', 'GUARDED', at, 'hash-of-payment-retry-v0-8'],
      ['r4', 'UNKNOWN', at, 'hash-of-payment-retry-v0-8'],
    ])
    expect(((await s.kv.get(keys.regression(PAGE, 'r2'))) as Regression).status).toBe('FAILING')
  })

  // Review finding #2: violated states are absorbing, so a requirement can read HOLDS only because another fails first.
  it('never calls a regression GUARDED while another requirement is violated', async () => {
    await s.kv.set(keys.regression(PAGE, 'r1'), regression('r1', 'oneCharge'))
    s.engine.replayStatus = { oneCharge: 'NOT_REPRODUCED' }
    s.engine.checkResult = { ...violated, requirements: [{ id: 'oneCharge', status: 'HOLDS' }, { id: 'paid', status: 'VIOLATED' }] }
    const res = await s.r.saveModel(user, save())
    expect(res.ok && res.regressions.map((g) => [g.status, g.statusDetail])).toEqual([['UNKNOWN', 'another requirement fails first; fix it, then rerun this test']])
  })

  it('calls a regression RESHAPED when it no longer reproduces but the requirement is still violated', async () => {
    await s.kv.set(keys.regression(PAGE, 'r1'), regression('r1', 'oneCharge'))
    s.engine.replayStatus = { oneCharge: 'DIVERGED' }
    const res = await s.r.saveModel(user, save())
    expect(res.ok && res.regressions[0]!.status).toBe('RESHAPED')
  })

  it('never calls a regression GUARDED on a provisional or unknown check', async () => {
    await s.kv.set(keys.regression(PAGE, 'r1'), regression('r1', 'oneCharge'))
    s.engine.checkResult = { ...holds, provisional: true, requirements: [{ id: 'oneCharge', status: 'HOLDS' }] }
    let res = await s.r.saveModel(user, save())
    expect(res.ok && res.regressions[0]!.status).toBe('UNKNOWN')
    s.engine.checkResult = { ...holds, verdict: 'UNKNOWN', requirements: [{ id: 'oneCharge', status: 'UNKNOWN' }] }
    res = await s.r.saveModel(user, save({ baseRevision: 1 }))
    expect(res.ok && res.regressions[0]!.status).toBe('UNKNOWN')
  })

  // T-113: the Jira issue's marker follows each save; a Jira failure there never fails the save.
  it('hands the replayed regressions on for the issue markers, and saves even when that fails', async () => {
    await s.kv.set(keys.regression(PAGE, 'r1'), regression('r1', 'oneCharge'))
    s.sync.fails = true
    const res = await s.r.saveModel(user, save())
    expect(res.ok).toBe(true)
    expect(s.synced).toEqual([{ pageId: PAGE, ids: ['r1'] }])
    await s.r.saveModel(user, save({ baseRevision: 1 }))
    expect(s.synced.length).toBe(2)
  })

  it('ignores regressions of other pages', async () => {
    await s.kv.set(keys.regression('1002', 'r9'), { ...regression('r9', 'oneCharge'), pageId: '1002' })
    const res = await s.r.saveModel(user, save())
    expect(res.ok && res.regressions).toEqual([])
    expect(s.calls.replay).toEqual([])
  })
})

// Review finding #1: a save writes the model before the check result, so a failure or the 25 s limit in between leaves
// the old verdict beside the new design. Every reader compares hashes and says UNKNOWN on a mismatch.
describe('a stored verdict beside a newer model', () => {
  async function stopAfterModelWrite() {
    await s.kv.set(keys.regression(PAGE, 'r1'), regression('r1', 'oneCharge'))
    s.engine.checkResult = { ...holds, requirements: [{ id: 'oneCharge', status: 'HOLDS' }, { id: 'paid', status: 'HOLDS' }] }
    const first = await s.r.saveModel(user, save())
    expect(first.ok && first.regressions[0]!.status).toBe('GUARDED')
    const edited = clone(paymentV0)
    edited.horizon = 9
    // The check now runs before any write; the 25 s limit can still stop the function between the model and result writes.
    const set = s.kv.set.bind(s.kv)
    s.kv.set = async (key, value, options) => {
      if (key === keys.result(PAGE, 'check')) throw new Error('the resolver ran out of time')
      return set(key, value, options)
    }
    await expect(s.r.saveModel(user, save({ model: edited, baseRevision: 1 }))).rejects.toThrow()
    s.kv.set = set
    expect(((await s.kv.get(keys.model(PAGE))) as { model: Model }).model.horizon).toBe(9)
  }
  const NOT_CHECKED = 'not checked since the last save'

  it('home lists the design as UNKNOWN, never the old HOLDS', async () => {
    await stopAfterModelWrite()
    expect((await s.r.listReviews(user)).map((r) => r.verdict)).toEqual(['UNKNOWN'])
  })

  it('listRegressions gives design status UNKNOWN and each test UNKNOWN with the reason', async () => {
    await stopAfterModelWrite()
    const view = await s.r.listRegressions(user, { pageId: PAGE })
    expect(view).toMatchObject({ access: 'OK', designStatus: 'UNKNOWN' })
    expect(view.regressions.map((g) => [g.status, (g as Regression).statusDetail])).toEqual([['UNKNOWN', NOT_CHECKED]])
  })

  it('getReview leaves out results computed for another model, and marks the tests the same way', async () => {
    await stopAfterModelWrite()
    const review = await s.r.getReview(user, { pageId: PAGE })
    expect(review.results).toEqual({})
    expect(review.regressions!.map((g) => [g.status, g.statusDetail])).toEqual([['UNKNOWN', NOT_CHECKED]])
  })

  it('a test replayed on an earlier model reads UNKNOWN even when the check is current', async () => {
    await s.r.saveModel(user, save())
    await s.kv.set(keys.regression(PAGE, 'r1'), { ...regression('r1', 'oneCharge'), status: 'GUARDED', lastRunModelHash: 'hash-of-an-older-model' })
    expect((await s.r.listRegressions(user, { pageId: PAGE })).regressions.map((g) => g.status)).toEqual(['UNKNOWN'])
  })
})

describe('getAudit', () => {
  it('is NOT_VISIBLE for a page the user cannot read', async () => {
    await s.r.saveModel(user, save())
    s.pages.delete(PAGE)
    expect(await s.r.getAudit(user, { pageId: PAGE })).toEqual({ access: 'NOT_VISIBLE', entries: [] })
  })
})

describe('settings', () => {
  it('starts empty and round-trips for an admin, who may edit', async () => {
    expect(await s.r.getSettings(user)).toEqual({ ok: true, settings: {}, canEdit: true })
    expect(await s.r.saveSettings(user, { jiraProjectId: '10000', issueTypeId: '10001', limits: { maxMs: 15000 } })).toEqual({ ok: true })
    expect(await s.r.getSettings(user)).toEqual({ ok: true, settings: { jiraProjectId: '10000', issueTypeId: '10001', limits: { maxMs: 15000 } }, canEdit: true })
  })

  // Coord, 17 Dec: limits and a Jira project id are not secrets; everyone reads them, only an admin changes them.
  it('answers everyone with the settings in force, and lets only an admin save', async () => {
    await s.r.saveSettings(user, { limits: { maxStates: 5000 } })
    s.setAdmin(false)
    expect(await s.r.getSettings(user)).toEqual({ ok: true, settings: { limits: { maxStates: 5000 } }, canEdit: false })
    expect(await s.r.saveSettings(user, { jiraProjectId: '10000' })).toMatchObject({ ok: false, reason: 'NOT_ADMIN' })
    expect(await s.kv.get(keys.settings)).toEqual({ limits: { maxStates: 5000 } })
  })

  it('keeps the limits within what the settings form allows: 1,000 to 200,000 states, 1 to 20 seconds', async () => {
    for (const bad of [{ maxStates: 999 }, { maxStates: 200_001 }, { maxMs: 999 }, { maxMs: 20_001 }]) {
      expect(await s.r.saveSettings(user, { limits: bad }), JSON.stringify(bad)).toMatchObject({ ok: false, reason: 'INVALID' })
    }
    expect(await s.r.saveSettings(user, { limits: { maxStates: 1000, maxMs: 20_000 } })).toEqual({ ok: true })
    expect(await s.r.saveSettings(user, { limits: { maxStates: 200_000, maxMs: 1000 } })).toEqual({ ok: true })
  })

  it('keeps maxInformationSets within the deep check limit, 1 to 40,000', async () => {
    expect(await s.r.saveSettings(user, { limits: { maxInformationSets: 40_001 } })).toMatchObject({ ok: false, reason: 'INVALID' })
    expect(await s.r.saveSettings(user, { limits: { maxInformationSets: 40_000 } })).toEqual({ ok: true })
  })

  it('rejects settings that are not ids and positive whole limits, and unknown properties', async () => {
    for (const bad of [{ jiraProjectId: 'ABC' }, { limits: { maxStates: 0 } }, { limits: { maxMs: 1.5 } }, { limits: { other: 1 } }, { extra: true }]) {
      expect(await s.r.saveSettings(user, bad as never), JSON.stringify(bad)).toMatchObject({ ok: false, reason: 'INVALID' })
    }
    expect(s.kv.size()).toBe(0)
  })
})

describe('listReviews', () => {
  it('lists only the reviews whose page the user can read, with the stored verdict and the sample marked', async () => {
    s.pages.set('1002', { title: 'Hidden', version: 1, canEdit: true })
    s.pages.set('1003', { title: 'Unreviewed', version: 1, canEdit: true })
    await s.r.saveModel(user, save())
    await s.r.saveModel(user, save({ pageId: '1002' }))
    s.pages.delete('1002')
    await s.kv.set(keys.sample, { pageIds: [PAGE], issueKeys: [], regressionIds: [], commentIds: [] })
    expect(await s.r.listReviews(user)).toEqual([
      { pageId: PAGE, pageTitle: 'Payment retry', verdict: 'VIOLATED', updatedAt: '2026-12-16T10:00:00.000Z', isSample: true },
    ])
  })

  // Code review 18 Dec: two Confluence reads per page, one page after another, passed 25 s at about 60 reviews.
  it('reads the pages in parallel, at most 8 at a time, and keeps the order', async () => {
    const ids = Array.from({ length: 20 }, (_, i) => String(2000 + i))
    for (const id of ids) {
      s.pages.set(id, { title: `Design ${id}`, version: 1, canEdit: true })
      await s.r.saveModel(user, save({ pageId: id }))
    }
    let open = 0
    let most = 0
    const r = createReviewResolvers({
      kv: s.kv,
      engine: { validate: () => [], check: () => violated, replay: () => ({ status: 'NOT_REPRODUCED' }), hashModel: () => 'h' },
      pageInfo: async (id) => {
        most = Math.max(most, ++open)
        await new Promise((res) => setTimeout(res, 5))
        open--
        return s.pages.get(id) ?? null
      },
      isAdmin: async () => false,
      patterns: [],
      now: () => '2026-12-18T00:00:00.000Z',
    })
    const list = await r.listReviews(user)
    expect(list.map((x) => x.pageId)).toEqual(ids)
    expect(most).toBeGreaterThan(1)
    expect(most).toBeLessThanOrEqual(8)
  })

  // Seen on the demo site, 16 Dec 2026: minutes after the sample was loaded, the KVS prefix query did not return its
  // model key while a get of the same key did, so home said "No designs reviewed yet". The ledger is read by key.
  it('lists the sample page even when the prefix query has not caught up with its model key', async () => {
    await s.r.saveModel(user, save())
    await s.kv.set(keys.sample, { pageIds: [PAGE], issueKeys: [], regressionIds: [], commentIds: [] })
    const list = s.kv.list.bind(s.kv)
    s.kv.list = async (prefix, options) => (prefix === keys.modelPrefix ? { items: [] } : list(prefix, options))
    expect(await s.r.listReviews(user)).toEqual([
      { pageId: PAGE, pageTitle: 'Payment retry', verdict: 'VIOLATED', updatedAt: '2026-12-16T10:00:00.000Z', isSample: true },
    ])
  })
})

describe('discardProposal', () => {
  const proposal = { pageId: PAGE, cards: [], basedOnRevision: 1, source: 'agent' as const, createdAt: 'x', createdBy: 'acc-2' }

  it('deletes the waiting proposal for a user who can edit the page', async () => {
    await s.kv.set(keys.proposal(PAGE), proposal)
    expect(await s.r.discardProposal(user, { pageId: PAGE, createdAt: 'x' })).toEqual({ ok: true })
    expect(await s.kv.get(keys.proposal(PAGE))).toBeUndefined()
  })

  // Codex review, ruling (10): only the proposal the caller saw is dropped; a new draft since is kept.
  it('refuses to drop a proposal other than the one the caller saw, or without saying which', async () => {
    await s.kv.set(keys.proposal(PAGE), proposal)
    const CONFLICT = { ok: false, reason: 'CONFLICT', detail: 'The proposal changed since you opened it; reload.' }
    expect(await s.r.discardProposal(user, { pageId: PAGE, createdAt: 'an earlier draft' })).toEqual(CONFLICT)
    expect(await s.r.discardProposal(user, { pageId: PAGE } as never)).toEqual(CONFLICT)
    expect(await s.kv.get(keys.proposal(PAGE))).toEqual(proposal)
  })

  it('answers ok when no proposal is waiting', async () => {
    expect(await s.r.discardProposal(user, { pageId: PAGE, createdAt: 'x' })).toEqual({ ok: true })
  })

  it('refuses a reader who cannot edit, and a page the user cannot read', async () => {
    await s.kv.set(keys.proposal(PAGE), proposal)
    s.pages.set(PAGE, { title: 'Payment retry', version: 7, canEdit: false })
    expect(await s.r.discardProposal(user, { pageId: PAGE, createdAt: 'x' })).toMatchObject({ ok: false, reason: 'READ_ONLY' })
    s.pages.delete(PAGE)
    expect(await s.r.discardProposal(user, { pageId: PAGE, createdAt: 'x' })).toMatchObject({ ok: false, reason: 'NOT_VISIBLE' })
    expect(await s.kv.get(keys.proposal(PAGE))).toEqual(proposal)
  })
})

describe('listRegressions', () => {
  it('is NOT_VISIBLE with nothing in it for a page the user cannot read', async () => {
    await s.r.saveModel(user, save())
    await s.kv.set(keys.regression(PAGE, 'r1'), regression('r1', 'oneCharge'))
    s.pages.delete(PAGE)
    expect(await s.r.listRegressions(user, { pageId: PAGE })).toEqual({ access: 'NOT_VISIBLE', regressions: [] })
  })

  it('is NOT_FOUND with no design status when the page has no review', async () => {
    expect(await s.r.listRegressions(user, { pageId: PAGE })).toEqual({ access: 'NOT_FOUND', pageId: PAGE, pageTitle: 'Payment retry', designStatus: 'NONE', regressions: [] })
  })

  it("gives the page's regressions and the stored check verdict", async () => {
    await s.kv.set(keys.regression(PAGE, 'r1'), regression('r1', 'oneCharge'))
    await s.r.saveModel(user, save())
    const view = await s.r.listRegressions(user, { pageId: PAGE })
    expect(view).toMatchObject({ access: 'OK', pageId: PAGE, pageTitle: 'Payment retry', designStatus: 'VIOLATED' })
    expect(view.regressions.map((g) => g.id)).toEqual(['r1'])
  })
})

// Finding A (coord ruling 17 Dec): hashModel leaves out card status, but a draft card changes the verdict (5.2). A save
// that stops between the model write and the check write can leave a model whose card went back to draft beside a
// check and tests computed when it was confirmed: same hash, but they no longer count.
describe('a stored verdict beside the same model with a card back to draft', () => {
  async function draftAfterGuarded() {
    await s.kv.set(keys.regression(PAGE, 'r1'), regression('r1', 'oneCharge'))
    s.engine.checkResult = { ...holds, requirements: [{ id: 'oneCharge', status: 'HOLDS' }, { id: 'paid', status: 'HOLDS' }] }
    const first = await s.r.saveModel(user, save())
    expect(first.ok && first.regressions[0]!.status).toBe('GUARDED')
    const rec = (await s.kv.get(keys.model(PAGE))) as { model: Model }
    rec.model.transitions[0]!.status = 'draft'
    await s.kv.set(keys.model(PAGE), rec)
  }
  const NOT_CHECKED = 'not checked since the last save'

  it('the stored HOLDS no longer counts: home, listRegressions and getReview read UNKNOWN', async () => {
    await draftAfterGuarded()
    expect((await s.r.listReviews(user)).map((r) => r.verdict)).toEqual(['UNKNOWN'])
    const view = await s.r.listRegressions(user, { pageId: PAGE })
    expect(view).toMatchObject({ access: 'OK', designStatus: 'UNKNOWN' })
    expect(view.regressions.map((g) => [g.status, (g as Regression).statusDetail])).toEqual([['UNKNOWN', NOT_CHECKED]])
    const review = await s.r.getReview(user, { pageId: PAGE })
    expect(review.results).toEqual({})
    expect(review.regressions!.map((g) => g.status)).toEqual(['UNKNOWN'])
  })

  it('a save of the draft model stores a provisional check, and the test is not GUARDED', async () => {
    await draftAfterGuarded()
    const rec = (await s.kv.get(keys.model(PAGE))) as { model: Model; revision: number }
    const res = await s.r.saveModel(user, save({ model: rec.model, baseRevision: rec.revision }))
    if (!res.ok) throw new Error(res.detail)
    expect(res.results.check?.provisional).toBe(true)
    expect(res.regressions.map((g) => g.status)).toEqual(['UNKNOWN'])
    expect(res.regressions[0]!.lastRunModelHash).toBe(`${res.results.check!.modelHash}:draft`)
    expect((await s.r.listRegressions(user, { pageId: PAGE })).regressions.map((g) => g.status)).toEqual(['UNKNOWN'])
  })
})

describe('patterns', () => {
  it('lists patterns without their models', async () => {
    expect(await s.r.listPatterns()).toEqual([{ id: 'payment-retry', title: 'Payment retry', description: 'Retry or stop after a timeout.' }])
  })

  it('starts a review from a pattern with every card a draft and no sentence, checked by the backend', async () => {
    expect(await s.r.startFromPattern(user, { pageId: PAGE, patternId: 'payment-retry' })).toEqual({ ok: true, pageId: PAGE, revision: 1 })
    const review = await s.r.getReview(user, { pageId: PAGE })
    expect(allIds(review.model!)).toEqual(allIds(paymentV0))
    for (const c of [...review.model!.params, ...review.model!.transitions, ...review.model!.requirements]) {
      expect(c.status).toBe('draft')
      expect(c.source).toBeUndefined()
    }
    expect(s.calls.check).toHaveLength(1)
    expect(review.pageVersion).toBe(7)
  })

  // Finding D: the first save would carry a waiting proposal over, dropping proposed cards whose ids a pattern card shares.
  it('refuses while a proposal waits on the page', async () => {
    await s.kv.set(keys.proposal(PAGE), { pageId: PAGE, cards: [], basedOnRevision: 0, source: 'agent', createdAt: 'x', createdBy: 'acc-9' })
    expect(await s.r.startFromPattern(user, { pageId: PAGE, patternId: 'payment-retry' })).toEqual({
      ok: false, reason: 'CONFLICT', detail: 'A proposal is waiting in the review; confirm or discard it first.',
    })
    expect(await s.kv.get(keys.model(PAGE))).toBeUndefined()
  })

  it('refuses a page that already has a review, an unknown pattern, and a read-only user', async () => {
    await s.r.saveModel(user, save())
    expect(await s.r.startFromPattern(user, { pageId: PAGE, patternId: 'payment-retry' })).toMatchObject({ ok: false, reason: 'CONFLICT' })
    expect(await s.r.startFromPattern(user, { pageId: '1002', patternId: 'payment-retry' })).toMatchObject({ ok: false, reason: 'NOT_VISIBLE' })
    s.pages.set('1002', { title: 'Other', version: 1, canEdit: true })
    expect(await s.r.startFromPattern(user, { pageId: '1002', patternId: 'nope' })).toMatchObject({ ok: false, reason: 'NOT_FOUND' })
    s.pages.set('1002', { title: 'Other', version: 1, canEdit: false })
    expect(await s.r.startFromPattern(user, { pageId: '1002', patternId: 'payment-retry' })).toMatchObject({ ok: false, reason: 'READ_ONLY' })
  })
})

// Drafting on a blank page (coord rulings 17 Dec): the proposal waits on a page with no review; the first save starts
// the review, and the cards not yet confirmed stay proposed against revision 1, without the base.
describe('a proposal on a page with no review yet', () => {
  const base: Model = { ...clone(paymentV0), params: [], actors: [], vars: [], messages: [], timers: [], transitions: [], decisions: [], requirements: [] }
  const extra = { kind: 'param', op: 'add', card: { id: 'keyRetention', label: 'Key retention', status: 'draft', value: 5 } } as const
  const kept = { kind: 'param', op: 'add', card: { ...clone(paymentV0.params[0]!), status: 'draft' } } as const
  const blank = (cards: Proposal['cards']): Proposal => ({ pageId: PAGE, cards, basedOnRevision: 0, base, source: 'agent', createdAt: 'x', createdBy: 'acc-9' })

  it('getReview NOT_FOUND carries the proposal, canEdit and the page version', async () => {
    const proposal = blank([extra])
    await s.kv.set(keys.proposal(PAGE), proposal)
    expect(await s.r.getReview(user, { pageId: PAGE })).toEqual({
      access: 'NOT_FOUND', pageId: PAGE, pageTitle: 'Payment retry', pageVersion: 7, canEdit: true, limits: DEFAULT_LIMITS.browser, proposal,
    })
  })

  it('the first save keeps the cards not yet confirmed, now against revision 1 and without the base', async () => {
    await s.kv.set(keys.proposal(PAGE), blank([kept, extra]))
    expect(await s.r.saveModel(user, save())).toMatchObject({ ok: true, revision: 1 })
    expect(await s.kv.get(keys.proposal(PAGE))).toEqual({ pageId: PAGE, cards: [extra], basedOnRevision: 1, source: 'agent', createdAt: 'x', createdBy: 'acc-9' })
    expect((await s.r.getReview(user, { pageId: PAGE })).proposal).toEqual({ pageId: PAGE, cards: [extra], basedOnRevision: 1, source: 'agent', createdAt: 'x', createdBy: 'acc-9' })
  })

  // Codex review, ruling (f): the first save keeps a proposed card whose id the model has but whose content differs.
  it('the first save keeps a proposed card whose id is in the model with other content', async () => {
    const edited = { kind: 'param', op: 'add', card: { ...clone(paymentV0.params[0]!), status: 'draft', value: 7 } } as const
    await s.kv.set(keys.proposal(PAGE), blank([edited]))
    await s.r.saveModel(user, save())
    expect((await s.kv.get<Proposal>(keys.proposal(PAGE)))!.cards).toEqual([edited])
  })

  it('the first save drops the proposal when every card was confirmed', async () => {
    await s.kv.set(keys.proposal(PAGE), blank([kept]))
    await s.r.saveModel(user, save())
    expect(await s.kv.get(keys.proposal(PAGE))).toBeUndefined()
  })

  it('a later save leaves an ordinary proposal alone while a card of it is not in the model', async () => {
    await s.r.saveModel(user, save())
    const waiting: Proposal = { pageId: PAGE, cards: [kept, extra], basedOnRevision: 1, source: 'sample', createdAt: 'x', createdBy: 'acc-9' }
    await s.kv.set(keys.proposal(PAGE), waiting)
    await s.r.saveModel(user, save({ baseRevision: 1 }))
    expect(await s.kv.get(keys.proposal(PAGE))).toEqual(waiting)
  })
})

// Coord ruling 17 Dec: once every card of the stored proposal is in the model as proposed (status aside, the same rule
// as the workspace's isMerged), the save drops the proposal; otherwise 'A proposal is waiting' blocked the next draft.
describe('a proposal whose cards are all in the model', () => {
  const retention = { id: 'keyRetention', label: 'Key retention', status: 'draft' as const, value: 5 }
  const waiting = (cards: Proposal['cards']): Proposal => ({ pageId: PAGE, cards, basedOnRevision: 1, source: 'sample', createdAt: 'x', createdBy: 'acc-9' })

  it('is dropped by the save that confirms its last card', async () => {
    await s.r.saveModel(user, save())
    await s.kv.set(keys.proposal(PAGE), waiting([{ kind: 'param', op: 'add', card: retention }]))
    const confirmed = clone(paymentV0)
    confirmed.params.push({ ...retention, status: 'confirmed' })
    expect(await s.r.saveModel(user, save({ model: confirmed, baseRevision: 1 }))).toMatchObject({ ok: true, revision: 2 })
    expect(await s.kv.get(keys.proposal(PAGE))).toBeUndefined()
    expect((await s.r.getReview(user, { pageId: PAGE })).proposal).toBeUndefined()
  })

  it('stays while a card differs from what was proposed, or is missing', async () => {
    await s.r.saveModel(user, save())
    const proposal = waiting([{ kind: 'param', op: 'add', card: retention }])
    await s.kv.set(keys.proposal(PAGE), proposal)
    const edited = clone(paymentV0)
    edited.params.push({ ...retention, value: 6, status: 'confirmed' })
    await s.r.saveModel(user, save({ model: edited, baseRevision: 1 }))
    expect(await s.kv.get(keys.proposal(PAGE))).toEqual(proposal)
    await s.r.saveModel(user, save({ baseRevision: 2 }))
    expect(await s.kv.get(keys.proposal(PAGE))).toEqual(proposal)
  })
})

// T-207: the first save marks the page with its 'counterplay' content property, so the byline chip shows there.
describe('the byline marker', () => {
  it('is written once, on the first save of a review', async () => {
    await s.r.saveModel(user, save())
    await s.r.saveModel(user, save({ baseRevision: 1 }))
    expect(s.marked).toEqual([PAGE])
  })

  it('never fails the save when Confluence refuses it', async () => {
    s.mark.fails = true
    expect(await s.r.saveModel(user, save())).toMatchObject({ ok: true, revision: 1 })
  })

  // Coord minor, 17 Dec: one failed mark must not hide the chip for good.
  it('is tried again on the next save after a failure, and then not again', async () => {
    s.mark.fails = true
    await s.r.saveModel(user, save())
    s.mark.fails = false
    await s.r.saveModel(user, save({ baseRevision: 1 }))
    await s.r.saveModel(user, save({ baseRevision: 2 }))
    expect(s.marked).toEqual([PAGE, PAGE])
  })
})

// Coord ruling 17 Dec (review-stale): getReview says which cards quote a sentence that changed on the page (contract
// section 8, the same staleCardIds() the byline uses), and the tests it returns follow the Jira panel's rule; the
// by-page listRegressions downgrades like the panel.
describe('staleness in the review', () => {
  const quote = paymentV0.transitions.flatMap((t) => t.source ?? [])[0]!.quote
  const owners = [...paymentV0.params, ...paymentV0.actors, ...paymentV0.vars, ...paymentV0.messages, ...paymentV0.timers, ...paymentV0.transitions, ...paymentV0.decisions, ...paymentV0.requirements]
    .filter((c) => (c.source ?? []).some((r) => r.quote === quote))
    .map((c) => c.id)
  async function guarded() {
    await s.kv.set(keys.regression(PAGE, 'r1'), regression('r1', 'oneCharge'))
    s.engine.checkResult = { ...holds, requirements: [{ id: 'oneCharge', status: 'HOLDS' }, { id: 'paid', status: 'HOLDS' }] }
    await s.r.saveModel(user, save())
  }

  it('lists no stale card when every quote is on the page', async () => {
    await guarded()
    const review = await s.r.getReview(user, { pageId: PAGE })
    expect(review.staleCardIds).toEqual([])
    expect(review.pageTextUnread).toBeUndefined()
    expect(review.regressions!.map((g) => g.status)).toEqual(['GUARDED'])
  })

  it('names the cards whose sentence changed; results stay as stored, a GUARDED test reads UNKNOWN with the reason', async () => {
    await guarded()
    s.page.text = pageText.replace(quote, 'something else entirely')
    const review = await s.r.getReview(user, { pageId: PAGE })
    expect(review.staleCardIds).toEqual(owners)
    expect(review.results?.check?.verdict).toBe('HOLDS')
    expect(review.regressions!.map((g) => [g.status, g.statusDetail])).toEqual([['UNKNOWN', 'a sentence this design relies on changed on the page']])
  })

  it('says the page text could not be read, and shows no GUARDED as current', async () => {
    await guarded()
    s.page.text = null
    const review = await s.r.getReview(user, { pageId: PAGE })
    expect(review).toMatchObject({ staleCardIds: [], pageTextUnread: true })
    expect(review.regressions!.map((g) => [g.status, g.statusDetail])).toEqual([['UNKNOWN', 'the page text could not be read just now']])
  })

  it('listRegressions by page gives HOLDS as UNKNOWN and GUARDED as UNKNOWN when a sentence changed', async () => {
    await guarded()
    expect(await s.r.listRegressions(user, { pageId: PAGE })).toMatchObject({ designStatus: 'HOLDS', regressions: [{ status: 'GUARDED' }] })
    s.page.text = pageText.replace(quote, 'something else entirely')
    expect(await s.r.listRegressions(user, { pageId: PAGE })).toMatchObject({
      designStatus: 'UNKNOWN', regressions: [{ status: 'UNKNOWN', statusDetail: 'a sentence this design relies on changed on the page' }],
    })
  })
})

// Codex review, ruling (3): the save's own response puts GUARDED through the same section 8 rule as getReview, so a
// save of an unrelated edit on a stale page cannot bring Guarded back.
describe('the save response on a stale page', () => {
  const quote = paymentV0.transitions.flatMap((t) => t.source ?? [])[0]!.quote
  it('gives a GUARDED test as UNKNOWN with the reason, and with unread text too', async () => {
    await s.kv.set(keys.regression(PAGE, 'r1'), regression('r1', 'oneCharge'))
    s.engine.checkResult = { ...holds, requirements: [{ id: 'oneCharge', status: 'HOLDS' }, { id: 'paid', status: 'HOLDS' }] }
    expect((await s.r.saveModel(user, save())) as { regressions: Regression[] }).toMatchObject({ regressions: [{ status: 'GUARDED' }] })
    s.page.text = pageText.replace(quote, 'something else entirely')
    const res = await s.r.saveModel(user, save({ baseRevision: 1 }))
    if (!res.ok) throw new Error(res.detail)
    expect(res.regressions.map((g) => [g.status, g.statusDetail])).toEqual([['UNKNOWN', 'a sentence this design relies on changed on the page']])
    s.page.text = null
    const again = await s.r.saveModel(user, save({ baseRevision: 2 }))
    if (!again.ok) throw new Error(again.detail)
    expect(again.regressions.map((g) => [g.status, g.statusDetail])).toEqual([['UNKNOWN', 'the page text could not be read just now']])
  })
})
