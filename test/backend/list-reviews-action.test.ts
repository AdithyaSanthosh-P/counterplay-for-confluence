import { describe, expect, it } from 'vitest'
import type { ReviewSummary } from '../../src/contract'
import { listReviewsAction } from '../../src/backend/actions/listReviews'

// (b2), coord ruling 16 Dec: the list-reviews action answers 'which reviews can I see' with the same visibility check as
// home (listReviews leaves out pages the caller cannot read), title, verdict and page link per review, capped at 20.

const user = { accountId: 'acc-1' }
const review = (n: number, over: Partial<ReviewSummary> = {}): ReviewSummary => ({
  pageId: String(1000 + n),
  pageTitle: `Design ${n}`,
  verdict: 'VIOLATED',
  updatedAt: '2026-12-16T12:00:00.000Z',
  isSample: false,
  ...over,
})
const SITE = 'https://example.atlassian.net'

describe('list-reviews action', () => {
  it('lists title, verdict and an absolute page link for each review the caller can read', async () => {
    const run = listReviewsAction(async () => [review(1), review(2, { verdict: 'HOLDS', isSample: true })])
    expect(await run({ siteUrl: SITE }, user)).toEqual({
      reviews: [
        { pageId: '1001', title: 'Design 1', verdict: 'VIOLATED', link: `${SITE}/wiki/pages/viewpage.action?pageId=1001` },
        { pageId: '1002', title: 'Design 2', verdict: 'HOLDS', link: `${SITE}/wiki/pages/viewpage.action?pageId=1002` },
      ],
      more: 0,
      // Coord ruling 17 Dec: the list does not read every page, so it says the verdicts are from each last check.
      note: "Each verdict is from the design's last check; open the review to confirm it is current.",
    })
  })

  it('asks the same list as home, as the caller', async () => {
    const callers: unknown[] = []
    await listReviewsAction(async (c) => (callers.push(c), []))({}, user)
    expect(callers).toEqual([user])
  })

  it('caps the list at 20 and counts the rest', async () => {
    const run = listReviewsAction(async () => Array.from({ length: 23 }, (_, i) => review(i)))
    const out = await run({ siteUrl: SITE }, user)
    expect(out.reviews.length).toBe(20)
    expect(out.more).toBe(3)
  })

  it('filters by title, ignoring case', async () => {
    const run = listReviewsAction(async () => [review(1, { pageTitle: 'Payment retry' }), review(2, { pageTitle: 'Leader election' })])
    const out = await run({ siteUrl: SITE, titleContains: 'PAYMENT' }, user)
    expect(out.reviews.map((r) => r.title)).toEqual(['Payment retry'])
  })

  it('says how to see one when there are none, and what was filtered when nothing matches', async () => {
    expect(await listReviewsAction(async () => [])({}, user)).toEqual({
      reviews: [],
      more: 0,
      message: 'No Counterplay reviews on pages you can read yet. Load the sample from the Counterplay home page to see one.',
    })
    expect(await listReviewsAction(async () => [review(1)])({ titleContains: 'zzz' }, user)).toEqual({
      reviews: [],
      more: 0,
      message: 'None of the Counterplay reviews on pages you can read has "zzz" in its title.',
    })
  })

  it('gives a link relative to the site when the context carries no site address', async () => {
    const out = await listReviewsAction(async () => [review(1)])({}, user)
    expect(out.reviews[0]!.link).toBe('/wiki/pages/viewpage.action?pageId=1001')
    // Fable pass F19: an outside (MCP) client has no site address, so the page id is its own field for the next call.
    expect(out.reviews[0]!.pageId).toBe('1001')
  })
})
