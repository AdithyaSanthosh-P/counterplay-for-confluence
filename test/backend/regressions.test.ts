import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import type { CheckResult, Model, Regression, SampleLedger } from '../../src/contract'
import { createRegressionResolvers, type JiraClient, type RegressionMarker } from '../../src/backend/resolvers/regressions'
import type { PageInfo } from '../../src/backend/resolvers/review'
import { keys, type ModelRecord } from '../../src/backend/store/keys'
import { MemoryKv } from '../../src/backend/store/memory'
import { engine, toSchedule } from '../../src/engine'
import { modelFixtures } from '../../fixtures/models/payment'
import { adfToText, type AdfNode } from '../../src/shared/anchor'
import { add, eq, int, le, lit, model, p, param, safety, trans, v, variable } from '../engine/helpers'

// T-113: a regression test is a counterexample's schedule saved beside the design. It is stored in Confluence first;
// a Jira issue (created, or an existing one) carries the 'counterplay' property with titles and statuses only, and any
// Jira failure keeps the test in Confluence and says so.

const PAGE = '1001'
const user = { accountId: 'acc-1' }
const v0 = modelFixtures['payment-retry-v0']!
const fixed = modelFixtures['payment-retry-v1-adopted']!
const trace = engine.check(v0).requirements.find((r) => r.id === 'oneCharge')!.trace!
const schedule = toSchedule(trace.steps)
const pageText = adfToText(JSON.parse(readFileSync(new URL('../../fixtures/pages/payment-retry.adf.json', import.meta.url), 'utf8')) as AdfNode)

function fakeJira() {
  const issues = new Map<string, { id: string; key: string; summary?: string; description?: unknown; marker?: RegressionMarker; links: string[] }>()
  issues.set('CP-7', { id: '10007', key: 'CP-7', links: [] })
  let next = 100
  const calls: string[] = []
  let fail: string | null = null
  let only: string | null = null
  const guard = (what: string) => {
    calls.push(what)
    if (fail && (!only || what.startsWith(only))) throw new Error(fail)
  }
  const client: JiraClient = {
    async createIssue(projectId, issueTypeId, summary, description) {
      guard(`create ${projectId}/${issueTypeId}`)
      const key = `CP-${next++}`
      issues.set(key, { id: String(10000 + next), key, summary, description, links: [] })
      return { id: issues.get(key)!.id, key }
    },
    async issueByKey(key) {
      guard(`get ${key}`)
      const i = issues.get(key)
      return i ? { id: i.id, key: i.key } : null
    },
    async getMarker(key) {
      guard(`getMarker ${key}`)
      return issues.get(key)?.marker ?? null
    },
    async setMarker(key, marker) {
      guard(`setMarker ${key}`)
      issues.get(key)!.marker = structuredClone(marker)
    },
    async addRemoteLink(key, url) {
      guard(`link ${key}`)
      issues.get(key)!.links.push(url)
    },
  }
  return { client, issues, calls, failWith: (m: string | null, call: string | null = null) => ((fail = m), (only = call)) }
}

function setup(opts: { jira?: boolean } = {}) {
  const kv = new MemoryKv()
  const pages = new Map<string, PageInfo>([[PAGE, { title: 'Payment retry', version: 3, canEdit: true }]])
  const jira = fakeJira()
  let id = 0
  let text: string | null = pageText
  const r = createRegressionResolvers({
    kv,
    engine,
    pageInfo: async (p) => pages.get(p) ?? null,
    pageText: async () => text,
    jira: opts.jira === false ? null : jira.client,
    pageUrl: (p) => `https://example.atlassian.net/wiki/pages/viewpage.action?pageId=${p}`,
    now: () => '2026-12-16T15:00:00.000Z',
    newId: () => `r${++id}`,
  })
  const store = async (model: Model) => {
    await kv.set<ModelRecord>(keys.model(PAGE), { model, pageVersion: 3, revision: 1, updatedAt: 'x', updatedBy: 'acc-0' })
    await kv.set<CheckResult>(keys.result(PAGE, 'check'), engine.check(model))
  }
  return { kv, pages, jira, r, store, setText: (t: string | null) => (text = t) }
}

const req = (over: object = {}) => ({ pageId: PAGE, title: 'Double charge after a lost confirmation', requirement: 'oneCharge', schedule, ...over })

let s: ReturnType<typeof setup>
beforeEach(async () => {
  s = setup()
  await s.store(v0)
})

describe('createRegression', () => {
  it('keeps the test in Confluence only when no Jira target is given', async () => {
    const res = await s.r.createRegression(user, req())
    expect(res).toMatchObject({ ok: true, jira: 'NONE', regression: { id: 'r1', pageId: PAGE, requirement: 'oneCharge', status: 'FAILING', recordedPageVersion: 3 } })
    expect(await s.kv.get<Regression>(keys.regression(PAGE, 'r1'))).toMatchObject({ status: 'FAILING', schedule })
    expect(s.jira.calls).toEqual([])
  })

  it('creates a Jira issue with the scenario, the marker and a link back to the page', async () => {
    const res = await s.r.createRegression(user, req({ jira: { projectId: '10000', issueTypeId: '10002' } }))
    expect(res).toMatchObject({ ok: true, jira: 'CREATED', regression: { issueKey: 'CP-100' } })
    const issue = s.jira.issues.get('CP-100')!
    expect(issue.summary).toBe('Counterplay regression: Double charge after a lost confirmation')
    expect(JSON.stringify(issue.description)).toContain(trace.steps[0]!.text)
    expect(issue.marker).toEqual({ pageId: PAGE, tests: [{ id: 'r1', title: 'Double charge after a lost confirmation', requirement: 'oneCharge', status: 'FAILING', lastRun: '2026-12-16T15:00:00.000Z' }] })
    expect(issue.links).toEqual([`https://example.atlassian.net/wiki/pages/viewpage.action?pageId=${PAGE}`])
    expect(await s.kv.get(keys.issueIndex(issue.id))).toEqual({ pageId: PAGE, regIds: ['r1'] })
  })

  it('adds to an existing issue, keeping the tests it already carries for this page', async () => {
    await s.r.createRegression(user, req({ jira: { issueKey: 'CP-7' } }))
    const res = await s.r.createRegression(user, req({ title: 'Second', jira: { issueKey: 'CP-7' } }))
    expect(res).toMatchObject({ ok: true, jira: 'ATTACHED' })
    expect(s.jira.issues.get('CP-7')!.marker!.tests.map((t) => t.id)).toEqual(['r1', 'r2'])
    expect(await s.kv.get(keys.issueIndex('10007'))).toEqual({ pageId: PAGE, regIds: ['r1', 'r2'] })
  })

  it('keeps the test in Confluence and says so when Jira fails, is missing, or the issue is not found', async () => {
    s.jira.failWith('Jira answered 403')
    expect(await s.r.createRegression(user, req({ jira: { projectId: '10000', issueTypeId: '10002' } }))).toMatchObject({
      ok: true,
      jira: 'FAILED',
      detail: 'The test is saved in Confluence. Jira did not take it: Jira answered 403',
    })
    s.jira.failWith(null)
    expect(await s.r.createRegression(user, req({ jira: { issueKey: 'CP-404' } }))).toMatchObject({
      ok: true,
      jira: 'FAILED',
      detail: 'The test is saved in Confluence. Jira did not take it: issue CP-404 does not exist, or you cannot see it',
    })
    const noJira = setup({ jira: false })
    await noJira.store(v0)
    expect(await noJira.r.createRegression(user, req({ jira: { issueKey: 'CP-7' } }))).toMatchObject({
      ok: true,
      jira: 'FAILED',
      detail: 'The test is saved in Confluence. Jira did not take it: Jira is not connected to this site',
    })
    expect(await s.kv.get(keys.regression(PAGE, 'r1'))).toBeDefined()
    expect(await s.kv.get(keys.regression(PAGE, 'r2'))).toBeDefined()
  })

  // Coord, 18 Dec: a project with a mandatory custom field refuses the new issue; the test stays in Confluence and the
  // reason Jira gave is said in words.
  it('keeps the test in Confluence and names the field when Jira refuses the new issue', async () => {
    s.jira.failWith('Jira answered 400 to creating the issue: Customer is required.')
    expect(await s.r.createRegression(user, req({ jira: { projectId: '10000', issueTypeId: '10002' } }))).toMatchObject({
      ok: true,
      jira: 'FAILED',
      detail: 'The test is saved in Confluence. Jira did not take it: Jira answered 400 to creating the issue: Customer is required.',
    })
    expect(await s.kv.get(keys.regression(PAGE, 'r1'))).toBeDefined()
  })

  it('refuses an issue that already carries tests of another page', async () => {
    s.jira.issues.get('CP-7')!.marker = { pageId: '2002', tests: [] }
    expect(await s.r.createRegression(user, req({ jira: { issueKey: 'CP-7' } }))).toMatchObject({
      ok: true,
      jira: 'FAILED',
      detail: 'The test is saved in Confluence. Jira did not take it: issue CP-7 already carries tests of another design page',
    })
  })

  it('stores nothing for an execution that no longer breaks the design, a page the user cannot edit or read, or bad input', async () => {
    await s.store(fixed)
    expect(await s.r.createRegression(user, req())).toMatchObject({ ok: false, reason: 'NOT_REPRODUCED' })
    await s.store(v0)
    s.pages.set(PAGE, { title: 'Payment retry', version: 3, canEdit: false })
    expect(await s.r.createRegression(user, req())).toMatchObject({ ok: false, reason: 'READ_ONLY' })
    s.pages.delete(PAGE)
    expect(await s.r.createRegression(user, req())).toMatchObject({ ok: false, reason: 'NOT_VISIBLE' })
    s.pages.set(PAGE, { title: 'Payment retry', version: 3, canEdit: true })
    for (const bad of [req({ title: '' }), req({ schedule: 'x' }), req({ pageId: 'abc' }), req({ jira: { issueKey: 'not a key' } }), req({ jira: { projectId: 'x', issueTypeId: '1' } })]) {
      expect(await s.r.createRegression(user, bad as never)).toMatchObject({ ok: false, reason: 'INVALID' })
    }
    expect(await s.kv.get(keys.regression(PAGE, 'r1'))).toBeUndefined()
  })

  it("records a sample page's new issue in the sample ledger, so removing the sample deletes it", async () => {
    await s.kv.set<SampleLedger>(keys.sample, { pageIds: [PAGE], issueKeys: [], regressionIds: [], commentIds: [] })
    await s.r.createRegression(user, req({ jira: { projectId: '10000', issueTypeId: '10002' } }))
    await s.r.createRegression(user, req({ jira: { issueKey: 'CP-7' } }))
    expect((await s.kv.get<SampleLedger>(keys.sample))!.issueKeys).toEqual(['CP-100'])
  })

  // Seen on the demo site 17 Dec: removing the sample said '0 regression tests' after one was saved on its page.
  it("records a test saved on the sample's page in the sample ledger", async () => {
    await s.kv.set<SampleLedger>(keys.sample, { pageIds: [PAGE], issueKeys: [], regressionIds: [], commentIds: [] })
    await s.r.createRegression(user, req())
    expect((await s.kv.get<SampleLedger>(keys.sample))!.regressionIds).toEqual(['r1'])
    await s.kv.delete(keys.sample)
    await s.r.createRegression(user, req())
    expect(await s.kv.get(keys.sample)).toBeUndefined()
  })

  // Review finding #5: the issue goes into the ledger as soon as it exists, so a later failure does not leave it behind.
  it('records the new issue in the sample ledger even when a later Jira step fails', async () => {
    await s.kv.set<SampleLedger>(keys.sample, { pageIds: [PAGE], issueKeys: [], regressionIds: [], commentIds: [] })
    s.jira.failWith('Jira answered 500', 'getMarker')
    const res = await s.r.createRegression(user, req({ jira: { projectId: '10000', issueTypeId: '10002' } }))
    expect(res).toMatchObject({ ok: true, jira: 'FAILED' })
    expect((await s.kv.get<SampleLedger>(keys.sample))!.issueKeys).toEqual(['CP-100'])
  })
})

describe('rerunRegressions and the issue marker', () => {
  it('reads GUARDED after the fix and FAILING after it is undone, in KVS and on the issue', async () => {
    await s.r.createRegression(user, req({ jira: { projectId: '10000', issueTypeId: '10002' } }))
    await s.store(fixed)
    expect(await s.r.rerunRegressions(user, { pageId: PAGE })).toMatchObject({ ok: true, regressions: [{ id: 'r1', status: 'GUARDED' }] })
    expect(s.jira.issues.get('CP-100')!.marker!.tests[0]!.status).toBe('GUARDED')
    await s.store(v0)
    await s.r.rerunRegressions(user, { pageId: PAGE })
    expect(s.jira.issues.get('CP-100')!.marker!.tests[0]!.status).toBe('FAILING')
  })

  it('updates KVS even when the issue cannot be written, and says the issue is behind', async () => {
    await s.r.createRegression(user, req({ jira: { projectId: '10000', issueTypeId: '10002' } }))
    await s.store(fixed)
    s.jira.failWith('Jira answered 500')
    expect(await s.r.rerunRegressions(user, { pageId: PAGE })).toMatchObject({ ok: true, regressions: [{ status: 'GUARDED' }], jiraBehind: ['CP-100'] })
    expect(await s.kv.get(keys.regression(PAGE, 'r1'))).toMatchObject({ status: 'GUARDED' })
  })

  // Review finding #1: a check stored for another model gives no RESHAPED or GUARDED.
  it('does not lean on a check computed for another model', async () => {
    await s.r.createRegression(user, req())
    await s.kv.set<ModelRecord>(keys.model(PAGE), { model: fixed, pageVersion: 3, revision: 2, updatedAt: 'y', updatedBy: 'acc-0' })
    const res = await s.r.rerunRegressions(user, { pageId: PAGE })
    expect(res).toMatchObject({ ok: true, regressions: [{ status: 'UNKNOWN', statusDetail: 'not checked since the last save' }] })
  })

  // Coord, 17 Dec: replay stops at a state where a requirement predicate raises a range error (DIVERGED), and the check
  // is UNKNOWN for that requirement, so the test reads UNKNOWN, never GUARDED.
  it('reads UNKNOWN when the schedule runs into a state where a requirement cannot be evaluated', async () => {
    const overflow = model({
      params: [param('big', Number.MAX_SAFE_INTEGER)],
      vars: [variable('x', 'a', int(0, 1), 0), variable('y', 'a', int(0, 1), 0)],
      transitions: [
        trans('first', 'a', { on: 'internal' }, eq(v('x'), lit(0)), [{ set: 'x', to: lit(1) }]),
        trans('second', 'a', { on: 'internal' }, eq(v('x'), lit(1)), [{ set: 'y', to: lit(1) }]),
      ],
      requirements: [safety('safeSum', le(add(p('big'), v('x')), p('big'))), safety('yStays', eq(v('y'), lit(0)))],
    })
    await s.store(overflow)
    const steps = [
      { kind: 'act' as const, actor: 'a', transition: 'first' },
      { kind: 'act' as const, actor: 'a', transition: 'second' },
    ]
    await s.kv.set<Regression>(keys.regression(PAGE, 'rx'), {
      id: 'rx', pageId: PAGE, title: 'y changes', requirement: 'yStays', schedule: steps, recordedModelHash: 'h', recordedPageVersion: 3, status: 'FAILING', lastRun: 'x',
    })
    const res = await s.r.rerunRegressions(user, { pageId: PAGE })
    expect(res.ok && res.regressions.map((g) => g.status)).toEqual(['UNKNOWN'])
  })

  it('needs a page the user can read', async () => {
    s.pages.delete(PAGE)
    expect(await s.r.rerunRegressions(user, { pageId: PAGE })).toMatchObject({ ok: false, reason: 'NOT_VISIBLE' })
  })
})

// Coord ruling 17 Dec, finding A: the same hash with a card back to draft is not the model a test was replayed on.
describe('freshness includes draft status', () => {
  it('a rerun on a model with a draft card never reads GUARDED, and marks lastRunModelHash as draft', async () => {
    await s.r.createRegression(user, req())
    const draft = structuredClone(fixed)
    draft.transitions[0]!.status = 'draft'
    await s.store(draft)
    const res = await s.r.rerunRegressions(user, { pageId: PAGE })
    if (!res.ok) throw new Error(res.detail)
    expect(res.regressions[0]!.status).not.toBe('GUARDED')
    expect(res.regressions[0]!.lastRunModelHash).toBe(`${engine.hashModel(draft)}:draft`)
  })

  it('a GUARDED test reads UNKNOWN on the panel once a card went back to draft (same hash)', async () => {
    await s.r.createRegression(user, req({ jira: { projectId: '10000', issueTypeId: '10002' } }))
    await s.store(fixed)
    await s.r.rerunRegressions(user, { pageId: PAGE })
    const rec = (await s.kv.get<ModelRecord>(keys.model(PAGE)))!
    rec.model.transitions[0]!.status = 'draft'
    await s.kv.set(keys.model(PAGE), rec)
    expect(await s.r.regressionsForIssue(user, { issueKey: 'CP-100' })).toMatchObject({
      access: 'OK', designStatus: 'UNKNOWN', regressions: [{ status: 'UNKNOWN', statusDetail: 'not checked since the last save' }],
    })
  })
})

// Coord ruling 17 Dec, finding B (contract section 8): on the panel, a design whose page lost a sentence it relies on
// never reads HOLDS, and its tests never read GUARDED.
describe('the panel when a sentence the design relies on changed', () => {
  it('gives HOLDS as UNKNOWN and GUARDED as UNKNOWN with the reason', async () => {
    await s.r.createRegression(user, req({ jira: { projectId: '10000', issueTypeId: '10002' } }))
    await s.store(fixed)
    await s.r.rerunRegressions(user, { pageId: PAGE })
    expect(await s.r.regressionsForIssue(user, { issueKey: 'CP-100' })).toMatchObject({ designStatus: 'HOLDS', regressions: [{ status: 'GUARDED' }] })
    const quote = fixed.transitions.flatMap((t) => t.source ?? [])[0]!.quote
    s.setText(pageText.replace(quote, 'something else entirely'))
    expect(await s.r.regressionsForIssue(user, { issueKey: 'CP-100' })).toMatchObject({
      access: 'OK', designStatus: 'UNKNOWN', regressions: [{ status: 'UNKNOWN', statusDetail: 'a sentence this design relies on changed on the page' }],
    })
  })

  it('keeps a violated design VIOLATED and a failing test FAILING (5.2)', async () => {
    await s.r.createRegression(user, req({ jira: { projectId: '10000', issueTypeId: '10002' } }))
    s.setText(pageText.replace(v0.transitions.flatMap((t) => t.source ?? [])[0]!.quote, 'something else entirely'))
    expect(await s.r.regressionsForIssue(user, { issueKey: 'CP-100' })).toMatchObject({ designStatus: 'VIOLATED', regressions: [{ status: 'FAILING' }] })
  })

  it('names no HOLDS or GUARDED when the page text cannot be read just now', async () => {
    await s.r.createRegression(user, req({ jira: { projectId: '10000', issueTypeId: '10002' } }))
    await s.store(fixed)
    await s.r.rerunRegressions(user, { pageId: PAGE })
    s.setText(null)
    expect(await s.r.regressionsForIssue(user, { issueKey: 'CP-100' })).toMatchObject({
      designStatus: 'UNKNOWN', regressions: [{ status: 'UNKNOWN', statusDetail: 'the page text could not be read just now' }],
    })
  })
})

// Coord minors, 17 Dec.
describe('the issue marker and index', () => {
  it('links the test to the issue in Confluence only after the marker is on the issue', async () => {
    s.jira.failWith('Jira answered 500', 'setMarker')
    expect(await s.r.createRegression(user, req({ jira: { projectId: '10000', issueTypeId: '10002' } }))).toMatchObject({ ok: true, jira: 'FAILED' })
    expect((await s.kv.get<Regression>(keys.regression(PAGE, 'r1')))!.issueKey).toBeUndefined()
  })

  it('syncMarkers puts back a missing issue index', async () => {
    await s.r.createRegression(user, req({ jira: { projectId: '10000', issueTypeId: '10002' } }))
    const issue = s.jira.issues.get('CP-100')!
    await s.kv.delete(keys.issueIndex(issue.id))
    await s.r.rerunRegressions(user, { pageId: PAGE })
    expect(await s.kv.get(keys.issueIndex(issue.id))).toEqual({ pageId: PAGE, regIds: ['r1'] })
    expect((await s.r.regressionsForIssue(user, { issueKey: 'CP-100' })).access).toBe('OK')
  })
})

describe('regressionsForIssue', () => {
  it('gives the full tests to someone who can read the page, and only the marker to someone who cannot', async () => {
    await s.r.createRegression(user, req({ jira: { projectId: '10000', issueTypeId: '10002' } }))
    const full = await s.r.regressionsForIssue(user, { issueKey: 'CP-100' })
    expect(full).toMatchObject({ access: 'OK', pageId: PAGE, pageTitle: 'Payment retry', designStatus: 'VIOLATED', regressions: [{ id: 'r1', schedule }] })
    s.pages.delete(PAGE)
    expect(await s.r.regressionsForIssue(user, { issueKey: 'CP-100' })).toEqual({
      access: 'NOT_VISIBLE',
      regressions: [{ id: 'r1', title: 'Double charge after a lost confirmation', requirement: 'oneCharge', status: 'FAILING', lastRun: '2026-12-16T15:00:00.000Z' }],
    })
  })

  it('gives design status UNKNOWN on the panel when the stored check is for another model (finding #1)', async () => {
    await s.r.createRegression(user, req({ jira: { projectId: '10000', issueTypeId: '10002' } }))
    await s.kv.set<ModelRecord>(keys.model(PAGE), { model: fixed, pageVersion: 3, revision: 2, updatedAt: 'y', updatedBy: 'acc-0' })
    const view = await s.r.regressionsForIssue(user, { issueKey: 'CP-100' })
    expect(view).toMatchObject({ access: 'OK', designStatus: 'UNKNOWN', regressions: [{ id: 'r1', status: 'UNKNOWN', statusDetail: 'not checked since the last save' }] })
  })

  // Review finding #3: anyone who can edit the issue can rewrite its property, so the property is only a marker; the
  // tests and their statuses come from Confluence's store, through the issue index the app wrote.
  it('shows the stored status to someone who cannot read the page, whatever the property says', async () => {
    await s.r.createRegression(user, req({ jira: { projectId: '10000', issueTypeId: '10002' } }))
    const marker = s.jira.issues.get('CP-100')!.marker!
    marker.tests[0] = { ...marker.tests[0]!, status: 'GUARDED', title: 'Rewritten' }
    s.pages.delete(PAGE)
    expect(await s.r.regressionsForIssue(user, { issueKey: 'CP-100' })).toEqual({
      access: 'NOT_VISIBLE',
      regressions: [{ id: 'r1', title: 'Double charge after a lost confirmation', requirement: 'oneCharge', status: 'FAILING', lastRun: '2026-12-16T15:00:00.000Z' }],
    })
  })

  it('ignores a property pointed at another page, and a property on an issue the app never linked', async () => {
    await s.r.createRegression(user, req({ jira: { projectId: '10000', issueTypeId: '10002' } }))
    s.jira.issues.get('CP-100')!.marker!.pageId = '2002'
    expect(await s.r.regressionsForIssue(user, { issueKey: 'CP-100' })).toMatchObject({ access: 'OK', pageId: PAGE, regressions: [{ id: 'r1' }] })
    s.jira.issues.get('CP-7')!.marker = { pageId: PAGE, tests: [{ id: 'r1', title: 'x', requirement: 'oneCharge', status: 'GUARDED', lastRun: 'x' }] }
    expect(await s.r.regressionsForIssue(user, { issueKey: 'CP-7' })).toEqual({ access: 'NOT_FOUND', regressions: [] })
  })

  it('shows a stale status as UNKNOWN with its reason to someone who cannot read the page too', async () => {
    await s.r.createRegression(user, req({ jira: { projectId: '10000', issueTypeId: '10002' } }))
    await s.kv.set<ModelRecord>(keys.model(PAGE), { model: fixed, pageVersion: 3, revision: 2, updatedAt: 'y', updatedBy: 'acc-0' })
    s.pages.delete(PAGE)
    expect(await s.r.regressionsForIssue(user, { issueKey: 'CP-100' })).toMatchObject({
      access: 'NOT_VISIBLE',
      regressions: [{ id: 'r1', status: 'UNKNOWN', statusDetail: 'not checked since the last save' }],
    })
  })

  it('answers an issue with no marker, or no Jira, as having no tests', async () => {
    expect(await s.r.regressionsForIssue(user, { issueKey: 'CP-7' })).toEqual({ access: 'NOT_FOUND', regressions: [] })
    expect(await setup({ jira: false }).r.regressionsForIssue(user, { issueKey: 'CP-7' })).toEqual({ access: 'NOT_FOUND', regressions: [] })
  })
})

// Codex review, rulings (3), (8) and (9).
describe('review-fixes-4', () => {
  async function guardedOnIssue() {
    await s.r.createRegression(user, req({ jira: { projectId: '10000', issueTypeId: '10002' } }))
    await s.store(fixed)
    await s.r.rerunRegressions(user, { pageId: PAGE })
  }

  it('(3) the rerun response gives GUARDED as UNKNOWN when a sentence the design relies on changed', async () => {
    await guardedOnIssue()
    s.setText(pageText.replace(fixed.transitions.flatMap((t) => t.source ?? [])[0]!.quote, 'something else entirely'))
    const res = await s.r.rerunRegressions(user, { pageId: PAGE })
    expect(res).toMatchObject({ ok: true, regressions: [{ status: 'UNKNOWN', statusDetail: 'a sentence this design relies on changed on the page' }] })
  })

  it('(8) the panel shows no GUARDED to a viewer who cannot open the design page', async () => {
    await guardedOnIssue()
    s.pages.delete(PAGE)
    expect(await s.r.regressionsForIssue(user, { issueKey: 'CP-100' })).toMatchObject({
      access: 'NOT_VISIBLE',
      regressions: [{ status: 'UNKNOWN', statusDetail: 'you cannot open the design page, so it cannot be checked as current' }],
    })
  })

  it('(9) a rerun needs a user who can edit the page', async () => {
    await s.r.createRegression(user, req())
    s.pages.set(PAGE, { title: 'Payment retry', version: 3, canEdit: false })
    expect(await s.r.rerunRegressions(user, { pageId: PAGE })).toEqual({ ok: false, reason: 'READ_ONLY', detail: 'You cannot edit this page.' })
  })
})
