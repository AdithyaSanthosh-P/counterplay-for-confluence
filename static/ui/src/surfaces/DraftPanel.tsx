/**
 * A page with no review on which the reviewer agent drafted cards (drafting contract, approved 17 Dec). getReview answers
 * NOT_FOUND with the proposal; its base is a skeleton model. Confirmed cards go onto that base here, in the browser, and the
 * review starts with one saveModel at revision 0. Nothing is stored while confirming, and nothing is checked until the
 * review exists: the drafted cards are proposals, not checked facts.
 */
import Button from '@atlaskit/button/new'
import { useRef, useState } from 'react'
import type { Model, Proposal, ProposedCard, Review, SaveModelResponse } from '@contract'
import { Notice, Working } from '../components/States'
import type { DataLayer } from '../data/types'
import { diagnose, placeOf, plainMessage } from '../lib/diagnostics'
import { makeLabeler } from '../lib/labels'
import { applyProposed, isMerged } from '../lib/modelEdit'
import { FaultsCard } from '../workspace/CardsPanel'
import { ProposalPanel } from '../workspace/ProposalPanel'

const REFUSED: Record<string, string> = {
  CONFLICT: 'Someone started a review on this page while you were confirming, so yours was not saved. Reload to see theirs.',
  READ_ONLY: 'You can view this page but not edit it, so no review was started.',
  NOT_VISIBLE: 'You can no longer read this page, so no review was started.',
  INVALID_MODEL: 'The checker refused the cards as they stand:',
}

export function DraftPanel({
  data,
  review,
  proposal,
  base,
  onStarted,
  onProposalChanged,
}: {
  data: DataLayer
  review: Review
  proposal: Proposal
  base: Model
  onStarted: () => void
  /** Discard answered CONFLICT: another draft replaced this one. Reload and say why (Codex (10)). */
  onProposalChanged?: (detail: string) => void
}) {
  const [model, setModel] = useState<Model>(base)
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)
  const canEdit = review.canEdit === true
  const confirmed = proposal.cards.filter((pc) => isMerged(model, pc)).length
  // Read at answer time: a card confirmed while a discard was out must not be lost to a reload (Codex 2 (c)).
  const confirmedNow = useRef(confirmed)
  confirmedNow.current = confirmed
  // The review starts only from a design the checker can run; until then, say what is missing.
  const diagnostics = diagnose(model)
  const problem = diagnostics.find((d) => d.severity === 'error')

  const confirm = (pc: ProposedCard) => {
    const next = applyProposed(model, pc)
    if (next) setModel(next)
  }
  const start = async () => {
    setBusy(true)
    setRefused(null)
    try {
      const r: SaveModelResponse = await data.saveModel({ pageId: review.pageId, pageVersion: review.pageVersion ?? 1, model, baseRevision: 0 })
      if (r.ok) return onStarted()
      setRefused(`${REFUSED[r.reason] ?? 'No review was started.'} ${r.detail}`)
    } catch (e) {
      setRefused(`No review was started: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="cp-card cp-message" aria-label="Cards drafted from this page">
      <h2 className="cp-h2">Cards drafted from this page</h2>
      <p>
        The reviewer agent drafted these cards from the page text. They are proposals, not checked facts, until you confirm them and the checker runs on them.
        {canEdit ? ' Confirm the ones the page really says, then start the review with them.' : ' Someone who can edit the page can confirm them.'}
      </p>
      {refused && <Notice tone="warning">{refused}</Notice>}
      {/* A blank page's drafts start with no message losses, so correct cards can hold where the real design fails (review-fixes-6 (4)). */}
      {model.faults.lose.length === 0 && (
        <Notice tone="warning">
          No message losses enabled: the checker will not lose any message. If the network can lose them, turn them on under What can go wrong before starting.
        </Notice>
      )}
      {canEdit && confirmed > 0 && (
        <div>
          <Button appearance="primary" isLoading={busy} isDisabled={!!problem} onClick={start}>
            {`Start the review with ${confirmed} confirmed card${confirmed === 1 ? '' : 's'}`}
          </Button>
          {busy && <Working>Starting the review: saving the confirmed cards, then the checker runs on them.</Working>}
          {problem && <p className="cp-subtle">To start the review, the confirmed cards must make a design the checker can run. Still missing: {plainMessage(problem, model)}</p>}
        </div>
      )}
      {model.messages.length + model.actors.length > 0 && (
        <FaultsCard model={model} onChange={setModel} diagnostics={diagnostics.filter((d) => placeOf(d).includes('faults'))} canEdit={canEdit} L={makeLabeler(model)} />
      )}
      <ProposalPanel
        model={model}
        proposal={proposal}
        revision={0}
        canEdit={canEdit}
        busy={busy}
        title="Drafted cards"
        confirmNote="Confirming a card adds it to the new review; nothing is saved until you start it."
        onConfirm={confirm}
        onConfirmAll={(merged) => setModel(merged)}
        onDiscard={async () => {
          const r = await data.discardProposal({ pageId: review.pageId, createdAt: proposal.createdAt })
          if (r.ok) onStarted()
          else if (r.reason === 'CONFLICT') {
            // Confirmed drafts live only here until the review starts: a reload would lose them, so then only say so.
            if (confirmedNow.current === 0 && onProposalChanged) onProposalChanged(r.detail)
            else return { ...r, detail: `${r.detail} Your confirmed cards are kept here; reload the page to see the new draft.` }
          }
          return r
        }}
      />
    </section>
  )
}
