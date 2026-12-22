import Button from '@atlaskit/button/new'
import type { Effect, Model, Transition, Type, Var } from '@contract'
import { editCard, setMember } from '../lib/modelEdit'
import type { CardKind } from '../lib/modelEdit'
import { ExprBuilder } from './ExprBuilder'

interface Props {
  model: Model
  kind: CardKind
  id: string
  onChange: (m: Model) => void
}

const numbers = (s: string): number[] =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter((x) => x !== '')
    .map(Number)
const csv = (xs: string[]) => xs.join(', ')

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="cp-check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /> {label}
    </label>
  )
}

function typeEditor(t: Type, label: string, set: (t: Type) => void) {
  return (
    <div className="cp-field-row">
      <label>
        {label}: kind
        <select
          value={t.kind}
          onChange={(e) => {
            const k = e.target.value
            set(k === 'bool' ? { kind: 'bool' } : k === 'int' ? { kind: 'int', min: 0, max: 2 } : { kind: 'enum', values: ['a', 'b'] })
          }}
        >
          <option value="bool">true or false</option>
          <option value="int">whole number</option>
          <option value="enum">one of several names</option>
        </select>
      </label>
      {t.kind === 'int' && (
        <>
          <label>
            {label}: lowest
            <input type="number" value={t.min} onChange={(e) => set({ ...t, min: Number(e.target.value) })} />
          </label>
          <label>
            {label}: highest
            <input type="number" value={t.max} onChange={(e) => set({ ...t, max: Number(e.target.value) })} />
          </label>
        </>
      )}
      {t.kind === 'enum' && (
        <label>
          {label}: the names, separated by commas
          <input type="text" value={csv(t.values)} onChange={(e) => set({ kind: 'enum', values: e.target.value.split(',').map((x) => x.trim()) })} />
        </label>
      )}
    </div>
  )
}

/** The form for one card. Every change goes back to draft and is validated by the caller. */
export function CardEditor({ model, kind, id, onChange }: Props) {
  const card: any = [...model.params, ...model.actors, ...model.vars, ...model.messages, ...model.timers, ...model.transitions, ...model.decisions, ...model.requirements].find((c) => c.id === id)
  if (!card) return null
  const edit = (change: (c: any) => void) => onChange(editCard(model, id, change))
  const actorSelect = (label: string, value: string, set: (v: string) => void, withShared = false) => (
    <label>
      {label}
      <select value={value} onChange={(e) => set(e.target.value)}>
        {!model.actors.some((a) => a.id === value) && value !== 'shared' && <option value={value}>{value || 'choose…'}</option>}
        {withShared && <option value="shared">Shared by all</option>}
        {model.actors.map((a) => (
          <option key={a.id} value={a.id}>
            {a.label}
          </option>
        ))}
      </select>
    </label>
  )

  return (
    <form className="cp-form" aria-label={`Edit ${card.label}`} onSubmit={(e) => e.preventDefault()}>
      <label>
        Name
        <input type="text" value={card.label} onChange={(e) => edit((c) => (c.label = e.target.value))} />
      </label>
      <label>
        Note
        <input type="text" value={card.note ?? ''} onChange={(e) => edit((c) => (c.note = e.target.value || undefined))} />
      </label>

      {kind === 'param' && (
        <>
          <label>
            Value
            <input type="number" value={card.value} onChange={(e) => edit((c) => (c.value = Number(e.target.value)))} />
          </label>
          <label>
            Alternatives to try when attacking the fix, separated by commas
            <input type="text" defaultValue={csv((card.domain ?? []).map(String))} onBlur={(e) => edit((c) => (c.domain = numbers(e.target.value).length ? numbers(e.target.value) : undefined))} />
          </label>
        </>
      )}

      {kind === 'var' && (
        <>
          {actorSelect('Belongs to', card.scope, (v) => edit((c) => (c.scope = v)), true)}
          {typeEditor(card.type, 'Type', (t) => edit((c) => (c.type = t)))}
          <label>
            Starts as
            <input
              type={card.type.kind === 'int' ? 'number' : 'text'}
              value={String(card.init)}
              onChange={(e) =>
                edit((c) => {
                  const v = e.target.value
                  c.init = c.type.kind === 'int' ? Number(v) : c.type.kind === 'bool' ? v === 'true' : v
                })
              }
            />
          </label>
          <fieldset>
            <legend>Who can read it</legend>
            {model.actors
              .filter((a) => a.id !== card.scope)
              .map((a) => (
                <Check key={a.id} label={a.label} checked={card.readers.includes(a.id)} onChange={(on) => onChange(setMember(model, id, 'readers', a.id, on))} />
              ))}
          </fieldset>
          <fieldset>
            <legend>Who can change it</legend>
            {model.actors
              .filter((a) => a.id !== card.scope)
              .map((a) => (
                <Check key={a.id} label={a.label} checked={card.writers.includes(a.id)} onChange={(on) => onChange(setMember(model, id, 'writers', a.id, on))} />
              ))}
          </fieldset>
          <Check label="Survives a crash" checked={card.durable} onChange={(on) => edit((c) => (c.durable = on))} />
        </>
      )}

      {kind === 'message' && (
        <>
          {actorSelect('Comes from', card.from, (v) => edit((c) => (c.from = v)))}
          {actorSelect('Goes to', card.to, (v) => edit((c) => (c.to = v)))}
          <div>
            <span className="cp-field-title">Longest delay in ticks (0 to 4)</span>
            <ExprBuilder label="Delay" value={card.maxDelay} model={model} onChange={(e) => edit((c) => (c.maxDelay = e))} />
          </div>
          <fieldset>
            <legend>Fields it carries</legend>
            {card.fields.map((f: { name: string; type: Type }, i: number) => (
              <div key={i} className="cp-field-row">
                <label>
                  Field {i + 1} name
                  <input type="text" value={f.name} onChange={(e) => edit((c) => (c.fields[i].name = e.target.value))} />
                </label>
                {typeEditor(f.type, `Field ${i + 1}`, (t) => edit((c) => (c.fields[i].type = t)))}
                <Button appearance="subtle" spacing="compact" onClick={() => edit((c) => c.fields.splice(i, 1))}>
                  Remove field {i + 1}
                </Button>
              </div>
            ))}
            <Button spacing="compact" onClick={() => edit((c) => c.fields.push({ name: `field${c.fields.length + 1}`, type: { kind: 'int', min: 0, max: 2 } }))}>
              Add a field
            </Button>
          </fieldset>
        </>
      )}

      {kind === 'timer' && actorSelect('Belongs to', card.actor, (v) => edit((c) => (c.actor = v)))}

      {kind === 'transition' && <TransitionForm model={model} t={card as Transition} edit={edit} actorSelect={actorSelect} />}

      {kind === 'decision' && (
        <>
          {actorSelect('Decided by', card.actor, (v) => edit((c) => (c.actor = v)))}
          <fieldset>
            <legend>Options it chooses between (at least two)</legend>
            {model.transitions
              .filter((t) => t.actor === card.actor)
              .map((t) => (
                <Check
                  key={t.id}
                  label={t.label}
                  checked={card.options.includes(t.id)}
                  onChange={(on) => edit((c) => (c.options = on ? [...c.options, t.id] : c.options.filter((o: string) => o !== t.id)))}
                />
              ))}
          </fieldset>
          {card.policy && (
            <p className="cp-subtle">
              A policy is adopted for this decision.{' '}
              <Button appearance="subtle" spacing="compact" onClick={() => edit((c) => delete c.policy)}>
                Remove the adopted policy
              </Button>
            </p>
          )}
        </>
      )}

      {kind === 'requirement' && (
        <>
          <label>
            Kind
            <select
              value={card.kind}
              onChange={(e) =>
                edit((c) => {
                  c.kind = e.target.value
                  if (c.kind === 'safety') delete c.by
                })
              }
            >
              <option value="safety">Must always hold</option>
              <option value="completion">Must hold by a deadline</option>
            </select>
          </label>
          <div>
            <span className="cp-field-title">What must be true</span>
            <ExprBuilder label="Requirement" value={card.predicate} model={model} onChange={(e) => edit((c) => (c.predicate = e))} />
          </div>
          {card.kind === 'completion' && (
            <label>
              Deadline (tick)
              <input type="number" value={card.by ?? model.horizon} onChange={(e) => edit((c) => (c.by = Number(e.target.value)))} />
            </label>
          )}
        </>
      )}
    </form>
  )
}

const TRIGGERS = [
  { id: 'internal', text: 'as soon as its condition holds' },
  { id: 'env', text: 'at any time its condition holds' },
  { id: 'receive', text: 'when a message arrives' },
  { id: 'timeout', text: 'when a timer fires' },
  { id: 'restart', text: 'after a restart' },
]

function TransitionForm({
  model,
  t,
  edit,
  actorSelect,
}: {
  model: Model
  t: Transition
  edit: (c: (card: any) => void) => void
  actorSelect: (l: string, v: string, s: (v: string) => void) => React.ReactNode
}) {
  const newEffect = (kind: string): Effect =>
    kind === 'set'
      ? { set: model.vars[0]?.id ?? '', to: { lit: 0 } }
      : kind === 'send'
        ? { send: model.messages[0]?.id ?? '' }
        : kind === 'startTimer'
          ? { startTimer: model.timers[0]?.id ?? '', after: { lit: 1 } }
          : { cancelTimer: model.timers[0]?.id ?? '' }
  return (
    <>
      {actorSelect('Happens to', t.actor, (v) => edit((c) => (c.actor = v)))}
      <label>
        When
        <select
          value={t.trigger.on}
          onChange={(e) =>
            edit((c) => {
              const on = e.target.value
              c.trigger = on === 'receive' ? { on, message: model.messages[0]?.id ?? '' } : on === 'timeout' ? { on, timer: model.timers[0]?.id ?? '' } : { on }
            })
          }
        >
          {TRIGGERS.map((x) => (
            <option key={x.id} value={x.id}>
              {x.text}
            </option>
          ))}
        </select>
      </label>
      {t.trigger.on === 'receive' && (
        <label>
          Message
          <select value={t.trigger.message} onChange={(e) => edit((c) => (c.trigger.message = e.target.value))}>
            {model.messages.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {t.trigger.on === 'timeout' && (
        <label>
          Timer
          <select value={t.trigger.timer} onChange={(e) => edit((c) => (c.trigger.timer = e.target.value))}>
            {model.timers.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <div>
        <span className="cp-field-title">Only if</span>
        <ExprBuilder label="Condition" value={t.guard} model={model} onChange={(e) => edit((c) => (c.guard = e))} />
      </div>
      <fieldset>
        <legend>What it does</legend>
        {t.effects.map((ef, i) => (
          <div key={i} className="cp-effect">
            <EffectForm model={model} ef={ef} index={i} set={(next) => edit((c) => (c.effects[i] = next))} />
            <Button appearance="subtle" spacing="compact" onClick={() => edit((c) => c.effects.splice(i, 1))}>
              Remove step {i + 1}
            </Button>
          </div>
        ))}
        <label>
          Add a step
          <select value="" onChange={(e) => e.target.value && edit((c) => c.effects.push(newEffect(e.target.value)))}>
            <option value="">choose…</option>
            <option value="set">change a piece of state</option>
            <option value="send">send a message</option>
            <option value="startTimer">start a timer</option>
            <option value="cancelTimer">cancel a timer</option>
          </select>
        </label>
      </fieldset>
    </>
  )
}

function EffectForm({ model, ef, index, set }: { model: Model; ef: Effect; index: number; set: (e: Effect) => void }) {
  const n = `Step ${index + 1}`
  const pick = (label: string, value: string, list: { id: string; label: string }[], on: (v: string) => void) => (
    <label>
      {label}
      <select value={value} onChange={(e) => on(e.target.value)}>
        {!list.some((x) => x.id === value) && <option value={value}>{value || 'choose…'}</option>}
        {list.map((x) => (
          <option key={x.id} value={x.id}>
            {x.label}
          </option>
        ))}
      </select>
    </label>
  )
  if ('set' in ef)
    return (
      <>
        {pick(`${n}: change`, ef.set, model.vars, (v) => set({ ...ef, set: v }))}
        <ExprBuilder label={`${n}: new value`} value={ef.to} model={model} onChange={(e) => set({ ...ef, to: e })} />
      </>
    )
  if ('send' in ef) return pick(`${n}: send`, ef.send, model.messages, (v) => set({ send: v }))
  if ('startTimer' in ef)
    return (
      <>
        {pick(`${n}: start`, ef.startTimer, model.timers, (v) => set({ ...ef, startTimer: v }))}
        <ExprBuilder label={`${n}: ticks to wait`} value={ef.after} model={model} onChange={(e) => set({ ...ef, after: e })} />
      </>
    )
  return pick(`${n}: cancel`, ef.cancelTimer, model.timers, (v) => set({ cancelTimer: v }))
}

export type { Var }
