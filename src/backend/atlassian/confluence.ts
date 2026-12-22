/**
 * Confluence pages as the calling user (research.md section 1: GET /wiki/api/v2/pages/{id}?body-format=atlas_doc_format,
 * version.number included by default; scope read:page:confluence). Confluence answers the same for a page that does not
 * exist and one the user cannot see, so both are null here.
 */
import api, { route } from '@forge/api'
import { adfToText, type AdfNode } from '../../shared/anchor'
import type { PageInfo } from '../resolvers/review'
import { mayAdminister, mayCreatePage, mayUpdate } from './permissions'

interface PageJson {
  title?: string
  version?: { number?: number }
  body?: { atlas_doc_format?: { value?: string } }
}

/** Reads each page once per invocation; pageInfo and pageText share the read. */
export function confluencePages() {
  const cache = new Map<string, Promise<PageJson | null>>()
  const read = (pageId: string) => {
    if (!cache.has(pageId)) {
      cache.set(
        pageId,
        api
          .asUser()
          .requestConfluence(route`/wiki/api/v2/pages/${pageId}?body-format=atlas_doc_format`, { headers: { Accept: 'application/json' } })
          .then(async (res) => (res.ok ? ((await res.json()) as PageJson) : res.status === 401 || res.status === 403 || res.status === 404 ? null : Promise.reject(new Error(`Confluence answered ${res.status}`)))),
      )
    }
    return cache.get(pageId)!
  }
  return {
    /** canEdit only when Confluence lists update on this page for the caller; any failure is no edit (fail closed). */
    async pageInfo(pageId: string): Promise<PageInfo | null> {
      const p = await read(pageId)
      if (!p || typeof p.title !== 'string') return null
      let canEdit = false
      try {
        const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${pageId}/operations`, { headers: { Accept: 'application/json' } })
        canEdit = res.ok && mayUpdate(await res.json())
      } catch {
        canEdit = false
      }
      return { title: p.title, version: p.version?.number ?? 0, canEdit }
    },
    async pageText(pageId: string): Promise<string | null> {
      const value = (await read(pageId))?.body?.atlas_doc_format?.value
      if (typeof value !== 'string') return null
      try {
        return adfToText(JSON.parse(value) as AdfNode)
      } catch {
        return null
      }
    },
  }
}

/** The sample's title, then numbered variants: a reinstall wipes KVS but leaves the old page, whose title is taken. */
export const sampleTitles = (base: string): string[] => [base, ...[2, 3, 4, 5].map((n) => `${base} (${n})`)]

/** Confluence refuses a second page with the same title in a space with a 400 that says so. */
export const titleTaken = (status: number, text: string): boolean => status === 400 && /title/i.test(text) && /exist/i.test(text)

/**
 * Personal space keys to try for an account. Read on the demo site, 16 Dec 2026: the key is '~' and the account id
 * without ':' and '-'. Not documented, so the plain '~accountId' form is tried as well.
 */
export const personalSpaceKeys = (accountId: string): string[] => [...new Set([`~${accountId.replace(/[:-]/g, '')}`, `~${accountId}`])]

const notFound = (what: string) => Object.assign(new Error(`${what} is already gone`), { code: 'NOT_FOUND' })

/**
 * Spaces and pages for the sample (T-013), as the calling user. research.md section 1: POST /wiki/api/v2/pages,
 * DELETE /wiki/api/v2/pages/{id} (to the trash), GET /wiki/api/v2/spaces; scopes write:page:confluence,
 * delete:page:confluence, read:space:confluence, all declared.
 */
export function confluenceSpaces(accountId: string) {
  const get = async (path: ReturnType<typeof route>) => {
    const res = await api.asUser().requestConfluence(path, { headers: { Accept: 'application/json' } })
    return res.ok ? ((await res.json()) as unknown) : null
  }
  const canCreateIn = async (spaceId: string) => mayCreatePage(await get(route`/wiki/api/v2/spaces/${spaceId}/operations`).catch(() => null))
  return {
    /** The caller's personal space, looked up by its key; null if neither key form finds one the caller can write to. */
    async personalSpaceId(): Promise<string | null> {
      for (const key of personalSpaceKeys(accountId)) {
        const body = (await get(route`/wiki/api/v2/spaces?keys=${key}&limit=1`)) as { results?: { id?: string }[] } | null
        const id = body?.results?.[0]?.id
        if (id) return (await canCreateIn(id)) ? id : null
      }
      return null
    },
    /** The first current space, in Confluence's order, where Confluence lists create-page for the caller; at most 100 looked at. */
    async firstWritableSpaceId(): Promise<string | null> {
      let cursor: string | undefined
      for (let page = 0; page < 4; page++) {
        const body = (await get(cursor ? route`/wiki/api/v2/spaces?status=current&limit=25&cursor=${cursor}` : route`/wiki/api/v2/spaces?status=current&limit=25`)) as {
          results?: { id?: string }[]
          _links?: { next?: string }
        } | null
        for (const s of body?.results ?? []) if (s.id && (await canCreateIn(s.id))) return s.id
        const next = body?._links?.next
        cursor = next ? (new URL(next, 'https://x').searchParams.get('cursor') ?? undefined) : undefined
        if (!cursor) return null
      }
      return null
    },
    async createPage(spaceId: string, title: string, body: AdfNode): Promise<{ id: string; version: number }> {
      for (const t of sampleTitles(title)) {
        const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages`, {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ spaceId, status: 'current', title: t, body: { representation: 'atlas_doc_format', value: JSON.stringify(body) } }),
        })
        if (res.ok) {
          const page = (await res.json()) as { id: string; version?: { number?: number } }
          return { id: page.id, version: page.version?.number ?? 1 }
        }
        const text = await res.text()
        if (!titleTaken(res.status, text)) throw new Error(`Confluence answered ${res.status}`)
      }
      throw new Error('every sample title is taken in that space')
    },
    async deletePage(pageId: string): Promise<void> {
      const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${pageId}`, { method: 'DELETE' })
      if (res.status === 404) throw notFound(`Page ${pageId}`)
      if (!res.ok) throw new Error(`Confluence answered ${res.status}`)
    },
  }
}

/** Whether the calling user administers Confluence; any failure is no (fail closed). */
export async function isConfluenceAdmin(): Promise<boolean> {
  try {
    const res = await api.asUser().requestConfluence(route`/wiki/rest/api/user/current?expand=operations`, { headers: { Accept: 'application/json' } })
    return res.ok && mayAdminister(await res.json())
  } catch {
    return false
  }
}

/**
 * T-207: marks a page with the 'counterplay' content property, the byline chip's display condition. POST
 * /wiki/api/v2/pages/{id}/properties { key, value } (U9, write:page:confluence), as the user who saves the review.
 */
export async function markReviewed(pageId: string, key: string): Promise<void> {
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${pageId}/properties`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, value: { review: true } }),
  })
  if (res.ok) return
  // A page marked before the review kept a flag for it: the property is already there, which is what we want.
  const have = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${pageId}/properties?key=${key}`, { headers: { Accept: 'application/json' } })
  const found = have.ok ? ((await have.json()) as { results?: { key?: string }[] }).results?.some((p) => p.key === key) : false
  if (!found) throw new Error(`Confluence answered ${res.status} to the page marker`)
}

/**
 * T-207: inline comments as the caller. POST /wiki/api/v2/inline-comments { pageId, body: { representation: 'storage',
 * value }, inlineCommentProperties: { textSelection, textSelectionMatchCount, textSelectionMatchIndex } }
 * (write:comment:confluence, declared). Returns the new comment's id; throws on a refusal.
 */
export const inlineComments = {
  async create(pageId: string, textSelection: string, matchCount: number, matchIndex: number, storageBody: string): Promise<string> {
    const res = await api.asUser().requestConfluence(route`/wiki/api/v2/inline-comments`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pageId,
        body: { representation: 'storage', value: storageBody },
        inlineCommentProperties: { textSelection, textSelectionMatchCount: matchCount, textSelectionMatchIndex: matchIndex },
      }),
    })
    if (!res.ok) throw new Error(`Confluence answered ${res.status} to the comment`)
    return ((await res.json()) as { id: string }).id
  },
}
