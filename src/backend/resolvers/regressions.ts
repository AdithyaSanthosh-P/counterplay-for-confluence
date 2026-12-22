/**
 * Regression tests (T-113). A test is a counterexample's schedule saved beside the design; it is stored in Confluence
 * (KVS) first, and a Jira issue, created or existing, carries the 'counterplay' marker with titles and statuses only.
 * Any Jira failure, including Jira not being installed, keeps the test in Confluence and says so. Statuses come from
 * the engine's replay on the design as it is now (regressionOutcome): no verdict comes from anywhere else. A reader
 * compares each stored status with the stored model's hash and shows UNKNOWN on a mismatch (review finding #1).
 */
import type {
  AuditEntry,
  CheckResult,
  CreateRegressionRequest,
  CreateRegressionResponse,
  Engine,
  IssueRequest,
  Regression,
  RegressionMarker,
  RegressionSummary,
  RegressionsView,
  RerunRegressionsResponse,
  SampleLedger,
  Schedule,
} from '../../contract'
import type { AdfNode } from '../../shared/anchor'
import { isPageId, keys, type ModelRecord } from '../store/keys'
import { listAll, type KvStore } from '../store/kv'
import {
  afterRun,
  asOf,
  checkFor,
  designStatusOf,
  freshKey,
  freshnessOf,
  onStalePage,
  regressionOutcome,
  staleDesignStatus,
  staleness,
  type Caller,
  type PageInfo,
  type Replayed,
} from './review'

export type { RegressionMarker }

/** Jira as the calling user; every method throws on a refusal or a failure. */
export interface JiraClient {
  createIssue(projectId: string, issueTypeId: string, summary: string, description: AdfNode): Promise<{ id: string; key: string }>
  /** Null when the issue does not exist or the caller cannot see it. */
  issueByKey(key: string): Promise<{ id: string; key: string } | null>
  getMarker(key: string): Promise<RegressionMarker | null>
  setMarker(key: string, marker: RegressionMarker): Promise<void>
  addRemoteLink(key: string, url: string, title: string): Promise<void>
}

export interface RegressionDeps {
  kv: KvStore
  engine: Pick<Engine, 'replay' | 'hashModel'>
  pageInfo(pageId: string): Promise<PageInfo | null>
  /** The page's plain text as the caller sees it (src/shared/anchor.ts), or null when it cannot be read. */
  pageText(pageId: string): Promise<string | null>
  /** Null when Jira is not installed on this site. */
  jira: JiraClient | null
  /** The page's address for the issue's link back, or null when the site address is unknown. */
  pageUrl(pageId: string): string | null
  now(): string
  newId(): string
}

interface IssueIndex {
  pageId: string
  regIds: string[]
}

const NO_PAGE = 'you cannot open the design page, so it cannot be checked as current'

const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,9}$/
const NUMERIC = /^[0-9]{1,20}$/
const MAX_STEPS = 1000
const SAVED = 'The test is saved in Confluence. Jira did not take it: '

function invalid(req: CreateRegressionRequest): string | null {
  const r = req as unknown as Record<string, unknown>
  if (!isPageId(r.pageId)) return 'pageId must be a Confluence page id'
  if (typeof r.title !== 'string' || !r.title.trim() || r.title.length > 200) return 'title must be 1 to 200 characters'
  if (typeof r.requirement !== 'string' || !r.requirement) return 'requirement must be a requirement id'
  if (!Array.isArray(r.schedule) || r.schedule.length === 0 || r.schedule.length > MAX_STEPS) return `schedule must be 1 to ${MAX_STEPS} steps`
  const j = r.jira as Record<string, unknown> | undefined
  if (j !== undefined) {
    if (!j || typeof j !== 'object') return 'jira must be an object'
    if ('issueKey' in j) {
      if (typeof j.issueKey !== 'string' || !ISSUE_KEY.test(j.issueKey)) return 'issueKey must be a Jira issue key such as CP-12'
    } else if (!(typeof j.projectId === 'string' && NUMERIC.test(j.projectId) && typeof j.issueTypeId === 'string' && NUMERIC.test(j.issueTypeId))) {
      return 'jira needs a numeric projectId and issueTypeId, or an issueKey'
    }
  }
  return null
}

const summaryOf = (g: RegressionSummary): RegressionSummary => ({
  id: g.id,
  title: g.title,
  requirement: g.requirement,
  status: g.status,
  ...(g.statusDetail ? { statusDetail: g.statusDetail } : {}),
  lastRun: g.lastRun,
})

/** The issue description: what the test is, the executed steps' captions in order, and the link back. */
export function scenarioAdf(title: string, requirementLabel: string, captions: string[], pageUrl: string | null): AdfNode {
  const text = (t: string, marks?: unknown[]): AdfNode => ({ type: 'text', text: t, ...(marks ? { marks } : {}) }) as AdfNode
  return {
    type: 'doc',
    version: 1,
    content: [
      { type: 'paragraph', content: [text(`Counterplay saved this execution of the design as a regression test: "${title}". It breaks the requirement "${requirementLabel}".`)] },
      { type: 'orderedList', content: captions.map((c) => ({ type: 'listItem', content: [{ type: 'paragraph', content: [text(c)] }] })) },
      {
        type: 'paragraph',
        content: pageUrl
          ? [text('The design and its review: '), text('open the page', [{ type: 'link', attrs: { href: pageUrl } }]), text('. The panel on this issue shows the current status.')]
          : [text('The panel on this issue shows the current status.')],
      },
    ],
  } as AdfNode
}

export function createRegressionResolvers(d: RegressionDeps) {
  const regressionsOf = async (pageId: string) => (await listAll<Regression>(d.kv, keys.regressionPrefix(pageId))).map((x) => x.value)

  function replay(rec: ModelRecord, schedule: Schedule, requirement: string): { status: Replayed; captions: string[] } {
    try {
      const r = d.engine.replay(rec.model, schedule, requirement)
      return { status: r.status, captions: (r.steps ?? []).map((s) => s.text) }
    } catch {
      return { status: 'ERROR', captions: [] }
    }
  }

  /** Writes each issue's marker from the page's tests; returns the issue keys whose marker could not be written. */
  async function syncMarkers(pageId: string, regs: Regression[]): Promise<string[]> {
    const behind: string[] = []
    const byIssue = new Map<string, Regression[]>()
    for (const g of regs) if (g.issueKey) byIssue.set(g.issueKey, [...(byIssue.get(g.issueKey) ?? []), g])
    for (const [key, tests] of byIssue) {
      try {
        if (!d.jira) throw new Error('Jira is not connected to this site')
        await d.jira.setMarker(key, { pageId, tests: tests.map(summaryOf) })
      } catch {
        behind.push(key)
      }
      // The panel finds the page through the issue index; put it back if it went missing (coord minor, 17 Dec).
      const issueId = tests.find((g) => g.issueId)?.issueId
      if (issueId && !(await d.kv.get<IssueIndex>(keys.issueIndex(issueId)))) {
        await d.kv.set<IssueIndex>(keys.issueIndex(issueId), { pageId, regIds: tests.map((g) => g.id) })
      }
    }
    return behind
  }

  async function toJira(g: Regression, target: NonNullable<CreateRegressionRequest['jira']>, captions: string[]) {
    if (!d.jira) throw new Error('Jira is not connected to this site')
    const jira = d.jira
    let issue: { id: string; key: string }
    let made = false
    if ('issueKey' in target) {
      const found = await jira.issueByKey(target.issueKey)
      if (!found) throw new Error(`issue ${target.issueKey} does not exist, or you cannot see it`)
      issue = found
    } else {
      const rec = await d.kv.get<ModelRecord>(keys.model(g.pageId))
      const label = rec?.model.requirements.find((r) => r.id === g.requirement)?.label ?? g.requirement
      issue = await jira.createIssue(target.projectId, target.issueTypeId, `Counterplay regression: ${g.title}`, scenarioAdf(g.title, label, captions, d.pageUrl(g.pageId)))
      made = true
      // The sample's removal deletes exactly its ledger, so an issue made for the sample page goes into it at once,
      // before any later step can fail (review finding #5).
      const ledger = await d.kv.get<SampleLedger>(keys.sample)
      if (ledger?.pageIds.includes(g.pageId)) await d.kv.set<SampleLedger>(keys.sample, { ...ledger, issueKeys: [...ledger.issueKeys, issue.key] })
    }
    const marker = await jira.getMarker(issue.key)
    if (marker && marker.pageId !== g.pageId) throw new Error(`issue ${issue.key} already carries tests of another design page`)
    const linked: Regression = { ...g, issueId: issue.id, issueKey: issue.key }
    // The marker first: when Jira refuses it, the test stays unlinked rather than pointing at an issue that knows nothing of it.
    await jira.setMarker(issue.key, { pageId: g.pageId, tests: [...(marker?.tests ?? []).filter((t) => t.id !== g.id).map(summaryOf), summaryOf(linked)] })
    await d.kv.set(keys.regression(g.pageId, g.id), linked)
    const index = (await d.kv.get<IssueIndex>(keys.issueIndex(issue.id))) ?? { pageId: g.pageId, regIds: [] }
    await d.kv.set<IssueIndex>(keys.issueIndex(issue.id), { pageId: g.pageId, regIds: [...index.regIds.filter((x) => x !== g.id), g.id] })
    const url = d.pageUrl(g.pageId)
    if (url && !marker) await jira.addRemoteLink(issue.key, url, 'Counterplay design review')
    return { linked, made }
  }

  return {
    async createRegression(caller: Caller, req: CreateRegressionRequest): Promise<CreateRegressionResponse> {
      const bad = invalid(req)
      if (bad) return { ok: false, reason: 'INVALID', detail: bad }
      const page = await d.pageInfo(req.pageId)
      if (!page) return { ok: false, reason: 'NOT_VISIBLE', detail: 'You cannot read this page.' }
      if (!page.canEdit) return { ok: false, reason: 'READ_ONLY', detail: 'You cannot edit this page, so you cannot save tests for it.' }
      const rec = await d.kv.get<ModelRecord>(keys.model(req.pageId))
      if (!rec) return { ok: false, reason: 'NOT_FOUND', detail: 'This page has no review yet.' }
      const run = replay(rec, req.schedule, req.requirement)
      if (run.status !== 'REPRODUCED') {
        return { ok: false, reason: 'NOT_REPRODUCED', detail: 'This execution does not break the requirement on the design as it is now, so there is nothing to save.' }
      }
      const at = d.now()
      const g: Regression = {
        id: d.newId(),
        pageId: req.pageId,
        title: req.title.trim(),
        requirement: req.requirement,
        schedule: req.schedule,
        recordedModelHash: d.engine.hashModel(rec.model),
        recordedPageVersion: rec.pageVersion,
        status: 'FAILING',
        lastRun: at,
        lastRunModelHash: freshKey(freshnessOf(d.engine, rec.model)),
      }
      await d.kv.set(keys.regression(req.pageId, g.id), g)
      // A test on the sample's page is listed in its ledger, so removing the sample reports it (seen on the demo site).
      const ledger = await d.kv.get<SampleLedger>(keys.sample)
      if (ledger?.pageIds.includes(req.pageId)) await d.kv.set<SampleLedger>(keys.sample, { ...ledger, regressionIds: [...ledger.regressionIds, g.id] })
      await d.kv.set<AuditEntry>(keys.audit(req.pageId, at, caller.accountId), { at, accountId: caller.accountId, action: 'createRegression', cardIds: [] })
      if (!req.jira) return { ok: true, regression: g, jira: 'NONE' }
      try {
        const { linked, made } = await toJira(g, req.jira, run.captions)
        return { ok: true, regression: linked, jira: made ? 'CREATED' : 'ATTACHED' }
      } catch (e) {
        return { ok: true, regression: (await d.kv.get<Regression>(keys.regression(req.pageId, g.id))) ?? g, jira: 'FAILED', detail: SAVED + (e as Error).message }
      }
    },

    /** Replays every saved test on the design as it is now and updates KVS, then each issue's marker. */
    async rerunRegressions(_caller: Caller, req: { pageId: string }): Promise<RerunRegressionsResponse> {
      const page = isPageId(req.pageId) ? await d.pageInfo(req.pageId) : null
      if (!page) return { ok: false, reason: 'NOT_VISIBLE', detail: 'You cannot read this page.' }
      // A rerun writes the tests and the issue markers, so it is an editor's action, as in the UI (Codex 9).
      if (!page.canEdit) return { ok: false, reason: 'READ_ONLY', detail: 'You cannot edit this page.' }
      const rec = await d.kv.get<ModelRecord>(keys.model(req.pageId))
      const stored = await d.kv.get<CheckResult>(keys.result(req.pageId, 'check'))
      if (!rec || !stored) return { ok: false, reason: 'NOT_FOUND', detail: 'This page has no review yet.' }
      const at = d.now()
      const f = freshnessOf(d.engine, rec.model)
      const check = checkFor(stored, f)
      const regressions: Regression[] = []
      for (const g of await regressionsOf(req.pageId)) {
        const updated = afterRun(g, regressionOutcome(replay(rec, g.schedule, g.requirement).status, check, g.requirement), at, freshKey(f))
        await d.kv.set(keys.regression(req.pageId, g.id), updated)
        regressions.push(updated)
      }
      const behind = await syncMarkers(req.pageId, regressions)
      // The response follows section 8, as the save's does (Codex 3); KVS and the markers keep the replay's own status.
      const st = staleness(rec.model, await d.pageText(req.pageId))
      const shown = st.detail ? regressions.map((g) => onStalePage(g, st.detail)) : regressions
      return { ok: true, regressions: shown, ...(behind.length ? { jiraBehind: behind } : {}) }
    },

    /**
     * The Jira panel's view (review finding #3). The issue property is only the panel's marker: anyone who can edit the
     * issue can rewrite it, so nothing is read from it. The issue, looked up as the viewer, gives its id; the issue index
     * the app wrote in KVS gives the page; the tests and their statuses are the stored ones linked to that issue id.
     * Full tests after the page check, summaries otherwise.
     */
    async regressionsForIssue(_caller: Caller, req: IssueRequest): Promise<RegressionsView> {
      const none: RegressionsView = { access: 'NOT_FOUND', regressions: [] }
      if (!d.jira || typeof req.issueKey !== 'string' || !ISSUE_KEY.test(req.issueKey)) return none
      let issue: { id: string; key: string } | null
      try {
        issue = await d.jira.issueByKey(req.issueKey)
      } catch {
        issue = null
      }
      const index = issue ? await d.kv.get<IssueIndex>(keys.issueIndex(issue.id)) : undefined
      if (!issue || !index || !isPageId(index.pageId)) return none
      const rec = await d.kv.get<ModelRecord>(keys.model(index.pageId))
      const f = rec ? freshnessOf(d.engine, rec.model) : { hash: '', draft: false }
      const tests = (await regressionsOf(index.pageId)).filter((g) => g.issueId === issue.id).map((g) => asOf(g, f))
      const page = await d.pageInfo(index.pageId)
      // A viewer who cannot open the page cannot have it checked as current: Unknown, never a pass (Codex 8).
      if (!page) return { access: 'NOT_VISIBLE', regressions: tests.map((g) => summaryOf(onStalePage(g, NO_PAGE))) }
      const check = await d.kv.get<CheckResult>(keys.result(index.pageId, 'check'))
      const designStatus = rec ? designStatusOf(check, f) : 'NONE'
      if (!rec) return { access: 'OK', pageId: index.pageId, pageTitle: page.title, designStatus, regressions: tests }
      // Contract section 8 (coord ruling 17 Dec): a sentence the design relies on changed, or the text cannot be read now.
      const st = staleness(rec.model, await d.pageText(index.pageId))
      if (!st.detail) return { access: 'OK', pageId: index.pageId, pageTitle: page.title, designStatus, regressions: tests }
      const shown = tests.map((g) => onStalePage(g, st.detail))
      return { access: 'OK', pageId: index.pageId, pageTitle: page.title, designStatus: staleDesignStatus(designStatus), regressions: shown }
    },

    syncMarkers,
  }
}
