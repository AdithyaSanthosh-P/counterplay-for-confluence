import Button from '@atlaskit/button/new'
import Lozenge from '@atlaskit/lozenge'
import type { Attack, AttackResult, Model, Trace } from '@contract'
import { UnknownReason } from '../components/UnknownReason'
import { Verdict } from '../components/Verdict'
import { shown, staleLine, type Staleness } from '../lib/stale'

interface Props {
  model: Model
  result: AttackResult
  onPlay: (trace: Trace, title: string) => void
  /** Contract section 8: on a stale design, or with unread page text, Survived is not shown as current (Codex (1-rest)). */
  staleness?: Staleness
}

const OUTCOME: Record<Attack['verdict'], { text: string; appearance: 'removed' | 'success' | 'default' }> = {
  VIOLATED: { text: 'Breaks it', appearance: 'removed' },
  HOLDS: { text: 'Held', appearance: 'success' },
  UNKNOWN: { text: 'Unknown', appearance: 'default' },
}

/** What "Break my fix" tried and what it found. Only engine output is shown; a verdict without its evidence is not trusted. */
export function AttackView({ model, result, onPlay, staleness = { ids: new Set(), unread: false } }: Props) {
  const reqLabel = (id?: string) => model.requirements.find((r) => r.id === id)?.label ?? id ?? 'a requirement'
  const smallest = result.attacks.find((a) => a.id === result.smallest)
  const broken = result.verdict === 'BROKEN' && smallest?.verdict === 'VIOLATED' && !!smallest.trace
  const survived = result.verdict === 'SURVIVED' && result.attacks.length > 0 && result.attacks.every((a) => a.verdict === 'HOLDS')
  const title = (a: Attack) => `The attack that breaks it: ${a.label}`
  // What a pass reads on this design right now: HOLDS when current, else Needs reconfirming or Unknown.
  const passWord = shown('HOLDS', staleness)
  const current = passWord === 'HOLDS'

  return (
    <section className="cp-card" aria-label="Break my fix">
      <div className="cp-ws-head">
        <h2 className="cp-h2">
          {broken ? 'Your fix breaks' : survived ? (current ? 'Your fix survived these attacks' : 'No attack broke it, but the design is not current') : 'The attack could not decide'}
        </h2>
        <Verdict verdict={broken ? 'BROKEN' : survived ? (current ? 'SURVIVED' : passWord) : 'UNKNOWN'} />
      </div>

      {broken && smallest && (
        // The summary settles after the list it sums up (T-UI-MOTION): the eye sees the attacks tried, then what broke it.
        <div className="cp-attack-lead cp-stage-list" style={{ '--cp-at': Math.min(result.attacks.length, 10) } as React.CSSProperties}>
          <p>
            The smallest change that breaks it: <strong>{smallest.label}</strong>. Then “{reqLabel(smallest.trace!.requirement)}” fails in {smallest.trace!.steps.length} steps.
          </p>
          <Button appearance="primary" onClick={() => onPlay(smallest.trace!, title(smallest))}>
            Play the smallest attack
          </Button>
        </div>
      )}
      {survived && !current && <p>{staleLine(staleness)}</p>}
      {survived && (
        <p>
          None of the {result.attacks.length} changes below broke the fix within the bounds of the check. This is not a proof: it says only that these changes, one at a time, did
          not break it.
        </p>
      )}
      {!broken && !survived && (result.unknown ? <UnknownReason unknown={result.unknown} /> : <p>The checker did not attach the evidence for its answer, so Counterplay does not show it as a result.</p>)}

      {result.attacks.length > 0 && (
        <>
          <h3 className="cp-h3">Each change tried, one at a time</h3>
          <ul className="cp-reqs cp-attack-list" aria-label="Attacks tried">
            {result.attacks.map((a, i) => (
              <li key={a.id} className="cp-stage-list" style={{ '--cp-at': Math.min(i, 9) } as React.CSSProperties}>
                <span>{a.label}</span>
                <span className="cp-req-actions">
                  {a.verdict === 'VIOLATED' && a.trace && (
                    <Button spacing="compact" aria-label={`Play: ${a.label}`} onClick={() => onPlay(a.trace!, title(a))}>
                      Play
                    </Button>
                  )}
                  {a.verdict === 'HOLDS' && !current ? (
                    // A Held is a pass: on a design that is not current it reads as the verdict does (Codex 2 (e)).
                    <Verdict verdict={passWord} />
                  ) : (
                    <Lozenge appearance={OUTCOME[a.verdict].appearance} isBold>
                      {OUTCOME[a.verdict].text}
                    </Lozenge>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
