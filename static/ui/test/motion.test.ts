import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { reducedMotion, scrollBehavior } from '../src/lib/motion'
import { TracePlayer } from '../src/player/TracePlayer'
import { Skeleton } from '../src/components/States'
import { SolveOutcome } from '../src/proof/SolveOutcome'
import { oneChargeTrace, solve0, v0 } from './fixtures'

const css = readFileSync(join(__dirname, '../src/styles.css'), 'utf8')
/** The rules inside the one reduced-motion block that carries the motion tokens. */
const reducedBlock = (() => {
  const at = css.search(/@media \(prefers-reduced-motion: reduce\) \{\s*:root/)
  if (at < 0) return ''
  let depth = 0
  for (let i = css.indexOf('{', at); i < css.length; i++) {
    if (css[i] === '{') depth++
    else if (css[i] === '}' && --depth === 0) return css.slice(at, i + 1)
  }
  return ''
})()
const tokens = [...new Set([...css.matchAll(/(--cp-(?:dur|rise|stagger|press|pop|ease)[\w-]*)\s*:/g)].map((m) => m[1]!))]

describe('motion rules in styles.css (T-UI-MOTION)', () => {
  it('defines the motion tokens on :root', () => {
    expect(tokens).toEqual(expect.arrayContaining(['--cp-dur-fast', '--cp-dur', '--cp-dur-slow', '--cp-ease', '--cp-rise', '--cp-stagger']))
  })

  it('has a reduced-motion block that resets every distance, stagger and duration token', () => {
    expect(reducedBlock).not.toBe('')
    for (const t of tokens.filter((t) => t !== '--cp-ease')) expect(reducedBlock, t).toContain(`${t}:`)
    expect(reducedBlock).toMatch(/--cp-rise:\s*0/)
    expect(reducedBlock).toMatch(/--cp-stagger:\s*0/)
  })

  it('times every transition and animation with a token, so the reduced path reaches it', () => {
    const lines = css.split('\n').filter((l) => /^\s*(transition|animation)(-duration)?\s*:/.test(l) && !/:\s*none/.test(l))
    expect(lines.length).toBeGreaterThan(0)
    // The skeleton pulse is a loop with its own reduced-motion rule (animation: none).
    const untimed = lines.filter((l) => !l.includes('var(--cp-dur') && !l.includes('cp-pulse'))
    expect(untimed).toEqual([])
  })

  it('transitions only transform and opacity, except the highlight colour coord allowed on <mark>', () => {
    const props = [...css.matchAll(/^\s*transition(?:-property)?\s*:\s*([^;]+);/gm)].flatMap((m) =>
      m[1]!.split(',').map((p) => p.trim().split(/\s+/)[0]!),
    )
    const allowed = new Set(['transform', 'opacity', 'background-color', 'none'])
    expect(props.filter((p) => !allowed.has(p))).toEqual([])
    const colourAt = [...css.matchAll(/([^{}]+)\{[^}]*transition[^;]*background-color/g)].map((m) => m[1]!.trim())
    expect(colourAt.every((sel) => sel.includes('cp-mark'))).toBe(true)
  })

  it('animates only transform and opacity in keyframes, except the highlight fade', () => {
    const frames = [...css.matchAll(/@keyframes\s+([\w-]+)\s*\{([\s\S]*?)\n\}/g)]
    for (const [, name, body] of frames) {
      const props = [...body!.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1])
      const allowed = name === 'cp-mark-in' ? ['background-color', 'box-shadow'] : ['transform', 'opacity']
      expect(props.filter((p) => !allowed.includes(p!)), name).toEqual([])
    }
  })
})

describe('panels, folds and touch (T-UI-MOTION 3)', () => {
  const rule = (selector: string) => {
    const i = css.indexOf(`${selector} {`)
    return i < 0 ? '' : css.slice(i, css.indexOf('}', i))
  }

  it('reserves the scrollbar gutter, so a scrollbar appearing does not shift the page sideways', () => {
    expect(rule('html')).toMatch(/scrollbar-gutter:\s*stable/)
  })

  it('opens folds and confirm panels with a short entrance from their trigger; closing is instant', () => {
    expect(rule('.cp-fold[open] > :not(summary)')).toMatch(/animation:\s*cp-enter var\(--cp-dur-fast\)/)
    expect(rule('.cp-confirm')).toMatch(/animation:\s*cp-enter var\(--cp-dur-fast\)/)
  })

  it('gives every enabled button press feedback, which reduced motion turns off', () => {
    expect(rule('#root button:not(:disabled):active')).toMatch(/transform:\s*scale\(var\(--cp-press\)\)/)
    expect(reducedBlock).toMatch(/--cp-press:\s*1/)
  })

  it('shapes the designs skeleton like the rows it stands for, so the list does not push the page down', () => {
    const { container } = render(createElement(Skeleton, { label: 'Loading designs', rows: 3, card: true }))
    expect(container.querySelectorAll('.cp-rows > li')).toHaveLength(3)
    expect(screen.getByRole('status', { name: 'Loading designs' })).toBeInTheDocument()
  })

  it('sets the climax heading one type step up', () => {
    const { container } = render(createElement(SolveOutcome, { model: v0, result: solve0 }))
    expect(container.querySelector('h2')!.className).toContain('cp-h2-hero')
    expect(rule('.cp-h2-hero')).toMatch(/var\(--ds-font-heading-medium/)
  })
})

describe('reduced-motion helpers', () => {
  afterEach(() => vi.restoreAllMocks())
  const stub = (matches: boolean) => vi.spyOn(window, 'matchMedia').mockImplementation((q: string) => ({ matches, media: q }) as MediaQueryList)

  it('reads the reduced-motion preference', () => {
    stub(true)
    expect(reducedMotion()).toBe(true)
    expect(scrollBehavior()).toBe('auto')
    stub(false)
    expect(reducedMotion()).toBe(false)
    expect(scrollBehavior()).toBe('smooth')
  })
})

describe('playback keeps its controls still (no layout thrash)', () => {
  const height = () => Number(screen.getByRole('img', { name: /Time-space diagram/ }).getAttribute('viewBox')!.split(' ')[3])

  it('reserves the diagram height for the whole trace, so stepping never moves the controls', async () => {
    render(createElement(TracePlayer, { model: v0, steps: oneChargeTrace.steps, gateDecisions: false, stepMs: 5 }))
    const before = height()
    for (let i = 0; i < 4; i++) {
      await userEvent.click(screen.getByRole('button', { name: 'Step forward' }))
      expect(height()).toBe(before)
    }
  })

  it('moves the current-step band with a transform, so a fast step retargets from where it is', async () => {
    const { container } = render(createElement(TracePlayer, { model: v0, steps: oneChargeTrace.steps, gateDecisions: false, stepMs: 5 }))
    await userEvent.click(screen.getByRole('button', { name: 'Step forward' }))
    const band = container.querySelector('.cp-band') as SVGRectElement
    const first = band.style.transform
    expect(first).toMatch(/translateY\(\d+px\)/)
    expect(band.getAttribute('y')).toBe('0')
    await userEvent.click(screen.getByRole('button', { name: 'Step forward' }))
    expect(container.querySelector('.cp-band')).toBe(band)
    expect(band.style.transform).not.toBe(first)
  })

  it('lands the decision in the step card’s reserved place, so nothing below it jumps when "retry or stop?" arrives', async () => {
    const { container } = render(createElement(TracePlayer, { model: v0, steps: oneChargeTrace.steps, gateDecisions: true, stepMs: 5 }))
    const card = container.querySelector('.cp-step-card') as HTMLElement
    const reserved = card.style.minHeight
    expect(parseInt(reserved)).toBeGreaterThanOrEqual(200)
    await userEvent.click(screen.getByRole('button', { name: 'Go to the end' }))
    const prompt = await screen.findByRole('group', { name: /^Decision/ })
    expect(prompt.parentElement).toBe(card.parentElement)
    expect(card.parentElement!.className).toBe('cp-step-slot')
    expect(card.style.minHeight).toBe(reserved)
    expect(card.className).toContain('cp-step-card-under')
  })

  it('reserves the step card height for the longest step, so the step list does not jump', async () => {
    const { container } = render(createElement(TracePlayer, { model: v0, steps: oneChargeTrace.steps, gateDecisions: false, stepMs: 5 }))
    const card = container.querySelector('.cp-step-card') as HTMLElement
    const reserved = card.style.minHeight
    expect(reserved).toMatch(/px$/)
    await userEvent.click(screen.getByRole('button', { name: 'Step forward' }))
    expect(card.style.minHeight).toBe(reserved)
  })
})
