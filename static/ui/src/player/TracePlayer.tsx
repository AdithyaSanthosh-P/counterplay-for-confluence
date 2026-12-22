import Button from '@atlaskit/button/new'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Model, TraceStep } from '@contract'
import { makeLabeler } from '../lib/labels'
import { DecisionPrompt } from './DecisionPrompt'
import { TimeSpaceDiagram } from './TimeSpaceDiagram'

export interface TracePlayerProps {
  model: Model
  steps: TraceStep[]
  /** Stop at a decision the design leaves open and ask the viewer. Off when replaying a history the viewer already chose for. */
  gateDecisions?: boolean
  /** Milliseconds per step while playing. */
  stepMs?: number
  /** The cards the current step exercised, for the doc pane to highlight. */
  onFocusCards?: (cardIds: string[]) => void
  onDecide?: (option: string, decisionId: string) => void
}

export function TracePlayer({ model, steps, gateDecisions = true, stepMs = 1100, onFocusCards, onDecide }: TracePlayerProps) {
  const labels = useMemo(() => makeLabeler(model), [model])
  const [index, setIndex] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [decided, setDecided] = useState(false)
  const group = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setIndex(0)
    setPlaying(false)
    setDecided(false)
  }, [steps])

  /** The first step that takes a decision no policy has settled. */
  const gateAt = useMemo(
    () => (gateDecisions && !decided ? steps.findIndex((s) => s.decision && !model.decisions.find((d) => d.id === s.decision)?.policy) : -1),
    [gateDecisions, decided, steps, model],
  )
  const limit = gateAt >= 0 ? gateAt : steps.length
  const at = Math.min(index, limit)
  const atGate = gateAt >= 0 && at === gateAt
  const atEnd = at >= steps.length
  const done = steps[at - 1]

  useEffect(() => {
    if (!playing) return
    if (at >= limit) return setPlaying(false)
    const t = setTimeout(() => setIndex(at + 1), stepMs)
    return () => clearTimeout(t)
  }, [playing, at, limit, stepMs])

  const gateStep = atGate ? steps[gateAt] : undefined
  const focusCards = (gateStep ?? done)?.cards
  useEffect(() => {
    onFocusCards?.(focusCards ?? [])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at, atGate, steps])

  const go = (n: number) => setIndex(Math.max(0, Math.min(limit, n)))
  const togglePlay = () => {
    if (playing) return setPlaying(false)
    if (atEnd) setIndex(0)
    if (!atGate) setPlaying(true)
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    const t = e.target as HTMLElement
    if (t.tagName === 'INPUT') return // the slider handles its own arrows
    if (e.key === 'ArrowRight') go(at + 1)
    else if (e.key === 'ArrowLeft') go(at - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(limit)
    else if (e.key === ' ' && t === e.currentTarget) togglePlay()
    else return
    e.preventDefault()
  }

  // The step card keeps the height of its longest step, so the step list below it does not jump as the text changes.
  const cardMin = useMemo(() => {
    const shownSteps = steps.slice(0, limit)
    const most = Math.max(0, ...shownSteps.map((s) => s.set.length))
    const chips = shownSteps.some((s) => s.cards.length > 0)
    const step = 24 + 2 + 20 + (most ? 8 + most * 20 : 0) + (chips ? 8 + 24 : 0)
    // A trace that stops at a decision reserves the decision card's height too: the card lands in this place, over the step card,
    // so nothing below it moves at the key moment (coord's follow-up to T-UI-MOTION).
    return gateAt >= 0 ? Math.max(step, 220) : step
  }, [steps, limit, gateAt])

  const decision = gateStep?.decision ? model.decisions.find((d) => d.id === gateStep.decision) : undefined
  // At an open decision the total would reveal how much of the trace is still to come.
  const stepText = atGate ? `Step ${at}` : `Step ${at} of ${steps.length}`
  const caption = done ? done.text : 'Nothing has happened yet.'

  return (
    <div ref={group} role="group" aria-label="Execution player" tabIndex={0} onKeyDown={onKeyDown} className="cp-player">
      <TimeSpaceDiagram model={model} steps={steps} shown={at} reserve={limit} atDecision={atGate} />

      <div className="cp-controls">
        <Button aria-label="Go to the start" appearance="subtle" onClick={() => go(0)} isDisabled={at === 0}>
          ⏮
        </Button>
        <Button aria-label="Step back" appearance="subtle" onClick={() => go(at - 1)} isDisabled={at === 0}>
          ◀
        </Button>
        <Button aria-label={playing ? 'Pause' : 'Play'} appearance="primary" onClick={togglePlay} isDisabled={atGate}>
          {playing ? '⏸' : '▶'}
        </Button>
        <Button aria-label="Step forward" appearance="subtle" onClick={() => go(at + 1)} isDisabled={at >= limit}>
          ▶|
        </Button>
        <Button aria-label="Go to the end" appearance="subtle" onClick={() => go(limit)} isDisabled={at >= limit}>
          ⏭
        </Button>
        <input
          type="range"
          aria-label="Step"
          className="cp-slider"
          min={0}
          max={limit}
          value={at}
          aria-valuetext={`${stepText}: ${caption}`}
          onChange={(e) => go(Number(e.target.value))}
        />
        <span data-testid="step-counter" className="cp-counter">{stepText}</span>
      </div>

      <div className="cp-step-slot">
      {decision && gateStep && (
        <DecisionPrompt
          model={model}
          decision={decision}
          step={gateStep}
          labels={labels}
          onChoose={(option) => {
            setDecided(true)
            onDecide?.(option, decision.id)
          }}
        />
      )}

      <div className={atGate ? 'cp-step-card cp-step-card-under' : done ? 'cp-step-card' : 'cp-step-card cp-step-card-empty'} aria-live="polite" style={{ minHeight: `${cardMin}px` }}>
        {/* Keyed by step, so the new text fades in rather than swapping. */}
        <div key={at} className="cp-step-body">
        <p data-testid="caption" className="cp-caption">
          {caption}
        </p>
        {done && done.set.length > 0 && (
          <ul className="cp-changes" aria-label="What changed">
            {done.set.map((s) => (
              <li key={s.var}>{labels.change(s.var, s.from, s.to)}</li>
            ))}
          </ul>
        )}
        {done && done.cards.length > 0 && (
          <ul className="cp-chips" aria-label="Cards this step used">
            {done.cards.map((c) => (
              <li key={c}>{labels.label(c)}</li>
            ))}
          </ul>
        )}
        </div>
      </div>
      </div>

      <ol aria-label="Steps" className="cp-steps">
        {steps.slice(0, limit).map((s, i) => (
          <li key={s.i}>
            <button type="button" aria-current={i === at - 1 ? 'step' : undefined} className={i < at ? 'cp-step cp-step-played' : 'cp-step'} onClick={() => go(i + 1)}>
              <span className="cp-step-n">{i + 1}</span> {s.text}
            </button>
          </li>
        ))}
      </ol>
    </div>
  )
}
