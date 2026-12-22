import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from '../src/App'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createFixtureData } from '../src/data/fixtureData'
import { Home } from '../src/surfaces/Home'
import { TracePlayer } from '../src/player/TracePlayer'
import { oneChargeTrace, v0 } from './fixtures'

/**
 * Layout found in the 380 px / dark-mode sweep. Tests run with css: false (a ?raw import comes back empty), so the real stylesheet is read from disk and injected here and
 * jsdom computes styles from it. jsdom has no layout, so these pin the rules that make the narrow view work; the sweep
 * itself is read in a browser.
 */
let style: HTMLStyleElement
beforeAll(() => {
  style = document.createElement('style')
  style.textContent = readFileSync(resolve(__dirname, '../src/styles.css'), 'utf8')
  document.head.appendChild(style)
})
afterAll(() => style.remove())

const caps = { rovoEnabled: false, jiraConnected: true, configured: true }
const fx = () => createFixtureData({ surface: 'home', state: 'ok', scenario: 'v0', admin: true } as never, { delayMs: 0 })
const css = (el: Element) => getComputedStyle(el)

describe('home at narrow widths', () => {
  it('each settings field puts its label above its input, so one field never runs into the next', async () => {
    render(<Home data={fx()} caps={caps} />)
    const card = await screen.findByRole('region', { name: 'Settings' })
    const input = await within(card).findByRole('spinbutton', { name: 'Seconds the browser check may run' })
    const label = input.closest('label')!
    expect(css(label).display).toBe('grid')
    expect(css(label.parentElement!).display).toBe('grid')
  })

  it('a reviewed design row wraps its verdict and actions under the title instead of squeezing the title', async () => {
    render(<Home data={fx()} caps={caps} />)
    const row = (await screen.findByText('Payment retry design (Counterplay sample)')).closest('li')!
    expect(css(row).display).toBe('flex')
    expect(css(row).flexWrap).toBe('wrap')
  })
})

describe('the review at narrow widths', () => {
  it('a requirement row wraps its buttons under the label, and the buttons wrap among themselves', async () => {
    render(<App deps={{ loadContext: async () => null, fixturesAllowed: true, search: '?surface=macro&state=stale-proposal', delayMs: 0 }} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
    const found = await screen.findByText('What the checker found')
    const actions = found.closest('section, .cp-card')!.querySelector('.cp-req-actions')!
    expect(css(actions).flexWrap).toBe('wrap')
    expect(css(actions.parentElement!).flexWrap).toBe('wrap')
  })

  it("a card's buttons (Edit, Add a condition, Another reading, Remove) wrap instead of running off the frame", async () => {
    render(<App deps={{ loadContext: async () => null, fixturesAllowed: true, search: '?surface=macro', delayMs: 0 }} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Open review' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Cards' }))
    const actions = (await screen.findAllByRole('button', { name: /^Remove/ }))[0]!.closest('.cp-cardrow-actions')!
    expect(css(actions).flexWrap).toBe('wrap')
  })

  it("a title row never squeezes its verdict: at 380 px 'No correct choice exists' read 'No correct choi...'", () => {
    const head = document.createElement('div')
    head.className = 'cp-ws-head'
    head.innerHTML = '<h2>No choice works, and here is why</h2><span>No correct choice exists</span>'
    document.body.appendChild(head)
    expect(css(head).flexWrap).toBe('wrap')
    expect(css(head.lastElementChild!).flexShrink).toBe('0')
    head.remove()
  })

  it('the time-space diagram keeps its text readable in a narrow frame and scrolls sideways instead of shrinking', () => {
    render(<TracePlayer model={v0} steps={oneChargeTrace.steps} gateDecisions={false} stepMs={5} />)
    const svg = screen.getByRole('img', { name: /Time-space diagram/ })
    const natural = Number(svg.getAttribute('viewBox')!.split(' ')[2])
    expect(parseFloat(svg.style.minWidth)).toBeGreaterThanOrEqual(0.8 * natural)
    expect(css(svg.parentElement!).overflowX).toBe('auto')
  })

  it('the two columns of the review may shrink below their content, so one wide row cannot widen the page', () => {
    const grid = document.createElement('div')
    grid.className = 'cp-ws-grid'
    grid.innerHTML = '<div class="cp-ws-main"></div><div class="cp-ws-doc"></div>'
    document.body.appendChild(grid)
    for (const col of grid.children) expect(parseFloat(css(col).minWidth)).toBe(0) // jsdom says '0', a browser '0px'
    grid.remove()
  })
})
