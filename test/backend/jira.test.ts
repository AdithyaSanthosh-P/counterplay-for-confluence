import { describe, expect, it } from 'vitest'
import { issueTypesOf, jiraReasons, markerOf, projectsOf } from '../../src/backend/atlassian/jira'

// T-113: the shapes Jira answers with, read on the demo site on 16 Dec 2026 (GET /rest/api/3/project/search?action=create,
// GET /rest/api/3/issue/createmeta/{projectId}/issuetypes) and the Jira v3 entity property shape { key, value }.

describe('projectsOf', () => {
  it('keeps id, key and name of each project, software projects first', () => {
    expect(
      projectsOf({
        values: [
          { id: '10019', key: 'CLSD', name: 'Legal', projectTypeKey: 'service_desk' },
          { id: '10000', key: 'CP', name: 'Payments', projectTypeKey: 'software' },
          { id: 'x', key: 7 },
        ],
      }),
    ).toEqual([
      { id: '10000', key: 'CP', name: 'Payments' },
      { id: '10019', key: 'CLSD', name: 'Legal' },
    ])
    expect(projectsOf(null)).toEqual([])
  })
})

describe('issueTypesOf', () => {
  it('keeps the issue types that are not sub-tasks', () => {
    expect(issueTypesOf({ issueTypes: [{ id: '10002', name: 'Task', subtask: false }, { id: '10003', name: 'Sub-task', subtask: true }, { name: 'no id' }] })).toEqual([{ id: '10002', name: 'Task' }])
    expect(issueTypesOf({})).toEqual([])
  })
})

// A project with a mandatory custom field refuses the create with 400 and its reasons (Jira v3 ErrorCollection).
describe('jiraReasons', () => {
  it("names what Jira refused, from errorMessages and each field's error", () => {
    expect(jiraReasons({ errorMessages: ['Issue type is not valid.'], errors: { customfield_10050: 'Customer is required.', components: 'Component is required.' } })).toBe(
      'Issue type is not valid.; Customer is required.; Component is required.',
    )
    expect(jiraReasons({ errorMessages: [], errors: {} })).toBe('')
    expect(jiraReasons('not json')).toBe('')
  })
})

describe('markerOf', () => {
  it('reads the property value only when it has the marker shape', () => {
    const tests = [{ id: 'r1', title: 'T', requirement: 'oneCharge', status: 'FAILING', lastRun: 'x' }]
    expect(markerOf({ key: 'counterplay', value: { pageId: '1001', tests } })).toEqual({ pageId: '1001', tests })
    for (const body of [{ key: 'counterplay', value: { pageId: 1001, tests } }, { value: { pageId: '1001' } }, { value: 'x' }, null]) expect(markerOf(body)).toBeNull()
  })
})
