import { describe, expect, it, vi } from 'vitest'
import type { CheckResult, Engine } from '@contract'
import { createEngine } from '@engine'
import { createEngineCompute } from '../src/engine/compute'
import type { WorkerLike } from '../src/engine/compute'
import { handle } from '../src/engine/protocol'
import type { EngineRequest, EngineResponse } from '../src/engine/protocol'
import { attack1, check0, solve0, v0, v1Adopted } from './fixtures'

const strip = <T extends { stats: { ms: number } }>(r: T): T => ({ ...r, stats: { ...r.stats, ms: 0 } })

/** A worker that runs the real handler asynchronously, like the browser would. */
class FakeWorker implements WorkerLike {
  static made = 0
  onmessage: ((e: { data: EngineResponse }) => void) | null = null
  onerror: ((e: unknown) => void) | null = null
  terminated = false
  posted: EngineRequest[] = []
  private engine = createEngine()
  constructor(private mode: 'ok' | 'silent' | 'fail-at-start' = 'ok') {
    FakeWorker.made++
  }
  postMessage(req: EngineRequest) {
    this.posted.push(req)
    if (this.mode === 'silent') return
    if (this.mode === 'fail-at-start') return void setTimeout(() => this.onerror?.(new Error('blocked')), 0)
    setTimeout(() => !this.terminated && this.onmessage?.({ data: handle(this.engine, req) }), 0)
  }
  terminate() {
    this.terminated = true
  }
}

describe('the engine behind the page', () => {
  it('in a worker gives exactly the engine answers', async () => {
    const c = createEngineCompute({ makeWorker: () => new FakeWorker() })
    expect(strip((await c.check(v0)) as CheckResult)).toEqual(check0)
    expect(strip(await c.solve(v0, 'client'))).toEqual(solve0)
    expect(strip(await c.attack(v1Adopted))).toEqual(attack1)
    expect(c.where()).toBe('worker')
  })

  it('falls back to the main thread when no worker can be made, with the same answers', async () => {
    const c = createEngineCompute({ makeWorker: () => { throw new Error('no workers here') } })
    expect(strip(await c.check(v0))).toEqual(check0)
    expect(strip(await c.attack(v1Adopted))).toEqual(attack1)
    expect(c.where()).toBe('main-thread')
  })

  it('falls back when the worker fails to start, and reruns what was waiting', async () => {
    const c = createEngineCompute({ makeWorker: () => new FakeWorker('fail-at-start') })
    expect(strip(await c.check(v0))).toEqual(check0)
    expect(c.where()).toBe('main-thread')
  })

  it('can be forced onto the main thread', async () => {
    const make = vi.fn(() => new FakeWorker())
    const c = createEngineCompute({ makeWorker: make, forceMainThread: true })
    expect(strip(await c.check(v0))).toEqual(check0)
    expect(make).not.toHaveBeenCalled()
  })

  it('reports elapsed time while it runs', async () => {
    const seen: number[] = []
    const c = createEngineCompute({ makeWorker: () => new FakeWorker('silent'), tickMs: 5, graceMs: 300, limits: { maxMs: 10 } })
    await expect(c.check(v0, { onProgress: (p) => seen.push(p.elapsedMs) })).rejects.toThrow(/did not answer/)
    expect(seen.length).toBeGreaterThan(1)
    expect(seen[seen.length - 1]!).toBeGreaterThan(seen[0]!)
  })

  it('stop cancels the run, ends the worker and starts a fresh one for the next run', async () => {
    const workers: FakeWorker[] = []
    let first = true
    const c = createEngineCompute({
      makeWorker: () => {
        const w = new FakeWorker(first ? 'silent' : 'ok')
        first = false
        workers.push(w)
        return w
      },
    })
    const ac = new AbortController()
    const running = c.check(v0, { signal: ac.signal })
    ac.abort()
    await expect(running).rejects.toMatchObject({ name: 'AbortError' })
    expect(workers[0]!.terminated).toBe(true)
    expect(strip(await c.check(v0))).toEqual(check0)
    expect(workers).toHaveLength(2)
  })

  it('an engine that throws comes back as an error, never as a result', () => {
    const broken = { check: () => { throw new Error('boom') } } as unknown as Engine
    expect(handle(broken, { id: 1, op: 'check', model: v0 })).toEqual({ id: 1, ok: false, message: 'boom' })
  })
})
