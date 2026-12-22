/**
 * Payment retry, second attack (research.md section 6): "look up, then retry only if absent" holds when the retry
 * reuses the key and breaks when it carries a new one. A pattern of its own (coord ruling, 16 Dec), not on the sample.
 *
 * - design: the client looks up the charge and retries with a new key; the provider deduplicates per key.
 *   check HOLDS. attack BROKEN, smallest retryTimeout = 1: the timer fires while the original is still in flight,
 *   the lookup sees no charge, the retry carries a new key, and both requests are charged (oneCharge, 5 steps).
 * - control: the same design with the retry reusing the key; the retryTimeout = 1 mutant holds.
 * Both adopt the rules policy solve returns for v2: retry when no charge is visible, stop when one is.
 */
import type { Expr, Model, Transition } from '../src/contract'
import { modelFixtures, paymentPageSentences } from '../fixtures/models/payment'
import { byId, clone, from, type PageSpec } from './kit'

const [sends, charges, paid, timeout, network, once, complete, dedupe, retention, lookup] = paymentPageSentences
export const NEW_KEY = 'Each retry is sent as a new request with a new idempotency key.'

const KEY = { kind: 'int', min: 0, max: 2 } as const
const v = (id: string): Expr => ({ var: id })
const field = (name: string): Expr => ({ field: name })
const lit = (x: number): Expr => ({ lit: x })

function withShortTimeoutTried(base: Model, id: string, title: string): Model {
  const m = clone(base)
  m.id = id
  m.title = title
  byId(m.params, 'retryTimeout').domain = [3, 1]
  return m
}

export const control: Model = withShortTimeoutTried(modelFixtures['payment-retry-v2-adopted']!, 'payment-lookup-same-key', 'Payment retry: look up, then retry with the same key')

export const design: Model = (() => {
  const m = withShortTimeoutTried(modelFixtures['payment-retry-v2-adopted']!, 'payment-lookup-new-key', 'Payment retry: look up, then retry with a new key')
  const quoteNewKey = (c: { source?: { quote: string }[] }) => {
    c.source = [...(c.source ?? []), ...from(NEW_KEY)]
  }
  const pay = byId(m.messages, 'pay')
  pay.fields = [{ name: 'key', type: { ...KEY } }]
  quoteNewKey(pay)
  m.vars.push({ id: 'seenKey', label: 'Key of the request charged', status: 'confirmed', source: from(dedupe!, NEW_KEY), scope: 'provider', type: { ...KEY }, init: 0, readers: [], writers: [], durable: true })
  const sendWith = (t: Transition, key: Expr) => {
    t.effects = t.effects.map((e) => ('send' in e && e.send === 'pay' ? { send: 'pay', fields: { key } } : e))
    quoteNewKey(t)
  }
  sendWith(byId(m.transitions, 'start'), lit(1))
  sendWith(byId(m.transitions, 'retry'), { op: 'add', args: [v('attempts'), lit(1)] })
  const charge = byId(m.transitions, 'charge')
  charge.guard = { op: 'or', args: [{ op: 'lt', args: [v('seenAt'), lit(0)] }, { op: 'ne', args: [field('key'), v('seenKey')] }] }
  charge.effects = [...charge.effects.filter((e) => !('send' in e)), { set: 'seenKey', to: field('key') }, { send: 'ok' }]
  quoteNewKey(charge)
  const dedupeT = byId(m.transitions, 'dedupe')
  dedupeT.guard = { op: 'and', args: [{ op: 'ge', args: [v('seenAt'), lit(0)] }, { op: 'eq', args: [field('key'), v('seenKey')] }] }
  quoteNewKey(dedupeT)
  return m
})()

export const page: PageSpec = {
  title: 'Payment retry: look up, then retry with a new key',
  sections: [
    { paragraphs: [[sends!, charges!, paid!], [timeout!, network!]] },
    { heading: 'Requirements', paragraphs: [[once!, complete!]] },
    { heading: 'Proposed fix', paragraphs: [[dedupe!, retention!, lookup!, NEW_KEY]] },
  ],
}

export const newKeyPattern = { id: 'payment-new-key', page, design, control }
