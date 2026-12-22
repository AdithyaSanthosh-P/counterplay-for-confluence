import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../src/App'

/** T-206: a card can hold a second reading of its sentence; the workspace checks both and asks the author to pick. */
const open = async (search: string) => {
  render(<App deps={{ loadContext: async () => null, fixturesAllowed: true, search, delayMs: 0 }} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Cards' }))
}

/** Adds a second reading of Key retention (ticks) whose value is `value`, then compares. */
async function secondRetention(value: string) {
  await userEvent.click(screen.getByRole('button', { name: 'Add another reading of Key retention (ticks)' }))
  const second = screen.getByRole('region', { name: 'Second reading' })
  expect(second).toHaveTextContent('The payment provider may forget a request once the key retention period has passed.')
  const field = within(within(second).getByRole('form', { name: 'Edit Key retention (ticks)' })).getByLabelText('Value')
  await userEvent.clear(field)
  await userEvent.type(field, value)
  await userEvent.click(within(second).getByRole('button', { name: 'Compare the two readings' }))
  return screen.findByRole('region', { name: 'Two readings' })
}

describe('two readings of a sentence (T-206)', () => {
  it('when the readings disagree, shows both verdicts and the execution that tells them apart, and the picked reading is saved', async () => {
    await open('?surface=macro&scenario=v1')
    const two = await secondRetention('2')
    expect(await within(two).findByText(/The readings disagree/)).toBeInTheDocument()
    expect(within(two).getByRole('listitem', { name: 'Reading 1' })).toHaveTextContent('Holds')
    expect(within(two).getByRole('listitem', { name: 'Reading 2' })).toHaveTextContent('Violated')
    await userEvent.click(within(two).getByRole('button', { name: 'Play the execution that tells them apart' }))
    expect(await screen.findByRole('region', { name: /tells the readings apart/ })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Back to the review' }))
    await userEvent.click(within(screen.getByRole('region', { name: 'Two readings' })).getByRole('button', { name: 'Use reading 2' }))
    expect(await screen.findByText(/Saved as revision 2/)).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Two readings' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Cards' }))
    expect(within(screen.getByRole('article', { name: 'constant: Key retention (ticks)' })).getByText(/\b2\b/)).toBeInTheDocument()
  })

  it('when both readings give the same answer, says the checker cannot tell them apart', async () => {
    await open('?surface=macro&scenario=v1')
    const two = await secondRetention('9')
    expect(await within(two).findByText(/Both readings give the same answer/)).toBeInTheDocument()
    expect(within(two).queryByRole('button', { name: 'Play the execution that tells them apart' })).not.toBeInTheDocument()
  })

  it('keeping reading 1 changes nothing and stores nothing', async () => {
    await open('?surface=macro&scenario=v1')
    const two = await secondRetention('2')
    await within(two).findByText(/The readings disagree/)
    await userEvent.click(within(two).getByRole('button', { name: 'Keep reading 1' }))
    expect(screen.queryByRole('region', { name: 'Two readings' })).not.toBeInTheDocument()
    expect(screen.queryByText(/Saved as revision/)).not.toBeInTheDocument()
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument()
  })

  it('dropping the second reading from the cards view leaves the design as it was', async () => {
    await open('?surface=macro&scenario=v1')
    await userEvent.click(screen.getByRole('button', { name: 'Add another reading of Key retention (ticks)' }))
    await userEvent.click(within(screen.getByRole('region', { name: 'Second reading' })).getByRole('button', { name: 'Drop the second reading' }))
    expect(screen.queryByRole('region', { name: 'Second reading' })).not.toBeInTheDocument()
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument()
  })

  it('is not offered to a reader', async () => {
    await open('?surface=macro&scenario=v1&state=read-only')
    expect(screen.queryByRole('button', { name: /^Add another reading of / })).not.toBeInTheDocument()
  })
})

describe('two readings on a design whose page changed (Codex review (7))', () => {
  it('neither reading shows Holds as current', async () => {
    await open('?surface=macro&scenario=v1&state=stale')
    const two = await secondRetention('9')
    expect(await within(two).findByText(/Both readings give the same answer/)).toBeInTheDocument()
    expect(within(two).getByRole('listitem', { name: 'Reading 1' })).toHaveTextContent('Needs reconfirming')
    expect(within(two).getByRole('listitem', { name: 'Reading 2' })).toHaveTextContent('Needs reconfirming')
    expect(within(two).queryByText('Holds')).not.toBeInTheDocument()
  })
})

describe('two readings that disagree, on a design whose page changed (Codex review 2, (d))', () => {
  it('do not say the other reading holds', async () => {
    await open('?surface=macro&scenario=v1&state=stale')
    const two = await secondRetention('2')
    expect(await within(two).findByText(/The readings disagree/)).toBeInTheDocument()
    expect(two).not.toHaveTextContent(/it holds/)
    expect(two).toHaveTextContent(/under the other it does not break, but the design needs reconfirming/)
  })
})
