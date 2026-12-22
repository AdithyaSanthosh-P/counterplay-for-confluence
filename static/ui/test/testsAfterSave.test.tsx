import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../src/App'

/**
 * l1's site check on development (17 Dec, sample page, T-202 run 1): after Confirm all, then Adopt and save, the review's
 * Regression tests still read 'Still failing' with the old 'Saved, and Jira issue … was created' line until it was reopened.
 */
const open = () => render(<App deps={{ loadContext: async () => null, fixturesAllowed: true, search: '?surface=macro', delayMs: 0 }} />)
const TITLE = 'Charged twice after a timeout retry'

async function saveTest() {
  const verdict = await screen.findByRole('region', { name: 'Verdict' })
  await userEvent.click(within(verdict).getByRole('button', { name: 'Save as regression test: At most one charge' }))
  const d = screen.getByRole('dialog', { name: 'Save as a regression test' })
  const title = within(d).getByRole('textbox', { name: 'Test title' })
  await userEvent.clear(title)
  await userEvent.type(title, TITLE)
  await userEvent.click(within(d).getByRole('button', { name: 'Save the test' }))
}
const row = () => within(screen.getByRole('region', { name: 'Regression tests' })).getByText(TITLE).closest('li')!

describe('the regression tests after a save', () => {
  it('the saved confirmation shows where the form was, and has focus', async () => {
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
    await saveTest()
    const note = await screen.findByText(/^Saved\b/, { selector: '[role="status"]' })
    expect(note).toHaveFocus()
    // right after the verdict card, not at the bottom of the review
    const verdict = screen.getByRole('region', { name: 'Verdict' })
    expect(verdict.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(note.compareDocumentPosition(screen.getByRole('region', { name: 'Regression tests' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('l1 sequence: save a test, Confirm all, Adopt and save; the test then reads Guarded and the old line is gone', async () => {
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
    await saveTest()
    await screen.findByText(/^Saved\b/, { selector: '[role="status"]' })
    expect(within(row()).getByText('Still failing')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Cards' }))
    await userEvent.click(await screen.findByRole('button', { name: /^Confirm all / }))
    await screen.findByText(/Every proposed card is now in the design/)

    await userEvent.click(screen.getByRole('button', { name: 'Review' }))
    // the confirm-all save replayed the tests: the note about the earlier test save is gone
    expect(screen.queryByText(/^Saved\b/, { selector: '[role="status"]' })).not.toBeInTheDocument()
    await userEvent.click(await screen.findByRole('button', { name: 'Is there any correct choice?' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Adopt this rule' }))
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Adopt this rule?' })).getByRole('button', { name: 'Adopt and save' }))
    const verdict = await screen.findByRole('region', { name: 'Verdict' })
    expect(await within(verdict).findAllByText('Holds')).not.toHaveLength(0)
    expect(await within(row()).findByText('Guarded')).toBeInTheDocument()
  }, 60_000)
})

describe('the regression tests while there are unsaved changes (Codex review (4))', () => {
  it('say their statuses are from the last save, and show no Guarded as current', async () => {
    render(<App deps={{ loadContext: async () => null, fixturesAllowed: true, search: '?surface=macro&scenario=v1', delayMs: 0 }} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
    const before = await screen.findByRole('region', { name: 'Regression tests' })
    expect(within(before).getByText('Guarded')).toBeInTheDocument()
    expect(before).not.toHaveTextContent(/at last save/)

    await userEvent.click(screen.getByRole('button', { name: 'Cards' }))
    await userEvent.click(screen.getByRole('button', { name: 'Add an actor' }))
    await userEvent.click(screen.getByRole('button', { name: 'Review' }))
    const tests = await screen.findByRole('region', { name: 'Regression tests' })
    expect(tests).toHaveTextContent(/You have unsaved changes: these statuses are from the last save\./)
    expect(within(tests).queryByText('Guarded')).not.toBeInTheDocument()
    expect(tests).toHaveTextContent(/Guarded at the last save/)
  })
})
