/**
 * The data layer inside Forge: `invoke` to the resolvers named in src/contract/api.ts.
 * The resolvers are written by L1 (T-110 to T-115) and their payloads freeze with T-110, so the
 * request and response shapes here follow api.ts as drafted. The engine runs in a Web Worker
 * (T-126). It never makes up a result.
 */
import { RESOLVERS } from '@contract'
import type { PinExecutionResponse, GetJobResponse, StartDeepCheckResponse, CreateRegressionResponse, JiraTargetsResponse, RerunRegressionsResponse, DiscardProposalResponse, PatternInfo, StartFromPatternResponse, AuditPage, LoadSampleResponse, RemoveSampleResponse, Review, ReviewSummary, SamplePreview, SaveModelResponse, SaveSettingsResponse, SettingsResponse } from '@contract'
import { createEngineCompute } from '../engine/compute'
import { workerForcedOff } from '../engine/switch'
import { adfToPage } from '../lib/doc'
import type { ForgeContext } from '../forge/context'
import { DataError } from './types'
import type { Capabilities, Compute, DataLayer, RegressionsView } from './types'

type Invoke = <T>(name: string, payload?: Record<string, unknown>) => Promise<T>

async function bridge() {
  return import('@forge/bridge')
}

const invoke: Invoke = async (name, payload) => {
  const { invoke: call } = await bridge()
  return (await call(name, payload)) as never
}

const notYet = (op: string) => () => Promise.reject(new DataError(`The checker (${op}) is not available in this build yet.`, 'CP-NO-ENGINE'))

export function createForgeData(_ctx: ForgeContext): DataLayer {
  // The engine runs in the browser in a worker (ADR-003, ADR-011); anything stored is recomputed by the backend.
  const compute: Compute = createEngineCompute({ forceMainThread: workerForcedOff() })
  return {
    mode: 'forge',
    viewerId: _ctx.accountId,
    compute,

    async capabilities(): Promise<Capabilities> {
      let rovoEnabled = false
      try {
        rovoEnabled = await (await bridge()).rovo.isEnabled()
      } catch {
        // No Rovo on this site or in this product: the agent button stays hidden.
      }
      const res = await invoke<SettingsResponse>(RESOLVERS.getSettings).catch(() => null)
      // A non-admin cannot read settings; that says nothing about whether they are configured, so do not warn them.
      return { rovoEnabled, jiraConnected: true, configured: res?.ok ? Boolean(res.settings.jiraProjectId) : true }
    },

    getSettings: () => invoke<SettingsResponse>(RESOLVERS.getSettings),
    saveSettings: (settings) => invoke<SaveSettingsResponse>(RESOLVERS.saveSettings, { settings }),
    getAudit: (pageId) => invoke<AuditPage>(RESOLVERS.getAudit, { pageId }),
    previewSample: () => invoke<SamplePreview>(RESOLVERS.previewSample),
    removeSample: () => invoke<RemoveSampleResponse>(RESOLVERS.removeSample),
    listReviews: () => invoke<ReviewSummary[]>(RESOLVERS.listReviews),
    getReview: (pageId) => invoke<Review>(RESOLVERS.getReview, { pageId }),
    discardProposal: (req) => invoke<DiscardProposalResponse>(RESOLVERS.discardProposal, { ...req }),
    saveModel: (req) => invoke<SaveModelResponse>(RESOLVERS.saveModel, { ...req }),

    async getPage(pageId) {
      const { requestConfluence } = await bridge()
      const res = await requestConfluence(`/wiki/api/v2/pages/${encodeURIComponent(pageId)}?body-format=atlas_doc_format`)
      if (!res.ok) throw new DataError(`Could not read the page (${res.status}).`, `CP-HTTP-${res.status}`)
      const page = (await res.json()) as { body?: { atlas_doc_format?: { value?: string } } }
      const raw = page.body?.atlas_doc_format?.value
      return adfToPage(raw ? JSON.parse(raw) : { type: 'doc', content: [] })
    },

    listPatterns: () => invoke<PatternInfo[]>(RESOLVERS.listPatterns),
    startFromPattern: (pageId, patternId) => invoke<StartFromPatternResponse>(RESOLVERS.startFromPattern, { pageId, patternId }),
    loadSample: () => invoke<LoadSampleResponse>(RESOLVERS.loadSample),
    async openReviewer(prompt) {
      const { rovo } = await bridge()
      await rovo.open({ type: 'forge', agentName: 'Counterplay design reviewer', agentKey: 'counterplay-reviewer', ...(prompt ? { prompt } : {}) })
    },
    async openPage(pageId) {
      const { router } = await bridge()
      // A site-relative link: Jira and Confluence share the site, and no site URL is hardcoded.
      await router.open(`/wiki/pages/viewpage.action?pageId=${encodeURIComponent(pageId)}`)
    },
    async openIssue(issueKey) {
      const { router } = await bridge()
      // Site-relative, as openPage: Jira's issue view on the same site.
      await router.open(`/browse/${encodeURIComponent(issueKey)}`)
    },
    startDeepCheck: (req) => invoke<StartDeepCheckResponse>(RESOLVERS.startDeepCheck, { ...req }),
    getJob: (jobId) => invoke<GetJobResponse>(RESOLVERS.getJob, { jobId }),
    createRegression: (req) => invoke<CreateRegressionResponse>(RESOLVERS.createRegression, { ...req }),
    pinExecution: (req) => invoke<PinExecutionResponse>(RESOLVERS.pinExecution, { ...req }),
    rerunRegressions: (pageId) => invoke<RerunRegressionsResponse>(RESOLVERS.rerunRegressions, { pageId }),
    listJiraTargets: (projectId) => invoke<JiraTargetsResponse>(RESOLVERS.listJiraTargets, projectId ? { projectId } : {}),
    listRegressions: (where) => invoke<RegressionsView>(RESOLVERS.listRegressions, where),
  }
}
