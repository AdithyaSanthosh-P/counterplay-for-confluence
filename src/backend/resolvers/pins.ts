/**
 * Pin an execution to the page (T-207 second half, coord OK 17 Dec with four conditions). The execution is the stored
 * trace that breaks a requirement, only while the stored check is for the stored model (the finding #1 rule). Each step
 * is pinned to the page sentence its main card was confirmed from; one inline comment per sentence, at most 8, its text
 * built from the engine's captions only. Preview first; confirm writes. No duplicate pins of the same execution of the
 * same design; a sentence no longer on the page is named and never sent; a failure part way says what was created.
 * Coord ruling 17 Dec (finding C): the preview's previewHash must come back with confirm, so a comment nobody saw is
 * never posted; steps are grouped by the sentence their quote resolves to on the page, so two quotes of one sentence
 * post one comment; a confirm with nothing to post takes no claim.
 */
import type { Card, CheckResult, Engine, Model, PinExecutionRequest, PinExecutionResponse, SampleLedger, SourceRef } from '../../contract'
import { resolveQuote } from '../../shared/anchor'
import { isPageId, keys, type ModelRecord } from '../store/keys'
import type { KvStore } from '../store/kv'
import { checkFor, freshKey, freshnessOf, type Caller, type PageInfo } from './review'

/** Confluence inline comments as the caller; create returns the new comment's id and throws on a refusal. */
export interface CommentClient {
  create(pageId: string, textSelection: string, matchCount: number, matchIndex: number, storageBody: string): Promise<string>
}

export interface PinDeps {
  kv: KvStore
  engine: Pick<Engine, 'hashModel'>
  pageInfo(pageId: string): Promise<PageInfo | null>
  /** The page's plain text as the caller sees it now, or null when it cannot be read. */
  pageText(pageId: string): Promise<string | null>
  comments: CommentClient
}

const MAX_COMMENTS = 8
const CHANGED = 'The design changed since the preview; preview again'
const NOTHING = 'Nothing to pin: none of these sentences are on the page now'

/** FNV-1a, 32 bits, as hex: tells one preview from another; not a security measure (the confirm is the caller's own). */
function fnv1a(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0
  return h.toString(16).padStart(8, '0')
}
const cardsOf = (m: Model): Card[] => [...m.params, ...m.actors, ...m.vars, ...m.messages, ...m.timers, ...m.transitions, ...m.decisions, ...m.requirements]
const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** How many times `part` occurs in `text`, and which of those starts at `at` (0-based), as Confluence counts a selection. */
function occurrences(text: string, part: string, at: number): { count: number; index: number } {
  let count = 0
  let index = 0
  for (let i = text.indexOf(part); i >= 0; i = text.indexOf(part, i + 1)) {
    if (i < at) index++
    count++
  }
  return { count, index }
}

interface Planned {
  sentence: string
  text: string
  count: number
  index: number
}

type Failure = Extract<PinExecutionResponse, { ok: false }>

export function createPinResolvers(d: PinDeps) {
  /** Comments on the sample's page go into its ledger, so removing the sample accounts for them. */
  async function ledger(pageId: string, ids: string[]) {
    if (!ids.length) return
    const l = await d.kv.get<SampleLedger>(keys.sample)
    if (l?.pageIds.includes(pageId)) await d.kv.set<SampleLedger>(keys.sample, { ...l, commentIds: [...l.commentIds, ...ids] })
  }

  async function plan(req: PinExecutionRequest): Promise<{ error: Failure } | { key: string; planned: Planned[]; notOnPage: string[]; canEdit: boolean }> {
    const fail = (reason: Failure['reason'], detail: string) => ({ error: { ok: false as const, reason, detail } })
    const page = isPageId(req?.pageId) ? await d.pageInfo(req.pageId) : null
    if (!page) return fail('NOT_VISIBLE', 'You cannot read this page.')
    const rec = await d.kv.get<ModelRecord>(keys.model(req.pageId))
    if (!rec) return fail('NOT_FOUND', 'This page has no review yet.')
    const f = freshnessOf(d.engine, rec.model)
    const check = checkFor(await d.kv.get<CheckResult>(keys.result(req.pageId, 'check')), f)
    if (!check) return fail('NOT_CHECKED', 'not checked since the last save')
    const broken = check.requirements.find((r) => r.id === req.requirement && r.status === 'VIOLATED' && r.trace)
    if (!broken?.trace) return fail('NO_TRACE', 'The checker found no execution that breaks this requirement, so there is nothing to pin.')
    const text = await d.pageText(req.pageId)
    if (text === null) return fail('FAILED', 'The page text could not be read just now; try again.')

    const label = rec.model.requirements.find((r) => r.id === req.requirement)?.label ?? req.requirement
    const byId = new Map(cardsOf(rec.model).map((c) => [c.id, c]))
    // Each step goes to the sentences of its main card (the first card it names, or its actor); clock steps pin nothing.
    // Grouped by where the quote resolves on the page now, so two quotes of one sentence make one comment.
    const groups = new Map<string, { at: { start: number; end: number }; steps: { n: number; caption: string }[] }>()
    const notOnPage: string[] = []
    broken.trace.steps.forEach((st, i) => {
      const main = st.cards[0] ?? st.actor
      for (const ref of ((main ? byId.get(main)?.source : undefined) ?? []) as SourceRef[]) {
        const at = resolveQuote(text, ref)
        if (!at) {
          if (!notOnPage.includes(ref.quote)) notOnPage.push(ref.quote)
          continue
        }
        const key = `${at.start}:${at.end}`
        const g = groups.get(key) ?? { at, steps: [] }
        if (!g.steps.some((x) => x.n === i + 1)) g.steps.push({ n: i + 1, caption: st.text })
        groups.set(key, g)
      }
    })
    const planned: Planned[] = []
    for (const { at, steps } of groups.values()) {
      if (planned.length === MAX_COMMENTS) break
      const sentence = text.slice(at.start, at.end)
      const numbers = steps.map((x) => x.n)
      const which = numbers.length === 1 ? `step ${numbers[0]}` : `steps ${numbers.slice(0, -1).join(', ')} and ${numbers.at(-1)}`
      const { count, index } = occurrences(text, sentence, at.start)
      planned.push({ sentence, text: `Counterplay: ${which} of the execution that breaks "${label}": ${steps.map((x) => x.caption).join('; ')}.`, count, index })
    }
    return { key: freshKey(f), planned, notOnPage, canEdit: page.canEdit }
  }

  return {
    async pinExecution(_caller: Caller, req: PinExecutionRequest): Promise<PinExecutionResponse> {
      const p = await plan(req)
      if ('error' in p) return p.error
      const preview = {
        ok: true as const,
        comments: p.planned.map(({ sentence, text }) => ({ sentence, text })),
        // The design's freshness and every planned comment, where it goes and what it says.
        previewHash: fnv1a(JSON.stringify([p.key, p.planned])),
        ...(p.notOnPage.length ? { notOnPage: p.notOnPage } : {}),
      }
      const pinKey = keys.pin(req.pageId, req.requirement, p.key)
      const already = await d.kv.get<string[]>(pinKey)
      if (req.confirm !== true) return already ? { ...preview, detail: 'Already pinned to this page' } : preview
      // The UI offers Pin only to editors; a reader's confirm is refused here too (Codex 9).
      if (!p.canEdit) return { ok: false, reason: 'READ_ONLY', detail: 'You cannot edit this page.' }
      if (req.previewHash !== preview.previewHash) return { ok: false, reason: 'CHANGED', detail: CHANGED }
      if (!p.planned.length) return { ...preview, created: [], detail: NOTHING }
      // Claimed before any comment is created, so two confirms at the same moment pin once (coord, 17 Dec).
      if (already || !(await d.kv.set<string[]>(pinKey, [], { failIfExists: true }))) return { ...preview, created: [], detail: 'Already pinned to this page' }

      const created: string[] = []
      try {
        for (const c of p.planned) created.push(await d.comments.create(req.pageId, c.sentence, c.count, c.index, `<p>${escapeXml(c.text)}</p>`))
      } catch (e) {
        // Nothing made: release the claim so a confirm can try again. Some made: keep them, so a retry cannot duplicate.
        if (created.length) await d.kv.set(pinKey, created)
        else await d.kv.delete(pinKey)
        await ledger(req.pageId, created)
        return { ok: false, reason: 'FAILED', detail: `Pinning stopped after ${created.length} of ${p.planned.length} comments: ${(e as Error).message}`, created }
      }
      await d.kv.set(pinKey, created)
      await ledger(req.pageId, created)
      return { ...preview, created }
    },
  }
}
