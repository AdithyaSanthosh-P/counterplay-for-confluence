import Button from '@atlaskit/button/new'
import Lozenge from '@atlaskit/lozenge'
import { useEffect, useState } from 'react'
import { useDialog } from '../hooks'
import type { DiscardProposalResponse, Model, Proposal, ProposedCard } from '@contract'
import { diagnose, plainMessage } from '../lib/diagnostics'
import { makeLabeler } from '../lib/labels'
import { applyProposed, cardsOf, isMerged, KINDS } from '../lib/modelEdit'
import { cardSummary } from './CardsPanel'

interface Props {
  model: Model
  proposal: Proposal
  /** A save put every card in the design, so the backend retired the proposal: never pending again, whatever is edited later. */
  settled?: boolean
  /** The revision the review is at; when it differs from the proposal's, the proposal must be rebased. */
  revision: number
  canEdit: boolean
  busy: boolean
  onConfirm: (pc: ProposedCard) => void
  /** Confirms several cards at once: the design with all of them merged, and how many. One save, not one per card. */
  onConfirmAll?: (merged: Model, count: number) => void
  /** Replaces the line that says what confirming does (a draft on a blank page confirms without saving). */
  confirmNote?: string
  /** The panel's heading; 'Proposed fix' unless given. */
  title?: string
  /** Deletes the whole proposal. The panel goes away when it answers ok. */
  onDiscard: () => Promise<DiscardProposalResponse>
}

const DISCARD_REFUSED: Record<string, string> = {
  READ_ONLY: 'You can view this page but not edit it, so nothing was discarded.',
  NOT_VISIBLE: 'You can no longer read this page, so nothing was discarded.',
  CONFLICT: 'A different proposal is waiting now, so nothing was discarded.',
}

/** Why a proposed card cannot be merged into the design as it is now, or undefined when it can. */
function blocker(model: Model, pc: ProposedCard, names: Model): string | undefined {
  const next = applyProposed(model, pc)
  if (!next) return pc.op === 'add' ? 'A card with the same id is already in the design.' : 'The card it replaces is no longer in the design.'
  const own = diagnose(next).find((d) => d.severity === 'error' && d.cards.includes(pc.card.id))
  return own ? `Confirm the cards it uses first. ${plainMessage(own, names)}` : undefined
}

/** Merges every pending card that can be merged, in the order they become mergeable (a card may use another proposed card). */
export function mergeAll(model: Model, cards: ProposedCard[], names: Model): { merged: Model; count: number } {
  let merged = model
  let count = 0
  for (let left = cards.filter((pc) => !isMerged(model, pc)); ; ) {
    const next = left.find((pc) => !blocker(merged, pc, names))
    if (!next) return { merged, count }
    merged = applyProposed(merged, next)!
    count++
    left = left.filter((pc) => pc !== next)
  }
}

/** The proposed cards (ADR-012), kept apart from the design's own cards until the author confirms each one. */
export function ProposalPanel({ model, proposal, settled = false, revision, canEdit, busy, onConfirm, onConfirmAll, onDiscard, confirmNote, title = 'Proposed fix' }: Props) {
  const [asking, setAsking] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const dialog = useDialog<HTMLElement>(() => !discarding && setAsking(false), asking)
  const [refused, setRefused] = useState<string | null>(null)
  // A confirm here saves the design (and the backend checks it): say so until that save ends, not for other saves.
  const [confirming, setConfirming] = useState(false)
  useEffect(() => {
    if (!busy) setConfirming(false)
  }, [busy])
  const discard = async () => {
    setDiscarding(true)
    try {
      const r = await onDiscard()
      if (!r.ok) {
        setRefused(`${DISCARD_REFUSED[r.reason] ?? 'Nothing was discarded.'} ${r.detail}`)
        setAsking(false)
      }
    } catch (e) {
      // A network or backend failure: the proposal is still stored, so say so rather than fail silently.
      setRefused(`Nothing was discarded: ${e instanceof Error ? e.message : String(e)}`)
      setAsking(false)
    } finally {
      setDiscarding(false)
    }
  }
  // Names come from the design with every proposed card in it, so a card that uses another proposed card can name it.
  const names = proposal.cards.reduce((m, pc) => applyProposed(m, pc) ?? m, model)
  const L = makeLabeler(names)
  const pending = settled ? [] : proposal.cards.filter((pc) => !isMerged(model, pc))
  const rebase = proposal.basedOnRevision !== revision
  // Never on a proposal made against an older revision: there each card is read against the design as it is now, one at a time.
  const all = onConfirmAll && canEdit && !rebase ? mergeAll(model, proposal.cards, names) : { merged: model, count: 0 }
  const from = proposal.source === 'sample' ? 'the page’s “Proposed fix”' : 'the reviewer agent'

  // Once every card is confirmed there is nothing left to decide or discard: the panel closes down to one line.
  if (pending.length === 0) {
    return (
      <section className="cp-card cp-proposal" aria-label={title}>
        <h2 className="cp-h2">{title}</h2>
        <p role="status">Every proposed card is now in the design.</p>
      </section>
    )
  }

  return (
    <section className="cp-card cp-proposal" aria-label={title}>
      <div className="cp-ws-head">
        <h2 className="cp-h2">{title}</h2>
        <Lozenge appearance="new">{pending.length === 1 ? '1 card to confirm' : `${pending.length} cards to confirm`}</Lozenge>
      </div>
      <p className="cp-subtle">
        These cards come from {from}. They are not part of the design until you confirm them, one at a time. {confirmNote ?? 'Confirming a card adds it to the design and saves.'}
      </p>
      {rebase && pending.length > 0 && (
        <p className="cp-notice cp-notice-warning" role="status">
          This proposal was made against revision {proposal.basedOnRevision}, and the design is now at revision {revision}. Nothing is merged for you: read each card against the
          design as it is now before confirming it.
        </p>
      )}
      {refused && <p className="cp-notice cp-notice-warning" role="status">{refused}</p>}
      {busy && confirming && confirmNote === undefined && <p role="status">Saving the confirmed cards; the checker then reruns on the design.</p>}
      {canEdit && !asking && (
        <div className="cp-actions">
          {onConfirmAll && all.count >= 2 && (
            <Button appearance="primary" isDisabled={busy} onClick={() => (setConfirming(true), onConfirmAll(all.merged, all.count))}>
              {all.count === pending.length ? `Confirm all ${all.count} proposed cards` : `Confirm the ${all.count} cards that can be confirmed`}
            </Button>
          )}
          <Button appearance="subtle" onClick={() => setAsking(true)}>
            Discard the proposed cards
          </Button>
        </div>
      )}
      {asking && (
        <section ref={dialog} tabIndex={-1} role="dialog" aria-label="Discard the proposed cards?" className="cp-confirm">
          <h3 className="cp-h3">Discard the proposed cards?</h3>
          <p>{proposal.cards.length === 1 ? 'The 1 proposed card is deleted' : `The ${proposal.cards.length} proposed cards are deleted`} and cannot be brought back. The design is unchanged: nothing you have confirmed is touched.</p>
          <div className="cp-actions">
            <Button appearance="warning" isLoading={discarding} onClick={discard}>
              Discard
            </Button>
            <Button appearance="subtle" isDisabled={discarding} onClick={() => setAsking(false)}>
              Cancel
            </Button>
          </div>
        </section>
      )}
      {pending.map((pc) => {
        const kind = KINDS.find((k) => k.kind === pc.kind)!
        const replaced = pc.op === 'replace' ? cardsOf(model, pc.kind).find((c) => c.id === pc.card.id) : undefined
        const why = blocker(model, pc, names)
        const name = `Confirm proposed ${pc.card.label}${rebase ? ' on the current design' : ''}`
        return (
          <article key={`${pc.op}-${pc.card.id}`} aria-label={`Proposed: ${pc.card.label}`} className="cp-cardrow cp-cardrow-proposed">
            <div className="cp-cardrow-head">
              <strong>{pc.card.label}</strong>
              <Lozenge appearance="new">Proposed</Lozenge>
              <span className="cp-subtle">
                {pc.op === 'add' ? `New card: ${kind.one}` : `Replaces the design's card “${replaced?.label ?? pc.card.id}”`}
              </span>
              {canEdit && (
                <span className="cp-cardrow-actions">
                  <Button spacing="compact" appearance="primary" aria-label={name} isDisabled={!!why || busy} onClick={() => (setConfirming(true), onConfirm(pc))}>
                    Confirm
                  </Button>
                </span>
              )}
            </div>
            <p className="cp-subtle">{cardSummary(model, pc.kind, pc.card, L)}</p>
            {pc.card.source?.[0] && <p className="cp-quote">From the page: “{pc.card.source[0].quote}”</p>}
            {canEdit && why && <p className="cp-subtle">{why}</p>}
          </article>
        )
      })}
    </section>
  )
}
