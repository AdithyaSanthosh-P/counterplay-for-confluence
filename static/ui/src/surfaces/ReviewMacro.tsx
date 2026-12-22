import { shown, staleLine, stalenessOf } from '../lib/stale'
import { DraftPanel } from './DraftPanel'
import Button from '@atlaskit/button/new'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { Review } from '@contract'
import { ErrorState, Notice, Skeleton, Working } from '../components/States'
import { Verdict } from '../components/Verdict'
import type { Capabilities, DataLayer } from '../data/types'
import { landFocus, useAsync } from '../hooks'
import { boundsLine } from '../lib/bounds'
import { isMerged } from '../lib/modelEdit'

// The workspace (player, proof, editor) loads only when the review is opened, so the card on the page stays light.
const Workspace = lazy(() => import('../workspace/Workspace').then((m) => ({ default: m.Workspace })))

interface Props {
  data: DataLayer
  caps: Capabilities
  pageId: string
  /** The page is being edited: show the status card only (macro context `extension.isEditing`). */
  editing?: boolean
  /** 'card' on a page (the macro); 'workspace' when opened from the home page. */
  start?: 'card' | 'workspace'
  /** How often a running deep check is polled; tests shorten it. */
  deepCheckPollMs?: number
}

export function ReviewMacro({ data, caps, pageId, editing = false, start = 'card', deepCheckPollMs }: Props) {
  const [activePage] = useState(pageId)
  const [opened, setOpened] = useState(start === 'workspace')
  const [state, reload] = useAsync(() => data.getReview(activePage), [data, activePage])
  const [picking, setPicking] = useState(false)
  // A pattern start that threw may have stopped part way: the review is read again, and the reason kept across that read.
  const [startFailed, setStartFailed] = useState<string | null>(null)
  // Why the review was reloaded (a discard found a different proposal waiting); kept across the reload (Codex (10)).
  const [changed, setChanged] = useState<string | null>(null)
  const [closed, setClosed] = useState(false)
  const proposalChanged = (detail: string) => {
    setChanged(`Nothing was discarded: ${detail} The review below is the one stored now.`)
    reload()
  }

  if (state.status === 'loading') return <Skeleton label="Loading review" card lines={4} />
  if (state.status === 'error') return <ErrorState error={state.error} onRetry={reload} />
  const review = state.data

  if (review.access === 'NOT_VISIBLE') {
    return (
      <div className="cp-card cp-message">
        <h2 className="cp-h2">You don't have access to this page</h2>
        <p>Counterplay shows a review only to people who can read the page it belongs to.</p>
      </div>
    )
  }

  const base = review.proposal?.base
  if (review.access === 'NOT_FOUND' && review.proposal && base) {
    return (
      <div>
        {changed && <Notice tone="warning">{changed}</Notice>}
        <DraftPanel key={review.proposal.createdAt} data={data} review={review} proposal={review.proposal} base={base} onStarted={reload} onProposalChanged={proposalChanged} />
      </div>
    )
  }

  if (review.access === 'NOT_FOUND' || !review.model) {
    return (
      <div className="cp-card cp-message">
        <h2 className="cp-h2">This page has no review yet</h2>
        <p>A review turns the page's sentences into cards a checker can play out.</p>
        {startFailed && <Notice tone="warning">{startFailed}</Notice>}
        {!picking ? (
          <div className="cp-actions">
            <Button appearance="primary" onClick={() => setPicking(true)}>
              Start from a pattern
            </Button>
            {caps.rovoEnabled && (
              <Button onClick={() => void data.openReviewer('Draft cards for this page from its text.')}>Ask the reviewer to draft cards</Button>
            )}
          </div>
        ) : (
          <PatternPicker
            data={data}
            onPick={async (id) => {
              setStartFailed(null)
              let r: Awaited<ReturnType<DataLayer['startFromPattern']>>
              try {
                r = await data.startFromPattern(activePage, id)
              } catch (e) {
                setStartFailed(`No review was started: ${e instanceof Error ? e.message : String(e)} Try again, or pick another pattern.`)
                reload()
                return
              }
              if (!r.ok) return START_REFUSED[r.reason] ? `${START_REFUSED[r.reason]} ${r.detail}` : r.detail
              setPicking(false)
              reload()
            }}
          />
        )}
      </div>
    )
  }

  if (!opened || editing) return <MacroCard review={review} editing={editing} onOpen={() => setOpened(true)} returning={closed} />
  return (
    <div>
      {start === 'card' && (
        // Reload on close: the card would otherwise show the review as it was before any save made in the workspace.
        <Button appearance="subtle" onClick={() => (setOpened(false), setChanged(null), setClosed(true), reload())}>
          Close review
        </Button>
      )}
      {changed && <Notice tone="warning">{changed}</Notice>}
      <Suspense fallback={<Skeleton label="Opening the review" card lines={4} />}>
        <Workspace review={review} data={data} caps={caps} deepCheckPollMs={deepCheckPollMs} onProposalChanged={proposalChanged} inPage={start === 'card'} />
      </Suspense>
    </div>
  )
}

/**
 * What the macro shows on the page: the verdict the backend stored (never one computed here), its bounds and the way in.
 * Kept short so it fits the macro frame without a scrollbar in view and edit mode.
 */
function MacroCard({ review, editing, onOpen, returning = false }: { review: Review; editing: boolean; onOpen: () => void; returning?: boolean }) {
  // Back from the review (Close review): the button that opened it takes focus again, if focus was lost on the way. Never on
  // a plain page load: the card sits in the Confluence page and must not take focus from it.
  const openButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (returning) landFocus(openButton.current)
  }, [returning])
  const stored = review.results?.check
  const label = (id: string) => review.model?.requirements.find((r) => r.id === id)?.label ?? id
  // As the review counts them (Workspace.tsx): a stored proposal outlives Confirm all, so cards already in the design do not wait.
  const waiting = review.proposal ? review.proposal.cards.filter((pc) => !isMerged(review.model!, pc)).length : 0
  const st = stalenessOf(review, review.model!)
  const why = staleLine(st)
  return (
    <section className="cp-card cp-macro" aria-label="Counterplay review">
      {/* The verdict sits on its own line under the title: beside it, the narrow byline popup cut it to 'Vi...'. */}
      <div className="cp-macro-head">
        <h2 className="cp-h2">{review.pageTitle}</h2>
        <div className="cp-macro-verdict">
          <Verdict verdict={stored ? shown(stored.verdict, st) : 'NONE'} />
        </div>
        <p className="cp-subtle">{stored ? boundsLine(review.model!, stored) : 'Not checked yet'}</p>
      </div>
      {stored && why && <p className="cp-subtle">{why}</p>}
      {stored && (
        <ul className="cp-macro-reqs">
          {stored.requirements.map((r) => (
            <li key={r.id}>
              <Verdict verdict={shown(r.status, st)} /> {label(r.id)}
            </li>
          ))}
        </ul>
      )}
      {stored?.unknown && (
        <p className="cp-subtle">
          Unknown because <code>{stored.unknown.code}</code>; not a pass.
        </p>
      )}
      {waiting > 0 && <p className="cp-subtle">{waiting === 1 ? '1 proposed card waits' : `${waiting} proposed cards wait`} for confirmation.</p>}
      {editing ? (
        <p className="cp-subtle">Publish the page to open the review.</p>
      ) : (
        <div>
          <Button ref={openButton} appearance="primary" onClick={onOpen}>
            Open review
          </Button>
        </div>
      )}
    </section>
  )
}

/** The pattern library: start a review from one of the seed families. Its cards arrive as drafts for the author to anchor and confirm. */
const START_REFUSED: Record<string, string> = {
  READ_ONLY: 'You can view this page but not edit it, so no review was started.',
  NOT_VISIBLE: 'You can no longer read this page, so no review was started.',
}

function PatternPicker({ data, onPick }: { data: DataLayer; onPick: (id: string) => Promise<string | undefined> }) {
  const [state, reload] = useAsync(() => data.listPatterns(), [data])
  const [busy, setBusy] = useState<string | null>(null)
  const [refused, setRefused] = useState<string | null>(null)
  if (state.status === 'loading') return <Skeleton label="Loading patterns" lines={2} />
  if (state.status === 'error') return <ErrorState error={state.error} onRetry={reload} />
  if (state.data.length === 0) return <Notice>No patterns are available yet.</Notice>
  return (
    <div className="cp-patterns">
      <p className="cp-subtle">
        Pick the design closest to this page. Its cards arrive as drafts with no sentence: select each card's sentence in the page to quote it, adjust what differs, and confirm
        them one by one. Until every card is confirmed the checker will not say the design holds.
      </p>
      {refused && <Notice tone="warning">{refused}</Notice>}
      <ul className="cp-rows" aria-label="Patterns">
        {state.data.map((p) => (
          <li key={p.id}>
            <div>
              <strong>{p.title}</strong>
              <div className="cp-subtle">{p.description}</div>
            </div>
            <Button
              aria-label={`Start from ${p.title}`}
              isLoading={busy === p.id}
              isDisabled={busy !== null && busy !== p.id}
              onClick={async () => {
                setBusy(p.id)
                setRefused(null)
                try {
                  const why = await onPick(p.id)
                  if (why) setRefused(why)
                } finally {
                  setBusy(null)
                }
              }}
            >
              Start from this
            </Button>
          </li>
        ))}
      </ul>
      {busy && <Working>Starting the review from this pattern: writing its cards, then the checker runs on them.</Working>}
    </div>
  )
}
