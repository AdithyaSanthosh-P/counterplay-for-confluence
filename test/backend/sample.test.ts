import { beforeEach, describe, expect, it } from 'vitest'
import type { AuditEntry, CheckResult, SampleLedger } from '../../src/contract'
import { createReviewResolvers, type PageInfo } from '../../src/backend/resolvers/review'
import { createSampleResolvers, SAMPLE_TITLE } from '../../src/backend/sample/sample'
import { keys } from '../../src/backend/store/keys'
import { listAll } from '../../src/backend/store/kv'
import { MemoryKv } from '../../src/backend/store/memory'
import type { AdfNode } from '../../src/shared/anchor'
import { adfToText } from '../../src/shared/anchor'
import { payment } from '../../models/payment'
import { resultFixtures } from '../../fixtures/results'

// T-112: the sample creates one page and its card set, records every id in the ledger as it goes, and removal deletes
// exactly what the ledger lists. Admins only.

const violated = resultFixtures['check-v0-violated']!.result as CheckResult
const MACRO: AdfNode = { type: 'extension', attrs: { extensionKey: 'placeholder-until-T-013' } }

function setup(opts: { personal?: string | null; writable?: string | null; macro?: AdfNode | null } = {}) {
  const kv = new MemoryKv()
  const pages = new Map<string, PageInfo & { spaceId: string; body: AdfNode }>()
  const deletedIssues: string[] = []
  let nextId = 5000
  let failDelete = false
  let failCheck = false
  const notFound = () => Object.assign(new Error('404 Not Found'), { code: 'NOT_FOUND' })
  let failCreate = false
  let failKvDeleteOnce = false
  const realDelete = kv.delete.bind(kv)
  kv.delete = async (key: string) => {
    if (failKvDeleteOnce) {
      failKvDeleteOnce = false
      throw new Error('KVS unavailable')
    }
    return realDelete(key)
  }
  const confluence = {
    personalSpaceId: async () => (opts.personal === undefined ? '77' : opts.personal),
    firstWritableSpaceId: async () => (opts.writable === undefined ? '88' : opts.writable),
    createPage: async (spaceId: string, title: string, body: AdfNode) => {
      if (failCreate) throw new Error('Confluence refused the page')
      await Promise.resolve()
      const id = String(nextId++)
      pages.set(id, { title, version: 1, canEdit: true, spaceId, body })
      return { id, version: 1 }
    },
    deletePage: async (id: string) => {
      if (failDelete) throw new Error('Confluence said no')
      if (!pages.delete(id)) throw notFound()
    },
  }
  const clearedMarkers: string[] = []
  const jira = {
    deleteIssue: async (key: string) => {
      if (deletedIssues.includes(key)) throw notFound()
      deletedIssues.push(key)
    },
    deleteMarker: async (key: string) => {
      if (clearedMarkers.includes(key)) throw notFound()
      clearedMarkers.push(key)
    },
  }
  let admin = true
  let t = 0
  const now = () => new Date(Date.UTC(2026, 11, 16, 12, 0, t++)).toISOString()
  const review = createReviewResolvers({
    kv,
    engine: {
      validate: () => [],
      // Like the engine, a result names the hash of the model it was computed for.
      check: (m) => {
        if (failCheck) throw new Error('engine failed')
        return { ...violated, modelHash: `hash-${m.id}` }
      },
      replay: () => ({ status: 'NOT_REPRODUCED' }),
      hashModel: (m) => `hash-${m.id}`,
    },
    pageInfo: async (id) => pages.get(id) ?? null,
    isAdmin: async () => admin,
    now,
  })
  const sample = createSampleResolvers({
    kv,
    confluence,
    jira,
    review,
    pageInfo: async (id) => pages.get(id) ?? null,
    now,
    macroNode: () => (opts.macro === undefined ? MACRO : opts.macro),
  })
  return {
    kv, pages, deletedIssues, clearedMarkers, review, sample,
    setAdmin: (a: boolean) => (admin = a),
    failDelete: (f: boolean) => (failDelete = f),
    failCheck: (f: boolean) => (failCheck = f),
    failCreate: (f: boolean) => (failCreate = f),
    failKvDeleteOnce: () => (failKvDeleteOnce = true),
  }
}

const user = { accountId: 'admin-1' }
let s: ReturnType<typeof setup>
beforeEach(() => {
  s = setup()
})

describe('previewSample', () => {
  it('says what loading creates: one page in the personal space, nothing in Jira', async () => {
    expect(await s.sample.previewSample(user)).toEqual({ ok: true, exists: false, willCreate: { pageTitle: SAMPLE_TITLE, space: 'personal', jira: 'nothing' } })
  })

  it('falls back to the first writable space, and says so', async () => {
    s = setup({ personal: null })
    expect(await s.sample.previewSample(user)).toMatchObject({ ok: true, willCreate: { space: 'first writable' } })
  })

  it('refuses when the user can write to no space', async () => {
    s = setup({ personal: null, writable: null })
    expect(await s.sample.previewSample(user)).toMatchObject({ ok: false, reason: 'NO_SPACE' })
    expect(await s.sample.loadSample(user)).toMatchObject({ ok: false, reason: 'NO_SPACE' })
    expect(s.pages.size).toBe(0)
  })

  it('once loaded, lists exactly what removal will delete', async () => {
    const res = await s.sample.loadSample(user)
    expect(await s.sample.previewSample(user)).toEqual({ ok: true, exists: true, willDelete: { pageIds: [res.ok ? res.pageId : ''], issueKeys: [], regressionIds: [], commentIds: [], loadedBy: 'admin-1' } })
  })
})

describe('loadSample', () => {
  it('creates the page with the design text and the macro, in the personal space', async () => {
    const res = await s.sample.loadSample(user)
    expect(res.ok).toBe(true)
    const page = s.pages.get(res.ok ? res.pageId : '')!
    expect(page.title).toBe(SAMPLE_TITLE)
    expect(page.spaceId).toBe('77')
    for (const sentence of payment.page.sections.flatMap((x) => x.paragraphs.flat())) expect(adfToText(page.body)).toContain(sentence)
    expect(page.body.content).toContainEqual(MACRO)
  })

  it('says how to add the macro when the macro node cannot be placed (T-013 fallback)', async () => {
    s = setup({ macro: null })
    const res = await s.sample.loadSample(user)
    const page = s.pages.get(res.ok ? res.pageId : '')!
    expect(page.body.content!.some((n) => n.type === 'extension')).toBe(false)
    expect(adfToText(page.body)).toContain('Counterplay review')
  })

  it("stores the design as written (v0) through the normal save, and the fix as the page's proposal", async () => {
    const res = await s.sample.loadSample(user)
    const pageId = res.ok ? res.pageId : ''
    const review = await s.review.getReview(user, { pageId })
    expect(review).toMatchObject({ access: 'OK', revision: 1, model: payment.failing })
    expect(review.results?.check).toEqual({ ...violated, modelHash: `hash-${payment.failing.id}` })
    expect(review.proposal).toMatchObject({ pageId, source: 'sample', basedOnRevision: 1, createdBy: 'admin-1', cards: payment.proposal })
    const actions = (await listAll<AuditEntry>(s.kv, keys.auditPrefix(pageId))).map((x) => x.value.action)
    expect(actions).toEqual(['saveModel', 'loadSample'])
  })

  it('comes back FAILED with no ledger when the page cannot be created', async () => {
    s.failCreate(true)
    expect(await s.sample.loadSample(user)).toMatchObject({ ok: false, reason: 'FAILED', detail: expect.stringContaining('Confluence refused the page') })
    expect(await s.kv.get(keys.sample)).toBeUndefined()
    s.failCreate(false)
    expect(await s.sample.loadSample(user)).toMatchObject({ ok: true })
  })

  it('makes one page when two loads race: the second is refused before it creates anything', async () => {
    const [a, b] = await Promise.all([s.sample.loadSample(user), s.sample.loadSample(user)])
    expect([a.ok, b.ok].sort()).toEqual([false, true])
    expect([a, b].find((r) => !r.ok)).toMatchObject({ reason: 'EXISTS' })
    expect(s.pages.size).toBe(1)
  })

  it('refuses a second sample while one exists', async () => {
    await s.sample.loadSample(user)
    expect(await s.sample.loadSample(user)).toMatchObject({ ok: false, reason: 'EXISTS' })
    expect(s.pages.size).toBe(1)
  })

  it('records the page in the ledger as soon as it exists, so a later failure can be cleaned up', async () => {
    s.failCheck(true)
    expect(await s.sample.loadSample(user)).toMatchObject({ ok: false, reason: 'FAILED' })
    const ledger = await s.kv.get<SampleLedger>(keys.sample)
    expect(ledger?.pageIds).toHaveLength(1)
    s.failCheck(false)
    expect(await s.sample.removeSample(user)).toMatchObject({ ok: true })
    expect(s.pages.size).toBe(0)
  })
})

describe('removeSample', () => {
  // Review finding #6: an existing issue a sample test was attached to is kept, but loses the property and the index.
  it("clears the counterplay property from existing issues the sample's tests were attached to", async () => {
    const res = await s.sample.loadSample(user)
    const pageId = res.ok ? res.pageId : ''
    await s.kv.set(keys.regression(pageId, 'r1'), { id: 'r1', issueKey: 'CP-1', issueId: '10001' })
    await s.kv.set(keys.regression(pageId, 'r2'), { id: 'r2', issueKey: 'OPS-5', issueId: '20005' })
    await s.kv.set(keys.regression(pageId, 'r3'), { id: 'r3', issueKey: 'OPS-5', issueId: '20005' })
    await s.kv.set(keys.issueIndex('10001'), { pageId, regIds: ['r1'] })
    await s.kv.set(keys.issueIndex('20005'), { pageId, regIds: ['r2', 'r3'] })
    const ledger = (await s.kv.get<SampleLedger>(keys.sample))!
    await s.kv.set(keys.sample, { ...ledger, issueKeys: ['CP-1'] })
    expect(await s.sample.removeSample(user)).toMatchObject({ ok: true })
    expect(s.deletedIssues).toEqual(['CP-1'])
    expect(s.clearedMarkers).toEqual(['OPS-5'])
    expect(await s.kv.get(keys.issueIndex('10001'))).toBeUndefined()
    expect(await s.kv.get(keys.issueIndex('20005'))).toBeUndefined()
  })

  it('deletes exactly the ledger: the page, its review keys, its Jira issues; keeps the audit trail', async () => {
    const res = await s.sample.loadSample(user)
    const pageId = res.ok ? res.pageId : ''
    await s.kv.set(keys.regression(pageId, 'r1'), { id: 'r1' })
    await s.kv.set(keys.result(pageId, 'solve'), { op: 'solve' })
    const ledger = (await s.kv.get<SampleLedger>(keys.sample))!
    await s.kv.set(keys.sample, { ...ledger, issueKeys: ['CP-1'], regressionIds: ['r1'] })
    await s.kv.set('model:999', { untouched: true })

    expect(await s.sample.removeSample(user)).toEqual({ ok: true, removed: { pageIds: [pageId], issueKeys: ['CP-1'], regressionIds: ['r1'], commentIds: [], loadedBy: 'admin-1' } })
    expect(s.pages.size).toBe(0)
    expect(s.deletedIssues).toEqual(['CP-1'])
    for (const prefix of [`model:${pageId}`, `result:${pageId}:`, `reg:${pageId}:`, `proposal:${pageId}`, `rev:${pageId}:`, 'sample:']) {
      expect((await listAll(s.kv, prefix)).map((x) => x.key), prefix).toEqual([])
    }
    expect(await s.kv.get('model:999')).toEqual({ untouched: true })
    const actions = (await listAll<AuditEntry>(s.kv, keys.auditPrefix(pageId))).map((x) => x.value.action)
    expect(actions).toEqual(['saveModel', 'loadSample', 'removeSample'])
  })

  it('works twice in a row: load, remove, load, remove', async () => {
    for (let round = 0; round < 2; round++) {
      expect(await s.sample.loadSample(user)).toMatchObject({ ok: true })
      expect(await s.sample.removeSample(user)).toMatchObject({ ok: true })
    }
    expect(s.pages.size).toBe(0)
    expect(await s.sample.previewSample(user)).toMatchObject({ ok: true, exists: false })
  })

  it('stops on a failure, keeps what is left in the ledger, and resumes', async () => {
    await s.sample.loadSample(user)
    const ledger = (await s.kv.get<SampleLedger>(keys.sample))!
    await s.kv.set(keys.sample, { ...ledger, issueKeys: ['CP-1'] })
    s.failDelete(true)
    const failed = await s.sample.removeSample(user)
    expect(failed).toMatchObject({ ok: false, reason: 'FAILED', remaining: { pageIds: ledger.pageIds, issueKeys: [] } })
    expect(s.deletedIssues).toEqual(['CP-1'])
    s.failDelete(false)
    expect(await s.sample.removeSample(user)).toMatchObject({ ok: true, removed: { pageIds: ledger.pageIds, issueKeys: [] } })
    expect(s.pages.size).toBe(0)
  })

  it('finishes when the page was deleted but a later step failed: the page is gone, so deleting it again is done', async () => {
    await s.sample.loadSample(user)
    s.failKvDeleteOnce()
    expect(await s.sample.removeSample(user)).toMatchObject({ ok: false, reason: 'FAILED' })
    expect(s.pages.size).toBe(0)
    expect(await s.sample.removeSample(user)).toMatchObject({ ok: true })
    expect(await s.sample.previewSample(user)).toMatchObject({ ok: true, exists: false })
  })

  it('finishes when the page and an issue were deleted by hand before Remove', async () => {
    const res = await s.sample.loadSample(user)
    const ledger = (await s.kv.get<SampleLedger>(keys.sample))!
    await s.kv.set(keys.sample, { ...ledger, issueKeys: ['CP-9'] })
    s.pages.delete(res.ok ? res.pageId : '')
    s.deletedIssues.push('CP-9')
    expect(await s.sample.removeSample(user)).toMatchObject({ ok: true, removed: { issueKeys: ['CP-9'] } })
    expect(await s.kv.get(keys.sample)).toBeUndefined()
  })

  it('says there is nothing to remove when no sample exists', async () => {
    expect(await s.sample.removeSample(user)).toMatchObject({ ok: false, reason: 'NONE' })
  })
})

describe('who may load and remove (coord ruling, 16 Dec)', () => {
  const other = { accountId: 'someone-else' }

  it('lets anyone who can create a page load the sample; the ledger records who did', async () => {
    s.setAdmin(false)
    expect(await s.sample.previewSample(other)).toMatchObject({ ok: true, exists: false })
    expect(await s.sample.loadSample(other)).toMatchObject({ ok: true })
    expect((await s.kv.get<SampleLedger>(keys.sample))?.loadedBy).toBe('someone-else')
  })

  it('refuses removal to someone who neither loaded the sample nor can edit its page, and deletes nothing', async () => {
    const res = await s.sample.loadSample(user)
    const pageId = res.ok ? res.pageId : ''
    s.pages.set(pageId, { ...s.pages.get(pageId)!, canEdit: false })
    expect(await s.sample.removeSample(other)).toMatchObject({ ok: false, reason: 'NOT_ALLOWED' })
    expect(s.pages.has(pageId)).toBe(true)
    expect(await s.kv.get(keys.sample)).toBeDefined()
  })

  it('allows removal to an editor of the sample page who did not load it, and to the loader without edit rights', async () => {
    await s.sample.loadSample(user)
    expect(await s.sample.removeSample(other)).toMatchObject({ ok: true })
    const res = await s.sample.loadSample(user)
    const pageId = res.ok ? res.pageId : ''
    s.pages.set(pageId, { ...s.pages.get(pageId)!, canEdit: false })
    expect(await s.sample.removeSample(user)).toMatchObject({ ok: true })
  })
})
