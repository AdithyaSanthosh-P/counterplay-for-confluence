import Button from '@atlaskit/button/new'
import { useEffect, useId, useRef } from 'react'
import type { Decision, Model, TraceStep } from '@contract'
import type { Labeler } from '../lib/labels'
import { scrollBehavior } from '../lib/motion'

interface Props {
  model: Model
  decision: Decision
  /** The step that would run next: the one that takes the decision. */
  step: TraceStep
  labels: Labeler
  onChoose: (option: string) => void
}

/** A label inside a sentence: "Confirmation" reads "confirmation"; an acronym such as "ACK" stays as it is. */
const inSentence = (s: string) => (s.length > 1 && s[1] === s[1]!.toLowerCase() ? s[0]!.toLowerCase() + s.slice(1) : s)

/**
 * The demo moment in words (review-fixes-6 (10)): the viewer sees every service, the deciding one only its own side. Every
 * name comes from the model. On a timeout, what the actor knows is that the message whose arrival cancels the timer never came.
 */
function knowsLine(model: Model, step: TraceStep, labels: Labeler): string | null {
  const n = model.actors.length
  if (n < 2 || !step.actor) return null
  let what: string
  if (step.timer) {
    const t = model.transitions.find((x) => x.trigger.on === 'receive' && x.effects.some((e) => 'cancelTimer' in e && e.cancelTimer === step.timer))
    what = t && t.trigger.on === 'receive' ? `no ${inSentence(labels.label(t.trigger.message))} arrived` : `${labels.label(step.timer)} fired`
  } else if (step.message) what = `${inSentence(labels.label(step.message.type))} arrived`
  else return null
  return `You can see ${n === 2 ? 'both services' : `all ${n} services`}. ${labels.label(step.actor)} only knows that ${what}.`
}

/** Playback has reached a choice the design leaves open. The viewer answers before anything else is shown. */
export function DecisionPrompt({ model, decision, step, labels, onChoose }: Props) {
  const first = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const situation = useId()
  const knowsId = useId()
  useEffect(() => {
    first.current?.focus({ preventScroll: true })
    if (typeof box.current?.scrollIntoView === 'function') box.current.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() })
  }, [])
  const actor = step.actor ? labels.label(step.actor) : 'The design'
  const knows = knowsLine(model, step, labels)
  const trigger = step.timer ? `${labels.label(step.timer)} fires at tick ${step.at}` : step.message ? `${labels.label(step.message.type)} arrives at tick ${step.at}` : `It is tick ${step.at}`
  return (
    // Focus lands on the first option, so the group carries the question and the situation for a screen reader.
    <div ref={box} role="group" aria-label={`Decision: ${decision.label}`} aria-describedby={knows ? `${situation} ${knowsId}` : situation} className="cp-decision">
      <h3 className="cp-h3">{decision.label}</h3>
      <p id={situation}>
        {actor}: {trigger}. What should it do?
      </p>
      {knows && <p id={knowsId}>{knows}</p>}
      <div className="cp-decision-options">
        {decision.options.map((o, i) => (
          <Button key={o} ref={i === 0 ? first : undefined} appearance="default" onClick={() => onChoose(o)}>
            {labels.label(o)}
          </Button>
        ))}
      </div>
      <p className="cp-subtle">The design does not say which. Choose one and the checker will show whether the choice matters.</p>
    </div>
  )
}
