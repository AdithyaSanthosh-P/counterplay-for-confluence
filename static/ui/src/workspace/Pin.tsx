/**
 * T-207: pin a failing execution to the design page as inline comments. The preview writes nothing and names every
 * sentence and the exact comment text; Pin sends the preview's hash back, so a comment nobody saw is never posted
 * (coord's ruling on review-fixes-3). The text comes from the engine's captions only (built by the backend).
 */
import Button from '@atlaskit/button/new'
import { useEffect, useState } from 'react'
import { useDialog } from '../hooks'
import type { PinExecutionResponse } from '@contract'
import { Working } from '../components/States'
import type { DataLayer } from '../data/types'

type Preview = Extract<PinExecutionResponse, { ok: true }>
type State =
  | { kind: 'previewing' }
  | { kind: 'preview'; p: Preview }
  | { kind: 'pinning'; p: Preview }
  | { kind: 'refused'; text: string; changed: boolean }

const REFUSED: Record<string, string> = {
  NOT_VISIBLE: 'You can no longer read this page, so nothing was pinned.',
  NOT_FOUND: 'This page has no review, so nothing was pinned.',
  NOT_CHECKED: 'The design was not checked since the last save, so there is no current execution to pin:',
  NO_TRACE: '',
  CHANGED: '',
  FAILED: 'Pinning stopped part way:',
}
const n = (k: number) => `${k} comment${k === 1 ? '' : 's'}`

export function PinDialog({ data, pageId, requirement, label, onDone, onCancel }: {
  data: DataLayer
  pageId: string
  requirement: string
  label: string
  /** The outcome in words, shown where the dialog was. */
  onDone: (text: string) => void
  onCancel: () => void
}) {
  const [state, setState] = useState<State>({ kind: 'previewing' })
  const [round, setRound] = useState(0)
  const dialog = useDialog<HTMLElement>(() => state.kind !== 'pinning' && onCancel())

  const refuse = (r: Extract<PinExecutionResponse, { ok: false }>) => {
    const made = r.created?.length ? ` ${r.created.length === 1 ? '1 comment was' : `${r.created.length} comments were`} created before it stopped: ${r.created.join(', ')}.` : ''
    setState({ kind: 'refused', text: `${REFUSED[r.reason] ?? 'Nothing was pinned:'} ${r.detail}${made}`.trim(), changed: r.reason === 'CHANGED' })
  }

  useEffect(() => {
    let live = true
    setState({ kind: 'previewing' })
    data.pinExecution({ pageId, requirement }).then(
      (r) => live && (r.ok ? setState({ kind: 'preview', p: r }) : refuse(r)),
      (e) => live && setState({ kind: 'refused', text: `Nothing was pinned: ${e instanceof Error ? e.message : String(e)}`, changed: false }),
    )
    return () => {
      live = false
    }
  }, [data, pageId, requirement, round])

  const pin = async (p: Preview) => {
    setState({ kind: 'pinning', p })
    try {
      const r = await data.pinExecution({ pageId, requirement, confirm: true, previewHash: p.previewHash })
      if (!r.ok) return refuse(r)
      const made = r.created ?? []
      onDone(made.length ? `Pinned ${n(made.length)} to the page.` : (r.detail ?? 'Nothing was pinned.'))
    } catch (e) {
      setState({ kind: 'refused', text: `Nothing was pinned: ${e instanceof Error ? e.message : String(e)}`, changed: false })
    }
  }

  const p = state.kind === 'preview' || state.kind === 'pinning' ? state.p : null
  return (
    <section ref={dialog} tabIndex={-1} role="dialog" aria-label="Pin this execution to the page?" className="cp-card cp-confirm">
      <h3 className="cp-h3">Pin this execution to the page?</h3>
      <p>Each sentence the execution that breaks “{label}” passes through gets one inline comment saying which steps happen there.</p>
      {state.kind === 'previewing' && <Working>Finding the sentences this execution passes through.</Working>}
      {p && (
        <>
          {p.detail && <p role="status">{p.detail}.</p>}
          {p.comments.length > 0 ? (
            <ol className="cp-list">
              {p.comments.map((c, i) => (
                <li key={i}>
                  <blockquote>“{c.sentence}”</blockquote>
                  <p>{c.text}</p>
                </li>
              ))}
            </ol>
          ) : (
            <p>None of the sentences this execution passes through are on the page now, so there is nothing to pin.</p>
          )}
          {p.notOnPage?.length ? <p className="cp-subtle">Not on the page any more, so not pinned: {p.notOnPage.map((q) => `“${q}”`).join(', ')}</p> : null}
          <p className="cp-subtle">Everyone who can read this page will see these comments.</p>
        </>
      )}
      {state.kind === 'pinning' && <Working>Pinning the comments to the page.</Working>}
      {state.kind === 'refused' && <p className="cp-notice cp-notice-warning" role="status">{state.text}</p>}
      <div className="cp-actions">
        {p && p.comments.length > 0 && !p.detail && (
          <Button appearance="primary" isLoading={state.kind === 'pinning'} onClick={() => void pin(p)}>
            {`Pin ${n(p.comments.length)}`}
          </Button>
        )}
        {state.kind === 'refused' && state.changed && <Button onClick={() => setRound((r) => r + 1)}>Preview again</Button>}
        <Button appearance="subtle" isDisabled={state.kind === 'pinning'} onClick={onCancel}>
          {state.kind === 'refused' || p?.detail ? 'Close' : 'Cancel'}
        </Button>
      </div>
    </section>
  )
}
