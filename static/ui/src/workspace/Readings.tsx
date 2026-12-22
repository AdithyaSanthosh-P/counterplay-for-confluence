/**
 * Two readings of a sentence (T-206). A card can hold a second reading while the author is unsure what the page means.
 * The second reading lives only here, in the workspace: nothing is stored until the author picks one, and the picked
 * reading is saved as the card. Both verdicts come from the engine; where they differ, the execution that tells them
 * apart is a trace the engine returned for the reading that fails.
 */
import Button from '@atlaskit/button/new'
import type { CheckResult, Model, Trace } from '@contract'
import { Running, RunFailed } from '../components/Running'
import { Verdict } from '../components/Verdict'
import { shown, type Staleness } from '../lib/stale'
import type { DataLayer } from '../data/types'
import { useAsync } from '../hooks'
import { editCard, findCard } from '../lib/modelEdit'
import { CardEditor } from './CardEditor'

export interface SecondReading {
  id: string
  /** The design with this card read the other way; only that card differs from the design. */
  model: Model
}

/** The design with card `id` taken from `from`, keeping the design's own status for it, so the readings are compared like for like. */
export function withReading(model: Model, reading: SecondReading, keepStatus = true): Model {
  const alt = findCard(reading.model, reading.id)?.card
  const status = findCard(model, reading.id)?.card.status
  if (!alt) return model
  return editCard(
    model,
    reading.id,
    (c) => {
      for (const k of Object.keys(c)) delete c[k]
      Object.assign(c, structuredClone(alt), keepStatus && status ? { status } : {})
    },
    keepStatus,
  )
}

/** Where the readings part: the first requirement one reading violates (with a trace) and the other holds. */
function apart(a: CheckResult, b: CheckResult): { reading: 1 | 2; requirement: string; trace: Trace } | undefined {
  for (const r of a.requirements) {
    const other = b.requirements.find((x) => x.id === r.id)
    if (r.status === 'VIOLATED' && r.trace && other?.status === 'HOLDS') return { reading: 1, requirement: r.id, trace: r.trace }
    if (other?.status === 'VIOLATED' && other.trace && r.status === 'HOLDS') return { reading: 2, requirement: r.id, trace: other.trace }
  }
  return undefined
}

/** In the Cards view: the second reading's editor, with the sentence both readings come from. */
export function SecondReadingEditor({ reading, onChange, onCompare, onDrop }: { reading: SecondReading; onChange: (r: SecondReading) => void; onCompare: () => void; onDrop: () => void }) {
  const hit = findCard(reading.model, reading.id)
  if (!hit) return null
  return (
    <section className="cp-card" aria-label="Second reading">
      <h2 className="cp-h2">Second reading of {hit.card.label}</h2>
      {hit.card.source?.[0] && <p className="cp-quote">From the page: “{hit.card.source[0].quote}”</p>}
      <p className="cp-subtle">Change this copy to say what the other reading means. The design keeps the first reading until you pick one; nothing is saved before that.</p>
      <CardEditor model={reading.model} kind={hit.kind} id={reading.id} onChange={(m) => onChange({ ...reading, model: m })} />
      <div className="cp-actions">
        <Button appearance="primary" onClick={onCompare}>
          Compare the two readings
        </Button>
        <Button appearance="subtle" onClick={onDrop}>
          Drop the second reading
        </Button>
      </div>
    </section>
  )
}

/** In the review: both verdicts, the execution that tells them apart when there is one, and the author's pick. */
export function TwoReadings({
  data,
  model,
  reading,
  first,
  onPlay,
  onPick,
  staleness,
}: {
  data: DataLayer
  model: Model
  reading: SecondReading
  /** The check of the design as it stands (reading 1); undefined while it runs. */
  first?: CheckResult
  onPlay: (trace: Trace, title: string) => void
  onPick: (which: 1 | 2) => void
  /** Contract section 8: on a stale design neither reading's Holds is shown as current (Codex (7)). */
  staleness: Staleness
}) {
  const second = withReading(model, reading)
  const [res, reload, stop] = useAsync((signal) => data.compute.check(second, { signal }), [JSON.stringify(second), data])
  const label = findCard(model, reading.id)?.card.label ?? reading.id
  const req = (id: string) => model.requirements.find((r) => r.id === id)?.label ?? id
  const b = res.status === 'ready' ? res.data : undefined
  const part = first && b ? apart(first, b) : undefined
  const undecided = first && b && (first.verdict === 'UNKNOWN' || b.verdict === 'UNKNOWN')
  // On a design that is not current, 'it holds' is not said (contract section 8; Codex 2 (d)).
  const passWord = shown('HOLDS', staleness)
  const otherHolds =
    passWord === 'HOLDS' ? 'holds' : passWord === 'UNKNOWN' ? 'does not break, but the page text could not be read' : 'does not break, but the design needs reconfirming'

  return (
    <section className="cp-card" aria-label="Two readings">
      <h2 className="cp-h2">Two readings of {label}</h2>
      {res.status === 'loading' && <Running title="Checking the second reading" progress={null} onStop={stop} />}
      {res.status === 'error' && <RunFailed error={res.error} what="check of the second reading" onRetry={reload} />}
      {first && b && (
        <>
          <ul className="cp-reqs">
            <li aria-label="Reading 1">
              <span>Reading 1, as the cards say now</span>
              <Verdict verdict={shown(first.verdict, staleness)} />
            </li>
            <li aria-label="Reading 2">
              <span>Reading 2, the second reading</span>
              <Verdict verdict={shown(b.verdict, staleness)} />
            </li>
          </ul>
          {part ? (
            <>
              <p>
                The readings disagree. Under reading {part.reading}, “{req(part.requirement)}” breaks; under the other it {otherHolds}. This execution tells them apart:
              </p>
              <div>
                <Button onClick={() => onPlay(part.trace, `The execution that tells the readings apart (reading ${part.reading} breaks ${req(part.requirement)})`)}>
                  Play the execution that tells them apart
                </Button>
              </div>
            </>
          ) : undecided ? (
            <p>At least one reading could not be decided, so the checker cannot tell them apart. That is not a pass for either.</p>
          ) : first.verdict === b.verdict ? (
            <p>Both readings give the same answer, so the checker cannot tell them apart for these requirements.</p>
          ) : (
            <p>The readings give different answers, but no single execution breaks one and not the other.</p>
          )}
          <p>Which reading does the page mean?</p>
          <div className="cp-actions">
            <Button onClick={() => onPick(1)}>Keep reading 1</Button>
            <Button appearance="primary" onClick={() => onPick(2)}>
              Use reading 2
            </Button>
          </div>
        </>
      )}
    </section>
  )
}
