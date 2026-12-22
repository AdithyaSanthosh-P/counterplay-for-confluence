import Button from '@atlaskit/button/new'
import { createContext, useContext } from 'react'
import { DataError } from '../data/types'

export function errorId(error: unknown): string {
  if (error instanceof DataError) return error.errorId
  const s = String((error as Error)?.message ?? error)
  let h = 0
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return `CP-UI-${h.toString(16).toUpperCase().padStart(8, '0')}`
}

/** Placeholder shapes while a read is in flight. Announced once as a status. */
/** A loading placeholder. With rows, it takes the shape of a cp-rows list, so the content that replaces it does not push the page down. */
export function Skeleton({ label, lines = 3, card = false, rows }: { label: string; lines?: number; card?: boolean; rows?: number }) {
  return (
    <div role="status" aria-label={label} className={card ? 'cp-skeleton cp-card' : 'cp-skeleton'}>
      <div className="cp-skeleton-bar cp-skeleton-title" />
      {rows ? (
        <>
          <div className="cp-skeleton-bar" style={{ width: '60%' }} />
          <ul className="cp-rows" aria-hidden="true">
            {Array.from({ length: rows }, (_, i) => (
              <li key={i}>
                <div className="cp-skeleton-rowbody">
                  <div className="cp-skeleton-bar" style={{ width: '40%' }} />
                  <div className="cp-skeleton-bar" style={{ width: '22%' }} />
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : (
        Array.from({ length: lines }, (_, i) => <div key={i} className="cp-skeleton-bar" style={{ width: `${88 - i * 14}%` }} />)
      )}
    </div>
  )
}

/** Set by the app once it has been starting for 5 seconds. */
export const SlowStart = createContext(false)

/** The skeleton shown while the app starts. A cold start after an update can take a while; say so rather than look stuck. */
export function StartupSkeleton({ label, lines = 2 }: { label: string; lines?: number }) {
  const slow = useContext(SlowStart)
  return (
    <>
      <Skeleton label={label} lines={lines} />
      {slow && <p className="cp-subtle">Starting Counterplay. The first open after an update can take up to 20 seconds.</p>}
    </>
  )
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <div className="cp-card cp-message cp-message-error" role="alert">
      <h2 className="cp-h2">Something went wrong</h2>
      <p>Counterplay could not load this. Nothing was changed. Try again, and if it keeps happening quote the error id.</p>
      {error instanceof DataError && <p>{error.message}</p>}
      <p className="cp-subtle">Error id: {errorId(error)}</p>
      <Button appearance="primary" onClick={onRetry}>
        Try again
      </Button>
    </div>
  )
}

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'warning'; children: React.ReactNode }) {
  return <p className={`cp-notice cp-notice-${tone}`}>{children}</p>
}

/** What a write that can take more than 2 seconds is doing, said at once (not only a spinner on its button). */
export function Working({ children }: { children: React.ReactNode }) {
  return (
    <p role="status" className="cp-subtle">
      {children}
    </p>
  )
}
