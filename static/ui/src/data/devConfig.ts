import type { SurfaceId } from '../forge/context'

/** The states of architecture section 9, plus two for the workspace. */
export const DEV_STATES = [
  'ok',
  'empty',
  'loading',
  'error',
  'no-permission',
  'read-only',
  'rovo-off',
  'jira-off',
  'not-configured',
  'checking',
  'stale-proposal',
  'drafted',
  'drafted-read-only',
  'stale',
  'text-unread',
] as const
export type DevState = (typeof DEV_STATES)[number]

export const SCENARIOS = ['v0', 'v1', 'limit'] as const
export type ScenarioId = (typeof SCENARIOS)[number]

export interface DevConfig {
  surface: SurfaceId
  state: DevState
  scenario: ScenarioId
  /** Whether the viewer is a site admin (sample and settings are admin-only). */
  admin: boolean
}

export const SURFACE_LABELS: Record<SurfaceId, string> = { home: 'Home', macro: 'Review macro', jira: 'Jira panel' }
export const STATE_LABELS: Record<DevState, string> = {
  ok: 'Normal',
  empty: 'Empty',
  loading: 'Loading',
  error: 'Error',
  'no-permission': 'No permission',
  'read-only': 'Read only',
  'rovo-off': 'Rovo off',
  'jira-off': 'Jira not connected',
  'not-configured': 'Not configured',
  checking: 'Checking (progress)',
  'stale-proposal': 'Proposal needs rebasing',
  drafted: 'Drafted on a blank page',
  'drafted-read-only': 'Drafted, viewed by a reader',
  stale: 'A sentence changed on the page',
  'text-unread': 'Page text could not be read',
}
/** The page each sample design lives on. */
export const SCENARIO_PAGE_IDS: Record<ScenarioId, string> = { v0: 'page-sample', v1: 'page-dedupe', limit: 'page-large' }
export const SCENARIO_LABELS: Record<ScenarioId, string> = {
  v0: 'Design with no fix (violated)',
  v1: 'Design with a fix (holds)',
  limit: 'Too large to finish (unknown)',
}

export function parseDevConfig(search: string): DevConfig {
  const q = new URLSearchParams(search)
  const pick = <T extends string>(key: string, all: readonly T[], fallback: T): T => {
    const v = q.get(key)
    return all.includes(v as T) ? (v as T) : fallback
  }
  return {
    surface: pick('surface', ['home', 'macro', 'jira'] as const, 'home'),
    state: pick('state', DEV_STATES, 'ok'),
    scenario: pick('scenario', SCENARIOS, 'v0'),
    admin: q.get('admin') !== 'no',
  }
}

export function devConfigToSearch(c: DevConfig): string {
  const q = new URLSearchParams()
  q.set('surface', c.surface)
  if (c.state !== 'ok') q.set('state', c.state)
  if (c.scenario !== 'v0') q.set('scenario', c.scenario)
  return `?${q.toString()}`
}
