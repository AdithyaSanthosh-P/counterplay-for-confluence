/**
 * The one-click sample (T-112, architecture section 11). Loading creates one Confluence page with the payment design
 * and stores its card set; every id goes into the ledger (sample:meta) as soon as it exists. Removal deletes exactly
 * what the ledger lists, saving the ledger after each item so a failure can resume. Anyone who can create a page may
 * load it; whoever loaded it, or anyone who can edit the sample page, may remove it (coord ruling, 16 Dec).
 */
import type { AuditEntry, LoadSampleResponse, Proposal, Regression, RemoveSampleResponse, SampleLedger, SamplePreview } from '../../contract'
import { adfPage } from '../../../models/kit'
import { payment } from '../../../models/payment'
import type { AdfNode } from '../../shared/anchor'
import type { Caller, createReviewResolvers, PageInfo } from '../resolvers/review'
import { keys } from '../store/keys'
import { listAll, type KvStore } from '../store/kv'

export const SAMPLE_TITLE = 'Payment retry design (Counterplay sample)'

export interface SampleDeps {
  kv: KvStore
  confluence: {
    personalSpaceId(): Promise<string | null>
    firstWritableSpaceId(): Promise<string | null>
    /** The product client must cope with the title already being taken in the space (a reinstall leaves the old page
     * behind while KVS is wiped) by falling back to another title. */
    createPage(spaceId: string, title: string, body: AdfNode): Promise<{ id: string; version: number }>
    /** Resolves when the page is gone, whether or not this call deleted it; an error with code 'NOT_FOUND' counts as gone. */
    deletePage(pageId: string): Promise<void>
  }
  /** Resolves when the issue is gone, whether or not this call deleted it; an error with code 'NOT_FOUND' counts as gone. */
  jira: {
    deleteIssue(issueKey: string): Promise<void>
    /** Removes the issue's 'counterplay' property; an error with code 'NOT_FOUND' counts as gone. */
    deleteMarker(issueKey: string): Promise<void>
  }
  review: Pick<ReturnType<typeof createReviewResolvers>, 'saveModel'>
  /** The page as the caller sees it, or null (as in the review resolvers). */
  pageInfo(pageId: string): Promise<PageInfo | null>
  now(): string
  /** The review macro as an ADF node, or null if it cannot be placed on a created page (spike T-013). */
  macroNode(): AdfNode | null
}

const EMPTY: SampleLedger = { pageIds: [], issueKeys: [], regressionIds: [], commentIds: [] }

/** Deleting something already gone is done: removal must finish after a partial failure or a delete by hand. */
async function deleted(remove: () => Promise<void>) {
  try {
    await remove()
  } catch (e) {
    if ((e as { code?: unknown }).code !== 'NOT_FOUND') throw e
  }
}

function pageBody(macro: AdfNode | null): AdfNode {
  const doc = adfPage(payment.page)
  const [title, ...rest] = doc.content ?? []
  const howTo: AdfNode = {
    type: 'paragraph',
    content: [{ type: 'text', text: 'To review this design, add the Counterplay review macro to this page.' }],
  }
  return { ...doc, content: [title!, macro ?? howTo, ...rest] }
}

export function createSampleResolvers(d: SampleDeps) {
  const ledger = () => d.kv.get<SampleLedger>(keys.sample)

  async function space(): Promise<{ id: string; kind: 'personal' | 'first writable' } | null> {
    const personal = await d.confluence.personalSpaceId()
    if (personal) return { id: personal, kind: 'personal' }
    const writable = await d.confluence.firstWritableSpaceId()
    return writable ? { id: writable, kind: 'first writable' } : null
  }

  async function audit(caller: Caller, pageId: string, action: AuditEntry['action']) {
    const at = d.now()
    await d.kv.set<AuditEntry>(keys.audit(pageId, at, caller.accountId), { at, accountId: caller.accountId, action, cardIds: [] })
  }

  /** Every review key of a page except its audit trail, which is kept. */
  async function deleteReviewKeys(pageId: string) {
    const prefixed = [...(await listAll(d.kv, keys.regressionPrefix(pageId))), ...(await listAll(d.kv, keys.revisionPrefix(pageId)))]
    for (const key of [keys.model(pageId), keys.result(pageId, 'check'), keys.result(pageId, 'solve'), keys.result(pageId, 'attack'), keys.proposal(pageId), ...prefixed.map((x) => x.key)]) {
      await d.kv.delete(key)
    }
  }

  /**
   * An existing issue a sample test was attached to is kept, but loses the 'counterplay' property and the issue index
   * (review finding #6); the issues the sample created are deleted from the ledger. Runs before the page's keys go.
   */
  async function releaseIssues(pageId: string, created: string[]) {
    const tests = (await listAll<Regression>(d.kv, keys.regressionPrefix(pageId))).map((x) => x.value)
    const attached = new Set(tests.map((g) => g.issueKey).filter((k): k is string => !!k && !created.includes(k)))
    for (const issueKey of attached) await deleted(() => d.jira.deleteMarker(issueKey))
    for (const issueId of new Set(tests.map((g) => g.issueId).filter((x): x is string => !!x))) await d.kv.delete(keys.issueIndex(issueId))
  }

  return {
    async previewSample(_caller: Caller): Promise<SamplePreview> {
      const existing = await ledger()
      if (existing) return { ok: true, exists: true, willDelete: existing }
      const target = await space()
      if (!target) return { ok: false, reason: 'NO_SPACE', detail: 'You cannot create pages in any space.' }
      return { ok: true, exists: false, willCreate: { pageTitle: SAMPLE_TITLE, space: target.kind, jira: 'nothing' } }
    },

    async loadSample(caller: Caller): Promise<LoadSampleResponse> {
      const target = await space()
      if (!target) return { ok: false, reason: 'NO_SPACE', detail: 'You cannot create pages in any space.' }
      // Take the ledger before creating anything, so two loads at once cannot both make a page.
      if (!(await d.kv.set<SampleLedger>(keys.sample, { ...EMPTY, loadedBy: caller.accountId }, { failIfExists: true }))) {
        return { ok: false, reason: 'EXISTS', detail: 'The sample is already loaded; remove it first.' }
      }
      let page: { id: string; version: number }
      try {
        page = await d.confluence.createPage(target.id, SAMPLE_TITLE, pageBody(d.macroNode()))
      } catch (e) {
        await d.kv.delete(keys.sample)
        return { ok: false, reason: 'FAILED', detail: `The sample page could not be created: ${(e as Error).message}` }
      }
      await d.kv.set<SampleLedger>(keys.sample, { ...EMPTY, loadedBy: caller.accountId, pageIds: [page.id] })
      try {
        const saved = await d.review.saveModel(caller, { pageId: page.id, pageVersion: page.version, model: payment.failing, baseRevision: 0 })
        if (!saved.ok) return { ok: false, reason: 'FAILED', detail: `The card set was not saved: ${saved.detail}` }
        const proposal: Proposal = { pageId: page.id, cards: payment.proposal, basedOnRevision: saved.revision, source: 'sample', createdAt: d.now(), createdBy: caller.accountId }
        await d.kv.set(keys.proposal(page.id), proposal)
        await audit(caller, page.id, 'loadSample')
        return { ok: true, pageId: page.id }
      } catch (e) {
        return { ok: false, reason: 'FAILED', detail: `The sample page was created but not finished: ${(e as Error).message}. Remove the sample to clean up.` }
      }
    },

    async removeSample(caller: Caller): Promise<RemoveSampleResponse> {
      const start = await ledger()
      if (!start) return { ok: false, reason: 'NONE', detail: 'No sample is loaded.' }
      const editor = async () => {
        for (const id of start.pageIds) if ((await d.pageInfo(id))?.canEdit) return true
        return false
      }
      if (start.loadedBy !== caller.accountId && !(await editor())) {
        return { ok: false, reason: 'NOT_ALLOWED', detail: 'Only the person who loaded the sample, or someone who can edit its page, can remove it.' }
      }
      const left: SampleLedger = structuredClone(start)
      try {
        while (left.issueKeys.length) {
          const issueKey = left.issueKeys[0]!
          await deleted(() => d.jira.deleteIssue(issueKey))
          left.issueKeys.shift()
          await d.kv.set(keys.sample, left)
        }
        while (left.pageIds.length) {
          const pageId = left.pageIds[0]!
          await releaseIssues(pageId, start.issueKeys)
          await deleted(() => d.confluence.deletePage(pageId))
          await deleteReviewKeys(pageId)
          await audit(caller, pageId, 'removeSample')
          left.pageIds.shift()
          await d.kv.set(keys.sample, left)
        }
      } catch (e) {
        return { ok: false, reason: 'FAILED', detail: `Removal stopped: ${(e as Error).message}. Remove the sample again to finish.`, remaining: left }
      }
      // Regressions and inline comments belong to the page and went with it.
      await d.kv.delete(keys.sample)
      return { ok: true, removed: start }
    },
  }
}
