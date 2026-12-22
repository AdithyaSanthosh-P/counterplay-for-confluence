/**
 * Mixed-version rollout (research.md section 6): v2 writes the new column, v1 saves the row, and a sync trigger copies
 * the old column over the new one. No fault is needed. Fix: every live version writes both columns (Parallel Change).
 * Sources: Fowler, Parallel Change; GitLab multi-version compatibility.
 *
 * Engine and oracle agree (expected.json): the design as written violates keepName in 2 steps:
 * act(saveName), env(saveRow). The fixed design holds.
 */
import type { Model } from '../src/contract'
import { byId, card, clone, eq, from, lit, not, or, v, type SeedDesign } from './kit'

const Q = {
  rename: "We are moving each customer's name from the old name column to a new full-name column.",
  mixed: 'During the rollout, version 1 and version 2 servers run at the same time.',
  v2: 'When a customer changes their name, a version 2 server saves it in the new column.',
  v1: 'A version 1 server saves the whole row whenever it changes any other field of the customer.',
  trigger: 'A database trigger copies the old column into the new column on every save, so that version 2 sees names saved by version 1.',
  keep: 'Once a changed name is saved, no other save may undo it.',
  dual: 'Until the old column is dropped, version 2 saves a changed name in both columns.',
}

const NAME = { kind: 'enum', values: ['original', 'changed'] } as const
const name = () => ({ ...NAME, values: [...NAME.values] })

const failing: Model = {
  schema: 'counterplay.model/1',
  id: 'rollout-v0',
  title: 'Renaming a column during a rolling deploy',
  horizon: 2,
  params: [],
  actors: [card('appV1', 'Version 1 server', Q.mixed, Q.v1), card('appV2', 'Version 2 server', Q.mixed, Q.v2)],
  vars: [
    { ...card('oldName', 'Name, old column', Q.rename), scope: 'shared', type: name(), init: 'original', readers: ['appV1'], writers: [], durable: true },
    { ...card('newName', 'Name, new column', Q.rename, Q.trigger), scope: 'shared', type: name(), init: 'original', readers: [], writers: ['appV1', 'appV2'], durable: true },
    { ...card('rowSaved', 'Version 1 saved the row', Q.v1), scope: 'appV1', type: { kind: 'bool' }, init: false, readers: [], writers: [], durable: true },
    { ...card('nameSaved', 'Version 2 saved the changed name', Q.v2), scope: 'appV2', type: { kind: 'bool' }, init: false, readers: [], writers: [], durable: true },
  ],
  messages: [],
  timers: [],
  transitions: [
    {
      ...card('saveName', 'Save the changed name', Q.v2),
      actor: 'appV2',
      trigger: { on: 'internal' },
      guard: not(v('nameSaved')),
      effects: [{ set: 'newName', to: lit('changed') }, { set: 'nameSaved', to: lit(true) }],
    },
    {
      ...card('saveRow', 'Save the row; the trigger copies the old column into the new one', Q.v1, Q.trigger),
      actor: 'appV1',
      trigger: { on: 'env' },
      guard: not(v('rowSaved')),
      effects: [{ set: 'newName', to: v('oldName') }, { set: 'rowSaved', to: lit(true) }],
    },
  ],
  decisions: [],
  faults: { budget: 0, lose: [], duplicate: [], crash: [], pause: [] },
  requirements: [
    {
      ...card('keepName', 'A saved name change is never undone', Q.keep),
      kind: 'safety',
      predicate: or(not(v('nameSaved')), eq(v('newName'), lit('changed'))),
    },
  ],
}

const fixed: Model = (() => {
  const m = clone(failing)
  m.id = 'rollout-v1'
  m.title = 'Renaming a column during a rolling deploy, with dual writes'
  const oldName = byId(m.vars, 'oldName')
  oldName.writers = ['appV2']
  oldName.source = [...oldName.source!, ...from(Q.dual)]
  const saveName = byId(m.transitions, 'saveName')
  saveName.effects = [{ set: 'oldName', to: lit('changed') }, ...saveName.effects]
  saveName.source = [...saveName.source!, ...from(Q.dual)]
  return m
})()

export const rollout: SeedDesign = {
  id: 'rollout',
  page: {
    title: 'Renaming a column during a rolling deploy',
    sections: [
      { paragraphs: [[Q.rename, Q.mixed], [Q.v2, Q.v1, Q.trigger]] },
      { heading: 'Requirements', paragraphs: [[Q.keep]] },
      { heading: 'Proposed fix', paragraphs: [[Q.dual]] },
    ],
  },
  failing,
  fixed,
}
