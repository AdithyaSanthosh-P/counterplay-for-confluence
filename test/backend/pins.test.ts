import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import type { CheckResult, Model, SampleLedger } from '../../src/contract'
import { createPinResolvers, type CommentClient } from '../../src/backend/resolvers/pins'
import type { PageInfo } from '../../src/backend/resolvers/review'
import { keys, type ModelRecord } from '../../src/backend/store/keys'
import { MemoryKv } from '../../src/backend/store/memory'
import { listAll } from '../../src/backend/store/kv'
import { engine } from '../../src/engine'
import { adfToText, type AdfNode } from '../../src/shared/anchor'
import { modelFixtures } from '../../fixtures/models/payment'

// T-207 second half (coord OK with four conditions, 17 Dec): pin the execution that breaks a requirement to the page
// as inline comments on the sentences its steps come from. Preview first, then confirm; text from the engine's
// captions only; no duplicate pins of the same execution; quotes no longer on the page are named, never sent; a
// failure part way says what was created.

const PAGE = '1001'
const user = { accountId: 'acc-1' }
const v0 = modelFixtures['payment-retry-v0']!
const fixed = modelFixtures['payment-retry-v1-adopted']!
const pageText = adfToText(JSON.parse(readFileSync(new URL('../../fixtures/pages/payment-retry.adf.json', import.meta.url), 'utf8')) as AdfNode)
const IF_NO_CONFIRMATION = 'If no confirmation arrives within 3 ticks'

function setup() {
  const kv = new MemoryKv()
  const pages = new Map<string, PageInfo>([[PAGE, { title: 'Payment retry', version: 3, canEdit: true }]])
  let text: string | null = pageText
  const made: { pageId: string; selection: string; count: number; index: number; body: string }[] = []
  let failAfter = Infinity
  const comments: CommentClient = {
    async create(pageId, selection, count, index, body) {
      if (made.length >= failAfter) throw new Error('Confluence answered 500')
      made.push({ pageId, selection, count, index, body })
      return `c${made.length}`
    },
  }
  const r = createPinResolvers({ kv, engine, pageInfo: async (id) => pages.get(id) ?? null, pageText: async () => text, comments })
  const store = async (model: Model, checked: Model = model) => {
    await kv.set<ModelRecord>(keys.model(PAGE), { model, pageVersion: 3, revision: 1, updatedAt: 'x', updatedBy: 'acc-0' })
    await kv.set<CheckResult>(keys.result(PAGE, 'check'), engine.check(checked))
  }
  return { kv, pages, made, r, store, setText: (t: string | null) => (text = t), failAfter: (n: number) => (failAfter = n) }
}

const req = (over: object = {}) => ({ pageId: PAGE, requirement: 'oneCharge', ...over })
/** Preview, then confirm what was previewed, as the dialog does. */
async function confirm(over: object = {}) {
  const preview = await s.r.pinExecution(user, req(over))
  if (!preview.ok) return preview
  return s.r.pinExecution(user, req({ ...over, confirm: true, previewHash: preview.previewHash }))
}

let s: ReturnType<typeof setup>
beforeEach(async () => {
  s = setup()
  await s.store(v0)
})

describe('pinExecution preview', () => {
  it("lists one comment per page sentence the steps come from, in step order, with the engine's captions, and writes nothing", async () => {
    const res = await s.r.pinExecution(user, req())
    if (!res.ok) throw new Error(res.detail)
    expect(res.created).toBeUndefined()
    expect(s.made).toEqual([])
    expect(res.comments.length).toBeGreaterThan(1)
    expect(res.comments.length).toBeLessThanOrEqual(8)
    for (const c of res.comments) expect(pageText).toContain(c.sentence)
    const retry = res.comments.find((c) => c.sentence.startsWith(IF_NO_CONFIRMATION))!
    expect(retry.text).toBe('Counterplay: step 7 of the execution that breaks "At most one charge": Checkout service: Payment timer fires → Retry.')
    expect(res.comments[0]!.text).toMatch(/^Counterplay: step 1 /)
  })

  it('leaves out a sentence that is not on the page any more, and names it', async () => {
    s.setText(pageText.replace(IF_NO_CONFIRMATION, 'If nothing comes back within 3 ticks'))
    const res = await s.r.pinExecution(user, req())
    if (!res.ok) throw new Error(res.detail)
    expect(res.comments.some((c) => c.sentence.startsWith(IF_NO_CONFIRMATION))).toBe(false)
    expect(res.notOnPage).toEqual([expect.stringMatching(new RegExp(`^${IF_NO_CONFIRMATION}`))])
  })

  it('refuses a page the caller cannot read, a design not checked since its last save, and a requirement with no failing execution', async () => {
    await s.store(fixed, v0)
    expect(await s.r.pinExecution(user, req())).toMatchObject({ ok: false, reason: 'NOT_CHECKED', detail: 'not checked since the last save' })
    await s.store(fixed)
    expect(await s.r.pinExecution(user, req())).toMatchObject({ ok: false, reason: 'NO_TRACE' })
    s.pages.delete(PAGE)
    expect(await s.r.pinExecution(user, req())).toMatchObject({ ok: false, reason: 'NOT_VISIBLE' })
    expect(await s.r.pinExecution(user, req({ pageId: '1001:x' }))).toMatchObject({ ok: false, reason: 'NOT_VISIBLE' })
  })
})

describe('pinExecution with confirm', () => {
  it('creates the previewed comments on their sentences, as Confluence counts them', async () => {
    const preview = await s.r.pinExecution(user, req())
    const res = await confirm()
    expect(res).toMatchObject({ ok: true, created: preview.ok ? preview.comments.map((_, i) => `c${i + 1}`) : [] })
    for (const m of s.made) {
      expect(pageText.split(m.selection).length - 1).toBe(m.count)
      expect(m.index).toBeGreaterThanOrEqual(0)
      expect(m.index).toBeLessThan(m.count)
      expect(m.body).toMatch(/^<p>Counterplay: step/)
    }
  })

  it('does not pin the same execution twice, until the design changes', async () => {
    await confirm()
    const n = s.made.length
    expect(await confirm()).toMatchObject({ ok: true, created: [], detail: 'Already pinned to this page' })
    expect(s.made.length).toBe(n)
    const edited = structuredClone(v0)
    edited.horizon = 9
    await s.store(edited)
    const again = await confirm()
    expect(again.ok && again.created!.length).toBeGreaterThan(0)
  })

  // Coord's hardening, 17 Dec: the pin key is claimed before any comment is created, so two confirms at once pin once.
  it('pins once when two confirms arrive at the same moment', async () => {
    const preview = await s.r.pinExecution(user, req())
    const sure = req({ confirm: true, previewHash: preview.ok ? preview.previewHash : '' })
    const both = await Promise.all([s.r.pinExecution(user, sure), s.r.pinExecution(user, sure)])
    expect(s.made.length).toBe(preview.ok ? preview.comments.length : -1)
    expect(both.map((r) => (r.ok ? r.created!.length > 0 : false)).sort()).toEqual([false, true])
  })

  it('lets a confirm try again when Confluence refused the first comment', async () => {
    s.failAfter(0)
    expect(await confirm()).toMatchObject({ ok: false, reason: 'FAILED', created: [] })
    s.failAfter(Infinity)
    const again = await confirm()
    expect(again.ok && again.created!.length).toBeGreaterThan(0)
  })

  it('says what it created when Confluence stops part way', async () => {
    s.failAfter(1)
    expect(await confirm()).toMatchObject({ ok: false, reason: 'FAILED', created: ['c1'] })
  })

  it("lists the comments in the sample ledger when the page is the sample's", async () => {
    await s.kv.set<SampleLedger>(keys.sample, { pageIds: [PAGE], issueKeys: [], regressionIds: [], commentIds: [] })
    const res = await confirm()
    expect((await s.kv.get<SampleLedger>(keys.sample))!.commentIds).toEqual(res.ok ? res.created : [])
  })
})

// Coord ruling 17 Dec (Codex review, finding C) and finding A for pins.
describe('pinExecution hardening', () => {
  const CHANGED = { ok: false, reason: 'CHANGED', detail: 'The design changed since the preview; preview again' }
  const pinKeys = async () => (await listAll(s.kv, 'pin:')).map((x) => x.key)

  it('confirms only when confirm is exactly true', async () => {
    const preview = await s.r.pinExecution(user, req())
    const res = await s.r.pinExecution(user, req({ confirm: 'yes', previewHash: preview.ok ? preview.previewHash : '' }))
    expect(res.ok && res.created).toBeUndefined()
    expect(s.made).toEqual([])
  })

  it('refuses a confirm without the preview hash, or with another one, and posts nothing', async () => {
    expect(await s.r.pinExecution(user, req({ confirm: true }))).toEqual(CHANGED)
    expect(await s.r.pinExecution(user, req({ confirm: true, previewHash: 'not-it' }))).toEqual(CHANGED)
    expect(s.made).toEqual([])
    expect(await pinKeys()).toEqual([])
  })

  it('refuses a confirm when the design or the page changed after the preview', async () => {
    const preview = await s.r.pinExecution(user, req())
    const previewHash = preview.ok ? preview.previewHash : ''
    s.setText(pageText.replace(IF_NO_CONFIRMATION, 'If nothing comes back within 3 ticks'))
    expect(await s.r.pinExecution(user, req({ confirm: true, previewHash }))).toEqual(CHANGED)
    s.setText(pageText)
    const edited = structuredClone(v0)
    edited.horizon = 9
    await s.store(edited)
    expect(await s.r.pinExecution(user, req({ confirm: true, previewHash }))).toEqual(CHANGED)
    expect(s.made).toEqual([])
  })

  it('posts one comment for two quotes of the same sentence', async () => {
    const twice = structuredClone(v0)
    const step1 = engine.check(v0).requirements.find((r) => r.id === 'oneCharge')!.trace!.steps[0]!
    const all = [...twice.params, ...twice.actors, ...twice.vars, ...twice.messages, ...twice.timers, ...twice.transitions, ...twice.decisions, ...twice.requirements]
    const card = all.find((c) => c.id === (step1.cards[0] ?? step1.actor))!
    const ref = card.source![0]!
    card.source = [ref, { ...ref, quote: ref.quote.replace(' ', '  ') }]
    await s.store(twice)
    const res = await s.r.pinExecution(user, req())
    if (!res.ok) throw new Error(res.detail)
    const sentences = res.comments.map((c) => c.sentence)
    expect(new Set(sentences).size).toBe(sentences.length)
  })

  it('takes no claim and pins nothing when none of the sentences is on the page now', async () => {
    s.setText('Nothing of the design is on this page any more.')
    const res = await confirm()
    expect(res).toMatchObject({ ok: true, comments: [], created: [], detail: 'Nothing to pin: none of these sentences are on the page now' })
    expect(await pinKeys()).toEqual([])
    s.setText(pageText)
    const again = await confirm()
    expect(again.ok && again.created!.length).toBeGreaterThan(0)
  })

  it('reads the design as not checked once a card went back to draft (same hash)', async () => {
    const rec = (await s.kv.get<ModelRecord>(keys.model(PAGE)))!
    rec.model.transitions[0]!.status = 'draft'
    await s.kv.set(keys.model(PAGE), rec)
    expect(await s.r.pinExecution(user, req())).toMatchObject({ ok: false, reason: 'NOT_CHECKED' })
  })
})

// Codex review, ruling (9): the UI offers Pin only to editors; the backend refuses a confirm from a reader too.
describe('pinExecution and edit rights', () => {
  it('previews for a reader, and refuses a reader\'s confirm with nothing posted', async () => {
    s.pages.set(PAGE, { title: 'Payment retry', version: 3, canEdit: false })
    const preview = await s.r.pinExecution(user, req())
    if (!preview.ok) throw new Error(preview.detail)
    expect(await s.r.pinExecution(user, req({ confirm: true, previewHash: preview.previewHash }))).toEqual({ ok: false, reason: 'READ_ONLY', detail: 'You cannot edit this page.' })
    expect(s.made).toEqual([])
  })
})
