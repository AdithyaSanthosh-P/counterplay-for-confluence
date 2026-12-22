import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { DocPane } from '../src/workspace/DocPane'
import { highlightsFor } from '../src/lib/highlight'
import { page, v0 } from './fixtures'

describe('DocPane', () => {
  it('renders the page headings and paragraphs', () => {
    render(<DocPane page={page} highlights={[]} />)
    expect(screen.getByRole('heading', { level: 1, name: 'Payment retry design' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: 'Requirements' })).toBeInTheDocument()
    expect(screen.getByText(/If no confirmation arrives within 3 ticks/)).toBeInTheDocument()
  })

  it('highlights exactly the sentences behind the exercised cards', () => {
    const { container } = render(<DocPane page={page} highlights={highlightsFor(v0, page.text, ['retry'])} />)
    const marks = [...container.querySelectorAll('mark')]
    expect(marks.map((m) => m.textContent)).toEqual(['If no confirmation arrives within 3 ticks, the checkout service may retry the request once or stop.'])
    expect(marks[0]).toHaveAttribute('data-cards', 'retry')
  })

  it('shows nothing highlighted when no card is in focus', () => {
    const { container } = render(<DocPane page={page} highlights={[]} />)
    expect(container.querySelectorAll('mark')).toHaveLength(0)
  })

  it('keeps a highlight that starts mid-paragraph and leaves the other sentences plain', () => {
    const { container } = render(<DocPane page={page} highlights={highlightsFor(v0, page.text, ['charge'])} />)
    const p = container.querySelector('mark')!.closest('p')!
    expect(p.textContent).toContain('The checkout service sends one payment request')
    expect(p.querySelector('mark')!.textContent).toBe('The payment provider charges the card when a payment request arrives and replies with a confirmation.')
  })
})
