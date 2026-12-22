import Button from '@atlaskit/button/new'
import Lozenge from '@atlaskit/lozenge'
import SectionMessage from '@atlaskit/section-message'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { AttackResult, CheckResult, Execution, Model, Policy, ProposedCard, Regression, Review, SaveModelResponse, SolveResult, Trace } from '@contract'
import { AttackView } from '../attack/AttackView'
import { CountUp } from '../components/CountUp'
import { Running, RunFailed } from '../components/Running'
import { errorId, Notice, Skeleton } from '../components/States'
import { UnknownReason } from '../components/UnknownReason'
import { Verdict } from '../components/Verdict'
import { reviewLimits } from '../data/types'
import type { Capabilities, DataLayer, Progress } from '../data/types'
import { focusButtonNamed, focusLost, landFocus, nameOf, recentlyFocused, useAsync } from '../hooks'
import { useHistory } from '../hooks-history'
import { boundsLine } from '../lib/bounds'
import { diagnose } from '../lib/diagnostics'
import { dataWithLimits } from '../lib/limits'
import { highlightsFor } from '../lib/highlight'
import { addCard, addQuote, adoptPolicy, applyProposed, findCard, isMerged, KINDS, replaceQuote } from '../lib/modelEdit'
import type { CardKind } from '../lib/modelEdit'
import { occurrenceAt } from '../lib/selection'
import { TracePlayer } from '../player/TracePlayer'
import { SolveOutcome } from '../proof/SolveOutcome'
import { CardsPanel } from './CardsPanel'
import { DocPane } from './DocPane'
import { DeepCheckCard } from './DeepCheck'
import { ProposalPanel } from './ProposalPanel'
import { SecondReadingEditor, TwoReadings, withReading } from './Readings'
import type { SecondReading } from './Readings'
import { PinDialog } from './Pin'
import { shown, staleLine, stalenessOf, type Staleness } from '../lib/stale'
import { IssueLink, RegressionsCard, SaveTestDialog, savedText } from './SaveTest'
import type { SaveTarget } from './SaveTest'


type View =
  | { kind: 'review' }
  | { kind: 'cards' }
  | { kind: 'play'; trace: Trace | Execution; title: string; gate: boolean; back: View }
  | { kind: 'proof'; actor: string; chosen?: string }
  | { kind: 'attack' }

type SaveState =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved'; revision: number }
  | { kind: 'refused'; reason: Extract<SaveModelResponse, { ok: false }>['reason']; detail: string }
  | { kind: 'error'; error: unknown }

interface Props {
  review: Review
  data: DataLayer
  caps: Capabilities
  deepCheckPollMs?: number
  /** Another proposal replaced the one shown (discard answered CONFLICT): reload the review and say why (Codex (10)). */
  onProposalChanged?: (detail: string) => void
  /** Inside the macro on the design page (F4): the page's own text is right below, and the frame changes height under the reader. */
  inPage?: boolean
}

export function Workspace({ review, data: rawData, caps, deepCheckPollMs, onProposalChanged, inPage = false }: Props) {
  // Every run uses the limits getReview returned for this review (CR-011); the defaults only when it returned none.
  const limits = reviewLimits(review)
  const data = useMemo(() => dataWithLimits(rawData, limits), [rawData, limits])
  const history = useHistory(review.model!)
  const model = history.value
  const modelKey = useMemo(() => JSON.stringify(model), [model])
  const diagnostics = useMemo(() => diagnose(model), [model])
  const invalid = diagnostics.some((d) => d.severity === 'error')
  const [view, setView] = useState<View>({ kind: 'review' })
  // Keyboard focus across view changes (a11y pass): the button pressed leaves the page with the old view, so focus would fall
  // to the body. The review's title takes it on open; a new view's heading on the way in; the button that left the review on
  // the way back.
  const title = useRef<HTMLHeadingElement>(null)
  const main = useRef<HTMLDivElement>(null)
  const lastKind = useRef(view.kind)
  const leftFrom = useRef<string | null>(null)
  useEffect(() => landFocus(title.current), [])
  useEffect(() => {
    const was = lastKind.current
    lastKind.current = view.kind
    if (was === view.kind) return
    // In the page, the frame grows or shrinks with the view and can leave the reader below it: bring the view's heading back.
    if (inPage) main.current?.querySelector('h2')?.scrollIntoView?.({ block: 'nearest' })
    if (!focusLost()) return
    if (view.kind === 'review') {
      if (!leftFrom.current || !focusButtonNamed(leftFrom.current)) landFocus(main.current?.querySelector('h2'))
      return
    }
    if (was === 'review') leftFrom.current = nameOf(recentlyFocused())
    landFocus(main.current?.querySelector<HTMLElement>('h2') ?? main.current?.querySelector('button'))
  }, [view.kind])
  const [focus, setFocus] = useState<string[]>([])
  const [progress, setProgress] = useState<Progress | null>(null)
  const [reviewerNote, setReviewerNote] = useState(false)
  const solved = useRef(new Map<string, SolveResult>())
  const [picked, setPicked] = useState<{ quote: string; start: number } | null>(null)
  /** The stale card whose quote the author is replacing (Codex 2 (a)). */
  const [replacing, setReplacing] = useState<string | null>(null)
  const attacked = useRef(new Map<string, AttackResult>())
  const canEdit = !!review.canEdit

  // What the backend holds: the last saved model and its revision. A ref keeps quick successive saves on the latest revision.
  const [saved, setSaved] = useState<Model>(review.model!)
  const revision = useRef(review.revision ?? 0)
  const [saveState, setSaveState] = useState<SaveState>({ kind: 'idle' })
  const dirty = useMemo(() => JSON.stringify(saved) !== modelKey, [saved, modelKey])
  const [discarded, setDiscarded] = useState(false)
  // A save that puts every proposed card in the design retires the proposal, as the backend's store() deletes it; a later edit
  // to one of those cards must not bring it back as pending (review-fixes-6 (5)). Keyed by createdAt, so a new proposal shows.
  const [retired, setRetired] = useState<string | null>(null)
  /** T-206: a second reading of one card, held here only until the author picks. */
  const [reading, setReading] = useState<SecondReading | null>(null)
  const unsavedNow = useRef(false)
  unsavedNow.current = dirty || reading !== null
  const [tests, setTests] = useState<Regression[]>(review.regressions ?? [])
  const [saving, setSaving] = useState<SaveTarget | null>(null)
  const [savedNote, setSavedNote] = useState<{ text: string; issueKey?: string } | undefined>()
  const [pinning, setPinning] = useState<{ requirement: string; label: string } | null>(null)
  const proposal = discarded ? undefined : review.proposal
  const settled = !!proposal && proposal.createdAt === retired
  const pendingProposed = proposal && !settled ? proposal.cards.filter((pc) => !isMerged(model, pc)).length : 0

  async function discardProposal() {
    const r = await data.discardProposal({ pageId: review.pageId, createdAt: proposal!.createdAt })
    if (!r.ok && r.reason === 'CONFLICT') {
      // A reload would throw away unsaved edits: then only say so, and leave the reload to the author. Read at answer time, so
      // an edit (or a second reading) started while the discard was out counts too (Codex 2 (c)).
      if (!unsavedNow.current && onProposalChanged) onProposalChanged(r.detail)
      else return { ...r, detail: `${r.detail} Save your changes first, then close and reopen the review.` }
    }
    if (r.ok) {
      setDiscarded(true)
      setView({ kind: 'review' })
    }
    return r
  }

  async function save(m: Model): Promise<boolean> {
    setSaveState({ kind: 'saving' })
    try {
      const r = await data.saveModel({ pageId: review.pageId, pageVersion: review.pageVersion ?? 1, model: m, baseRevision: revision.current })
      if (!r.ok) {
        setSaveState({ kind: 'refused', reason: r.reason, detail: r.detail })
        return false
      }
      revision.current = r.revision
      // Every save replays the page's tests: show their new statuses, and drop the note about an earlier save.
      setTests(r.regressions)
      setSavedNote(undefined)
      setSaved(m)
      if (proposal?.cards.every((pc) => isMerged(m, pc))) setRetired(proposal.createdAt)
      setSaveState({ kind: 'saved', revision: r.revision })
      return true
    } catch (error) {
      setSaveState({ kind: 'error', error })
      return false
    }
  }

  /** ADR-012: one proposed card merges into the model as confirmed, then the design is saved. */
  const confirmProposed = (pc: ProposedCard) => {
    const next = applyProposed(model, pc)
    if (!next) return
    history.set(next)
    void save(next)
  }

  const confirmAll = (merged: Model) => {
    history.set(merged)
    void save(merged)
  }

  const adopt = async (decisionId: string, policy: Policy) => {
    const next = adoptPolicy(model, decisionId, policy)
    history.set(next)
    setView({ kind: 'review' })
    await save(next)
  }

  // An invalid design is never sent to the checker: the problems are marked on the cards instead.
  const [check, reloadCheck, stopCheck] = useAsync<CheckResult | null>((signal) => {
    setProgress(null)
    return invalid ? Promise.resolve(null) : data.compute.check(model, { onProgress: setProgress, signal })
  }, [modelKey, data])
  const [page] = useAsync(() => data.getPage(review.pageId), [data, review.pageId])
  // A re-quoted card is cleared from the stale set only once every quote resolves on the page text loaded here (Codex (2)).
  const pageText = page.status === 'ready' ? page.data.text : undefined
  const pageFailed = page.status === 'error'
  const staleness = useMemo(() => stalenessOf(review, model, pageText, pageFailed), [review, model, pageText, pageFailed])
  const result = check.status === 'ready' ? check.data ?? undefined : undefined

  useEffect(() => {
    history.reset(review.model!)
    setSaved(review.model!)
    revision.current = review.revision ?? 0
    setSaveState({ kind: 'idle' })
    setReviewerNote(false)
    setView({ kind: 'review' })
    setFocus([])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [review.model])

  const highlights = useMemo(() => (page.status === 'ready' ? highlightsFor(model, page.data.text, focus) : []), [page, model, focus])
  // In the page the copy starts folded (the page's own text is right below); a highlighted sentence opens it, so playback and
  // the proof still show the sentence behind the step.
  const [docOpen, setDocOpen] = useState(!inPage)
  useEffect(() => {
    // Not in a frame under 700 px wide: there the open copy pushed the result a whole screen down (T-UI-MOTION).
    if (highlights.length && !window.matchMedia?.('(max-width: 699px)').matches) setDocOpen(true)
  }, [highlights])
  const decisionActor = model.decisions[0]?.actor

  const play = (trace: Trace | Execution, title: string, gate: boolean, back: View) => setView({ kind: 'play', trace, title, gate, back })

  return (
    <article className="cp-workspace" aria-label={review.pageTitle}>
      <header className="cp-ws-head">
        <div>
          <h1 ref={title} className="cp-h1">
            {review.pageTitle}
          </h1>
          <p className="cp-subtle">
            <CountUp text={boundsLine(model, result)} />
          </p>
        </div>
        <div className="cp-ws-badges">
          {result && <Verdict verdict={shown(result.verdict, staleness)} />}
          {!review.canEdit && <Lozenge>Read only</Lozenge>}
        </div>
      </header>

      {!review.canEdit && <Notice>You can read this review but not change it. Editing is hidden because you cannot edit the page.</Notice>}

      {discarded && <Notice>The proposed cards were discarded. The design is unchanged.</Notice>}

      <div className="cp-ws-grid">
        <div className="cp-ws-doc">
          {page.status === 'loading' && <Skeleton label="Loading the design page" lines={5} card />}
          {page.status === 'error' && <Notice tone="warning">The design page could not be read, so its sentences are not shown.</Notice>}
          {page.status === 'ready' &&
            (inPage ? (
              <PageFold count={highlightsFor(model, page.data.text, allCardIds(model)).length} open={docOpen} onToggle={setDocOpen}>
                <DocPane page={page.data} highlights={highlights} onSelect={canEdit ? setPicked : undefined} />
              </PageFold>
            ) : (
              <DocPane page={page.data} highlights={highlights} onSelect={canEdit ? setPicked : undefined} />
            ))}
        </div>

        <div ref={main} className="cp-ws-main">
          {canEdit && picked && page.status === 'ready' && (
            <SelectionBar
              model={model}
              quote={picked.quote}
              occurrence={occurrenceAt(page.data.text, picked.quote, picked.start)}
              pageVersion={review.pageVersion ?? 1}
              onQuote={(id, ref) => {
                history.set(addQuote(model, id, ref))
                setPicked(null)
                setView({ kind: 'cards' })
              }}
              onCreate={(kind, ref) => {
                const made = addCard(model, kind)
                history.set(addQuote(made.model, made.id, ref))
                setPicked(null)
                setView({ kind: 'cards' })
              }}
              onDismiss={() => setPicked(null)}
              preferred={replacing}
              staleIds={staleness.ids}
              onReplace={(id, ref) => {
                history.set(replaceQuote(model, id, ref, page.data.text))
                setPicked(null)
                setReplacing(null)
                setView({ kind: 'cards' })
              }}
            />
          )}
          {canEdit && (dirty || saveState.kind !== 'idle') && (
            <SaveBar
              state={saveState}
              dirty={dirty}
              invalid={invalid}
              onSave={() => void save(model)}
              onDiscard={() => {
                history.set(saved)
                setSaveState({ kind: 'idle' })
              }}
            />
          )}
          {(view.kind === 'review' || view.kind === 'cards') && (
            <nav className="cp-tabs" aria-label="Views">
              <Button appearance={view.kind === 'review' ? 'primary' : 'subtle'} aria-pressed={view.kind === 'review'} onClick={() => setView({ kind: 'review' })}>
                Review
              </Button>
              <Button appearance={view.kind === 'cards' ? 'primary' : 'subtle'} aria-pressed={view.kind === 'cards'} onClick={() => setView({ kind: 'cards' })}>
                Cards
              </Button>
            </nav>
          )}
          {view.kind === 'cards' && proposal && (
            <ProposalPanel model={model} proposal={proposal} settled={settled} revision={review.revision ?? 0} canEdit={canEdit} busy={saveState.kind === 'saving'} onConfirm={confirmProposed} onConfirmAll={confirmAll} onDiscard={discardProposal} />
          )}
          {view.kind === 'cards' && reading && (
            <SecondReadingEditor reading={reading} onChange={setReading} onCompare={() => setView({ kind: 'review' })} onDrop={() => setReading(null)} />
          )}
          {view.kind === 'cards' && (
            <CardsPanel
              model={model}
              onChange={history.set}
              diagnostics={diagnostics}
              canEdit={canEdit}
              history={history}
              onAddReading={canEdit ? (id) => setReading({ id, model }) : undefined}
              staleIds={staleness.ids}
              onReplaceQuote={canEdit ? setReplacing : undefined}
              replacing={replacing}
            />
          )}
          {view.kind === 'review' && (
            <>
              {invalid && (
                <Notice tone="warning">
                  The design has problems the checker cannot work with, so nothing was checked. Open the Cards tab: each problem is marked on the card that caused it.
                </Notice>
              )}
              {check.status === 'loading' && <Running title="Checking every ordering of delays, losses and retries" progress={progress} onStop={stopCheck} />}
              {check.status === 'error' && <RunFailed error={check.error} what="check" onRetry={reloadCheck} />}
              {result && (
                <VerdictCard
                  model={model}
                  result={result}
                  onPlay={(trace, label) => play(trace, `The execution that breaks: ${label}`, true, { kind: 'review' })}
                  onSaveTest={canEdit ? (requirement, label, trace) => (setPinning(null), setSaving({ requirement, label, trace })) : undefined}
                  onPin={canEdit ? (requirement, label) => (setSaving(null), setSavedNote(undefined), setPinning({ requirement, label })) : undefined}
                  saveBlocked={dirty ? 'Save your changes first: a test is replayed on the saved design.' : undefined}
                  stale={staleness}
                />
              )}
              {savedNote && !saving && !pinning && <SavedNote text={savedNote.text} issueKey={savedNote.issueKey} data={data} />}
              {pinning && (
                <PinDialog
                  key={pinning.requirement}
                  data={data}
                  pageId={review.pageId}
                  requirement={pinning.requirement}
                  label={pinning.label}
                  onCancel={() => setPinning(null)}
                  onDone={(text) => {
                    setPinning(null)
                    setSavedNote({ text })
                  }}
                />
              )}
              {saving && (
                <SaveTestDialog
                  key={saving.requirement}
                  data={data}
                  pageId={review.pageId}
                  target={saving}
                  jiraConnected={review.jiraConnected !== false}
                  onCancel={() => setSaving(null)}
                  onSaved={(r) => {
                    setTests((t) => [...t, r.regression])
                    setSavedNote({ text: savedText(r), issueKey: r.jira === 'CREATED' || r.jira === 'ATTACHED' ? r.regression.issueKey : undefined })
                    setSaving(null)
                  }}
                />
              )}
              {reading && !invalid && (
                <TwoReadings
                  data={data}
                  model={model}
                  reading={reading}
                  first={result}
                  staleness={staleness}
                  onPlay={(trace, title) => play(trace, title, false, { kind: 'review' })}
                  onPick={(which) => {
                    if (which === 2) {
                      const next = withReading(model, reading, false)
                      history.set(next)
                      void save(next)
                    }
                    setReading(null)
                  }}
                />
              )}
              {result && (result.unknown?.code === 'STATE_LIMIT' || result.unknown?.code === 'TIME_LIMIT') && (
                <DeepCheckCard
                  key={review.pageId}
                  data={rawData}
                  model={model}
                  pageId={review.pageId}
                  pollMs={deepCheckPollMs}
                  blocked={dirty ? 'Save your changes first: the server checks the saved design.' : undefined}
                  onPlay={(trace, label) => play(trace, `The deep check's execution that breaks: ${label}`, true, { kind: 'review' })}
                  current={result}
                  staleness={staleness}
                />
              )}
              {result?.verdict === 'HOLDS' && !result.provisional && (
                <section className="cp-card" aria-label="Attack the fix">
                  {shown(result.verdict, staleness) === 'HOLDS' ? (
                    <>
                      <h2 className="cp-h2">The design holds. Try to break it.</h2>
                      <p>
                        Break my fix makes the world a little harsher, one change at a time: other values for the constants you listed, slower messages, lost or duplicated
                        messages, crashes, pauses and one more fault. Each changed design is checked in full.
                      </p>
                      <div>
                        <Button appearance="primary" onClick={() => setView({ kind: 'attack' })}>
                          Break my fix
                        </Button>
                      </div>
                    </>
                  ) : (
                    // A stale Holds is not current (contract section 8): no attack until the cards are reconfirmed (coord's ruling).
                    <>
                      <h2 className="cp-h2">Break my fix</h2>
                      <p>
                        {staleness.unread
                          ? 'The page text could not be read just now, so the fix is not attacked until the review can tell the design is current.'
                          : 'Needs reconfirming: reconfirm the cards whose sentences changed before attacking the fix.'}
                      </p>
                    </>
                  )}
                </section>
              )}
              {decisionActor && (
                <section className="cp-card" aria-label="Open decision">
                  <h2 className="cp-h2">The {model.actors.find((a) => a.id === decisionActor)?.label ?? decisionActor} has a decision to make</h2>
                  <Button onClick={() => setView({ kind: 'proof', actor: decisionActor })}>Is there any correct choice?</Button>
                  <p className="cp-subtle">This asks whether any rule for the decision could satisfy every requirement, whatever the design says now.</p>
                </section>
              )}
              {proposal && pendingProposed > 0 && (
                <section className="cp-card" aria-label="Proposed fix waiting">
                  <h2 className="cp-h2">The page proposes a fix</h2>
                  <p>
                    {pendingProposed === 1 ? '1 card is' : `${pendingProposed} cards are`} waiting for confirmation. They are not part of the design, so the result above does not
                    include them.
                  </p>
                  <Button onClick={() => setView({ kind: 'cards' })}>Review the proposed cards</Button>
                </section>
              )}
              {/* After the proposed fix: the refusal is about attacking a fix. */}
              {result && !(result.verdict === 'HOLDS' && !result.provisional) && (
                <section className="cp-card" aria-label="Attack the fix">
                  <h2 className="cp-h2">Break my fix</h2>
                  <p>{attackRefusal(model, result)}</p>
                </section>
              )}
              <RegressionsCard data={data} pageId={review.pageId} regressions={tests} jiraConnected={review.jiraConnected} canRerun={canEdit} onRerun={setTests} unsaved={dirty} />
              {caps.rovoEnabled && (
                <div>
                  <Button
                    onClick={() => {
                      // The page id goes in the message: on the global page the agent's actions get no page from the context (Fable F5).
                      void data.openReviewer(`Check the design on page ${review.pageId} and show me the shortest failure.`)
                      if (data.mode === 'fixtures') setReviewerNote(true)
                    }}
                  >
                    Ask the reviewer
                  </Button>
                  {reviewerNote && <p className="cp-subtle">In Confluence this opens Rovo chat with the Counterplay reviewer. It only explains what the checker found.</p>}
                </div>
              )}
            </>
          )}

          {view.kind === 'play' && (
            <section className="cp-card" aria-label={view.title}>
              <div className="cp-ws-head">
                <h2 className="cp-h2">{view.title}</h2>
                <Button appearance="subtle" onClick={() => setView(view.back)}>
                  {view.back.kind === 'proof' ? 'Back to the proof' : view.back.kind === 'attack' ? 'Back to the attacks' : 'Back to the review'}
                </Button>
              </div>
              <TracePlayer
                model={model}
                steps={view.trace.steps}
                gateDecisions={view.gate}
                onFocusCards={setFocus}
                onDecide={(option, decisionId) => {
                  const d = model.decisions.find((x) => x.id === decisionId)
                  if (d) setView({ kind: 'proof', actor: d.actor, chosen: option })
                }}
              />
            </section>
          )}

          {view.kind === 'attack' && (
            <AttackLoader
              model={model}
              data={data}
              cache={attacked.current}
              staleness={staleness}
              onBack={() => setView({ kind: 'review' })}
              onPlay={(trace, title) => play(trace, title, false, { kind: 'attack' })}
            />
          )}

          {view.kind === 'proof' && (
            <ProofLoader
              key={`${view.actor}-${view.chosen ?? ''}`}
              model={model}
              data={data}
              actor={view.actor}
              chosen={view.chosen}
              cache={solved.current}
              onFocusCards={setFocus}
              onBack={() => setView({ kind: 'review' })}
              onWatch={(trace, option) => play(trace, `If it chooses ${labelOf(model, option)}: the execution that breaks`, false, view)}
              onAdopt={canEdit ? (d, p) => void adopt(d, p) : undefined}
              staleness={staleness}
            />
          )}
        </div>
      </div>
    </article>
  )
}

const labelOf = (model: Model, id: string) => model.transitions.find((t) => t.id === id)?.label ?? id

function ProofLoader({
  model,
  data,
  actor,
  chosen,
  cache,
  onFocusCards,
  onBack,
  onWatch,
  onAdopt,
  staleness,
}: {
  model: Model
  data: DataLayer
  actor: string
  chosen?: string
  cache: Map<string, SolveResult>
  onFocusCards: (ids: string[]) => void
  onBack: () => void
  onWatch: (trace: Trace | Execution, option: string) => void
  onAdopt?: (decisionId: string, policy: Policy) => void
  staleness: Staleness
}) {
  const [progress, setProgress] = useState<Progress | null>(null)
  const key = `${actor}/${JSON.stringify(model)}`
  const [state, reload, stop] = useAsync(async (signal) => {
    const hit = cache.get(key)
    if (hit) return hit
    const r = await data.compute.solve(model, actor, { onProgress: setProgress, signal })
    cache.set(key, r)
    return r
  }, [key, data])

  const result = state.status === 'ready' ? state.data : undefined
  useEffect(() => {
    if (result?.proof?.kind === 'dilemma') {
      const d = model.decisions.find((x) => x.id === (result.proof as { decision: string }).decision)
      onFocusCards([result.proof.decision, ...(d?.options ?? [])])
    }
    return () => onFocusCards([])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result])

  return (
    <div>
      <Button appearance="subtle" onClick={onBack}>
        Back to the review
      </Button>
      {state.status === 'loading' && <Running title="Looking for any correct choice" progress={progress} onStop={stop} />}
      {state.status === 'error' && <RunFailed error={state.error} what="search" onRetry={reload} />}
      {result && <SolveOutcome model={model} result={result} chosen={chosen} onWatch={onWatch} onAdopt={onAdopt} staleness={staleness} />}
    </div>
  )
}

function AttackLoader({
  model,
  data,
  cache,
  onBack,
  onPlay,
  staleness,
}: {
  model: Model
  data: DataLayer
  cache: Map<string, AttackResult>
  onBack: () => void
  onPlay: (trace: Trace, title: string) => void
  staleness: Staleness
}) {
  const [progress, setProgress] = useState<Progress | null>(null)
  const key = JSON.stringify(model)
  const [state, reload, stop] = useAsync(async (signal) => {
    const hit = cache.get(key)
    if (hit) return hit
    const r = await data.compute.attack(model, { onProgress: setProgress, signal })
    cache.set(key, r)
    return r
  }, [key, data])
  return (
    <div>
      <Button appearance="subtle" onClick={onBack}>
        Back to the review
      </Button>
      {state.status === 'loading' && <Running title="Trying to break the fix" progress={progress} onStop={stop} />}
      {state.status === 'error' && <RunFailed error={state.error} what="attack" onRetry={reload} />}
      {state.status === 'ready' && <AttackView model={model} result={state.data} onPlay={onPlay} staleness={staleness} />}
    </div>
  )
}

export function VerdictCard({
  model,
  result,
  onPlay,
  onSaveTest,
  onPin,
  saveBlocked,
  stale,
}: {
  model: Model
  result: CheckResult
  onPlay: (trace: Trace, label: string) => void
  /** Offered to editors only: keep this requirement's failing execution as a regression test. */
  onSaveTest?: (requirement: string, label: string, trace: Trace) => void
  /** Offered to editors only: pin this requirement's failing execution to the page as comments (T-207). */
  onPin?: (requirement: string, label: string) => void
  /** Why saving is not possible right now (unsaved edits). */
  saveBlocked?: string
  /** Contract section 8: a Holds is not shown as current while a card's sentence changed on the page. */
  stale?: Staleness
}) {
  const label = (id: string) => model.requirements.find((r) => r.id === id)?.label ?? id
  return (
    <section className="cp-card" aria-label="Verdict">
      <h2 className="cp-h2">What the checker found</h2>
      {result.provisional && <Notice tone="warning">Some cards are not confirmed yet, so this result is provisional.</Notice>}
      {stale && staleLine(stale) && <Notice tone="warning">{staleLine(stale)}</Notice>}
      {result.unknown && (
        <SectionMessage
          appearance="warning"
          title={result.verdict === 'UNKNOWN' ? 'The checker could not finish, so it cannot say the design holds' : 'Some requirements could not be decided'}
        >
          <UnknownReason unknown={result.unknown} />
        </SectionMessage>
      )}
      <ul className="cp-reqs">
        {result.requirements.map((r) => (
          <li key={r.id}>
            <span>{label(r.id)}</span>
            <span className="cp-req-actions">
              {r.trace && (
                <Button aria-label={`Play the execution that breaks: ${label(r.id)}`} onClick={() => onPlay(r.trace!, label(r.id))}>
                  Play the execution
                </Button>
              )}
              {r.trace && r.status === 'VIOLATED' && onSaveTest && (
                <Button aria-label={`Save as regression test: ${label(r.id)}`} isDisabled={!!saveBlocked} onClick={() => onSaveTest(r.id, label(r.id), r.trace!)}>
                  Save as test
                </Button>
              )}
              {r.trace && r.status === 'VIOLATED' && onPin && (
                <Button aria-label={`Pin this execution to the page: ${label(r.id)}`} isDisabled={!!saveBlocked} onClick={() => onPin(r.id, label(r.id))}>
                  Pin to page
                </Button>
              )}
              <Verdict verdict={stale ? shown(r.status, stale) : r.status} />
            </span>
          </li>
        ))}
      </ul>
      {saveBlocked && onSaveTest && result.requirements.some((r) => r.trace) && <p className="cp-subtle">{saveBlocked}</p>}
      {result.verdict === 'HOLDS' && !(stale && staleLine(stale)) && <p className="cp-subtle">Holds within the bounds above. It is not a proof beyond them.</p>}
    </section>
  )
}

/** 'A', 'A and B', 'A, B and C'. */
const andList = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)

/** Why Break my fix is not offered: it attacks a design that holds, and says which of the others this is. */
function attackRefusal(model: Model, result: CheckResult): string {
  const lead = 'Break my fix needs a design that holds;'
  if (result.verdict === 'VIOLATED') {
    const names = result.requirements.filter((r) => r.status === 'VIOLATED').map((r) => model.requirements.find((q) => q.id === r.id)?.label ?? r.id)
    return `${lead} this one is violated: ${andList(names)}.`
  }
  if (result.verdict === 'HOLDS') return `${lead} this one holds only provisionally, because some cards are not confirmed yet. Confirm them first.`
  return `${lead} the checker could not decide this one, which is not a pass. See why above.`
}

const REFUSED: Record<Extract<SaveState, { kind: 'refused' }>['reason'], string> = {
  CONFLICT: 'Someone saved this design after you opened it, so your save was refused rather than overwrite theirs. Your edits are still here: note them, reload the page, and make them again.',
  INVALID_MODEL: 'The checker refused the design:',
  NOT_VISIBLE: 'You can no longer read this page, so nothing was saved.',
  READ_ONLY: 'You can view this page but not edit it, so nothing was saved.',
}

/** Unsaved edits and the outcome of the last save. */
function SaveBar({ state, dirty, invalid, onSave, onDiscard }: { state: SaveState; dirty: boolean; invalid: boolean; onSave: () => void; onDiscard: () => void }) {
  return (
    <div className="cp-savebar" role="region" aria-label="Saving">
      <div className="cp-savebar-text" aria-live="polite">
        {state.kind === 'saving' && <span>Saving…</span>}
        {state.kind !== 'saving' && dirty && <strong>Unsaved changes</strong>}
        {state.kind === 'saved' && !dirty && <span>Saved as revision {state.revision}. The backend recomputed the verdict with the same engine.</span>}
        {state.kind === 'refused' && (
          <span className="cp-savebar-error">
            {REFUSED[state.reason]} {state.reason === 'INVALID_MODEL' ? state.detail : ''}
          </span>
        )}
        {state.kind === 'error' && <span className="cp-savebar-error">The save did not go through. Nothing was changed. Error id: {errorId(state.error)}</span>}
        {dirty && invalid && <span className="cp-subtle"> Fix the problems marked on the cards before saving.</span>}
      </div>
      {dirty && (
        <div className="cp-actions">
          <Button appearance="primary" isDisabled={invalid || state.kind === 'saving'} onClick={onSave}>
            Save
          </Button>
          <Button appearance="subtle" isDisabled={state.kind === 'saving'} onClick={onDiscard}>
            Discard changes
          </Button>
        </div>
      )}
    </div>
  )
}

const allCards = (m: Model) => [...m.actors, ...m.vars, ...m.messages, ...m.timers, ...m.transitions, ...m.decisions, ...m.params, ...m.requirements]

/** Text selected in the page: quote it on a card, or make a new card that quotes it (T-124). */
function SelectionBar({
  model,
  quote,
  occurrence,
  pageVersion,
  onQuote,
  onCreate,
  onDismiss,
  preferred,
  staleIds,
  onReplace,
}: {
  model: Model
  quote: string
  occurrence: number | undefined
  pageVersion: number
  onQuote: (id: string, ref: { quote: string; occurrence: number; pageVersion: number }) => void
  onCreate: (kind: CardKind, ref: { quote: string; occurrence: number; pageVersion: number }) => void
  onDismiss: () => void
  /** The card to quote on first: the stale card being reconfirmed. */
  preferred?: string | null
  staleIds: Set<string>
  onReplace: (id: string, ref: { quote: string; occurrence: number; pageVersion: number }) => void
}) {
  const cards = allCards(model)
  const [cardId, setCardId] = useState((preferred && findCard(model, preferred) ? preferred : cards[0]?.id) ?? '')
  const [kind, setKind] = useState<CardKind>('requirement')
  const ref = occurrence === undefined ? undefined : { quote, occurrence, pageVersion }
  return (
    <section className="cp-card cp-selection" aria-label="Selected sentence">
      <div className="cp-ws-head">
        <h2 className="cp-h3">Selected in the page</h2>
        <Button appearance="subtle" spacing="compact" onClick={onDismiss}>
          Dismiss
        </Button>
      </div>
      <p className="cp-quote">“{quote}”</p>
      {!ref ? (
        <p className="cp-subtle">This text cannot be found again in the page as written, so it cannot be quoted. Select a sentence within one paragraph.</p>
      ) : (
        <div className="cp-field-row">
          <label className="cp-inline">
            Card to quote it on
            <select value={cardId} onChange={(e) => setCardId(e.target.value)}>
              {cards.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          {staleIds.has(cardId) && (
            // A stale card: its sentence that no longer resolves gives way to this one (adding would leave it stale).
            <Button appearance="primary" onClick={() => onReplace(cardId, ref)}>
              Replace the quote
            </Button>
          )}
          <Button isDisabled={!findCard(model, cardId)} onClick={() => onQuote(cardId, ref)}>
            Quote it on this card
          </Button>
          <label className="cp-inline">
            Kind of new card
            <select value={kind} onChange={(e) => setKind(e.target.value as CardKind)}>
              {KINDS.map((k) => (
                <option key={k.kind} value={k.kind}>
                  {k.one}
                </option>
              ))}
            </select>
          </label>
          <Button onClick={() => onCreate(kind, ref)}>Make a new card from it</Button>
        </div>
      )}
      <p className="cp-subtle">The card goes back to draft until you confirm it reads the sentence correctly.</p>
    </section>
  )
}

/** The page copy inside the macro, folded: one line says how many of its sentences the cards quote. */
function PageFold({ count, open, onToggle, children }: { count: number; open: boolean; onToggle: (open: boolean) => void; children: React.ReactNode }) {
  return (
    <details className="cp-fold" open={open} onToggle={(e) => onToggle(e.currentTarget.open)}>
      <summary>
        Page text ({count} {count === 1 ? 'sentence' : 'sentences'} quoted)
      </summary>
      {children}
    </details>
  )
}

const allCardIds = (m: Model) =>
  [...m.params, ...m.actors, ...m.vars, ...m.messages, ...m.timers, ...m.transitions, ...m.decisions, ...m.requirements].map((c) => c.id)

/** Where the save-test form was: the outcome, focused and scrolled to, so it is not out of view at the bottom. */
function SavedNote({ text, issueKey, data }: { text: string; issueKey?: string; data: DataLayer }) {
  const ref = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    ref.current?.focus()
    ref.current?.scrollIntoView?.({ block: 'nearest' })
  }, [text])
  return (
    <div>
      <p ref={ref} role="status" tabIndex={-1} className="cp-notice">
        {text}
      </p>
      {issueKey && <IssueLink data={data} issueKey={issueKey} />}
    </div>
  )
}
