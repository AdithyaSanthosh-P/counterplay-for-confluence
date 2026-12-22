/**
 * The byline chip (T-207, coord OK 17 Dec): confluence:contentBylineItem with dynamicProperties. Its title is computed
 * when the page renders, as the viewer, from the stored check under the review finding #1 rule (a check computed for
 * another model is not the design's verdict). The page's 'counterplay' content property only makes the chip show
 * (display condition); it is never read for a verdict. Contract section 8 (coord ruling 17 Dec): when a sentence a card
 * quotes is no longer on the page, the chip says the design needs reconfirming and names no verdict; when the page text
 * cannot be read, it names none either.
 */
import type { CheckResult, Engine } from '../../contract'
import { isPageId, keys, type ModelRecord } from '../store/keys'
import type { KvStore } from '../store/kv'
import { checkFor, freshnessOf, staleCardIds, type PageInfo } from './review'

/** The content property key the byline module's display condition looks for (manifest.yml). */
export const BYLINE_MARKER = 'counterplay'

export const BYLINE_TOOLTIP = "The checker's stored verdict for this design; open the review for its bounds"
const WORDS: Record<CheckResult['verdict'], string> = { HOLDS: 'Holds', VIOLATED: 'Violated', UNKNOWN: 'Unknown' }

export interface BylineDeps {
  kv: KvStore
  engine: Pick<Engine, 'hashModel'>
  pageInfo(pageId: string): Promise<PageInfo | null>
  /** The page's plain text as the viewer sees it (src/shared/anchor.ts), or null when it cannot be read. */
  pageText(pageId: string): Promise<string | null>
}

export function createByline(d: BylineDeps) {
  return {
    /** dynamicProperties: { title, tooltip }. Names nothing about a page the viewer cannot read or that has no review. */
    async props(payload: unknown): Promise<{ title: string; tooltip: string }> {
      const plain = { title: 'Counterplay', tooltip: BYLINE_TOOLTIP }
      const pageId = (payload as { extension?: { content?: { id?: unknown } } } | null)?.extension?.content?.id
      if (!isPageId(pageId) || !(await d.pageInfo(pageId))) return plain
      const rec = await d.kv.get<ModelRecord>(keys.model(pageId))
      if (!rec) return plain
      const text = await d.pageText(pageId)
      if (text === null) return plain
      if (staleCardIds(rec.model, text).length) return { title: 'Counterplay: needs reconfirming', tooltip: BYLINE_TOOLTIP }
      const check = checkFor(await d.kv.get<CheckResult>(keys.result(pageId, 'check')), freshnessOf(d.engine, rec.model))
      return { title: check ? `Counterplay: ${WORDS[check.verdict]}` : 'Counterplay: not checked', tooltip: BYLINE_TOOLTIP }
    },
  }
}
