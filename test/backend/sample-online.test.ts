import { describe, expect, it } from 'vitest'
import { mayCreatePage } from '../../src/backend/atlassian/permissions'
import { personalSpaceKeys, sampleTitles, titleTaken } from '../../src/backend/atlassian/confluence'
import { reviewMacroNode } from '../../src/backend/sample/macro'

// T-013: the parts of the sample's online calls that can be checked without Atlassian.

describe('reviewMacroNode', () => {
  // Shape from the official forge-q-and-a-creator sample (research.md section 4, src/backend/action.js L48-74).
  it('builds the Forge extension node for this app, environment and module', () => {
    const node = reviewMacroNode('app-1', 'env-2', 'local-3')
    expect(node).toEqual({
      type: 'extension',
      attrs: {
        layout: 'default',
        extensionType: 'com.atlassian.ecosystem',
        extensionKey: 'app-1/env-2/static/counterplay-review',
        text: 'Counterplay review',
        parameters: { localId: 'local-3', extensionId: 'ari:cloud:ecosystem::extension/app-1/env-2/static/counterplay-review', extensionTitle: 'Counterplay review' },
        localId: 'local-3',
      },
    })
  })
})

describe('mayCreatePage', () => {
  // Shape read on the demo site, 16 Dec 2026: GET /wiki/api/v2/spaces/{id}/operations lists
  // { operation: 'create', targetType: 'page' } for a user who may add pages to the space.
  it('is true only when create on a page is listed', () => {
    expect(mayCreatePage({ operations: [{ operation: 'read', targetType: 'space' }, { operation: 'create', targetType: 'page' }] })).toBe(true)
  })
  it('fails closed on anything else', () => {
    for (const body of [{ operations: [{ operation: 'read', targetType: 'space' }] }, { operations: [{ operation: 'create', targetType: 'blogpost' }] }, { operations: 'create' }, {}, null, undefined]) {
      expect(mayCreatePage(body), JSON.stringify(body)).toBe(false)
    }
  })
})

describe('sample page title', () => {
  it('tries the title, then numbered variants, a bounded number of times', () => {
    expect(sampleTitles('T')).toEqual(['T', 'T (2)', 'T (3)', 'T (4)', 'T (5)'])
  })
  it('treats only a 400 that names the title as taken', () => {
    expect(titleTaken(400, '{"errors":[{"title":"A page with this title already exists"}]}')).toBe(true)
    expect(titleTaken(400, '{"errors":[{"title":"Invalid body"}]}')).toBe(false)
    expect(titleTaken(403, 'A page with this title already exists')).toBe(false)
  })
})

describe('personalSpaceKeys', () => {
  // Read on the demo site, 16 Dec 2026: the personal space key is '~' and the account id without ':' and '-';
  // not documented, so the plain '~accountId' form is tried too, and either missing falls back to a writable space.
  it('tries the stripped account id first, then the raw one', () => {
    expect(personalSpaceKeys('712020:ab-cd')).toEqual(['~712020abcd', '~712020:ab-cd'])
    expect(personalSpaceKeys('557058abcd')).toEqual(['~557058abcd'])
  })
})
