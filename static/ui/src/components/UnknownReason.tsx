import type { UnknownCode } from '@contract'

/** What the author can do about each reason the engine gives for UNKNOWN (contract section 6). The engine's detail is always shown too. */
const HELP: Record<UnknownCode, string> = {
  INVALID_MODEL: 'Fix the problems marked on the cards, then run it again.',
  UNSUPPORTED_SOLVE: 'This question needs a design the solver supports: one deciding actor whose decisions all have options.',
  RANGE_ERROR: 'A value went outside its range. Widen the range of that piece of state, or add a guard so the rule cannot push it out.',
  INFLIGHT_OVERFLOW: 'Too many copies of one message were in flight at once. Bound how often it is sent with a counter or a guard.',
  ZENO: 'The design can come back to the same state without time passing, so no deadline can be judged. Bound the loop with a counter or a guard.',
  STATE_LIMIT: 'The design has more situations than the browser explores. Shorten the execution (fewer ticks), allow fewer faults, or narrow a range; a deep check can go further.',
  INFORMATION_SET_LIMIT: 'There are too many different things the actor could have seen. Shorten the execution or allow fewer faults.',
  TIME_LIMIT: 'The check ran out of time. Shorten the execution or allow fewer faults; a deep check can go further.',
  DRAFT_CARDS: 'Some cards are still drafts. Confirm them to get an answer that can say the design holds.',
  NO_ATTACKS: 'Every weakening the attack knows is already in the design, so there was nothing to try.',
}

/** An UNKNOWN result: the engine's code and reason, what to do next, and the reminder that it is not a pass. */
export function UnknownReason({ unknown }: { unknown: { code: UnknownCode; detail: string } }) {
  return (
    <div className="cp-unknown">
      <p>
        <code>{unknown.code}</code>: {unknown.detail}
      </p>
      {HELP[unknown.code] && <p>{HELP[unknown.code]}</p>}
      <p className="cp-subtle">Unknown is not a pass: nothing is claimed about the design until the checker can finish.</p>
    </div>
  )
}
