import { describe, expect, it } from 'vitest'
import { createFixtureData } from '../src/data/fixtureData'
import { attack1, check0, solve0 } from './fixtures'

const data = (state: string, scenario = 'v0') => createFixtureData({ surface: 'home', state, scenario } as never, { delayMs: 0 })

describe('fixture data layer', () => {
  it('lists the sample reviews with verdicts taken from the fixtures', async () => {
    const list = await data('ok').listReviews()
    expect(list.map((r) => r.verdict)).toEqual(['VIOLATED', 'HOLDS', 'UNKNOWN'])
    expect(list[0]!.isSample).toBe(true)
  })

  it('returns the model and the stored check result for a review', async () => {
    const d = data('ok')
    const first = (await d.listReviews())[0]!
    const review = await d.getReview(first.pageId)
    expect(review.access).toBe('OK')
    expect(review.model?.id).toBe('payment-retry-v0')
    expect(review.results?.check?.verdict).toBe('VIOLATED')
    expect(review.canEdit).toBe(true)
  })

  it('shows empty, no-permission and read-only states', async () => {
    expect(await data('empty').listReviews()).toEqual([])
    expect((await data('empty').getReview('p1')).access).toBe('NOT_FOUND')
    expect((await data('no-permission').getReview('p1')).access).toBe('NOT_VISIBLE')
    expect((await data('read-only').getReview('p1')).canEdit).toBe(false)
  })

  it('lists only readable pages in the no-permission state', async () => {
    const all = await data('ok').listReviews()
    const some = await data('no-permission').listReviews()
    expect(some.length).toBeLessThan(all.length)
    expect(some.length).toBeGreaterThan(0)
  })

  it('rejects in the error state and never resolves in the loading state', async () => {
    await expect(data('error').listReviews()).rejects.toThrow()
    let settled = false
    void data('loading').listReviews().then(() => (settled = true), () => (settled = true))
    await new Promise((r) => setTimeout(r, 30))
    expect(settled).toBe(false)
  })

  it('reports capabilities from the dev state', async () => {
    expect(await data('ok').capabilities()).toEqual({ rovoEnabled: true, jiraConnected: true, configured: true })
    expect((await data('rovo-off').capabilities()).rovoEnabled).toBe(false)
    expect((await data('jira-off').capabilities()).jiraConnected).toBe(false)
    expect((await data('not-configured').capabilities()).configured).toBe(false)
  })

  it('computes with the real engine: the answers equal the result fixtures apart from the time taken', async () => {
    const d = data('ok')
    const strip = (r: { stats: { ms: number } }) => ({ ...r, stats: { ...r.stats, ms: 0 } })
    const v0 = (await d.getReview('page-sample')).model!
    expect(strip(await d.compute.check(v0))).toEqual(check0)
    expect(strip(await d.compute.solve(v0, 'client'))).toEqual(solve0)
    const v1a = (await d.getReview('page-dedupe')).model!
    expect(strip(await d.compute.attack(v1a))).toEqual(attack1)
    const limit = (await d.getReview('page-large')).model!
    const unknown = await d.compute.check(limit)
    expect(unknown.verdict).toBe('UNKNOWN')
    expect(unknown.unknown?.code).toBe('STATE_LIMIT')
  })

  it('attacking a design that does not hold is unknown, never broken', async () => {
    const d = data('ok')
    const r = await d.compute.attack((await d.getReview('page-sample')).model!)
    expect(r.verdict).toBe('UNKNOWN')
  })

  it('the sample review carries the page\'s proposed fix beside the model, against the same revision', async () => {
    const review = await data('ok').getReview('page-sample')
    expect(review.proposal?.source).toBe('sample')
    expect(review.proposal?.basedOnRevision).toBe(review.revision)
    expect(review.proposal?.cards.map((c) => `${c.op} ${c.card.id}`)).toEqual(['add keyRetention', 'add seenAt', 'replace charge', 'add dedupe', 'add forget'])
    expect(review.proposal?.cards.every((c) => c.card.status === 'draft')).toBe(true)
    expect(review.model?.params.some((p) => p.id === 'keyRetention')).toBe(false)
    const stale = await data('stale-proposal').getReview('page-sample')
    expect(stale.proposal!.basedOnRevision).not.toBe(stale.revision)
  })

  it('saves a model: the revision moves on, the engine recomputes, and a stale save is refused', async () => {
    const d = data('ok')
    const review = await d.getReview('page-sample')
    const req = { pageId: review.pageId, pageVersion: 1, model: review.model!, baseRevision: review.revision! }
    const saved = await d.saveModel(req)
    expect(saved).toMatchObject({ ok: true, revision: review.revision! + 1 })
    if (saved.ok) expect(saved.results.check?.verdict).toBe('VIOLATED')
    expect((await d.getReview('page-sample')).revision).toBe(review.revision! + 1)
    expect(await d.saveModel(req)).toMatchObject({ ok: false, reason: 'CONFLICT' })
    expect(await data('read-only').saveModel(req)).toMatchObject({ ok: false, reason: 'READ_ONLY' })
    const bad = { ...req, baseRevision: review.revision! + 1, model: { ...review.model!, horizon: 99 } }
    expect(await d.saveModel(bad)).toMatchObject({ ok: false, reason: 'INVALID_MODEL' })
  })

  it('lists regressions for an issue, and hides the design page when it is not visible', async () => {
    const ok = await data('ok').listRegressions({ issueKey: 'CP-1' })
    expect(ok.access).toBe('OK')
    expect(ok.regressions.map((r) => r.status)).toEqual(['FAILING', 'UNKNOWN', 'RESHAPED', 'UNKNOWN'])
    const denied = await data('no-permission').listRegressions({ issueKey: 'CP-1' })
    expect(denied.access).toBe('NOT_VISIBLE')
    expect(denied.regressions.length).toBeGreaterThan(0)
    expect((await data('empty').listRegressions({ issueKey: 'CP-1' })).regressions).toEqual([])
  })
})
