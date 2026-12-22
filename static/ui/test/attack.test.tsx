import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import type { AttackResult } from '@contract'
import { App } from '../src/App'
import { AttackView } from '../src/attack/AttackView'
import { createEngine } from '@engine'
import type { Model } from '@contract'
import rolloutFixed from '../../../models/rollout/fixed.json'
import { attack1, v1Adopted } from './fixtures'

/** Renders the preview; on the macro surface, opens the review from the status card as a user would. */
const open = async (search: string) => {
  render(<App deps={{ loadContext: async () => null, fixturesAllowed: true, search, delayMs: 0 }} />)
  if (search.includes('surface=macro')) await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
}
const held = (r: AttackResult): AttackResult => ({
  ...r,
  verdict: 'SURVIVED',
  smallest: undefined,
  attacks: r.attacks.map((a) => ({ ...a, verdict: 'HOLDS' as const, trace: undefined })),
})

describe('Break my fix, from the review', () => {
  it('is offered on a design that holds, and finds the smallest attack that breaks it', async () => {
    await open('?surface=macro&scenario=v1')
    await userEvent.click(await screen.findByRole('button', { name: 'Break my fix' }))
    const view = await screen.findByRole('region', { name: 'Break my fix' })
    expect(within(view).getByText('Your fix breaks')).toBeInTheDocument()
    expect(within(view).getByText(/Key retention \(ticks\) is 2 instead of 99/, { selector: 'strong' })).toBeInTheDocument()
    const tried = within(view).getByRole('list', { name: 'Attacks tried' })
    expect(within(tried).getAllByRole('listitem')).toHaveLength(10)
    expect(within(tried).getAllByText('Breaks it')).toHaveLength(2)
    expect(within(tried).getAllByText('Held')).toHaveLength(8)

    await userEvent.click(within(view).getByRole('button', { name: 'Play the smallest attack' }))
    expect(await screen.findByRole('region', { name: /The attack that breaks it: Key retention/ })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Back to the attacks' }))
    expect(screen.getByRole('region', { name: 'Break my fix' })).toBeInTheDocument()
  })

  it('is not offered while the design does not hold', async () => {
    await open('?surface=macro')
    await screen.findByText('What the checker found')
    expect(screen.queryByRole('button', { name: 'Break my fix' })).not.toBeInTheDocument()
  })

  it('says why, naming the requirement, when the design is violated', async () => {
    await open('?surface=macro')
    const card = await screen.findByRole('region', { name: 'Attack the fix' })
    expect(card).toHaveTextContent(/Break my fix needs a design that holds; this one is violated: .+\./)
    expect(within(card).queryByRole('button')).not.toBeInTheDocument()
  })

  it('names two violated requirements with "and", and sits after the proposed fix it is about', async () => {
    await open('?surface=macro')
    const card = await screen.findByRole('region', { name: 'Attack the fix' })
    expect(card).toHaveTextContent(/this one is violated: [^,]+ and [^,]+\.$/)
    const fix = screen.getByRole('region', { name: 'Proposed fix waiting' })
    expect(fix.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const decision = screen.getByRole('region', { name: 'Open decision' })
    expect(decision.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('says it needs a decided design when the checker answers Unknown, and never treats that as a pass', async () => {
    await open('?surface=macro&scenario=limit')
    const card = await screen.findByRole('region', { name: 'Attack the fix' })
    expect(card).toHaveTextContent(/Break my fix needs a design that holds; the checker could not decide this one/)
    expect(within(card).queryByRole('button')).not.toBeInTheDocument()
  })
})

describe('attack results', () => {
  it('SURVIVED on real engine output: the rollout fix survives 5 of 5 attacks, shown as not a proof', () => {
    const model = rolloutFixed as unknown as Model
    const result = createEngine().attack(model)
    expect(result.verdict).toBe('SURVIVED')
    render(<AttackView model={model} result={result} onPlay={() => {}} />)
    expect(screen.getByText('Your fix survived these attacks')).toBeInTheDocument()
    expect(screen.getByText(/None of the 5 changes below broke the fix/)).toBeInTheDocument()
    expect(screen.getByText(/This is not a proof/)).toBeInTheDocument()
    const tried = within(screen.getByRole('list', { name: 'Attacks tried' })).getAllByRole('listitem')
    expect(tried).toHaveLength(5)
    expect(within(screen.getByRole('list', { name: 'Attacks tried' })).getAllByText('Held')).toHaveLength(5)
  })

  it('SURVIVED lists what was tried and says it is not a proof', () => {
    render(<AttackView model={v1Adopted} result={held(attack1)} onPlay={() => {}} />)
    expect(screen.getByText('Your fix survived these attacks')).toBeInTheDocument()
    expect(screen.getByText(/This is not a proof/)).toBeInTheDocument()
    expect(within(screen.getByRole('list', { name: 'Attacks tried' })).getAllByRole('listitem')).toHaveLength(10)
    expect(screen.queryByText('Your fix breaks')).not.toBeInTheDocument()
  })

  it('UNKNOWN with nothing to try gives the reason and never says survived', () => {
    const none: AttackResult = { ...attack1, verdict: 'UNKNOWN', attacks: [], smallest: undefined, unknown: { code: 'NO_ATTACKS', detail: 'No mutant could be built.' } }
    render(<AttackView model={v1Adopted} result={none} onPlay={() => {}} />)
    expect(screen.getByText('NO_ATTACKS')).toBeInTheDocument()
    expect(screen.queryByText(/survived/i)).not.toBeInTheDocument()
  })

  it('a BROKEN result without the trace that backs it is not shown as broken', () => {
    const bare: AttackResult = { ...attack1, attacks: attack1.attacks.map((a) => ({ ...a, trace: undefined })) }
    render(<AttackView model={v1Adopted} result={bare} onPlay={() => {}} />)
    expect(screen.queryByText('Your fix breaks')).not.toBeInTheDocument()
    expect(screen.getByText(/did not attach the evidence/)).toBeInTheDocument()
  })
})

describe('a Survived attack result on a design that is not current (Codex review (1-rest))', () => {
  it('on a stale design reads Needs reconfirming with the stale line, never Survived', () => {
    render(<AttackView model={v1Adopted} result={held(attack1)} onPlay={() => {}} staleness={{ ids: new Set(['keyRetention']), unread: false }} />)
    const view = screen.getByRole('region', { name: 'Break my fix' })
    expect(view).not.toHaveTextContent(/survived/i)
    expect(within(view.querySelector('.cp-ws-head') as HTMLElement).getByText('Needs reconfirming')).toBeInTheDocument()
    expect(view).toHaveTextContent(/1 card quotes a sentence that changed on the page/)
  })

  it('with unread page text reads Unknown, never Survived', () => {
    render(<AttackView model={v1Adopted} result={held(attack1)} onPlay={() => {}} staleness={{ ids: new Set(), unread: true }} />)
    const view = screen.getByRole('region', { name: 'Break my fix' })
    expect(view).not.toHaveTextContent(/survived/i)
    expect(within(view.querySelector('.cp-ws-head') as HTMLElement).getByText('Unknown')).toBeInTheDocument()
    expect(view).toHaveTextContent(/The page text could not be read just now/)
  })
})

describe('the attacks tried, on a design that is not current (Codex review 2, (e))', () => {
  it('no row reads Held; each reads Needs reconfirming', () => {
    render(<AttackView model={v1Adopted} result={held(attack1)} onPlay={() => {}} staleness={{ ids: new Set(['keyRetention']), unread: false }} />)
    const rows = within(screen.getByRole('list', { name: 'Attacks tried' })).getAllByRole('listitem')
    expect(rows).toHaveLength(10)
    for (const row of rows) {
      expect(row).not.toHaveTextContent('Held')
      expect(row).toHaveTextContent('Needs reconfirming')
    }
  })
})
