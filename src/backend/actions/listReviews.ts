/**
 * The list-reviews action (coord ruling 16 Dec): the reviews home lists, as the caller, so the visibility check is the
 * same one (listReviews leaves out pages the caller cannot read and never names them). Title, verdict and page link per
 * review, at most 20.
 */
import type { ListReviewsInput, ListReviewsOutput, ReviewSummary } from '../../contract'
import type { Caller } from '../resolvers/review'

const CAP = 20
/** The list does not read every page (coord ruling 17 Dec), so it says where its verdicts come from. */
export const NOTE = "Each verdict is from the design's last check; open the review to confirm it is current."

export function listReviewsAction(list: (caller: Caller) => Promise<ReviewSummary[]>) {
  return async (input: ListReviewsInput, caller: Caller): Promise<ListReviewsOutput> => {
    const all = await list(caller)
    const want = input.titleContains?.toLowerCase()
    const matched = want ? all.filter((r) => r.pageTitle.toLowerCase().includes(want)) : all
    if (matched.length === 0) {
      const message = want
        ? `None of the Counterplay reviews on pages you can read has "${input.titleContains}" in its title.`
        : 'No Counterplay reviews on pages you can read yet. Load the sample from the Counterplay home page to see one.'
      return { reviews: [], more: 0, message }
    }
    const site = input.siteUrl ?? ''
    return {
      note: NOTE,
      reviews: matched.slice(0, CAP).map((r) => ({ pageId: r.pageId, title: r.pageTitle, verdict: r.verdict, link: `${site}/wiki/pages/viewpage.action?pageId=${encodeURIComponent(r.pageId)}` })),
      more: Math.max(0, matched.length - CAP),
    }
  }
}
