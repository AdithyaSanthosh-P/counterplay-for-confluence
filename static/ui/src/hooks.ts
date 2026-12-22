import { useCallback, useEffect, useRef, useState } from 'react'

export type Async<T> = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'ready'; data: T }

/**
 * Runs `fn` on mount and whenever `deps` change; `reload` runs it again and `stop` aborts the run in flight.
 * A run is aborted when a newer one starts or the component goes away; stale answers are ignored.
 */
export function useAsync<T>(fn: (signal: AbortSignal) => Promise<T>, deps: unknown[]): [Async<T>, () => void, () => void] {
  const [state, setState] = useState<Async<T>>({ status: 'loading' })
  const [nonce, setNonce] = useState(0)
  const latest = useRef(0)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => {
    const id = ++latest.current
    const ac = new AbortController()
    controller.current = ac
    setState({ status: 'loading' })
    fn(ac.signal).then(
      (data) => id === latest.current && setState({ status: 'ready', data }),
      (error) => id === latest.current && setState({ status: 'error', error }),
    )
    return () => ac.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce])
  return [state, useCallback(() => setNonce((n) => n + 1), []), useCallback(() => controller.current?.abort(), [])]
}

// The controls focused most recently, even if they have since left the page: a dialog's opener is often removed in the same
// render that opens the dialog, and focus has already fallen to the body (or onto a first mount of the dialog) by then.
const recentFocus: HTMLElement[] = []
if (typeof document !== 'undefined') {
  document.addEventListener('focusin', (e) => {
    if (!(e.target instanceof HTMLElement) || e.target === document.body) return
    recentFocus.unshift(e.target)
    recentFocus.length = Math.min(recentFocus.length, 8)
  })
}

/**
 * An inline confirm dialog, while `open` (role="dialog", tabIndex -1): it takes focus when it opens, so a screen reader reads it and Enter
 * cannot fire a destructive button by accident; Esc calls `onClose`; when it closes, focus returns to the control that
 * opened it, unless something else has taken focus meanwhile (the 'Saved' note after Save the test, say).
 */
export function useDialog<T extends HTMLElement>(onClose: () => void, open = true) {
  const ref = useRef<T>(null)
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const el = ref.current
    if (!open || !el) return
    const outside = (x: Element | null): x is HTMLElement => x instanceof HTMLElement && x !== document.body && !el.contains(x) && x.getAttribute('role') !== 'dialog'
    const opener = outside(document.activeElement) ? document.activeElement : recentFocus.find(outside) ?? null
    // The opener may be re-rendered while the dialog is open (hidden during the confirm, or rebuilt by a reload): then the
    // button with the same name stands in for it.
    const name = opener && (opener.getAttribute('aria-label') || opener.textContent?.trim())
    const sameName = () =>
      [...document.querySelectorAll<HTMLElement>('button')].find((b) => (b.getAttribute('aria-label') || b.textContent?.trim()) === name) ?? null
    el.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      close.current()
    }
    el.addEventListener('keydown', onKey)
    return () => {
      el.removeEventListener('keydown', onKey)
      const now = document.activeElement
      if (now && now !== document.body && !el.contains(now)) return
      const back = opener?.isConnected ? opener : name ? sameName() : null
      back?.focus()
    }
  }, [open])
  return ref
}

/** Whether keyboard focus was lost: it is on the page body (the focused control left the page), or nowhere. */
export const focusLost = (): boolean => !document.activeElement || document.activeElement === document.body

/** The accessible name a button is found by again after a re-render: its aria-label, or its text. */
export const nameOf = (el: Element | null | undefined): string | null => (el ? el.getAttribute('aria-label') || el.textContent?.trim() || null : null)

/** The control focused most recently (it may have left the page since). */
export const recentlyFocused = (): HTMLElement | null => recentFocus[0] ?? null

/** Focuses the button named `name`, if there is one now. */
export function focusButtonNamed(name: string): boolean {
  const b = [...document.querySelectorAll<HTMLElement>('button')].find((x) => nameOf(x) === name)
  b?.focus()
  return !!b
}

/** Focuses `el` as a landing point for keyboard users (headings get tabIndex -1), only when focus was lost. */
export function landFocus(el: HTMLElement | null | undefined): void {
  if (!el || !focusLost()) return
  if (!el.matches('button, a[href], input, select, textarea, [tabindex]')) el.tabIndex = -1
  el.focus({ preventScroll: true })
}
