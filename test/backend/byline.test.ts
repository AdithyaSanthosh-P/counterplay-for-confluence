import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { CheckResult } from '../../src/contract'
import { BYLINE_TOOLTIP, createByline } from '../../src/backend/resolvers/byline'
import type { PageInfo } from '../../src/backend/resolvers/review'
import { keys, type ModelRecord } from '../../src/backend/store/keys'
import { MemoryKv } from '../../src/backend/store/memory'
import { engine } from '../../src/engine'
import { modelFixtures } from '../../fixtures/models/payment'
import { adfToText, type AdfNode } from '../../src/shared/anchor'

// T-207: the byline chip's title is computed when the page renders, from the stored check, with the review finding #1
// rule: a check computed for another model is not the design's verdict. The page's 'counterplay' content property only
// decides whether the chip shows (display condition); it is never read for a verdict.

const PAGE = '1001'
const v0 = modelFixtures['payment-retry-v0']!
const fixed = modelFixtures['payment-retry-v1-adopted']!
const pageText = adfToText(JSON.parse(readFileSync(new URL('../../fixtures/pages/payment-retry.adf.json', import.meta.url), 'utf8')) as AdfNode)
const payload = (id: unknown = PAGE) => ({ extension: { type: 'confluence:contentBylineItem', content: { id, type: 'page' } } })

function setup() {
  const kv = new MemoryKv()
  const pages = new Map<string, PageInfo>([[PAGE, { title: 'Payment retry', version: 3, canEdit: false }]])
  let text: string | null = pageText
  const byline = createByline({ kv, engine, pageInfo: async (id) => pages.get(id) ?? null, pageText: async () => text })
  const store = async (model = v0, checked = model) => {
    await kv.set<ModelRecord>(keys.model(PAGE), { model, pageVersion: 3, revision: 1, updatedAt: 'x', updatedBy: 'acc-0' })
    await kv.set<CheckResult>(keys.result(PAGE, 'check'), engine.check(checked))
  }
  return { kv, pages, byline, store, setText: (t: string | null) => (text = t) }
}

describe('byline title', () => {
  it('names the stored verdict when it was computed for the stored design', async () => {
    const s = setup()
    await s.store(v0)
    expect(await s.byline.props(payload())).toEqual({ title: 'Counterplay: Violated', tooltip: BYLINE_TOOLTIP })
    await s.store(fixed)
    expect(await s.byline.props(payload())).toEqual({ title: 'Counterplay: Holds', tooltip: BYLINE_TOOLTIP })
  })

  it("says 'not checked' when the stored check is for another design, or there is none (finding #1)", async () => {
    const s = setup()
    await s.store(fixed, v0)
    expect((await s.byline.props(payload())).title).toBe('Counterplay: not checked')
    await s.kv.delete(keys.result(PAGE, 'check'))
    expect((await s.byline.props(payload())).title).toBe('Counterplay: not checked')
  })

  it('names nothing about a page the viewer cannot read, a page with no review, or a malformed id', async () => {
    const s = setup()
    await s.store(v0)
    s.pages.delete(PAGE)
    expect((await s.byline.props(payload())).title).toBe('Counterplay')
    expect((await s.byline.props(payload('1001:x'))).title).toBe('Counterplay')
    expect((await s.byline.props({})).title).toBe('Counterplay')
    const t = setup()
    expect((await t.byline.props(payload())).title).toBe('Counterplay')
  })
})

// Coord ruling 17 Dec. Finding A: a card back to draft (same hash) makes the stored check not the design's verdict.
// Finding B, contract section 8: a sentence a card quotes is no longer on the page, so the chip never names a verdict.
describe('byline freshness', () => {
  it("says 'not checked' when a card went back to draft after the check (same hash)", async () => {
    const s = setup()
    await s.store(fixed)
    const rec = (await s.kv.get<ModelRecord>(keys.model(PAGE)))!
    rec.model.transitions[0]!.status = 'draft'
    await s.kv.set(keys.model(PAGE), rec)
    expect((await s.byline.props(payload())).title).toBe('Counterplay: not checked')
  })

  it("says 'needs reconfirming', never a verdict, when a sentence the design relies on changed on the page", async () => {
    const s = setup()
    await s.store(fixed)
    const quote = fixed.transitions.flatMap((t) => t.source ?? [])[0]!.quote
    s.setText(pageText.replace(quote, 'something else entirely'))
    expect((await s.byline.props(payload())).title).toBe('Counterplay: needs reconfirming')
    await s.store(v0)
    expect((await s.byline.props(payload())).title).toBe('Counterplay: needs reconfirming')
  })

  it('names no verdict when the page text cannot be read just now', async () => {
    const s = setup()
    await s.store(fixed)
    s.setText(null)
    expect((await s.byline.props(payload())).title).toBe('Counterplay')
  })
})
