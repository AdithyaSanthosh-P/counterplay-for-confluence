/**
 * Whether Confluence lets the calling user update a page (T-201, coord MUST: fail closed).
 * GET /wiki/api/v2/pages/{id}/operations lists the operations permitted to the caller (research.md T-018; scope
 * read:page:confluence). The string for "may edit" was read on the demo site on 16 Dec 2026: an editor's answer contains
 * { operation: 'update', targetType: 'page' }. Anything else, including a shape we did not expect, is no edit.
 */
export function mayUpdate(body: unknown): boolean {
  const ops = (body as { operations?: unknown } | null | undefined)?.operations
  if (!Array.isArray(ops)) return false
  return ops.some((o) => !!o && typeof o === 'object' && (o as { operation?: unknown }).operation === 'update' && (o as { targetType?: unknown }).targetType === 'page')
}

/**
 * Whether the caller may add pages to a space (T-013). GET /wiki/api/v2/spaces/{id}/operations (read:space:confluence),
 * read on the demo site on 16 Dec 2026: the answer contains { operation: 'create', targetType: 'page' } for such a user.
 * Anything else is no (fail closed).
 */
export function mayCreatePage(body: unknown): boolean {
  const ops = (body as { operations?: unknown } | null | undefined)?.operations
  if (!Array.isArray(ops)) return false
  return ops.some((o) => !!o && typeof o === 'object' && (o as { operation?: unknown }).operation === 'create' && (o as { targetType?: unknown }).targetType === 'page')
}

/**
 * Whether the caller administers Confluence (the settings check). GET /wiki/rest/api/user/current?expand=operations
 * (scope read:content-details:confluence), read on the demo site on 17 Dec 2026: a site admin's answer contains
 * { operation: 'administer', targetType: 'application' }. Anything else is not admin (fail closed).
 */
export function mayAdminister(body: unknown): boolean {
  const ops = (body as { operations?: unknown } | null | undefined)?.operations
  if (!Array.isArray(ops)) return false
  return ops.some((o) => !!o && typeof o === 'object' && (o as { operation?: unknown }).operation === 'administer' && (o as { targetType?: unknown }).targetType === 'application')
}
