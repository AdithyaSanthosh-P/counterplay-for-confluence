import Button from '@atlaskit/button/new'
import { useEffect, useRef, useState } from 'react'
import type { Execution, Model, ObsEvent, Proof, Trace } from '@contract'
import { Verdict } from '../components/Verdict'
import { makeLabeler } from '../lib/labels'
import type { Labeler } from '../lib/labels'
import { describeHistory } from '../lib/proof'
import { reducedMotion, scrollBehavior } from '../lib/motion'

export type Dilemma = Extract<Proof, { kind: 'dilemma' }>

/** A beat in the staged reveal: the element enters at beat × --cp-stagger (styles.css .cp-stage). */
const beat = (n: number) => ({ '--cp-at': Math.min(n, 16) }) as React.CSSProperties

interface Props {
  model: Model
  actor: string
  proof: Proof
  /** The option the viewer picked at the decision moment, if they did. */
  chosen?: string
  onWatch?: (trace: Trace | Execution, option: string) => void
  depth?: number
}

/** Contract 5.3: the claim, the observation both histories share, and one failing history per option. */
export function ProofView({ model, actor, proof, chosen, onWatch, depth = 0 }: Props) {
  const labels = makeLabeler(model)
  const actorLabel = labels.label(actor)

  if (proof.kind === 'unavoidable') {
    return (
      <div className="cp-proof">
        <p>
          The design breaks before the {actorLabel} gets to choose anything, so no choice could help.
        </p>
        {onWatch && (
          <Button onClick={() => onWatch(proof.trace, '')}>Watch this execution</Button>
        )}
      </div>
    )
  }

  // The reveal (T-UI-MOTION): the claim, then what the actor saw, then both histories together. In each history the rows the
  // actor could see come first and the rows hidden from it after, on the same beats in both columns; the outcome settles last.
  const counts = proof.options.map((o) => describeHistory(o.history, actor))
  const seenMax = Math.max(0, ...counts.map((c) => c.filter((x) => !x.hidden).length))
  const hiddenMax = Math.max(0, ...counts.map((c) => c.filter((x) => x.hidden).length))
  const beats = { cols: 2, rows: 3, hidden: 3 + seenMax, choice: 3 + seenMax + hiddenMax, outcome: 5 + seenMax + hiddenMax }
  const cols = useRef<HTMLDivElement>(null)
  useRevealScroll(cols, depth === 0, beats.outcome)

  return (
    <div className="cp-proof" data-depth={depth}>
      {depth === 0 && (
        <p data-testid="claim" className="cp-claim cp-stage" style={beat(0)}>
          No rule that maps what the {actorLabel} observes to one of the listed options ({proof.options.map((o) => labels.label(o.option)).join(', ')}) satisfies every requirement under the stated faults and delays.
        </p>
      )}
      {depth === 0 && (
        <p className="cp-subtle cp-stage" style={beat(0)}>
          It says nothing about options the design does not list.
        </p>
      )}

      <Observation proof={proof} labels={labels} actorLabel={actorLabel} actor={actor} />

      <div ref={cols} className="cp-proof-cols">
        {proof.options.map((o) => (
          <OptionColumn key={o.option} model={model} actor={actor} proof={proof} option={o} chosen={chosen} onWatch={onWatch} depth={depth} labels={labels} beats={beats} />
        ))}
      </div>
    </div>
  )
}

function Observation({ proof, labels, actorLabel, actor }: { proof: Dilemma; labels: Labeler; actorLabel: string; actor: string }) {
  return (
    <section aria-label={`What the ${actorLabel} has seen`} className="cp-seen cp-stage" style={beat(1)}>
      <h3 className="cp-h3">
        What the {actorLabel} has seen <span className="cp-subtle cp-seen-note">The same in both histories below, so it cannot tell them apart.</span>
      </h3>
      <ol className="cp-seen-list">
        {proof.observation.map((ev: ObsEvent, i) => (
          <li key={i}>{labels.observation(ev, actor)}</li>
        ))}
        <li>Then: {labels.trigger(proof.trigger)}</li>
        <li>At that moment it can read: {labels.snapshot(proof.before)}</li>
      </ol>
    </section>
  )
}

function OptionColumn({
  model,
  actor,
  proof,
  option,
  chosen,
  onWatch,
  depth,
  labels,
  beats,
}: {
  model: Model
  actor: string
  proof: Dilemma
  option: Dilemma['options'][number]
  chosen?: string
  onWatch?: Props['onWatch']
  depth: number
  labels: Labeler
  beats: { cols: number; rows: number; hidden: number; choice: number; outcome: number }
}) {
  const [open, setOpen] = useState(false)
  const items = describeHistory(option.history, actor)
  const actorLabel = labels.label(actor)
  const name = `If it chooses ${labels.label(option.option)}`
  const out = option.outcome
  return (
    <section aria-label={name} className={chosen === option.option ? 'cp-col cp-col-chosen cp-stage' : 'cp-col cp-stage'} style={beat(beats.cols)}>
      <h3 className="cp-h3">
        {name}
        {chosen === option.option && <span className="cp-chosen">You chose this</span>}
      </h3>
      <p className="cp-subtle">A history the {actorLabel} cannot tell apart from the other.</p>
      <ol className="cp-history">
        {items.map((it, i) => (
          <li
            key={i}
            className={`cp-stage${it.hidden ? ' cp-hidden' : it.kind === 'clock' ? ' cp-clock' : ''}`}
            style={beat(it.hidden ? beats.hidden + items.slice(0, i).filter((x) => x.hidden).length : beats.rows + items.slice(0, i).filter((x) => !x.hidden).length)}
          >
            <span>{it.text}</span>
            {it.hidden && <span className="cp-badge">Hidden from the {actorLabel}</span>}
          </li>
        ))}
        <li className="cp-choice cp-stage" style={beat(beats.choice)}>
          <span>
            {actorLabel}: {labels.label(option.option)}
          </span>
        </li>
      </ol>
      {out.kind === 'violation' ? (
        <div className="cp-outcome cp-stage" style={beat(beats.outcome)}>
          <p>
            Breaks <strong>{model.requirements.find((r) => r.id === out.trace.requirement)?.label ?? out.trace.requirement}</strong> <Verdict verdict="VIOLATED" />
          </p>
          {onWatch && <Button onClick={() => onWatch(out.trace, option.option)}>Watch this execution</Button>}
        </div>
      ) : (
        <div className="cp-outcome cp-stage" style={beat(beats.outcome)}>
          <p>That choice leads to another decision the {actorLabel} cannot settle.</p>
          <Button onClick={() => setOpen(!open)} aria-expanded={open}>
            {open ? 'Hide the next dilemma' : 'Show the next dilemma'}
          </Button>
          {open && <ProofView model={model} actor={actor} proof={out.proof} chosen={chosen} onWatch={onWatch} depth={depth + 1} />}
        </div>
      )}
    </section>
  )
}

/**
 * Once per reveal, when the outcomes land, bring both of them into view if they are below the fold (coord's rules): only this
 * frame's own document scrolls, never while the reader is scrolling, instantly under reduced motion, and focus never moves.
 */
function useRevealScroll(target: React.RefObject<HTMLElement>, enabled: boolean, outcomeBeat: number) {
  useEffect(() => {
    if (!enabled) return
    let reading = false
    const stop = () => {
      reading = true
    }
    const opts = { passive: true } as const
    window.addEventListener('wheel', stop, opts)
    window.addEventListener('touchstart', stop, opts)
    window.addEventListener('keydown', stop)
    const at = reducedMotion() ? 0 : Math.min(outcomeBeat, 16) * 40
    const t = setTimeout(() => {
      const el = target.current
      if (reading || !el || typeof window.scrollBy !== 'function') return
      const r = el.getBoundingClientRect()
      const below = r.bottom + 16 - window.innerHeight
      if (below <= 0) return
      // Never push the top of the histories out of view to show their bottom.
      window.scrollBy({ top: Math.min(below, Math.max(0, r.top - 16)), behavior: scrollBehavior() })
    }, at)
    return () => {
      clearTimeout(t)
      window.removeEventListener('wheel', stop)
      window.removeEventListener('touchstart', stop)
      window.removeEventListener('keydown', stop)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled])
}
