import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { DEFAULT_LIMITS } from '@contract'
import type { CheckResult, DeepCheckJob, GetJobResponse, StartDeepCheckRequest } from '@contract'
import { progressLine } from '../src/components/Running'
import { nextPollMs } from '../src/workspace/DeepCheck'
import { createFixtureData } from '../src/data/fixtureData'
import type { DataLayer } from '../src/data/types'
import { ReviewMacro } from '../src/surfaces/ReviewMacro'

const caps = { rovoEnabled: false, jiraConnected: true, configured: true }
const fixtures = (scenario: 'v0' | 'limit', state = 'ok') => createFixtureData({ surface: 'macro', state, scenario } as never, { delayMs: 0 })
const pageOf = { v0: 'page-sample', limit: 'page-large' }

async function openReview(data: DataLayer, scenario: 'v0' | 'limit') {
  render(<ReviewMacro data={data} caps={caps} pageId={pageOf[scenario]} start="workspace" deepCheckPollMs={5} />)
  await screen.findByRole('region', { name: 'Verdict' })
}

/** A job the server answered with; `over` replaces fields. */
function job(over: Partial<DeepCheckJob> & { elapsedMs?: number }): DeepCheckJob & { elapsedMs: number } {
  return {
    id: 'job-1',
    pageId: 'page-large',
    op: 'check',
    state: 'running',
    startedBy: 'someone',
    queuedAt: '2026-12-17T08:00:00Z',
    modelHash: 'h',
    limits: DEFAULT_LIMITS.consumer,
    elapsedMs: 4200,
    ...over,
  }
}

describe('deep check (T-115 UI)', () => {
  it('is offered when the browser stopped at its limit, runs on the server and shows the answer apart, labelled Deep check', async () => {
    const base = fixtures('limit')
    const sent: StartDeepCheckRequest[] = []
    const data: DataLayer = { ...base, startDeepCheck: async (req) => (sent.push(req), base.startDeepCheck(req)) }
    await openReview(data, 'limit')
    const offer = screen.getByRole('region', { name: 'Deep check' })
    await userEvent.click(within(offer).getByRole('button', { name: 'Run a deep check on the server' }))
    expect(sent).toEqual([{ pageId: 'page-large', op: 'check' }])
    const done = await within(offer).findByText(/^Deep check:/)
    expect(done).toBeInTheDocument()
    expect(offer).toHaveTextContent(`up to ${DEFAULT_LIMITS.consumer.maxStates.toLocaleString()} states`)
    // the browser's own answer is still there, unchanged
    expect(within(screen.getByRole('region', { name: 'Verdict' })).getAllByText('Unknown').length).toBeGreaterThan(0)
  })

  it('is not offered when the browser check decided the design', async () => {
    await openReview(fixtures('v0'), 'v0')
    expect(screen.queryByRole('button', { name: 'Run a deep check on the server' })).not.toBeInTheDocument()
  })

  it('while queued or running shows the elapsed time, never a state count', async () => {
    const base = fixtures('limit')
    const answers: GetJobResponse[] = [{ ok: true, job: job({ state: 'queued', elapsedMs: 1200 }) }, { ok: true, job: job({ state: 'running', elapsedMs: 3400 }) }]
    let n = 0
    const data: DataLayer = { ...base, startDeepCheck: async () => ({ ok: true, jobId: 'job-1' }), getJob: async () => answers[Math.min(n++, answers.length - 1)]! }
    await openReview(data, 'limit')
    await userEvent.click(screen.getByRole('button', { name: 'Run a deep check on the server' }))
    const offer = screen.getByRole('region', { name: 'Deep check' })
    expect(await within(offer).findByText(/3\.4 s so far/)).toBeInTheDocument()
    expect(offer).not.toHaveTextContent(/states explored/)
    expect(progressLine({ elapsedMs: 1500 })).toMatch(/^1\.5 s so far/)
  })

  it('a compact result lists what was not stored', async () => {
    const base = fixtures('limit')
    const result = (await base.compute.check((await base.getReview('page-large')).model!, { limits: DEFAULT_LIMITS.consumer })) as CheckResult
    const data: DataLayer = {
      ...base,
      startDeepCheck: async () => ({ ok: true, jobId: 'job-1' }),
      getJob: async () => ({ ok: true, job: job({ state: 'done', result, compact: true, dropped: ['the trace of an unknown result', 'the strategy list'] }) }),
    }
    await openReview(data, 'limit')
    await userEvent.click(screen.getByRole('button', { name: 'Run a deep check on the server' }))
    const offer = screen.getByRole('region', { name: 'Deep check' })
    expect(await within(offer).findByText(/too large to store in full/)).toBeInTheDocument()
    expect(offer).toHaveTextContent(/the trace of an unknown result/)
    expect(offer).toHaveTextContent(/the strategy list/)
  })

  it('an Unknown deep check is shown as Unknown with its reason, never as a pass', async () => {
    const base = fixtures('limit')
    const unknown = { ...(await base.compute.check((await base.getReview('page-large')).model!)), verdict: 'UNKNOWN' } as CheckResult
    const data: DataLayer = { ...base, startDeepCheck: async () => ({ ok: true, jobId: 'job-1' }), getJob: async () => ({ ok: true, job: job({ state: 'done', result: unknown }) }) }
    await openReview(data, 'limit')
    await userEvent.click(screen.getByRole('button', { name: 'Run a deep check on the server' }))
    const offer = screen.getByRole('region', { name: 'Deep check' })
    expect(await within(offer).findByText(/Deep check: Unknown/)).toBeInTheDocument()
    expect(offer).toHaveTextContent(/not a pass/)
    expect(within(offer).queryByText('Holds')).not.toBeInTheDocument()
  })

  it('a failed job says so and claims nothing', async () => {
    const base = fixtures('limit')
    const data: DataLayer = { ...base, startDeepCheck: async () => ({ ok: true, jobId: 'job-1' }), getJob: async () => ({ ok: true, job: job({ state: 'failed', error: 'ran out of time or memory' }) }) }
    await openReview(data, 'limit')
    await userEvent.click(screen.getByRole('button', { name: 'Run a deep check on the server' }))
    expect(await screen.findByText(/The deep check did not finish: ran out of time or memory\. Nothing is claimed about the design\./)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Run a deep check on the server' })).toBeInTheDocument()
  })

  it('a refused start is said in words', async () => {
    const base = fixtures('limit')
    const data: DataLayer = { ...base, startDeepCheck: async () => ({ ok: false, reason: 'NOT_VISIBLE', detail: 'From the backend.' }) }
    await openReview(data, 'limit')
    await userEvent.click(screen.getByRole('button', { name: 'Run a deep check on the server' }))
    expect(await screen.findByText(/You can no longer read this page, so no deep check was started\. From the backend\./)).toBeInTheDocument()
  })

  it('polls every 1.5 s for the first 15 s, then every 5 s (about 190 calls for a 15-minute run, not 600)', () => {
    expect(nextPollMs(0)).toBe(1500)
    expect(nextPollMs(14_999)).toBe(1500)
    expect(nextPollMs(15_000)).toBe(5000)
    expect(nextPollMs(900_000)).toBe(5000)
    let calls = 0
    for (let t = 0; t < 900_000; t += nextPollMs(t)) calls++
    expect(calls).toBeLessThan(200)
  })
})

describe('deep check: only for the design on screen, and never a stale Holds (Codex review (6))', () => {
  const doneWith = (base: DataLayer, result: CheckResult): DataLayer => ({
    ...base,
    startDeepCheck: async () => ({ ok: true, jobId: 'job-1' }),
    getJob: async () => ({ ok: true, job: job({ state: 'done', result }) }),
  })
  const realResult = async (base: DataLayer) => (await base.compute.check((await base.getReview('page-large')).model!, { limits: DEFAULT_LIMITS.consumer })) as CheckResult

  it('a result computed for another design is not shown: it says the design changed and offers a new run', async () => {
    const base = fixtures('limit')
    await openReview(doneWith(base, { ...(await realResult(base)), modelHash: 'f'.repeat(64) }), 'limit')
    await userEvent.click(screen.getByRole('button', { name: 'Run a deep check on the server' }))
    const offer = screen.getByRole('region', { name: 'Deep check' })
    expect(await within(offer).findByText(/The design changed since this deep check; run it again\./)).toBeInTheDocument()
    expect(within(offer).queryByText(/^Deep check:/)).not.toBeInTheDocument()
    expect(within(offer).getByRole('button', { name: 'Run a deep check on the server' })).toBeInTheDocument()
  })

  it('a result whose provisional flag differs from the design on screen is not shown either', async () => {
    const base = fixtures('limit')
    const r = await realResult(base)
    await openReview(doneWith(base, { ...r, provisional: !r.provisional }), 'limit')
    await userEvent.click(screen.getByRole('button', { name: 'Run a deep check on the server' }))
    const offer = screen.getByRole('region', { name: 'Deep check' })
    expect(await within(offer).findByText(/The design changed since this deep check; run it again\./)).toBeInTheDocument()
  })

  it('a deep Holds on a design whose page changed reads Needs reconfirming', async () => {
    const base = fixtures('limit', 'stale')
    const r = await realResult(base)
    const holds = { ...r, verdict: 'HOLDS', unknown: undefined, requirements: r.requirements.map((q) => ({ ...q, status: 'HOLDS', trace: undefined })) } as CheckResult
    await openReview(doneWith(base, holds), 'limit')
    await userEvent.click(screen.getByRole('button', { name: 'Run a deep check on the server' }))
    const offer = screen.getByRole('region', { name: 'Deep check' })
    expect(await within(offer).findByText('Deep check: Needs reconfirming')).toBeInTheDocument()
    expect(within(offer).queryByText('Holds')).not.toBeInTheDocument()
    expect(offer).not.toHaveTextContent(/Holds within the server's bounds/)
  })
})
