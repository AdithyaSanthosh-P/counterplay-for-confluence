import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/App'

/**
 * The review inside the macro on the page column (coord's F4 ruling, lane/L3/macro-fit): the page's own text is right under
 * the macro, so the workspace's copy of it starts folded; a highlighted sentence opens it. A view change brings the view's
 * heading back into view, since the iframe changes height under the reader.
 */
const open = async (search: string) => {
  render(<App deps={{ loadContext: async () => null, fixturesAllowed: true, search, delayMs: 0 }} />)
  if (search.includes('surface=macro')) await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
  else await userEvent.click(await screen.findByRole('button', { name: 'Open review: Payment retry design (Counterplay sample)' }))
  await screen.findByText('What the checker found')
}
const fold = () => screen.getByRole('region', { name: 'Design page' }).closest('details')

const original = Element.prototype.scrollIntoView
afterEach(() => {
  Element.prototype.scrollIntoView = original
  vi.restoreAllMocks()
})

describe('the page copy in the macro', () => {
  it('starts folded, with how many sentences the cards quote', async () => {
    await open('?surface=macro')
    const details = fold()
    expect(details).not.toBeNull()
    expect(details!.open).toBe(false)
    expect(details!.querySelector('summary')!.textContent).toMatch(/^Page text \([1-9]\d* sentences? quoted\)$/)
  })

  it('opens by hand', async () => {
    await open('?surface=macro')
    await userEvent.click(fold()!.querySelector('summary')!)
    expect(fold()!.open).toBe(true)
  })

  it('opens itself when playback highlights a sentence, so the demo moment still shows it', async () => {
    await open('?surface=macro')
    await userEvent.click(await screen.findByRole('button', { name: 'Play the execution that breaks: At most one charge' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Go to the end' }))
    await screen.findByRole('group', { name: /^Decision/ })
    expect(fold()!.open).toBe(true)
    expect([...fold()!.querySelectorAll('mark')].some((m) => /If no confirmation arrives within 3 ticks/.test(m.textContent ?? ''))).toBe(true)
  })

  it('stays folded in a frame narrower than 700 px, where the open copy pushed the result a screen down (T-UI-MOTION)', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation((q: string) => ({ matches: q.includes('max-width: 699px'), media: q, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList)
    await open('?surface=macro')
    await userEvent.click(await screen.findByRole('button', { name: 'Is there any correct choice?' }))
    await screen.findByTestId('claim')
    expect(fold()!.open).toBe(false)
  })

  it('opens itself when the proof highlights the decision', async () => {
    await open('?surface=macro')
    await userEvent.click(await screen.findByRole('button', { name: 'Is there any correct choice?' }))
    await screen.findByTestId('claim')
    expect(fold()!.open).toBe(true)
    expect(fold()!.querySelectorAll('mark').length).toBeGreaterThan(0)
  })

  it('is not folded on the global page, where nothing else shows the page', async () => {
    await open('?surface=home')
    expect(fold()).toBeNull()
    expect(screen.getByRole('region', { name: 'Design page' })).toHaveTextContent(/The checkout service sends one payment request/)
  })
})

describe('a view change in the macro', () => {
  const headingsScrolled = () => {
    const spy = vi.fn()
    Element.prototype.scrollIntoView = function (this: Element, arg?: boolean | ScrollIntoViewOptions) {
      if (this.matches('.cp-ws-main h2')) spy(this.textContent, arg)
    }
    return spy
  }

  it("brings the new view's heading into view", async () => {
    await open('?surface=macro')
    const spy = headingsScrolled()
    await userEvent.click(screen.getByRole('button', { name: 'Is there any correct choice?' }))
    const claim = await screen.findByTestId('claim')
    const heading = claim.closest('.cp-ws-main')!.querySelector('h2')!.textContent
    // the view's top on the way in: its heading while the checker works, or the answer's if it was already known
    expect(spy).toHaveBeenCalledTimes(1)
    expect(['Looking for any correct choice', heading]).toContain(spy.mock.calls[0]![0])
    expect(spy.mock.calls[0]![1]).toEqual({ block: 'nearest' })
  })

  it('brings the review back into view on the way back, and keeps the focus on the button that left it', async () => {
    await open('?surface=macro')
    await userEvent.click(screen.getByRole('button', { name: 'Is there any correct choice?' }))
    await screen.findByTestId('claim')
    const spy = headingsScrolled()
    await userEvent.click(screen.getByRole('button', { name: 'Back to the review' }))
    await screen.findByText('What the checker found')
    expect(spy).toHaveBeenCalledWith('What the checker found', { block: 'nearest' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Is there any correct choice?' }))
  })

  it('does not scroll on the global page, where the workspace is the whole page', async () => {
    await open('?surface=home')
    const spy = headingsScrolled()
    await userEvent.click(screen.getByRole('button', { name: 'Is there any correct choice?' }))
    await screen.findByTestId('claim')
    expect(spy).not.toHaveBeenCalled()
    expect(within(document.body).getByTestId('claim')).toBeInTheDocument()
  })
})
