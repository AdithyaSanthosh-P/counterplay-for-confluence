import Button from '@atlaskit/button/new'
import Lozenge from '@atlaskit/lozenge'
import { useState } from 'react'
import type { Card, Diagnostic, Model, Var } from '@contract'
import { addCard, addCondition, cardsOf, confirmCard, KINDS, removeCard, setMember } from '../lib/modelEdit'
import type { CardKind } from '../lib/modelEdit'
import { placeOf, plainMessage } from '../lib/diagnostics'
import { exprText } from '../lib/exprText'
import { makeLabeler } from '../lib/labels'
import type { Labeler } from '../lib/labels'
import { CardEditor } from './CardEditor'

interface Props {
  model: Model
  onChange: (m: Model) => void
  diagnostics: Diagnostic[]
  canEdit: boolean
  history: { undo: () => void; redo: () => void; canUndo: boolean; canRedo: boolean }
  /** Starts a second reading of a card (T-206); editors only. */
  onAddReading?: (id: string) => void
  /** Contract section 8: cards whose quoted sentence changed on the page. */
  staleIds?: Set<string>
  /** Starts replacing a stale card's quote: the author then selects the sentence it reads now (Codex 2 (a)). */
  onReplaceQuote?: (id: string) => void
  /** The card whose quote is being replaced. */
  replacing?: string | null
}

/** One line that says what a card means, in words. */
export function cardSummary(m: Model, kind: CardKind, c: any, L: Labeler): string {
  const names = (ids: string[]) => (ids.length ? ids.map(L.label).join(', ') : 'nobody else')
  switch (kind) {
    case 'param':
      return `Value ${c.value}${c.domain ? `; alternatives to try: ${c.domain.join(', ')}` : ''}`
    case 'var': {
      const t = c.type.kind === 'int' ? `whole number ${c.type.min} to ${c.type.max}` : c.type.kind === 'bool' ? 'true or false' : `one of ${c.type.values.join(', ')}`
      return `${t}; starts as ${L.value(c.init)}; belongs to ${c.scope === 'shared' ? 'everyone' : L.label(c.scope)}; read by ${names(c.readers)}`
    }
    case 'message':
      return `${L.label(c.from)} to ${L.label(c.to)}; delay up to ${exprText(c.maxDelay, L)} ticks`
    case 'timer':
      return `Belongs to ${L.label(c.actor)}`
    case 'transition': {
      const t = c.trigger
      const when = t.on === 'receive' ? `when ${L.label(t.message)} arrives` : t.on === 'timeout' ? `when ${L.label(t.timer)} fires` : t.on === 'restart' ? 'after a restart' : t.on === 'env' ? 'at any time' : 'as soon as it can'
      return `${L.label(c.actor)}, ${when}; only if ${exprText(c.guard, L)}`
    }
    case 'decision':
      return `${L.label(c.actor)} chooses between ${c.options.map(L.label).join(' and ') || 'nothing yet'}${c.policy ? '; a policy is adopted' : '; no policy adopted'}`
    case 'requirement':
      return `${c.kind === 'safety' ? 'Always' : `By tick ${c.by ?? m.horizon}`}: ${exprText(c.predicate, L)}`
    default:
      return ''
  }
}

function Problems({ items, model }: { items: Diagnostic[]; model: Model }) {
  if (!items.length) return null
  return (
    <ul className="cp-diags" aria-label="Problems with this card">
      {items.map((d, i) => (
        <li key={i} className={d.severity === 'error' ? 'cp-diag cp-diag-error' : 'cp-diag'}>
          <strong>{d.severity === 'error' ? 'Problem' : 'Note'}:</strong> {plainMessage(d, model)}
        </li>
      ))}
    </ul>
  )
}

export function CardsPanel({ model, onChange, diagnostics, canEdit, history, onAddReading, staleIds, onReplaceQuote, replacing }: Props) {
  const L = makeLabeler(model)
  const [open, setOpen] = useState<string | null>(null)
  const forCard = (id: string) => diagnostics.filter((d) => placeOf(d).includes(id))
  const errorCount = diagnostics.filter((d) => d.severity === 'error').length

  return (
    <section className="cp-card" aria-label="Cards">
      <div className="cp-ws-head">
        <h2 className="cp-h2">The design as cards</h2>
        {canEdit && (
          <div className="cp-undo">
            <Button appearance="subtle" isDisabled={!history.canUndo} onClick={history.undo}>
              Undo
            </Button>
            <Button appearance="subtle" isDisabled={!history.canRedo} onClick={history.redo}>
              Redo
            </Button>
          </div>
        )}
      </div>
      <p className="cp-subtle">
        Each card comes from a sentence on the page. An edited card goes back to draft until you confirm it, and a draft card keeps the checker from calling the design safe.
      </p>
      {errorCount > 0 && (
        <p className="cp-notice cp-notice-warning" role="status">
          {errorCount === 1 ? '1 problem' : `${errorCount} problems`} marked below. Nothing is checked until they are fixed.
        </p>
      )}

      {KINDS.map(({ kind, group, one }) => {
        const cards = cardsOf(model, kind)
        return (
          <section key={kind} aria-label={group} className="cp-group">
            <h3 className="cp-h3">
              {group} ({cards.length})
            </h3>
            {cards.map((c: Card) => {
              const probs = forCard(c.id)
              const isOpen = open === c.id
              const hasError = probs.some((d) => d.severity === 'error')
              return (
                <article key={c.id} aria-label={`${one}: ${c.label}`} className={hasError ? 'cp-cardrow cp-cardrow-error' : 'cp-cardrow'}>
                  <div className="cp-cardrow-head">
                    <strong>{c.label}</strong>
                    <Lozenge appearance={c.status === 'confirmed' ? 'success' : 'default'}>{c.status === 'confirmed' ? 'Confirmed' : 'Draft'}</Lozenge>
                    {canEdit && (
                      <span className="cp-cardrow-actions">
                        {c.status === 'draft' && (
                          <Button spacing="compact" aria-label={`Confirm ${c.label}`} isDisabled={hasError} onClick={() => onChange(confirmCard(model, c.id))}>
                            Confirm
                          </Button>
                        )}
                        <Button spacing="compact" aria-label={`${isOpen ? 'Close' : 'Edit'} ${c.label}`} aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : c.id)}>
                          {isOpen ? 'Close' : 'Edit'}
                        </Button>
                        {kind === 'transition' && (
                          <Button
                            spacing="compact"
                            aria-label={`Add a condition to ${c.label}`}
                            onClick={() => {
                              onChange(addCondition(model, c.id))
                              setOpen(c.id)
                            }}
                          >
                            Add a condition
                          </Button>
                        )}
                        {onAddReading && (
                          <Button spacing="compact" aria-label={`Add another reading of ${c.label}`} onClick={() => onAddReading(c.id)}>
                            Another reading
                          </Button>
                        )}
                        <Button appearance="subtle" spacing="compact" aria-label={`Remove ${c.label}`} onClick={() => onChange(removeCard(model, c.id))}>
                          Remove
                        </Button>
                      </span>
                    )}
                  </div>
                  <p className="cp-subtle">{cardSummary(model, kind, c, L)}</p>
                  {staleIds?.has(c.id) && (
                    <div className="cp-notice cp-notice-warning">
                      <p>This sentence changed on the page; reconfirm the card.</p>
                      {replacing === c.id ? (
                        <p>Select the sentence in the page that this card reads now, then choose Replace the quote.</p>
                      ) : (
                        canEdit &&
                        onReplaceQuote && (
                          <Button spacing="compact" aria-label={`Replace the quote: ${c.label}`} onClick={() => onReplaceQuote(c.id)}>
                            Replace the quote
                          </Button>
                        )
                      )}
                    </div>
                  )}
                  {c.source?.[0] ? (
                    <p className="cp-quote">From the page: “{c.source[0].quote}”</p>
                  ) : (
                    <p className="cp-quote">No sentence from the page yet.{canEdit ? ' Select its sentence in the page to quote it here.' : ''}</p>
                  )}
                  {kind === 'var' && canEdit && <ReaderToggles model={model} v={c as Var} onChange={onChange} />}
                  <Problems items={probs} model={model} />
                  {isOpen && canEdit && <CardEditor model={model} kind={kind} id={c.id} onChange={onChange} />}
                </article>
              )
            })}
            {canEdit && (
              <Button
                spacing="compact"
                onClick={() => {
                  const r = addCard(model, kind)
                  onChange(r.model)
                  setOpen(r.id)
                }}
              >
                {`Add ${/^[aeiou]/.test(one) ? 'an' : 'a'} ${one}`}
              </Button>
            )}
          </section>
        )
      })}

      <FaultsCard model={model} onChange={onChange} diagnostics={forCard('faults')} canEdit={canEdit} L={L} />
      <section aria-label="Ticks" className="cp-cardrow">
        <div className="cp-cardrow-head">
          <strong>Length of an execution</strong>
        </div>
        <p className="cp-subtle">The checker plays the first {model.horizon} ticks.</p>
        <Problems items={forCard('model')} model={model} />
        {canEdit && (
          <label className="cp-inline">
            Ticks (1 to 12)
            <input type="number" value={model.horizon} onChange={(e) => onChange({ ...model, horizon: Number(e.target.value) })} />
          </label>
        )}
      </section>
    </section>
  )
}

export function FaultsCard({ model, onChange, diagnostics, canEdit, L }: { model: Model; onChange: (m: Model) => void; diagnostics: Diagnostic[]; canEdit: boolean; L: Labeler }) {
  const f = model.faults
  const set = (patch: Partial<Model['faults']>) => onChange({ ...model, faults: { ...f, ...patch } })
  const toggle = (list: string[], id: string, on: boolean) => (on ? [...list, id] : list.filter((x) => x !== id))
  const said = [
    f.lose.length ? `may lose ${f.lose.map(L.label).join(', ')}` : '',
    f.duplicate.length ? `may duplicate ${f.duplicate.map(L.label).join(', ')}` : '',
    f.crash.length ? `${f.crash.map(L.label).join(', ')} may crash` : '',
    f.pause.length ? `${f.pause.map((p) => `${L.label(p.actor)} may pause up to ${p.maxTicks}`).join(', ')}` : '',
  ].filter(Boolean)
  return (
    <section aria-label="Faults" className="cp-cardrow">
      <div className="cp-cardrow-head">
        <strong>What can go wrong</strong>
      </div>
      <p className="cp-subtle">{f.budget === 0 ? 'Nothing goes wrong.' : `Up to ${f.budget} ${f.budget === 1 ? 'fault' : 'faults'} in one execution: ${said.join('; ') || 'none chosen yet'}.`}</p>
      <Problems items={diagnostics} model={model} />
      {canEdit && (
        <div className="cp-form">
          <label>
            Faults in one execution
            <select value={f.budget} onChange={(e) => set({ budget: Number(e.target.value) })}>
              {[0, 1, 2].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <fieldset>
            <legend>Messages that may be lost</legend>
            {model.messages.map((m) => (
              <label key={m.id} className="cp-check">
                <input type="checkbox" checked={f.lose.includes(m.id)} onChange={(e) => set({ lose: toggle(f.lose, m.id, e.target.checked) })} /> {m.label}
              </label>
            ))}
          </fieldset>
          <fieldset>
            <legend>Messages that may be duplicated</legend>
            {model.messages.map((m) => (
              <label key={m.id} className="cp-check">
                <input type="checkbox" checked={f.duplicate.includes(m.id)} onChange={(e) => set({ duplicate: toggle(f.duplicate, m.id, e.target.checked) })} /> {m.label}
              </label>
            ))}
          </fieldset>
          <fieldset>
            <legend>Actors that may crash and restart</legend>
            {model.actors.map((a) => (
              <label key={a.id} className="cp-check">
                <input type="checkbox" checked={f.crash.includes(a.id)} onChange={(e) => set({ crash: toggle(f.crash, a.id, e.target.checked) })} /> {a.label}
              </label>
            ))}
          </fieldset>
          <fieldset>
            <legend>Actors that may pause</legend>
            {model.actors.map((a) => {
              const p = f.pause.find((x) => x.actor === a.id)
              return (
                <div key={a.id} className="cp-field-row">
                  <label className="cp-check">
                    <input type="checkbox" checked={!!p} onChange={(e) => set({ pause: e.target.checked ? [...f.pause, { actor: a.id, maxTicks: 1 }] : f.pause.filter((x) => x.actor !== a.id) })} /> {a.label}
                  </label>
                  {p && (
                    <label>
                      {a.label}: longest pause in ticks
                      <input type="number" value={p.maxTicks} onChange={(e) => set({ pause: f.pause.map((x) => (x.actor === a.id ? { ...x, maxTicks: Number(e.target.value) } : x)) })} />
                    </label>
                  )}
                </div>
              )
            })}
          </fieldset>
        </div>
      )}
    </section>
  )
}

/** One click lets another actor read a piece of state: the most common structural edit, without opening the form. */
function ReaderToggles({ model, v, onChange }: { model: Model; v: Var; onChange: (m: Model) => void }) {
  const others = model.actors.filter((a) => a.id !== v.scope)
  if (v.scope === 'shared' || others.length === 0) return null
  return (
    <div className="cp-readers" role="group" aria-label={`Who else can read ${v.label}`}>
      <span className="cp-subtle">Also readable by:</span>
      {others.map((a) => (
        <label key={a.id} className="cp-check">
          <input
            type="checkbox"
            aria-label={`${a.label} can read ${v.label}`}
            checked={v.readers.includes(a.id)}
            onChange={(e) => onChange(setMember(model, v.id, 'readers', a.id, e.target.checked))}
          />{' '}
          {a.label}
        </label>
      ))}
    </div>
  )
}
