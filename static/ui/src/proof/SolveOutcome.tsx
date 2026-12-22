import Button from '@atlaskit/button/new'
import { useState } from 'react'
import type { Execution, Model, Policy, SolveResult, Trace } from '@contract'
import { UnknownReason } from '../components/UnknownReason'
import { useDialog } from '../hooks'
import { shown, type Staleness } from '../lib/stale'
import { Verdict } from '../components/Verdict'
import { exprText } from '../lib/exprText'
import { makeLabeler } from '../lib/labels'
import { ProofView } from './ProofView'

interface Props {
  model: Model
  result: SolveResult
  chosen?: string
  onWatch?: (trace: Trace | Execution, option: string) => void
  /** Offered to someone who can edit: writes the found policy into the decision card and saves. */
  onAdopt?: (decisionId: string, policy: Policy) => void
  /** Contract section 8: on a stale design, or with unread page text, the choice is not shown as current. */
  staleness?: Staleness
}

/** The policy to offer for adoption: the readable rules form when the solver found one, else the table. */
function adoptable(result: SolveResult): { decision: string; policy: Policy } | undefined {
  for (const [decision, ps] of Object.entries(result.policies ?? {})) {
    const p = ps.find((x) => x.kind === 'rules') ?? ps[0]
    if (p) return { decision, policy: p }
  }
}

/** What `solve` found, in words. Anything the result cannot back is shown as unknown. */
export function SolveOutcome({ model, result, chosen, onWatch, onAdopt, staleness = { ids: new Set(), unread: false } }: Props) {
  const labels = makeLabeler(model)
  const actor = labels.label(result.actor)
  const [asking, setAsking] = useState(false)
  const dialog = useDialog<HTMLElement>(() => setAsking(false), asking)

  if (result.verdict === 'NO_STRATEGY' && result.proof) {
    return (
      <section className="cp-card" aria-label="Is there any correct choice?">
        <div className="cp-ws-head">
          <h2 className="cp-h2 cp-h2-hero">No choice works, and here is why</h2>
          <Verdict verdict="NO_STRATEGY" />
        </div>
        <ProofView model={model} actor={result.actor} proof={result.proof} chosen={chosen} onWatch={onWatch} />
      </section>
    )
  }

  if (result.verdict === 'STRATEGY_EXISTS' && result.strategy) {
    const adopt = adoptable(result)
    // A correct choice is a pass: on a design that is not current it reads as the verdict does (l1 site note).
    const passWord = shown('HOLDS', staleness)
    const current = passWord === 'HOLDS'
    return (
      <section className="cp-card" aria-label="Is there any correct choice?">
        <div className="cp-ws-head">
          <h2 className="cp-h2">What the {actor} should do</h2>
          <Verdict verdict={current ? 'STRATEGY_EXISTS' : passWord} />
        </div>
        {!current && (
          <p>
            {staleness.unread
              ? 'A correct choice exists for the cards as they are, but the page text could not be read, so the design is not shown as current.'
              : 'A correct choice exists for the cards as they are, but the design needs reconfirming.'}
          </p>
        )}
        <p>For every situation the {actor} can reach, one choice satisfies every requirement within the stated faults and delays:</p>
        <ul className="cp-list">
          {result.strategy.map((s, i) => (
            <li key={i}>
              {labels.snapshot(s.before)}: choose {labels.label(s.choose)}
            </li>
          ))}
        </ul>
        {current && <p className="cp-subtle">This holds within the bounds of the check. It is not a promise beyond them.</p>}
        {onAdopt && adopt && !asking && (
          <div>
            <Button appearance="primary" onClick={() => setAsking(true)}>
              Adopt this rule
            </Button>
          </div>
        )}
        {onAdopt && adopt && asking && (
          <section ref={dialog} tabIndex={-1} role="dialog" aria-label="Adopt this rule?" className="cp-confirm">
            <h3 className="cp-h3">Adopt this rule?</h3>
            <p>
              This writes this rule into the card “{labels.label(adopt.decision)}” and saves the design. The checker then runs again with the rule in place.
            </p>
            {adopt.policy.kind === 'rules' && (
              <ul className="cp-list">
                {adopt.policy.rules.map((r, i) => (
                  <li key={i}>
                    When {exprText(r.when, labels)}: choose {labels.label(r.choose)}
                  </li>
                ))}
                <li>Anywhere else: every option stays open, and the checker warns that the rule names none there.</li>
              </ul>
            )}
            <div className="cp-actions">
              <Button appearance="primary" onClick={() => onAdopt(adopt.decision, adopt.policy)}>
                Adopt and save
              </Button>
              <Button appearance="subtle" onClick={() => setAsking(false)}>
                Cancel
              </Button>
            </div>
          </section>
        )}
      </section>
    )
  }

  // UNKNOWN, or a verdict arrived without the evidence that has to come with it.
  const reason = result.unknown
  return (
    <section className="cp-card" aria-label="Is there any correct choice?">
      <div className="cp-ws-head">
        <h2 className="cp-h2">The checker could not decide</h2>
        <Verdict verdict="UNKNOWN" />
      </div>
      {reason ? (
        <UnknownReason unknown={reason} />
      ) : (
        <p>The checker did not attach the evidence for its answer, so Counterplay does not show it as a result.</p>
      )}
    </section>
  )
}
