/**
 * KVS key layout, architecture section 6. Frozen with T-110 (later changes only by change requests, CR-nnn).
 * Every page-scoped key ends its page id with ':' so a prefix query for page 1001 never matches page 10010.
 */
import type { Model } from '../../contract'

const PAGE_ID = /^[0-9]{1,20}$/
const SEGMENT = /^[A-Za-z0-9_.:-]{1,200}$/

/** Confluence page ids are decimal strings; anything else could address another key. */
export const isPageId = (id: unknown): id is string => typeof id === 'string' && PAGE_ID.test(id)

const page = (id: string) => {
  if (!isPageId(id)) throw new Error(`invalid page id: ${id}`)
  return id
}
const segment = (s: string) => {
  if (!SEGMENT.test(s)) throw new Error(`invalid key segment: ${s}`)
  return s
}

export type ResultOp = 'check' | 'solve' | 'attack'

export const keys = {
  model: (pageId: string) => `model:${page(pageId)}`,
  modelPrefix: 'model:',
  result: (pageId: string, op: ResultOp) => `result:${page(pageId)}:${op}`,
  regression: (pageId: string, regId: string) => `reg:${page(pageId)}:${segment(regId)}`,
  regressionPrefix: (pageId: string) => `reg:${page(pageId)}:`,
  issueIndex: (issueId: string) => `regidx:${segment(issueId)}`,
  /** The account id makes two entries written in the same millisecond distinct. */
  audit: (pageId: string, at: string, accountId: string) => `audit:${page(pageId)}:${segment(at)}:${segment(accountId)}`,
  auditPrefix: (pageId: string) => `audit:${page(pageId)}:`,
  /** Written with failIfExists before a save takes a revision, so two saves racing on one revision cannot both win. */
  revisionClaim: (pageId: string, revision: number) => `rev:${page(pageId)}:${revision}`,
  revisionPrefix: (pageId: string) => `rev:${page(pageId)}:`,
  /** Written with failIfExists to take over a stale claim; keyed by that claim's time, so only one save can. */
  revisionTakeover: (pageId: string, revision: number, claimAt: string) => `rev:${page(pageId)}:${revision}:takeover:${segment(claimAt)}`,
  proposal: (pageId: string) => `proposal:${page(pageId)}`,
  /** T-207: the comment ids of one execution pinned to the page, per requirement and model hash (no duplicate pins). */
  pin: (pageId: string, requirement: string, modelHash: string) => `pin:${page(pageId)}:${segment(requirement)}:${segment(modelHash)}`,
  sample: 'sample:meta',
  job: (jobId: string) => `job:${segment(jobId)}`,
  /** The job queued or running for one page and operation (and actor, for solve), so asking again reuses it. */
  activeJob: (pageId: string, op: string, actor?: string) => `jobactive:${page(pageId)}:${segment(op)}${actor ? `:${segment(actor)}` : ''}`,
  settings: 'settings',
} as const

export interface ModelRecord {
  model: Model
  pageVersion: number
  revision: number
  updatedAt: string
  updatedBy: string
  /** True once the page carries the byline marker; until then every save tries to write it. */
  marked?: boolean
}
