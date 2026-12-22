/**
 * Runs the engine (src/engine) off the page: in a same-origin module worker when one starts, otherwise on the main
 * thread after yielding so the progress line paints first (ADR-011). Same handler, same answers, either way.
 * The engine enforces its own time limit and returns UNKNOWN / TIME_LIMIT; the watchdog here only catches a worker
 * that never answers, and reports that as an error, never as a result.
 */
import type { AttackResult, CheckResult, Diagnostic, Limits, Model, ReplayResult, SolveResult } from '@contract'
import { DEFAULT_LIMITS } from '@contract'
import { DataError } from '../data/types'
import type { Compute, ComputeOptions } from '../data/types'
import { handle } from './protocol'
import type { EngineAnswer, EngineRequest, EngineResponse } from './protocol'

export interface WorkerLike {
  postMessage(req: EngineRequest): void
  terminate(): void
  onmessage: ((e: { data: EngineResponse }) => void) | null
  onerror: ((e: unknown) => void) | null
}

export interface EngineComputeOptions {
  limits?: Partial<Limits>
  /** Per-model limits on top of `limits` (the preview's 'too large' design). */
  limitsFor?: (model: Model) => Partial<Limits>
  /** Defaults to the bundled module worker; throws where workers are unavailable. */
  makeWorker?: () => WorkerLike
  forceMainThread?: boolean
  /** How long past the engine's own time limit to wait before giving up on a silent worker. */
  graceMs?: number
  tickMs?: number
}

type Job = {
  req: EngineRequest
  resolve: (r: EngineAnswer) => void
  reject: (e: unknown) => void
  done: () => void
}

const abortError = () => new DOMException('The check was stopped.', 'AbortError')

const defaultWorker = (): WorkerLike => new Worker(new URL('./engine.worker.ts', import.meta.url), { type: 'module' }) as unknown as WorkerLike

export function createEngineCompute(o: EngineComputeOptions = {}): Compute & { where(): 'worker' | 'main-thread' | 'not started' } {
  const limits: Limits = { ...DEFAULT_LIMITS.browser, ...o.limits }
  const makeWorker = o.makeWorker ?? defaultWorker
  const grace = o.graceMs ?? 15_000
  const tickMs = o.tickMs ?? 100
  const limitsOf = (m: Model, run?: Partial<Limits>): Limits => ({ ...limits, ...o.limitsFor?.(m), ...run })
  const jobs = new Map<number, Job>()
  let nextId = 1
  let worker: WorkerLike | null = null
  let workerAnswered = false
  let mainThread = !!o.forceMainThread

  function startWorker(): WorkerLike | null {
    if (mainThread) return null
    if (worker) return worker
    try {
      const w = makeWorker()
      w.onmessage = (e) => {
        workerAnswered = true
        const job = jobs.get(e.data.id)
        if (!job) return
        if (e.data.ok) job.resolve(e.data.result)
        else job.reject(new DataError(`The checker failed: ${e.data.message}`, 'CP-ENGINE'))
        job.done()
      }
      w.onerror = () => {
        w.terminate()
        worker = null
        if (!workerAnswered) {
          // The worker never started (blocked or unsupported): run everything here from now on.
          mainThread = true
          for (const job of jobs.values()) void runHere(job)
        } else {
          for (const job of [...jobs.values()]) {
            job.reject(new DataError('The checker stopped unexpectedly. Nothing was decided; try again.', 'CP-ENGINE-CRASH'))
            job.done()
          }
        }
      }
      worker = w
      return w
    } catch {
      mainThread = true
      return null
    }
  }

  /** Ends the worker (and whatever it is running) and hands the other waiting runs to a fresh one. */
  function restart(except: number) {
    worker?.terminate()
    worker = null
    for (const [id, job] of jobs) if (id !== except) dispatch(job)
  }

  async function runHere(job: Job) {
    await new Promise((r) => setTimeout(r, 0))
    if (!jobs.has(job.req.id)) return
    const { createEngine } = await import('@engine')
    const res = handle(createEngine(), job.req)
    if (!jobs.has(job.req.id)) return
    if (res.ok) job.resolve(res.result)
    else job.reject(new DataError(`The checker failed: ${res.message}`, 'CP-ENGINE'))
    job.done()
  }

  function dispatch(job: Job) {
    const w = startWorker()
    if (w) w.postMessage(job.req)
    else void runHere(job)
  }

  function run<T extends EngineAnswer>(make: (id: number) => EngineRequest, opts: ComputeOptions = {}): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (opts.signal?.aborted) return reject(abortError())
      const req = make(nextId++)
      const started = Date.now()
      const ticker = setInterval(() => opts.onProgress?.({ elapsedMs: Date.now() - started }), tickMs)
      const watchdog = setTimeout(() => {
        job.reject(new DataError('The checker did not answer in time. Nothing was decided; try again.', 'CP-ENGINE-TIMEOUT'))
        job.done()
        restart(req.id)
      }, limitsOf(req.model, opts.limits).maxMs + grace)
      const onAbort = () => {
        const inWorker = !mainThread
        job.reject(abortError())
        job.done()
        if (inWorker) restart(req.id)
      }
      const job: Job = {
        req,
        resolve: resolve as (r: EngineAnswer) => void,
        reject,
        done: () => {
          clearInterval(ticker)
          clearTimeout(watchdog)
          opts.signal?.removeEventListener('abort', onAbort)
          jobs.delete(req.id)
        },
      }
      opts.signal?.addEventListener('abort', onAbort)
      jobs.set(req.id, job)
      dispatch(job)
    })
  }

  return {
    where: () => (mainThread ? 'main-thread' : workerAnswered ? 'worker' : 'not started'),
    validate: (model) => run<Diagnostic[]>((id) => ({ id, op: 'validate', model })),
    check: (model, opts) => run<CheckResult>((id) => ({ id, op: 'check', model, limits: limitsOf(model, opts?.limits) }), opts),
    solve: (model, actor, opts) => run<SolveResult>((id) => ({ id, op: 'solve', model, actor, limits: limitsOf(model, opts?.limits) }), opts),
    attack: (model, opts) => run<AttackResult>((id) => ({ id, op: 'attack', model, limits: limitsOf(model, opts?.limits) }), opts),
    replay: (model, schedule, requirement, opts) => run<ReplayResult>((id) => ({ id, op: 'replay', model, schedule, requirement }), opts),
  }
}
