/**
 * Deep check (T-115, CR-013): when the browser stops at its limit, the same engine runs on the server with the consumer's
 * larger limits, on the stored design. The answer is shown apart from the browser's, labelled Deep check, and is the
 * server's verdict as stored: nothing here decides anything. The engine reports no counts while it runs, so only the
 * elapsed time is shown.
 */
import Button from '@atlaskit/button/new'
import ProgressBar from '@atlaskit/progress-bar'
import { useEffect, useRef, useState } from 'react'
import type { CheckResult, DeepCheckJob, Model, Trace } from '@contract'
import { progressLine } from '../components/Running'
import { Notice } from '../components/States'
import { UnknownReason } from '../components/UnknownReason'
import { Verdict, verdictText } from '../components/Verdict'
import type { DataLayer } from '../data/types'
import { shown, type Staleness } from '../lib/stale'

type Job = DeepCheckJob & { elapsedMs: number }
type State = { kind: 'idle' } | { kind: 'starting' } | { kind: 'job'; job: Job } | { kind: 'refused'; text: string }

const START_REFUSED: Record<string, string> = {
  NOT_VISIBLE: 'You can no longer read this page, so no deep check was started.',
  NOT_FOUND: 'This page has no saved review, so no deep check was started.',
  INVALID: 'The server refused the request, so no deep check was started.',
  FAILED: 'The deep check could not be queued.',
}

/** How long to wait before the next poll: every 1.5 s for the first 15 s, then every 5 s, so a long run costs few backend calls. */
export const nextPollMs = (sinceStartMs: number): number => (sinceStartMs < 15_000 ? 1500 : 5000)

export function DeepCheckCard({
  data,
  model,
  pageId,
  blocked,
  pollMs,
  onPlay,
  current,
  staleness,
}: {
  data: DataLayer
  model: Model
  pageId: string
  /** Why it cannot start now (unsaved edits: the server checks the saved design). */
  blocked?: string
  /** A fixed interval instead of the back-off; tests shorten it. */
  pollMs?: number
  onPlay: (trace: Trace, label: string) => void
  /** The design on screen, as the browser's own result stamps it: a deep result for any other design is not shown (Codex (6)). */
  current: { modelHash: string; provisional: boolean }
  /** Contract section 8: a deep Holds on a stale design is not shown as current. */
  staleness: Staleness
}) {
  const [state, setState] = useState<State>({ kind: 'idle' })
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])

  const poll = async (jobId: string) => {
    const started = Date.now()
    while (live.current) {
      let r
      try {
        r = await data.getJob(jobId)
      } catch (e) {
        return live.current && setState({ kind: 'refused', text: `Could not read the deep check: ${e instanceof Error ? e.message : String(e)}. Nothing is claimed about the design.` })
      }
      if (!live.current) return
      if (!r.ok) return setState({ kind: 'refused', text: `Could not read the deep check: ${r.detail}` })
      setState({ kind: 'job', job: r.job })
      if (r.job.state === 'done' || r.job.state === 'failed') return
      await new Promise((res) => setTimeout(res, pollMs ?? nextPollMs(Date.now() - started)))
    }
  }

  const start = async () => {
    setState({ kind: 'starting' })
    try {
      const r = await data.startDeepCheck({ pageId, op: 'check' })
      if (!r.ok) return setState({ kind: 'refused', text: `${START_REFUSED[r.reason] ?? 'No deep check was started.'} ${r.detail}` })
      await poll(r.jobId)
    } catch (e) {
      if (live.current) setState({ kind: 'refused', text: `No deep check was started: ${e instanceof Error ? e.message : String(e)}` })
    }
  }

  const job = state.kind === 'job' ? state.job : undefined
  const running = state.kind === 'starting' || job?.state === 'queued' || job?.state === 'running'
  const done = job?.state === 'done' ? (job.result as CheckResult | undefined) : undefined
  const forThisDesign = !!done && done.modelHash === current.modelHash && done.provisional === current.provisional
  const result = forThisDesign ? done : undefined
  const word = (v: string) => shown(v, staleness)
  const label = (id: string) => model.requirements.find((r) => r.id === id)?.label ?? id

  return (
    <section className="cp-card" aria-label="Deep check">
      <h2 className="cp-h2">Deep check</h2>
      {!running && !result && (
        <>
          <p>The browser stopped at its limit. A deep check runs the same checker on the server with larger limits, on the saved design.</p>
          {state.kind === 'refused' && <Notice tone="warning">{state.text}</Notice>}
          {done && !forThisDesign && <Notice tone="warning">The design changed since this deep check; run it again.</Notice>}
          {job?.state === 'failed' && <Notice tone="warning">The deep check did not finish: {job.error ?? 'no reason given'}. Nothing is claimed about the design.</Notice>}
          {blocked && <p className="cp-subtle">{blocked}</p>}
          <div>
            <Button appearance="primary" isDisabled={!!blocked} onClick={start}>
              Run a deep check on the server
            </Button>
          </div>
        </>
      )}
      {running && (
        <>
          <ProgressBar isIndeterminate ariaLabel="Deep check running" />
          <p className="cp-subtle" aria-live="polite">
            {job?.state === 'running' ? 'Running on the server. ' : 'Waiting for the server. '}
            {progressLine({ elapsedMs: job?.elapsedMs ?? 0 }, job?.limits.maxMs, 'The deep check')}
          </p>
        </>
      )}
      {job && result && (
        <>
          <h3 className="cp-h3">Deep check: {verdictText(word(result.verdict))}</h3>
          <p className="cp-subtle">
            Run on the server with up to {job.limits.maxStates.toLocaleString()} states and {job.limits.maxMs / 1000} s; it explored {result.stats.states.toLocaleString()}{' '}
            states. The browser's own answer above is unchanged.
          </p>
          {result.unknown && <UnknownReason unknown={result.unknown} />}
          {result.verdict === 'UNKNOWN' && <p>The deep check could not decide either, which is not a pass.</p>}
          <ul className="cp-reqs">
            {result.requirements.map((r) => (
              <li key={r.id}>
                <span>{label(r.id)}</span>
                <span className="cp-req-actions">
                  {r.trace && (
                    <Button aria-label={`Play the deep check's execution that breaks: ${label(r.id)}`} onClick={() => onPlay(r.trace!, label(r.id))}>
                      Play the execution
                    </Button>
                  )}
                  <Verdict verdict={word(r.status)} />
                </span>
              </li>
            ))}
          </ul>
          {word(result.verdict) === 'HOLDS' && <p className="cp-subtle">Holds within the server's bounds. It is not a proof beyond them.</p>}
          {job.compact && (
            <Notice>
              This result was too large to store in full, so these were not kept: {(job.dropped ?? []).join('; ') || 'parts the server did not name'}. The verdict and every
              requirement's status are kept.
            </Notice>
          )}
        </>
      )}
    </section>
  )
}
