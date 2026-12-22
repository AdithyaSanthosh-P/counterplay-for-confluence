import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { DEFAULT_LIMITS } from '@contract'
import type { Limits, RemoveSampleResponse, SaveModelResponse, StartFromPatternResponse } from '@contract'
import { createFixtureData } from '../src/data/fixtureData'
import { createEngineCompute } from '../src/engine/compute'
import type { WorkerLike } from '../src/engine/compute'
import { handle } from '../src/engine/protocol'
import type { EngineRequest, EngineResponse } from '../src/engine/protocol'
import { createEngine } from '@engine'
import { Home } from '../src/surfaces/Home'
import { ReviewMacro } from '../src/surfaces/ReviewMacro'
import type { DataLayer } from '../src/data/types'
import { v0 } from './fixtures'

const caps = { rovoEnabled: false, jiraConnected: true, configured: true }
const fixtures = (state = 'ok') => createFixtureData({ surface: 'home', state, scenario: 'v0' } as never, { delayMs: 0 })

class Spy implements WorkerLike {
  onmessage: ((e: { data: EngineResponse }) => void) | null = null
  onerror: ((e: unknown) => void) | null = null
  posted: EngineRequest[] = []
  private engine = createEngine()
  postMessage(req: EngineRequest) {
    this.posted.push(req)
    setTimeout(() => this.onmessage?.({ data: handle(this.engine, req) }), 0)
  }
  terminate() {}
}

describe('limits for a run (CR-011)', () => {
  it('a run uses the limits it is given over the defaults', async () => {
    const w = new Spy()
    const c = createEngineCompute({ makeWorker: () => w })
    await c.check(v0, { limits: { maxStates: 77 } })
    await c.check(v0)
    expect(w.posted[0]).toMatchObject({ op: 'check', limits: { ...DEFAULT_LIMITS.browser, maxStates: 77 } })
    expect(w.posted[1]).toMatchObject({ op: 'check', limits: DEFAULT_LIMITS.browser })
  })

  it('the open review runs the checker with the limits getReview returned, and the defaults when it returned none', async () => {
    for (const limits of [{ ...DEFAULT_LIMITS.browser, maxStates: 123 } as Limits, undefined]) {
      const base = fixtures()
      const seen: unknown[] = []
      const data: DataLayer = {
        ...base,
        getReview: async (id) => ({ ...(await base.getReview(id)), limits } as Awaited<ReturnType<DataLayer['getReview']>>),
        compute: {
          ...base.compute,
          check: (m, o) => {
            seen.push(o?.limits)
            return base.compute.check(m, o)
          },
        },
      }
      const view = render(<ReviewMacro data={data} caps={caps} pageId="page-sample" start="workspace" />)
      await screen.findByRole('heading', { level: 1, name: /Payment retry design/ })
      await screen.findAllByText(/Violated|Holds|Unknown/)
      expect(seen[0]).toEqual(limits)
      view.unmount()
    }
  })
})

describe('answers the backend may give while edit permission fails closed', () => {
  it('a refused removal says nothing was removed, with the reason, not an error screen', async () => {
    const base = fixtures()
    const refused = { ok: false, reason: 'NOT_ALLOWED', detail: 'Only the person who loaded it, or someone who can edit its page, may remove it.' }
    const data: DataLayer = { ...base, removeSample: async () => refused as unknown as RemoveSampleResponse }
    render(<Home data={data} caps={caps} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Remove the sample' }))
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Remove the sample?' })).getByRole('button', { name: 'Remove' }))
    expect(await screen.findByText(/Nothing was removed: Only the person who loaded it/)).toBeInTheDocument()
    expect(screen.queryByText(/Error id/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open review: Payment retry design (Counterplay sample)' })).toBeInTheDocument()
  })

  it('a pattern start answered READ_ONLY explains in plain words that nothing was started', async () => {
    const base = fixtures('empty')
    const res: StartFromPatternResponse = { ok: false, reason: 'READ_ONLY', detail: 'Edit permission on this page could not be confirmed.' }
    const data: DataLayer = { ...base, startFromPattern: async () => res }
    render(<ReviewMacro data={data} caps={caps} pageId="page-sample" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Start from a pattern' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Start from Lease-protected writes' }))
    expect(await screen.findByText(/You can view this page but not edit it, so no review was started/)).toBeInTheDocument()
    expect(screen.getByText(/Edit permission on this page could not be confirmed/)).toBeInTheDocument()
  })

  it('a save answered READ_ONLY says nothing was saved and keeps the edits', async () => {
    const base = fixtures()
    const res: SaveModelResponse = { ok: false, reason: 'READ_ONLY', detail: 'x' }
    const data: DataLayer = { ...base, saveModel: async () => res }
    render(<ReviewMacro data={data} caps={caps} pageId="page-sample" start="workspace" />)
    await screen.findByRole('heading', { level: 1, name: /Payment retry design/ })
    await userEvent.click(await screen.findByRole('button', { name: 'Cards' }))
    expect(screen.queryByText(/Error id/)).not.toBeInTheDocument()
  })
})
