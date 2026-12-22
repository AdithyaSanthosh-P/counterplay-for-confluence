import { describe, expect, it } from 'vitest'
import { mayAdminister, mayUpdate } from '../../src/backend/atlassian/permissions'

// T-201 (coord MUST): edit rights only when Confluence lists the update operation on the page for this user.
// Shape read on the demo site, 16 Dec 2026: GET /wiki/api/v2/pages/{id}/operations ->
// { operations: [{ operation: 'read', targetType: 'page' }, { operation: 'update', targetType: 'page' }, ...] }
describe('mayUpdate', () => {
  it('is true only when update on the page is listed', () => {
    expect(mayUpdate({ operations: [{ operation: 'read', targetType: 'page' }, { operation: 'update', targetType: 'page' }] })).toBe(true)
  })

  it('fails closed: read only, update on another target, or any unexpected shape is no edit', () => {
    for (const body of [
      { operations: [{ operation: 'read', targetType: 'page' }] },
      { operations: [{ operation: 'update', targetType: 'space' }, { operation: 'create', targetType: 'page' }] },
      { operations: 'update' },
      { operations: [null, 'update'] },
      {},
      null,
      undefined,
      'update',
    ]) {
      expect(mayUpdate(body), JSON.stringify(body)).toBe(false)
    }
  })
})

// Settings admin check. Read on the demo site, 17 Dec 2026, as a site admin: GET /wiki/rest/api/user/current?expand=operations
// -> { operations: [use/application, administer/application, create_space/application, view_analytics/application] }.
describe('mayAdminister', () => {
  it('is true only when administer on the application is listed', () => {
    const admin = ['use', 'administer', 'create_space', 'view_analytics'].map((operation) => ({ operation, targetType: 'application' }))
    expect(mayAdminister({ operations: admin })).toBe(true)
  })

  it('fails closed: a plain user, administer on another target, or any unexpected shape is not admin', () => {
    for (const body of [
      { operations: [{ operation: 'use', targetType: 'application' }, { operation: 'create_space', targetType: 'application' }] },
      { operations: [{ operation: 'administer', targetType: 'space' }] },
      { operations: 'administer' },
      { operations: [null] },
      {},
      null,
      undefined,
    ]) {
      expect(mayAdminister(body), JSON.stringify(body)).toBe(false)
    }
  })
})
