import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../src/App'

/**
 * Accessibility pass on the judge journey (coord, 18 Dec): each confirm dialog takes focus when it opens, Esc closes it,
 * and focus returns to the control that opened it. Opened with the keyboard (focus, then Enter), as a keyboard user would.
 */
const open = (search: string) => render(<App deps={{ loadContext: async () => null, fixturesAllowed: true, search, delayMs: 0 }} />)
const press = async (name: string) => {
  const b = await screen.findByRole('button', { name })
  b.focus()
  await userEvent.keyboard('{Enter}')
  return b
}

const CASES: { dialog: string; search: string; steps: string[] }[] = [
  { dialog: 'Remove the sample?', search: '?surface=home', steps: ['Remove the sample'] },
  { dialog: 'Discard the proposed cards?', search: '?surface=macro', steps: ['Open review', 'Cards', 'Discard the proposed cards'] },
  { dialog: 'Save as a regression test', search: '?surface=macro', steps: ['Open review', 'Save as regression test: At most one charge'] },
  { dialog: 'Pin this execution to the page?', search: '?surface=macro', steps: ['Open review', 'Pin this execution to the page: At most one charge'] },
  { dialog: 'Adopt this rule?', search: '?surface=macro&scenario=v1', steps: ['Open review', 'Is there any correct choice?', 'Adopt this rule'] },
]

describe('confirm dialogs from the keyboard', () => {
  it.each(CASES)('$dialog: focus moves in, Esc closes it, focus returns to the opener', async ({ dialog, search, steps }) => {
    open(search)
    let opener: HTMLElement | undefined
    for (const s of steps) opener = await press(s)
    const d = await screen.findByRole('dialog', { name: dialog })
    expect(d.contains(document.activeElement)).toBe(true)
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: dialog })).not.toBeInTheDocument()
    // The opener, or the button that replaced it with the same name (some openers are re-rendered while the dialog is open).
    expect(document.activeElement).toBe(opener!.isConnected ? opener : screen.getByRole('button', { name: steps.at(-1) }))
  })
})

describe('focus when the view changes (keyboard)', () => {
  it('Open review, Play, Back to the review and Close review each leave focus somewhere sensible, never on the page body', async () => {
    open('?surface=macro')
    await press('Open review')
    const target1 = await screen.findByRole('heading', { level: 1, name: 'Payment retry design (Counterplay sample)' })
    await waitFor(() => expect(document.activeElement).toBe(target1))

    await press('Play the execution that breaks: At most one charge')
    const target2 = await screen.findByRole('heading', { name: 'The execution that breaks: At most one charge' })
    await waitFor(() => expect(document.activeElement).toBe(target2))

    await press('Back to the review')
    const target3 = await screen.findByRole('button', { name: 'Play the execution that breaks: At most one charge' })
    await waitFor(() => expect(document.activeElement).toBe(target3))

    await press('Close review')
    const target4 = await screen.findByRole('button', { name: 'Open review' })
    await waitFor(() => expect(document.activeElement).toBe(target4))
  })
})

describe('the card on the page does not take focus by itself', () => {
  it('on a plain page load, focus stays where it was', async () => {
    open('?surface=macro')
    await screen.findByRole('button', { name: 'Open review' })
    await new Promise((r) => setTimeout(r, 50))
    expect(document.activeElement).toBe(document.body)
  })
})
