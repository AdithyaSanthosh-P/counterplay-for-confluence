import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { TracePlayer } from '../src/player/TracePlayer'
import { oneChargeTrace, paidTrace, smallestAttackTrace, v0, v1Adopted } from './fixtures'

const renderPlayer = (props: Partial<React.ComponentProps<typeof TracePlayer>> = {}) =>
  render(<TracePlayer model={v0} steps={oneChargeTrace.steps} gateDecisions={false} stepMs={5} {...props} />)

const stepNo = () => screen.getByTestId('step-counter').textContent

describe('trace player controls', () => {
  it('starts before the first step', () => {
    renderPlayer()
    expect(stepNo()).toBe('Step 0 of 8')
    expect(screen.getByText('Nothing has happened yet.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Step back' })).toBeDisabled()
  })

  it('steps forward and back, showing the engine caption of the step just taken', async () => {
    renderPlayer()
    await userEvent.click(screen.getByRole('button', { name: 'Step forward' }))
    expect(stepNo()).toBe('Step 1 of 8')
    expect(screen.getByTestId('caption')).toHaveTextContent('Checkout service: Send the payment request')
    await userEvent.click(screen.getByRole('button', { name: 'Step forward' }))
    expect(screen.getByTestId('caption')).toHaveTextContent('Payment provider: receives Payment request → Charge the card')
    await userEvent.click(screen.getByRole('button', { name: 'Step back' }))
    expect(stepNo()).toBe('Step 1 of 8')
    expect(screen.getByTestId('caption')).toHaveTextContent('Checkout service: Send the payment request')
  })

  it('lists what changed and the cards the step exercised', async () => {
    renderPlayer()
    await userEvent.click(screen.getByRole('button', { name: 'Step forward' }))
    expect(screen.getByText('Order phase: idle → waiting')).toBeInTheDocument()
    expect(screen.getByText('Requests sent: 0 → 1')).toBeInTheDocument()
    const cards = screen.getByRole('list', { name: 'Cards this step used' })
    expect(within(cards).getByText('Send the payment request')).toBeInTheDocument()
    expect(within(cards).getByText('Payment timer')).toBeInTheDocument()
  })

  it('reports the exercised cards so the doc pane can highlight their sentences', async () => {
    const onFocusCards = vi.fn()
    renderPlayer({ onFocusCards })
    await userEvent.click(screen.getByRole('button', { name: 'Step forward' }))
    expect(onFocusCards).toHaveBeenLastCalledWith(['start', 'phase', 'attempts', 'pay', 'payTimer'])
    await userEvent.click(screen.getByRole('button', { name: 'Step back' }))
    expect(onFocusCards).toHaveBeenLastCalledWith([])
  })

  it('the 8-step trace plays to the end and can be stepped backwards from there', async () => {
    renderPlayer()
    await userEvent.click(screen.getByRole('button', { name: 'Play' }))
    await waitFor(() => expect(stepNo()).toBe('Step 8 of 8'))
    expect(screen.getByRole('button', { name: 'Step forward' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Step back' }))
    expect(stepNo()).toBe('Step 7 of 8')
  })

  it('the 11-step trace plays too', async () => {
    renderPlayer({ steps: paidTrace.steps })
    await userEvent.click(screen.getByRole('button', { name: 'Play' }))
    await waitFor(() => expect(stepNo()).toBe('Step 11 of 11'))
  })

  it('pauses', async () => {
    renderPlayer({ stepMs: 40 })
    await userEvent.click(screen.getByRole('button', { name: 'Play' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Pause' }))
    const at = stepNo()
    await new Promise((r) => setTimeout(r, 120))
    expect(stepNo()).toBe(at)
  })

  it('scrubs with the slider', () => {
    renderPlayer()
    const slider = screen.getByRole('slider', { name: 'Step' })
    expect(slider).toHaveAttribute('max', '8')
    fireEvent.change(slider, { target: { value: '3' } })
    expect(stepNo()).toBe('Step 3 of 8')
    expect(slider).toHaveAttribute('aria-valuetext', expect.stringContaining('Step 3 of 8'))
  })

  it('jumps to the start and the end', async () => {
    renderPlayer()
    await userEvent.click(screen.getByRole('button', { name: 'Go to the end' }))
    expect(stepNo()).toBe('Step 8 of 8')
    await userEvent.click(screen.getByRole('button', { name: 'Go to the start' }))
    expect(stepNo()).toBe('Step 0 of 8')
  })

  it('replays a trace that was replaced', () => {
    const { rerender } = renderPlayer()
    fireEvent.change(screen.getByRole('slider', { name: 'Step' }), { target: { value: '3' } })
    rerender(<TracePlayer model={v0} steps={paidTrace.steps} gateDecisions={false} stepMs={5} />)
    expect(stepNo()).toBe('Step 0 of 11')
  })
})

describe('trace player keyboard', () => {
  it('works with the keyboard alone', async () => {
    renderPlayer()
    const group = screen.getByRole('group', { name: 'Execution player' })
    group.focus()
    await userEvent.keyboard('{ArrowRight}{ArrowRight}')
    expect(stepNo()).toBe('Step 2 of 8')
    await userEvent.keyboard('{ArrowLeft}')
    expect(stepNo()).toBe('Step 1 of 8')
    await userEvent.keyboard('{End}')
    expect(stepNo()).toBe('Step 8 of 8')
    await userEvent.keyboard('{Home}')
    expect(stepNo()).toBe('Step 0 of 8')
  })

  it('space plays and pauses from the group', async () => {
    renderPlayer({ stepMs: 5 })
    screen.getByRole('group', { name: 'Execution player' }).focus()
    await userEvent.keyboard(' ')
    await waitFor(() => expect(stepNo()).toBe('Step 8 of 8'))
  })

  it('every control is a focusable button or slider', () => {
    renderPlayer()
    for (const name of ['Go to the start', 'Step back', 'Play', 'Step forward', 'Go to the end']) {
      expect(screen.getByRole('button', { name })).not.toHaveAttribute('tabindex', '-1')
    }
    expect(screen.getByRole('slider', { name: 'Step' })).toBeInTheDocument()
  })
})

describe('time-space diagram', () => {
  it('draws one lane per actor and a distinct lost message', async () => {
    const { container } = renderPlayer()
    expect(screen.getByRole('img', { name: /Checkout service.*Payment provider/s })).toBeInTheDocument()
    fireEvent.change(screen.getByRole('slider', { name: 'Step' }), { target: { value: '3' } })
    expect(container.querySelectorAll('[data-fate="delivered"]')).toHaveLength(1)
    expect(container.querySelectorAll('[data-fate="lost"]')).toHaveLength(1)
    expect(container.querySelector('[data-fate="lost"]')?.textContent).toMatch(/lost/i)
  })

  it('does not draw steps that have not happened yet', () => {
    const { container } = renderPlayer({ gateDecisions: true })
    fireEvent.change(screen.getByRole('slider', { name: 'Step' }), { target: { value: '2' } })
    expect(container.querySelectorAll('[data-row]')).toHaveLength(2)
  })

  it('marks the current step and lets you click any played step in the list', async () => {
    renderPlayer()
    fireEvent.change(screen.getByRole('slider', { name: 'Step' }), { target: { value: '4' } })
    const list = screen.getByRole('list', { name: 'Steps' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(8)
    expect(within(list).getAllByRole('button', { current: 'step' })).toHaveLength(1)
    await userEvent.click(within(list).getAllByRole('button')[1]!)
    expect(stepNo()).toBe('Step 2 of 8')
  })
})

describe('open decision', () => {
  it('stops at the timeout and asks the viewer to choose, without showing what follows', async () => {
    const { container } = renderPlayer({ gateDecisions: true })
    await userEvent.click(screen.getByRole('button', { name: 'Play' }))
    await waitFor(() => expect(stepNo()).toBe('Step 6'))
    await new Promise((r) => setTimeout(r, 60))
    expect(stepNo()).toBe('Step 6')
    const prompt = screen.getByRole('group', { name: /^Decision/ })
    expect(within(prompt).getByText(/Payment timer fires at tick 3/)).toBeInTheDocument()
    // a11y pass: focus lands on Retry, so the group itself carries the question and the situation for a screen reader
    expect(prompt).toHaveAccessibleName('Decision: On timeout: retry or stop?')
    expect(prompt).toHaveAccessibleDescription(
      'Checkout service: Payment timer fires at tick 3. What should it do? You can see both services. Checkout service only knows that no confirmation arrived.',
    )
    expect(within(prompt).getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(within(prompt).getByRole('button', { name: 'Stop' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Step forward' })).toBeDisabled()
    expect(container.querySelectorAll('[data-row]')).toHaveLength(6)
  })

  it('cannot be skipped by scrubbing or jumping to the end', async () => {
    renderPlayer({ gateDecisions: true })
    await userEvent.click(screen.getByRole('button', { name: 'Go to the end' }))
    expect(stepNo()).toBe('Step 6')
    expect(screen.getByRole('slider', { name: 'Step' })).toHaveAttribute('max', '6')
  })

  it('reports the choice and lets playback continue', async () => {
    const onDecide = vi.fn()
    renderPlayer({ gateDecisions: true, onDecide })
    await userEvent.click(screen.getByRole('button', { name: 'Go to the end' }))
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(onDecide).toHaveBeenCalledWith('stop', 'onTimeout')
    expect(screen.queryByRole('group', { name: /^Decision/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Step forward' })).toBeEnabled()
  })

  it('stops at the decision in the 11-step trace too', async () => {
    renderPlayer({ gateDecisions: true, steps: paidTrace.steps })
    await userEvent.click(screen.getByRole('button', { name: 'Go to the end' }))
    expect(stepNo()).toBe('Step 5')
  })

  it('does not stop when the design already has a policy for that decision', async () => {
    renderPlayer({ model: v1Adopted, steps: smallestAttackTrace.steps, gateDecisions: true })
    await userEvent.click(screen.getByRole('button', { name: 'Go to the end' }))
    expect(stepNo()).toBe('Step 9 of 9')
    expect(screen.queryByRole('group', { name: /^Decision/ })).not.toBeInTheDocument()
  })

  it('puts keyboard focus on the first option', async () => {
    renderPlayer({ gateDecisions: true })
    await userEvent.click(screen.getByRole('button', { name: 'Go to the end' }))
    expect(screen.getByRole('button', { name: 'Retry' })).toHaveFocus()
  })
})

describe('what the diagram does not repeat or reveal', () => {
  it('writes each instant in the diagram once', () => {
    const { container } = renderPlayer({ steps: paidTrace.steps })
    fireEvent.change(screen.getByRole('slider', { name: 'Step' }), { target: { value: '2' } })
    const labels = [...container.querySelectorAll('.cp-gutter')].map((t) => t.textContent)
    expect(labels).toEqual(['tick 0'])
  })

  it('shows no total at the decision, so the length of the rest of the trace stays hidden', async () => {
    renderPlayer({ gateDecisions: true })
    await userEvent.click(screen.getByRole('button', { name: 'Go to the end' }))
    expect(stepNo()).toBe('Step 6')
    expect(screen.getByRole('slider', { name: 'Step' })).toHaveAttribute('aria-valuetext', expect.not.stringContaining(' of '))
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(stepNo()).toBe('Step 6 of 8')
  })
})

describe('what the deciding actor knows (review-fixes-6 item 10)', () => {
  const reachPrompt = async (props: Partial<React.ComponentProps<typeof TracePlayer>>) => {
    renderPlayer({ gateDecisions: true, ...props })
    await userEvent.click(screen.getByRole('button', { name: 'Go to the end' }))
    return screen.getByRole('group', { name: /^Decision/ })
  }

  it('says the viewer sees both services, and the deciding one only knows that no confirmation arrived', async () => {
    const prompt = await reachPrompt({})
    expect(within(prompt).getByText('You can see both services. Checkout service only knows that no confirmation arrived.')).toBeInTheDocument()
  })

  it('takes the names from the model, never a fixed "Checkout"', async () => {
    const renamed = structuredClone(v0)
    renamed.actors.find((a) => a.id === 'client')!.label = 'Order desk'
    const confirm = renamed.transitions.find((t) => t.effects.some((e) => 'cancelTimer' in e))!
    const msg = renamed.messages.find((m) => confirm.trigger.on === 'receive' && m.id === confirm.trigger.message)!
    msg.label = 'Receipt'
    const prompt = await reachPrompt({ model: renamed })
    expect(within(prompt).getByText('You can see both services. Order desk only knows that no receipt arrived.')).toBeInTheDocument()
  })
})
