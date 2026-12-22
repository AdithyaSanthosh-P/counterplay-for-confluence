/**
 * Forge entry points (manifest.yml function handlers). Every verdict comes from the engine, computed here or in the
 * browser; nothing here accepts one from a client (the project rules). Each invocation gets fresh dependencies, so pages are
 * read as that user and cached only within the call.
 * Deep check: startDeepCheck and getJob push to and read the deep-check queue's jobs; the consumer runs them (T-115).
 * Sample: previewSample, loadSample and removeSample create and delete one page as the caller (T-112, T-013).
 * Regressions (T-113): createRegression, rerunRegressions and listRegressions by page or by Jira issue; listJiraTargets
 * for the project picker. Any Jira failure keeps the test in Confluence.
 * Settings: getSettings and saveSettings need a Confluence admin (isConfluenceAdmin, read on the demo site 17 Dec).
 */
import { randomUUID } from 'node:crypto'
import { Queue, type AsyncEvent } from '@forge/events'
import { getAppContext } from '@forge/api'
import Resolver from '@forge/resolver'
import type { CreateRegressionRequest, DiscardProposalRequest, DraftCardsInput, FindPolicyInput, JiraTargetsRequest, JiraTargetsResponse, PatternInfo, PinExecutionRequest, Settings } from '../contract'
import { RESOLVERS } from '../contract'
import { engine } from '../engine'
import { seedDesigns } from '../../models'
import { createActions } from './actions/actions'
import { listReviewsAction } from './actions/listReviews'
import { confluencePages, confluenceSpaces, inlineComments, isConfluenceAdmin, markReviewed } from './atlassian/confluence'
import { jiraIssues } from './atlassian/jira'
import { createDeepCheck, type DeepCheckQueue, type GetJobRequest, type StartDeepCheckRequest } from './consumer/deepCheck'
import { actionInput, callerOf, siteOf, withPageNote } from './forge-context'
import { BYLINE_MARKER, createByline } from './resolvers/byline'
import { createPinResolvers } from './resolvers/pins'
import { createRegressionResolvers } from './resolvers/regressions'
import { createReviewResolvers, type Caller, type Pattern } from './resolvers/review'
import { reviewMacroNode } from './sample/macro'
import { createSampleResolvers } from './sample/sample'
import { forgeKv } from './store/forge-kvs'

const now = () => new Date().toISOString()
const NO_USER = { error: 'No signed-in user in this request.' }

const patterns: Pattern[] = seedDesigns.map((d) => ({
  id: d.id,
  title: d.page.title,
  description: d.page.sections[0]?.paragraphs[0]?.[0] ?? '',
  model: d.failing,
}))

/** T-113: regression tests and their Jira issues, as the caller; site is the context's siteUrl, for the issue's link back. */
function regressions(site: string | null) {
  const pages = confluencePages()
  return createRegressionResolvers({
    kv: forgeKv,
    engine,
    pageInfo: pages.pageInfo,
    pageText: pages.pageText,
    jira: jiraIssues(),
    pageUrl: (pageId) => (site ? `${site}/wiki/pages/viewpage.action?pageId=${pageId}` : null),
    now,
    newId: randomUUID,
  })
}

function review(site: string | null = null) {
  const pages = confluencePages()
  return createReviewResolvers({
    kv: forgeKv,
    engine,
    pageInfo: pages.pageInfo,
    isAdmin: isConfluenceAdmin,
    pageText: pages.pageText,
    now,
    patterns,
    afterReplay: (pageId, regs) => regressions(site).syncMarkers(pageId, regs),
    markPage: (pageId) => markReviewed(pageId, BYLINE_MARKER),
  })
}

function sample(caller: Caller) {
  const pages = confluencePages()
  return createSampleResolvers({
    kv: forgeKv,
    confluence: confluenceSpaces(caller.accountId),
    jira: jiraIssues(),
    review: review(),
    pageInfo: pages.pageInfo,
    now,
    macroNode: () => {
      const app = getAppContext()
      return reviewMacroNode(app.appAri.appId, app.environmentAri.environmentId, randomUUID())
    },
  })
}

function actions() {
  const pages = confluencePages()
  return createActions({ kv: forgeKv, engine, pageInfo: pages.pageInfo, pageText: pages.pageText, now, ms: () => Date.now() })
}

// Queue and consumer per the async events API (@forge/events 2.x) and the consumer module page; CR-013, from l2's T-115.
const deepQueue = new Queue({ key: 'deep-check' })
const queue: DeepCheckQueue = { push: (ev) => deepQueue.push({ body: { ...ev.body } }) }
function deep(pageInfo: ReturnType<typeof confluencePages>['pageInfo']) {
  return createDeepCheck({ kv: forgeKv, engine, queue, pageInfo, now, newId: randomUUID })
}

const resolverDefs = new Resolver()
const withContext = <P>(run: (caller: Caller, payload: P, site: string | null) => Promise<unknown>) => async ({ payload, context }: { payload: P; context: unknown }) => {
  const caller = callerOf(context)
  return caller ? run(caller, payload, siteOf(context)) : NO_USER
}
const withCaller = <P>(run: (caller: Caller, payload: P) => Promise<unknown>) => async ({ payload, context }: { payload: P; context: unknown }) => {
  const caller = callerOf(context)
  return caller ? run(caller, payload) : NO_USER
}
resolverDefs.define(RESOLVERS.listReviews, withCaller((c) => review().listReviews(c)))
resolverDefs.define(RESOLVERS.getReview, withCaller((c, p: { pageId: string }) => review().getReview(c, p)))
resolverDefs.define(RESOLVERS.saveModel, withContext((c, p: Parameters<ReturnType<typeof review>['saveModel']>[1], site) => review(site).saveModel(c, p)))
resolverDefs.define(RESOLVERS.getAudit, withCaller((c, p: { pageId: string; cursor?: string }) => review().getAudit(c, p)))
// The Jira panel sends the issue key; the macro and the workspace send the page id.
resolverDefs.define(
  RESOLVERS.listRegressions,
  withContext((c, p: { pageId?: string; issueKey?: string }, site) =>
    typeof p?.issueKey === 'string' ? regressions(site).regressionsForIssue(c, { issueKey: p.issueKey }) : review().listRegressions(c, { pageId: p?.pageId ?? '' }),
  ),
)
resolverDefs.define(RESOLVERS.createRegression, withContext((c, p: CreateRegressionRequest, site) => regressions(site).createRegression(c, p)))
resolverDefs.define(RESOLVERS.rerunRegressions, withContext((c, p: { pageId: string }, site) => regressions(site).rerunRegressions(c, p)))
resolverDefs.define(
  RESOLVERS.listJiraTargets,
  withCaller(async (_c, p: JiraTargetsRequest): Promise<JiraTargetsResponse> => {
    const jira = jiraIssues()
    try {
      if (typeof p?.projectId === 'string') return /^[0-9]{1,20}$/.test(p.projectId) ? { ok: true, issueTypes: await jira.issueTypes(p.projectId) } : { ok: true, issueTypes: [] }
      return { ok: true, projects: await jira.projects() }
    } catch (e) {
      return { ok: false, reason: 'NO_JIRA', detail: `Jira could not be reached: ${(e as Error).message}` }
    }
  }),
)
resolverDefs.define(
  RESOLVERS.pinExecution,
  withCaller((c, p: PinExecutionRequest) => {
    const pages = confluencePages()
    return createPinResolvers({ kv: forgeKv, engine, pageInfo: pages.pageInfo, pageText: pages.pageText, comments: inlineComments }).pinExecution(c, p)
  }),
)
resolverDefs.define(RESOLVERS.listPatterns, withCaller(async (): Promise<PatternInfo[]> => review().listPatterns()))
resolverDefs.define(RESOLVERS.startFromPattern, withCaller((c, p: { pageId: string; patternId: string }) => review().startFromPattern(c, p)))
resolverDefs.define(RESOLVERS.discardProposal, withCaller((c, p: DiscardProposalRequest) => review().discardProposal(c, p)))
resolverDefs.define(RESOLVERS.previewSample, withCaller((c) => sample(c).previewSample(c)))
resolverDefs.define(RESOLVERS.loadSample, withCaller((c) => sample(c).loadSample(c)))
resolverDefs.define(RESOLVERS.removeSample, withCaller((c) => sample(c).removeSample(c)))
resolverDefs.define(RESOLVERS.getSettings, withCaller((c) => review().getSettings(c)))
resolverDefs.define(RESOLVERS.saveSettings, withCaller((c, p: { settings: Settings }) => review().saveSettings(c, p?.settings)))
resolverDefs.define(RESOLVERS.startDeepCheck, withCaller((c, p: StartDeepCheckRequest) => deep(confluencePages().pageInfo).startDeepCheck(c, p)))
resolverDefs.define(RESOLVERS.getJob, withCaller((c, p: GetJobRequest) => deep(confluencePages().pageInfo).getJob(c, p)))
export const resolver = resolverDefs.getDefinitions()

type ActionName = 'checkDesign' | 'findPolicy' | 'breakFix' | 'explainTrace' | 'listRegressions' | 'draftCards' | 'readPage'
const action = (name: ActionName) => async (payload: unknown, context: unknown) => {
  const caller = callerOf(context)
  if (!caller) return NO_USER
  const input = actionInput(payload)
  const a = actions()
  const out = await (name === 'draftCards'
    ? a.draftCards(input as DraftCardsInput, caller)
    : name === 'findPolicy'
      ? a.findPolicy(input as FindPolicyInput, caller)
      : a[name](input, caller))
  return withPageNote(input, out)
}
export const actCheck = action('checkDesign')
export const actPolicy = action('findPolicy')
export const actBreak = action('breakFix')
export const actExplain = action('explainTrace')
export const actList = action('listRegressions')
export const actDraft = action('draftCards')
export const actRead = action('readPage')
/** list-reviews: the same list as home, as the caller (coord ruling 16 Dec). */
export const actReviews = async (payload: unknown, context: unknown) => {
  const caller = callerOf(context)
  if (!caller) return NO_USER
  return listReviewsAction((c) => review().listReviews(c))(actionInput(payload), caller)
}

/** The consumer reads no page: it runs the job exactly as queued by a caller who could read the page (T-115). */
export const deepCheck = async (event: AsyncEvent) => {
  await deep(async () => null).consume(event)
}

/** T-207: the byline chip's title, computed as the viewer when the page renders (dynamicProperties). */
export const bylineProps = async (payload: unknown, context: unknown) => {
  if (!callerOf(context)) return { title: 'Counterplay' }
  const pages = confluencePages()
  return createByline({ kv: forgeKv, engine, pageInfo: pages.pageInfo, pageText: pages.pageText }).props(payload)
}
