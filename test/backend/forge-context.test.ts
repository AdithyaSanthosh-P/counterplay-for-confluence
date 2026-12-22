import { describe, expect, it } from 'vitest'
import { actionInput, callerOf, siteOf, withPageNote } from '../../src/backend/forge-context'

// T-113: the resolver context's siteUrl, for the Jira issue's link back to the page; https only, else none.
describe('siteOf', () => {
  it('gives the https origin of context.siteUrl, or null', () => {
    expect(siteOf({ siteUrl: 'https://example.atlassian.net' })).toBe('https://example.atlassian.net')
    for (const c of [{ siteUrl: 'http://x.test' }, { siteUrl: 'javascript:1' }, {}, null]) expect(siteOf(c)).toBeNull()
  })
})

// T-201: how Forge's arguments map onto the handlers (docs read 16 Dec: custom-ui-resolver, rovo-action, function arguments).
describe('callerOf', () => {
  it('reads the account from context.principal.accountId first, then context.accountId', () => {
    expect(callerOf({ principal: { accountId: 'a-1' }, accountId: 'a-2' })).toEqual({ accountId: 'a-1' })
    expect(callerOf({ accountId: 'a-2' })).toEqual({ accountId: 'a-2' })
  })

  it('refuses a context with no account, never inventing one', () => {
    for (const c of [undefined, null, {}, { accountId: '' }, { accountId: 7 }, { principal: {} }]) expect(callerOf(c)).toBeNull()
  })
})

describe('actionInput', () => {
  it("takes the page from the action's Confluence context, else from the pageId input", () => {
    expect(actionInput({ pageId: '44662787', context: { confluence: { contentId: '44662787' } } })).toEqual({ pageId: '44662787' })
    expect(actionInput({ pageId: '9' })).toEqual({ pageId: '9', pageGiven: true })
    expect(actionInput({})).toEqual({})
  })

  it("takes the site address from the context's Confluence url, and nothing that is not https", () => {
    expect(actionInput({ context: { confluence: { url: 'https://example.atlassian.net/wiki/home' } } })).toEqual({ siteUrl: 'https://example.atlassian.net' })
    expect(actionInput({ titleContains: 'pay' })).toEqual({ titleContains: 'pay' })
    for (const url of ['javascript:alert(1)', 'http://x.test/wiki', 'not a url', 7]) expect(actionInput({ context: { confluence: { url } } })).toEqual({})
  })

  // Review finding #10: the answer stays for the page the user is on, and says so when another page was named.
  it('keeps the page the user is on, and notes another page id the agent gave', () => {
    expect(actionInput({ pageId: '9', context: { confluence: { contentId: '44662787' } } })).toEqual({ pageId: '44662787', otherPage: '9' })
    expect(actionInput({ pageId: 'page-nine', context: { confluence: { contentId: '44662787' } } })).toEqual({ pageId: '44662787' })
    expect(withPageNote({ otherPage: '9' }, { verdict: 'HOLDS' })).toEqual({ verdict: 'HOLDS', pageNote: 'I answered for the page you are on; open page 9 to ask about it.' })
    expect(withPageNote({ otherPage: '9' }, { error: 'This page has no review yet.' })).toEqual({ error: 'This page has no review yet.', pageNote: 'I answered for the page you are on; open page 9 to ask about it.' })
    expect(withPageNote({}, { verdict: 'HOLDS' })).toEqual({ verdict: 'HOLDS' })
  })

  it('passes the cards string and the actor input through, and ignores anything not a string', () => {
    expect(actionInput({ pageId: '9', cards: '[]', actor: 'client' })).toEqual({ pageId: '9', pageGiven: true, cards: '[]', actor: 'client' })
    expect(actionInput({ pageId: 9, cards: [], actor: {} })).toEqual({})
  })
})
