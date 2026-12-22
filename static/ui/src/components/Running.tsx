import Button from '@atlaskit/button/new'
import ProgressBar from '@atlaskit/progress-bar'
import { DEFAULT_LIMITS } from '@contract'
import type { Progress } from '../data/types'
import { ErrorState, Notice } from './States'

/** The line under a running operation: the time so far and what happens at the limit. The engine reports no counts while it runs. */
export function progressLine(p: Progress | null, limitMs: number = DEFAULT_LIMITS.browser.maxMs, where = 'The check in the browser'): string {
  const s = ((p?.elapsedMs ?? 0) / 1000).toFixed(1)
  return `${s} s so far. ${where} stops at ${limitMs / 1000} s and says Unknown rather than guess.`
}

/** A slow operation in progress, with a way to stop it. */
export function Running({ title, progress, onStop }: { title: string; progress: Progress | null; onStop?: () => void }) {
  return (
    // A run that answers quickly never shows this card: it fades in only after 300 ms (styles.css), so there is no flash.
    <section className="cp-card cp-running-card" aria-label={title}>
      <h2 className="cp-h2">{title}</h2>
      <ProgressBar isIndeterminate ariaLabel={title} />
      <div className="cp-running">
        <p className="cp-subtle" aria-live="polite">
          {progressLine(progress)}
        </p>
        {onStop && (
          <Button appearance="subtle" onClick={onStop}>
            Stop
          </Button>
        )}
      </div>
    </section>
  )
}

export const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError'

/** What a failed or stopped run shows. A stopped run claims nothing. */
export function RunFailed({ error, what, onRetry }: { error: unknown; what: string; onRetry: () => void }) {
  if (!isAbort(error)) return <ErrorState error={error} onRetry={onRetry} />
  return (
    <div className="cp-card">
      <Notice>You stopped the {what}. Nothing is claimed about the design.</Notice>
      <div>
        <Button onClick={onRetry}>Run it again</Button>
      </div>
    </div>
  )
}
