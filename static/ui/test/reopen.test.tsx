import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { App } from '../src/App'

/** Codex review (5): reopening a review loads the stored model, not the one the closed workspace held. */
const open = (search: string) => render(<App deps={{ loadContext: async () => null, fixturesAllowed: true, search, delayMs: 0 }} />)

async function addAnActorAndSave() {
  await userEvent.click(await screen.findByRole('button', { name: 'Cards' }))
  await userEvent.click(screen.getByRole('button', { name: 'Add an actor' }))
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText(/Saved as revision 2/)).toBeInTheDocument()
}
const actors = () => within(screen.getByRole('region', { name: 'Cards' })).getAllByRole('article').filter((a) => a.getAttribute('aria-label')?.startsWith('actor:'))

describe('reopening a review', () => {
  it('from the card on the page, shows the design as saved', async () => {
    open('?surface=macro')
    await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Cards' }))
    const before = actors().length
    await addAnActorAndSave()
    await userEvent.click(screen.getByRole('button', { name: 'Close review' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Cards' }))
    expect(actors()).toHaveLength(before + 1)
  })

  it('from the home page, shows the design as saved', async () => {
    open('?surface=home')
    const openIt = async () => userEvent.click(await screen.findByRole('button', { name: 'Open review: Payment retry design (Counterplay sample)' }))
    await openIt()
    await userEvent.click(await screen.findByRole('button', { name: 'Cards' }))
    const before = actors().length
    await addAnActorAndSave()
    await userEvent.click(screen.getByRole('button', { name: 'Back to designs' }))
    await openIt()
    await userEvent.click(await screen.findByRole('button', { name: 'Cards' }))
    expect(actors()).toHaveLength(before + 1)
  })
})
