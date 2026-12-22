/**
 * How Forge's arguments map onto the handlers (T-201). Docs read 16 Dec 2026 on developer.atlassian.com:
 * custom-ui-resolver (req.context.accountId), manifest-reference/modules/rovo-action (handler (payload, context);
 * inputs and payload.context.confluence.contentId in the payload; "the context contains the user's accountId"),
 * function-reference/arguments (context.principal.accountId).
 */
import type { Caller } from './resolvers/review'
import { isPageId } from './store/keys'

const str = (x: unknown): string | undefined => (typeof x === 'string' && x !== '' ? x : undefined)

/** The calling account, from the invocation context only (never from inputs); null if there is none. */
export function callerOf(context: unknown): Caller | null {
  const c = (context ?? {}) as { principal?: { accountId?: unknown }; accountId?: unknown }
  const accountId = str(c.principal?.accountId) ?? str(c.accountId)
  return accountId ? { accountId } : null
}

/** An action's inputs: the page from its Confluence context when invoked on a page, else the pageId input. */
/** The https origin of a url, or undefined: the site address for links, never anything that could run. */
const httpsOrigin = (x: unknown): string | undefined => {
  if (typeof x !== 'string') return undefined
  try {
    const u = new URL(x)
    return u.protocol === 'https:' ? u.origin : undefined
  } catch {
    return undefined
  }
}

/** The site's https origin from a resolver context's siteUrl, for links back to a page; null without one. */
export function siteOf(context: unknown): string | null {
  return httpsOrigin((context as { siteUrl?: unknown } | null)?.siteUrl) ?? null
}

export function actionInput(payload: unknown): {
  pageId?: string
  pageGiven?: true
  otherPage?: string
  actor?: string
  cards?: string
  titleContains?: string
  siteUrl?: string
} {
  const p = (payload ?? {}) as { pageId?: unknown; actor?: unknown; cards?: unknown; titleContains?: unknown; context?: { confluence?: { contentId?: unknown; url?: unknown } } }
  const here = str(p.context?.confluence?.contentId)
  const given = here ? undefined : str(p.pageId)
  // On a page the answer is for that page (by design); another page id the agent gave is named in the answer (finding #10).
  const other = here ? str(p.pageId) : undefined
  const otherPage = other && other !== here && isPageId(other) ? other : undefined
  const actor = str(p.actor)
  const cards = typeof p.cards === 'string' ? p.cards : undefined
  const titleContains = str(p.titleContains)
  const siteUrl = httpsOrigin(p.context?.confluence?.url)
  return {
    ...(here ? { pageId: here } : given ? { pageId: given, pageGiven: true as const } : {}),
    ...(otherPage ? { otherPage } : {}),
    ...(actor ? { actor } : {}),
    ...(cards !== undefined ? { cards } : {}),
    ...(titleContains ? { titleContains } : {}),
    ...(siteUrl ? { siteUrl } : {}),
  }
}

/** An action's answer, with a note when the agent named another page than the one the user is on (finding #10). */
export function withPageNote<T>(input: { otherPage?: string }, out: T): T | (T & { pageNote: string }) {
  if (!input.otherPage || !out || typeof out !== 'object') return out
  return { ...out, pageNote: `I answered for the page you are on; open page ${input.otherPage} to ask about it.` }
}
