import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import * as backend from '../../src/backend/index'

// The manifest plan is architecture section 4; keys and limits are from the doc pages cited in research.md section 1.
const manifest = parse(readFileSync(new URL('../../manifest.yml', import.meta.url), 'utf8'))
const modules = manifest.modules
const functionKeys: string[] = modules.function.map((f: { key: string }) => f.key)
const keyPattern = /^[a-zA-Z0-9_-]+$/

describe('manifest.yml', () => {
  it('declares Confluence required and Jira optional, on nodejs24.x', () => {
    expect(manifest.app.compatibility).toEqual({ confluence: { required: true }, jira: { required: false } })
    expect(manifest.app.runtime.name).toBe('nodejs24.x')
  })

  it('has every module of architecture section 4', () => {
    expect(modules['confluence:globalPage'].map((m: any) => [m.key, m.route])).toEqual([['counterplay-home', 'counterplay']])
    expect(modules.macro.map((m: any) => [m.key, m.layout])).toEqual([['counterplay-review', 'block']])
    expect(modules['jira:issuePanel'].map((m: any) => m.key)).toEqual(['counterplay-regressions'])
    // The panel shows only on issues that carry the marker the backend writes (MARKER_KEY in jira.ts).
    expect(modules['jira:issuePanel'][0].displayConditions).toEqual({
      entityPropertyExists: { entity: 'issue', propertyKey: 'counterplay' },
    })
    expect(modules['rovo:agent'].map((m: any) => m.key)).toEqual(['counterplay-reviewer'])
    // T-207: the byline chip shows only on pages the app marked (BYLINE_MARKER), its title from byline-props.
    const byline = modules['confluence:contentBylineItem']
    expect(byline.map((m: any) => [m.key, m.dynamicProperties.function])).toEqual([['counterplay-byline', 'byline-props']])
    expect(byline[0].displayConditions).toEqual({ entityPropertyExists: { entity: 'content', propertyKey: 'counterplay' } })
    expect(modules.function.find((f: any) => f.key === 'byline-props').handler).toBe('backend/index.bylineProps')
    // Review finding #8: the inputs the code already reads, both optional.
    const inputsOf = (key: string) => modules.action.find((a: any) => a.key === key).inputs
    expect(inputsOf('find-policy').actor).toMatchObject({ type: 'string', required: false })
    expect(inputsOf('draft-cards').pageId).toMatchObject({ type: 'string', required: false })
    expect(modules.action.map((a: any) => [a.key, a.actionVerb, a.function])).toEqual([
      ['check-design', 'GET', 'act-check'],
      ['find-policy', 'GET', 'act-policy'],
      ['break-fix', 'GET', 'act-break'],
      ['explain-trace', 'GET', 'act-explain'],
      ['list-regressions', 'GET', 'act-list'],
      ['draft-cards', 'CREATE', 'act-draft'],
      ['list-reviews', 'GET', 'act-reviews'],
      ['read-page', 'GET', 'act-read'],
    ])
    expect(modules.consumer).toEqual([{ key: 'deep-check-consumer', queue: 'deep-check', function: 'deep-check' }])
  })

  it('keeps every key within the documented pattern, and function keys within 23 characters', () => {
    for (const list of Object.values(modules) as { key: string }[][]) {
      for (const m of list) expect(m.key).toMatch(keyPattern)
    }
    for (const key of functionKeys) expect(key.length).toBeLessThanOrEqual(23)
    for (const r of manifest.resources) expect(r.key.length).toBeLessThanOrEqual(23)
  })

  it('points every resolver, action and consumer at a declared function', () => {
    const referenced = [
      ...['confluence:globalPage', 'macro', 'jira:issuePanel'].flatMap((t) => modules[t].map((m: any) => m.resolver.function)),
      ...modules.action.map((a: any) => a.function),
      ...modules.consumer.map((c: any) => c.function),
    ]
    for (const key of referenced) expect(functionKeys).toContain(key)
  })

  it('gives every function a handler exported by src/backend/index.ts', () => {
    for (const f of modules.function) {
      const [file, name] = f.handler.split('.')
      expect(file).toBe('backend/index')
      expect(typeof (backend as Record<string, unknown>)[name]).toBe('function')
    }
  })

  it('gives the agent a name within 30 characters and only declared actions', () => {
    const agent = modules['rovo:agent'][0]
    expect(agent.name.length).toBeLessThanOrEqual(30)
    expect(agent.prompt).toBe('resource:ui;prompts/agent.txt')
    expect(agent.actions).toEqual(modules.action.map((a: any) => a.key))
  })

  // T-017 passed on 18 Dec (from an outside client). Coord ruling: the six read actions only; draft-cards, the one
  // write, is not exposed. rovo:mcp needs app.rovo (https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/).
  it('exposes the six read actions through rovo:mcp, never draft-cards, with app.rovo', () => {
    expect(manifest.app.rovo).toMatchObject({ tag: 'cplay' })
    const mcp = modules['rovo:mcp']
    expect(mcp.map((m: any) => m.key)).toEqual(['counterplay-mcp'])
    expect(mcp[0].tools).toEqual(['check-design', 'find-policy', 'break-fix', 'explain-trace', 'list-regressions', 'list-reviews'])
    // read-page is for the agent only (coord ruling, 18 Dec).
    expect(modules['rovo:agent'][0].actions).toContain('read-page')
    expect(modules.action.find((a: any) => a.key === 'read-page')).toMatchObject({ function: 'act-read', actionVerb: 'GET' })
    for (const t of mcp[0].tools) expect(modules.action.map((a: any) => a.key)).toContain(t)
  })

  // Coord, 18 Dec (from the GPT-6.3 review): starters show what the agent is for; none claims "correct".
  it('suggests conversation starters, in bounded wording', () => {
    const agent = modules['rovo:agent'][0]
    expect(agent.conversationStarters).toEqual([
      'Check this design and show me the shortest failure.',
      "Is there any correct choice for this design's decision?",
      'Our saved test is guarded. What assumption could still break the fix?',
      'Which designs have reviews?',
    ])
  })

  it('serves the UI from one resource and asks for no egress', () => {
    expect(manifest.resources).toEqual([{ key: 'ui', path: 'static/ui/dist' }])
    expect(manifest.permissions.external).toBeUndefined()
  })

  it('asks for exactly the nine scopes of architecture section 7', () => {
    expect([...manifest.permissions.scopes].sort()).toEqual(
      [
        'storage:app',
        'read:page:confluence',
        'write:page:confluence',
        'delete:page:confluence',
        'read:space:confluence',
        'read:content-details:confluence',
        'write:comment:confluence',
        'read:jira-work',
        'write:jira-work',
      ].sort(),
    )
  })

  // A1 (18 Dec): the CSP refused the <style> tags view.theme.enable() injects, so dark theme broke.
  // Coord ruling: styles 'unsafe-inline' only; the worker runs under script-src 'self', so no scripts entry.
  it('allows inline styles for the theme, and nothing else in content', () => {
    expect(manifest.permissions.content).toEqual({ styles: ['unsafe-inline'] })
    expect(Object.keys(manifest.permissions).sort()).toEqual(['content', 'scopes'])
  })
})
