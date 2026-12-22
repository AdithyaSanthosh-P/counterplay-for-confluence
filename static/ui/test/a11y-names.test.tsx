import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { computeAccessibleName } from 'dom-accessibility-api'
import { describe, expect, it } from 'vitest'
import { App } from '../src/App'
import { DEV_STATES } from '../src/data/devConfig'

/**
 * Design pass, the part a test can hold: on every surface in every preview state, every control and every region
 * has a name a screen reader can say. (Contrast, focus rings and panel widths need a real browser.)
 */
const settle = () => new Promise((r) => setTimeout(r, 300))
const STATES = DEV_STATES.filter((s) => s !== 'loading' && s !== 'checking')

describe.each(['home', 'macro', 'jira'] as const)('%s', (surface) => {
  it.each(STATES)('state %s: every control and region is named', async (state) => {
    render(<App deps={{ loadContext: async () => null, fixturesAllowed: true, search: `?surface=${surface}&state=${state}`, delayMs: 0 }} />)
    await screen.findAllByRole('button')
    await settle()
    expect(unnamedNow()).toEqual([])
  })
})

/** Every control and region on screen now that has no accessible name. */
function unnamedNow(): string[] {
  const unnamed: string[] = []
  for (const el of document.body.querySelectorAll('button, input, select, textarea, a[href], [role="region"], section[aria-label], [role="dialog"]')) {
    if ((el as HTMLElement).closest('.cp-devbar')) continue
    if (el instanceof HTMLInputElement && el.type === 'hidden') continue
    if (!computeAccessibleName(el).trim()) unnamed.push(el.outerHTML.slice(0, 160))
  }
  return [...unnamed, ...offWords()]
}

/** The UI's words are 'execution' and 'design'; 'trace' and 'model' are the engine's and never shown (code ids aside). */
function offWords(): string[] {
  const found: string[] = []
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement
    if (!el || el.closest('.cp-devbar, code, script, style')) continue
    const t = n.textContent ?? ''
    if (/\b(trace|traces|model|models)\b/i.test(t)) found.push(`word: ${t.trim().slice(0, 120)}`)
  }
  for (const el of document.body.querySelectorAll('[aria-label]')) {
    if (el.closest('.cp-devbar')) continue
    const t = el.getAttribute('aria-label') ?? ''
    if (/\b(trace|traces|model|models)\b/i.test(t)) found.push(`label: ${t.slice(0, 120)}`)
  }
  return found
}

describe('inside the workspace', () => {
  const click = async (name: string | RegExp) => userEvent.click(await screen.findByRole('button', { name }))
  it.each(['v0', 'v1', 'limit'])('scenario %s: review, cards, player, proof and attack views are named', async (scenario) => {
    render(<App deps={{ loadContext: async () => null, fixturesAllowed: true, search: `?surface=macro&scenario=${scenario}`, delayMs: 0 }} />)
    await click('Open review')
    await screen.findByRole('region', { name: 'Verdict' })
    await settle()
    expect(unnamedNow()).toEqual([])
    await click('Cards')
    for (const b of screen.queryAllByRole('button', { name: /^Edit / }).slice(0, 3)) await userEvent.click(b)
    expect(unnamedNow()).toEqual([])
    await click('Review')
    const play = screen.queryAllByRole('button', { name: /^Play the execution that breaks/ })[0]
    if (play) {
      await userEvent.click(play)
      expect(unnamedNow()).toEqual([])
      await click('Back to the review')
    }
    const proof = screen.queryByRole('button', { name: 'Is there any correct choice?' })
    if (proof) {
      await userEvent.click(proof)
      await settle()
      expect(unnamedNow()).toEqual([])
      await click(/^Back to the review/)
    }
    const attack = screen.queryByRole('button', { name: 'Break my fix' })
    if (attack) {
      await userEvent.click(attack)
      await screen.findByRole('region', { name: 'Break my fix' }, { timeout: 20000 })
      expect(unnamedNow()).toEqual([])
    }
  })
})
