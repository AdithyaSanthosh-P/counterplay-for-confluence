import { when } from '../lib/when'
import Button from '@atlaskit/button/new'
import { useState } from 'react'
import type { Model, Regression, RegressionSummary, ReplayResult, Review } from '@contract'
import { ErrorState, Skeleton } from '../components/States'
import { StatusDetail, Verdict } from '../components/Verdict'
import type { DataLayer } from '../data/types'
import { useAsync } from '../hooks'
import { TracePlayer } from '../player/TracePlayer'

interface Props {
  data: DataLayer
  issueKey?: string
  pageId?: string
}

const isFull = (r: Regression | RegressionSummary): r is Regression => 'schedule' in r

const REPLAY: Record<ReplayResult['status'], string> = {
  REPRODUCED: 'The saved execution still reproduces the violation on the design as it is now.',
  NOT_REPRODUCED: 'The saved execution runs to the end on the design as it is now, and the requirement is not broken by it.',
  DIVERGED: 'The design has changed so that the saved execution can no longer be followed',
}

export function JiraPanel({ data, issueKey, pageId }: Props) {
  const [state, reload] = useAsync(() => data.listRegressions({ issueKey, pageId }), [data, issueKey, pageId])

  if (state.status === 'loading') return <Skeleton label="Loading regression tests" lines={3} />
  if (state.status === 'error') return <ErrorState error={state.error} onRetry={reload} />
  const view = state.data

  if (view.regressions.length === 0) {
    // Never an empty frame: if Jira shows the panel on an issue with no saved test, say what it is for.
    return (
      <section className="cp-jira" aria-label="Counterplay regression tests">
        <p>No saved regressions for this issue. Save a failing test from a Counterplay review to pin it here.</p>
      </section>
    )
  }

  return (
    <section className="cp-jira" aria-label="Counterplay regression tests">
      <h2 className="cp-h2">Counterplay regression tests</h2>
      {view.access === 'NOT_VISIBLE' ? (
        <>
          <p>You don't have access to the design page</p>
          <p className="cp-subtle">
            {view.pageTitle && <>Design: {view.pageTitle}. </>}
            {view.designStatus && view.designStatus !== 'NONE' && (
              <>
                Design status: <Verdict verdict={view.designStatus} />
              </>
            )}{' '}
            The steps of each test stay with the page; ask its owner for access to see them.
          </p>
          <ul className="cp-rows">
            {view.regressions.map((r) => (
              <li key={r.id}>
                <div>
                  <strong>{r.title}</strong>
                  <StatusDetail test={r} />
                </div>
                <Verdict verdict={r.status} />
              </li>
            ))}
          </ul>
        </>
      ) : (
        <Visible data={data} pageId={view.pageId} pageTitle={view.pageTitle} designStatus={view.designStatus} regressions={view.regressions.filter(isFull)} />
      )}
    </section>
  )
}

function Visible({ data, pageId, pageTitle, designStatus, regressions }: { data: DataLayer; pageId?: string; pageTitle?: string; designStatus?: string; regressions: Regression[] }) {
  const [opened, setOpened] = useState(false)
  const [watching, setWatching] = useState<{ title: string; result: ReplayResult } | null>(null)
  const [replays, setReplays] = useState<Record<string, ReplayResult | 'running' | { error: unknown }>>({})
  // The design itself, for replaying and for the player's labels. Only fetched with page access.
  const [review] = useAsync<Review | null>(() => (pageId ? data.getReview(pageId) : Promise.resolve(null)), [data, pageId])
  const model: Model | undefined = review.status === 'ready' && review.data?.access === 'OK' ? review.data.model : undefined
  /** Replays a saved test with the engine on the design as it is now (contract 5.6); the answer carries its steps (CR-012). */
  const replay = async (r: Regression): Promise<ReplayResult | undefined> => {
    if (!model) return
    setReplays((x) => ({ ...x, [r.id]: 'running' }))
    try {
      const res = await data.compute.replay(model, r.schedule, r.requirement)
      setReplays((x) => ({ ...x, [r.id]: res }))
      return res
    } catch (error) {
      setReplays((x) => ({ ...x, [r.id]: { error } }))
    }
  }

  const watch = async (r: Regression) => {
    const have = replays[r.id]
    const res = have && have !== 'running' && 'status' in have ? have : await replay(r)
    if (res) setWatching({ title: r.title, result: res })
  }

  return (
    <>
      <div className="cp-jira-design">
        <span className="cp-subtle">
          Design: {pageTitle ?? 'the design page'} {designStatus && designStatus !== 'NONE' && <Verdict verdict={designStatus} />}
        </span>
        {pageId && (
          <Button
            spacing="compact"
            onClick={async () => {
              await data.openPage(pageId)
              setOpened(true)
            }}
          >
            Open the design
          </Button>
        )}
      </div>
      {opened && data.mode === 'fixtures' && <p className="cp-subtle">In Jira this opens the design page in a new tab on the same site.</p>}
      <ul className="cp-rows">
        {regressions.map((r) => {
          const rep = replays[r.id]
          return (
            <li key={r.id} className="cp-jira-test">
              <div>
                <strong>{r.title}</strong>
                <div className="cp-subtle">
                  {r.issueKey ? `${r.issueKey} · ` : ''}last run {when(r.lastRun)}
                </div>
                <StatusDetail test={r} />
                {rep === 'running' && <p className="cp-subtle">Replaying…</p>}
                {rep && rep !== 'running' && 'status' in rep && (
                  <p>
                    {REPLAY[rep.status]}
                    {rep.status === 'DIVERGED' && rep.atStep !== undefined ? ` (at step ${rep.atStep + 1}).` : ''}
                  </p>
                )}
                {rep && rep !== 'running' && 'error' in rep && <ErrorState error={rep.error} onRetry={() => void replay(r)} />}
              </div>
              <span className="cp-actions">
                <Verdict verdict={r.status} />
                {model && (
                  <Button spacing="compact" aria-label={`Replay: ${r.title}`} isDisabled={rep === 'running'} onClick={() => void replay(r)}>
                    Replay
                  </Button>
                )}
                {model && (
                  <Button spacing="compact" aria-label={`Watch: ${r.title}`} isDisabled={rep === 'running'} onClick={() => void watch(r)}>
                    Watch
                  </Button>
                )}
              </span>
            </li>
          )
        })}
      </ul>
      {watching && model && (
        <section className="cp-card" aria-label={`Watching: ${watching.title}`}>
          <div className="cp-ws-head">
            <h3 className="cp-h3">{watching.title}</h3>
            <Button appearance="subtle" onClick={() => setWatching(null)}>
              Close
            </Button>
          </div>
          <p>
            {REPLAY[watching.result.status]}
            {watching.result.status === 'DIVERGED' &&
              `: step ${(watching.result.atStep ?? watching.result.steps?.length ?? 0) + 1} can no longer happen. The player shows the steps before it.`}
          </p>
          {watching.result.steps && watching.result.steps.length > 0 ? (
            <TracePlayer model={model} steps={watching.result.steps} gateDecisions={false} />
          ) : (
            <p className="cp-subtle">{watching.result.steps ? 'There are no steps to play.' : 'The checker returned no steps for this test, so there is nothing to play.'}</p>
          )}
        </section>
      )}
    </>
  )
}
