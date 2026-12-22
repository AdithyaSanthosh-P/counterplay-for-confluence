import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AttackView } from '../src/attack/AttackView'
import { CountUp } from '../src/components/CountUp'
import { Running } from '../src/components/Running'
import { Verdict } from '../src/components/Verdict'
import { SolveOutcome } from '../src/proof/SolveOutcome'
import { attack1, solve0, v0, v1Adopted } from './fixtures'

const css = readFileSync(join(__dirname, '../src/styles.css'), 'utf8')
const ms = (token: string) => Number(new RegExp(`${token}:\\s*(\\d+)ms`).exec(css)![1])
const at = (el: Element) => Number((el as HTMLElement).style.getPropertyValue('--cp-at'))

describe('the two-history reveal (T-UI-MOTION)', () => {
  const reveal = () => {
    expect(solve0.verdict).toBe('NO_STRATEGY')
    const { container } = render(<SolveOutcome model={v0} result={solve0} chosen="retry" />)
    const cols = [...container.querySelectorAll('.cp-col')]
    expect(cols).toHaveLength(2)
    return { container, cols }
  }

  it('shows the shared observation first, then both columns together', () => {
    const { container, cols } = reveal()
    const seen = container.querySelector('.cp-seen')!
    expect(at(seen)).toBeLessThan(at(cols[0]!))
    expect(at(cols[0]!)).toBe(at(cols[1]!))
  })

  it('brings in what the service saw before what it could not see, and settles the outcome last', () => {
    const { cols } = reveal()
    for (const col of cols) {
      const rows = [...col.querySelectorAll('.cp-history li')]
      const seen = rows.filter((r) => !r.classList.contains('cp-hidden') && !r.classList.contains('cp-choice'))
      const hidden = rows.filter((r) => r.classList.contains('cp-hidden'))
      const choice = col.querySelector('.cp-choice')!
      const outcome = col.querySelector('.cp-outcome')!
      expect(hidden.length).toBeGreaterThan(0)
      expect(Math.max(...seen.map(at))).toBeLessThan(Math.min(...hidden.map(at)))
      expect(Math.max(...hidden.map(at))).toBeLessThan(at(choice))
      expect(at(choice)).toBeLessThan(at(outcome))
    }
    // The two choices and the two outcomes land on the same beat, so the eye reads them side by side.
    expect(at(cols[0]!.querySelector('.cp-choice')!)).toBe(at(cols[1]!.querySelector('.cp-choice')!))
    expect(at(cols[0]!.querySelector('.cp-outcome')!)).toBe(at(cols[1]!.querySelector('.cp-outcome')!))
  })

  it('finishes within about 900 ms, the budget the narration is timed to', () => {
    const { container } = reveal()
    const last = Math.max(...[...container.querySelectorAll('[style*="--cp-at"]')].map(at))
    expect(last * ms('--cp-stagger') + ms('--cp-dur')).toBeLessThanOrEqual(900)
  })
})

describe('Break my fix reveal', () => {
  it('stagger the rows and settle the summary last, within about 600 ms', () => {
    const { container } = render(<AttackView model={v1Adopted} result={attack1} onPlay={() => {}} />)
    const rows = [...container.querySelectorAll('.cp-attack-list > li')]
    expect(rows.length).toBeGreaterThan(3)
    rows.forEach((r, i) => expect(at(r)).toBe(Math.min(i, 9)))
    const lead = container.querySelector('.cp-attack-lead')!
    expect(at(lead)).toBeGreaterThan(Math.max(...rows.map(at)))
    expect(at(lead) * ms('--cp-stagger-list') + ms('--cp-dur')).toBeLessThanOrEqual(600)
  })
})

describe('verdict changes', () => {
  it('a verdict on first paint does not animate; a change does', () => {
    const { container, rerender } = render(<Verdict verdict="FAILING" />)
    expect(container.querySelector('.cp-verdict-changed')).toBeNull()
    rerender(<Verdict verdict="GUARDED" />)
    expect(screen.getByText('Guarded')).toBeInTheDocument()
    expect(container.querySelector('.cp-verdict-changed')).not.toBeNull()
  })
})

describe('the states count', () => {
  afterEach(() => vi.restoreAllMocks())

  it('shows the number at once on first paint, and counts to a new one', async () => {
    const { rerender } = render(<CountUp text="2 actors, up to 1 fault, 8 ticks, 52 states explored" />)
    expect(screen.getByText('2 actors, up to 1 fault, 8 ticks, 52 states explored')).toBeInTheDocument()
    rerender(<CountUp text="2 actors, up to 1 fault, 8 ticks, 94 states explored" />)
    await waitFor(() => expect(screen.getByText('2 actors, up to 1 fault, 8 ticks, 94 states explored')).toBeInTheDocument())
  })

  it('jumps straight to the new number under reduced motion', () => {
    vi.spyOn(window, 'matchMedia').mockImplementation((q: string) => ({ matches: true, media: q }) as MediaQueryList)
    const { rerender } = render(<CountUp text="52 states explored" />)
    act(() => rerender(<CountUp text="1,280 states explored" />))
    expect(screen.getByText('1,280 states explored')).toBeInTheDocument()
  })

  it('leaves a line without a count alone', () => {
    render(<CountUp text="2 actors, up to 1 fault, 8 ticks" />)
    expect(screen.getByText('2 actors, up to 1 fault, 8 ticks')).toBeInTheDocument()
  })
})

describe('a quick run does not flash its progress card', () => {
  it('the progress card waits 300 ms before it fades in', () => {
    const { container } = render(<Running title="Looking for any correct choice" progress={null} />)
    expect(container.querySelector('.cp-running-card')).not.toBeNull()
    expect(css).toMatch(/\.cp-running-card\s*\{[^}]*animation:\s*cp-fade-in var\(--cp-dur\) var\(--cp-ease\) 300ms backwards/)
  })
})
