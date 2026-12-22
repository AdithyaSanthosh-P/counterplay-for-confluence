/**
 * Whether the engine worker is switched off, to try the main-thread fallback (T-126 verify step): `?worker=off` in the
 * preview, or `localStorage['counterplay:worker'] = 'off'` inside Forge.
 */
export function workerForcedOff(): boolean {
  try {
    if (new URLSearchParams(globalThis.location?.search ?? '').get('worker') === 'off') return true
    return globalThis.localStorage?.getItem('counterplay:worker') === 'off'
  } catch {
    return false
  }
}
