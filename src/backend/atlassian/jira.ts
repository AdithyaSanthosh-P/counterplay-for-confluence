/**
 * Jira as the calling user (T-113, and the sample's removal). Jira v3 REST, scopes read:jira-work and write:jira-work
 * (both declared): POST /rest/api/3/issue; GET and DELETE /rest/api/3/issue/{key}; GET and PUT
 * /rest/api/3/issue/{key}/properties/counterplay; POST /rest/api/3/issue/{key}/remotelink; GET /rest/api/3/project/search
 * ?action=create and GET /rest/api/3/issue/createmeta/{projectId}/issuetypes (shapes read on the demo site, 16 Dec 2026).
 * Every call throws on a refusal; with Jira not installed the request fails and callers keep the test in Confluence.
 */
import api, { route } from '@forge/api'
import type { RegressionMarker, RegressionSummary } from '../../contract'
import type { AdfNode } from '../../shared/anchor'

export const MARKER_KEY = 'counterplay'

const STATUSES = ['FAILING', 'GUARDED', 'RESHAPED', 'UNKNOWN']
const isStr = (x: unknown): x is string => typeof x === 'string' && x !== ''

export interface JiraProject {
  id: string
  key: string
  name: string
}

export interface JiraIssueType {
  id: string
  name: string
}

/** Projects the caller may create issues in, software projects first. */
export function projectsOf(body: unknown): JiraProject[] {
  const values = (body as { values?: unknown } | null)?.values
  if (!Array.isArray(values)) return []
  const ok = values.filter((v): v is { id: string; key: string; name?: unknown; projectTypeKey?: unknown } => !!v && isStr(v.id) && /^[0-9]+$/.test(v.id) && isStr(v.key))
  const software = (v: { projectTypeKey?: unknown }) => (v.projectTypeKey === 'software' ? 0 : 1)
  return [...ok].sort((a, b) => software(a) - software(b)).map((v) => ({ id: v.id, key: v.key, name: isStr(v.name) ? v.name : v.key }))
}

export function issueTypesOf(body: unknown): JiraIssueType[] {
  const types = (body as { issueTypes?: unknown } | null)?.issueTypes
  if (!Array.isArray(types)) return []
  return types.filter((t) => !!t && isStr(t.id) && isStr(t.name) && t.subtask !== true).map((t) => ({ id: t.id as string, name: t.name as string }))
}

/** The 'counterplay' property's value, only when it has the marker shape. */
export function markerOf(body: unknown): RegressionMarker | null {
  const v = (body as { value?: unknown } | null)?.value as { pageId?: unknown; tests?: unknown } | undefined
  if (!v || typeof v !== 'object' || !isStr(v.pageId) || !Array.isArray(v.tests)) return null
  const tests = v.tests.filter(
    (t): t is RegressionSummary => !!t && isStr(t.id) && typeof t.title === 'string' && typeof t.requirement === 'string' && STATUSES.includes(t.status) && typeof t.lastRun === 'string',
  )
  return { pageId: v.pageId, tests }
}

/** What Jira says it refused (v3 ErrorCollection: errorMessages and one message per field), joined; '' when none. */
export function jiraReasons(body: unknown): string {
  const b = (body && typeof body === 'object' ? body : {}) as { errorMessages?: unknown; errors?: unknown }
  const general = Array.isArray(b.errorMessages) ? b.errorMessages.filter(isStr) : []
  const fields = b.errors && typeof b.errors === 'object' ? Object.values(b.errors as Record<string, unknown>).filter(isStr) : []
  return [...general, ...fields].join('; ')
}

const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' }

export function jiraIssues() {
  const jira = (path: ReturnType<typeof route>, init?: { method?: string; body?: string; headers?: Record<string, string> }) =>
    api.asUser().requestJira(path, { headers: { Accept: 'application/json' }, ...init })
  const fail = (what: string, status: number) => new Error(`Jira answered ${status} to ${what}`)
  return {
    async deleteIssue(issueKey: string): Promise<void> {
      const res = await jira(route`/rest/api/3/issue/${issueKey}`, { method: 'DELETE' })
      if (res.status === 404) throw Object.assign(new Error(`Issue ${issueKey} is already gone`), { code: 'NOT_FOUND' })
      if (!res.ok) throw fail('the delete', res.status)
    },
    async createIssue(projectId: string, issueTypeId: string, summary: string, description: AdfNode) {
      const res = await jira(route`/rest/api/3/issue`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ fields: { project: { id: projectId }, issuetype: { id: issueTypeId }, summary, description } }),
      })
      if (!res.ok) {
        // A mandatory custom field, for example, refuses the create: say which, as Jira words it.
        const why = jiraReasons(await res.json().catch(() => null))
        throw new Error(`Jira answered ${res.status} to creating the issue${why ? `: ${why}` : ''}`)
      }
      const j = (await res.json()) as { id: string; key: string }
      return { id: j.id, key: j.key }
    },
    async issueByKey(key: string) {
      const res = await jira(route`/rest/api/3/issue/${key}?fields=summary`)
      if (res.status === 404 || res.status === 403) return null
      if (!res.ok) throw fail('reading the issue', res.status)
      const j = (await res.json()) as { id: string; key: string }
      return { id: j.id, key: j.key }
    },
    async getMarker(key: string) {
      const res = await jira(route`/rest/api/3/issue/${key}/properties/${MARKER_KEY}`)
      if (res.status === 404) return null
      if (!res.ok) throw fail('reading the issue property', res.status)
      return markerOf(await res.json())
    },
    async setMarker(key: string, marker: RegressionMarker) {
      const res = await jira(route`/rest/api/3/issue/${key}/properties/${MARKER_KEY}`, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(marker) })
      if (!res.ok) throw fail('writing the issue property', res.status)
    },
    /** DELETE /rest/api/3/issue/{key}/properties/counterplay (write:jira-work); 404 means it is already gone. */
    async deleteMarker(key: string) {
      const res = await jira(route`/rest/api/3/issue/${key}/properties/${MARKER_KEY}`, { method: 'DELETE' })
      if (res.status === 404) throw Object.assign(new Error(`The property on ${key} is already gone`), { code: 'NOT_FOUND' })
      if (!res.ok) throw fail('removing the issue property', res.status)
    },
    async addRemoteLink(key: string, url: string, title: string) {
      const res = await jira(route`/rest/api/3/issue/${key}/remotelink`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ object: { url, title } }) })
      if (!res.ok) throw fail('linking the page', res.status)
    },
    async projects(): Promise<JiraProject[]> {
      const res = await jira(route`/rest/api/3/project/search?action=create&maxResults=50`)
      if (!res.ok) throw fail('listing projects', res.status)
      return projectsOf(await res.json())
    },
    async issueTypes(projectId: string): Promise<JiraIssueType[]> {
      const res = await jira(route`/rest/api/3/issue/createmeta/${projectId}/issuetypes`)
      if (!res.ok) throw fail('listing issue types', res.status)
      return issueTypesOf(await res.json())
    },
  }
}
