import Lozenge from '@atlaskit/lozenge'
import { useRef } from 'react'

type Appearance = 'default' | 'inprogress' | 'moved' | 'new' | 'removed' | 'success'

/** Every verdict word the app can show, and nothing else. */
const WORDS: Record<string, { text: string; appearance: Appearance }> = {
  VIOLATED: { text: 'Violated', appearance: 'removed' },
  HOLDS: { text: 'Holds', appearance: 'success' },
  UNKNOWN: { text: 'Unknown', appearance: 'default' },
  STRATEGY_EXISTS: { text: 'A correct choice exists', appearance: 'success' },
  NO_STRATEGY: { text: 'No correct choice exists', appearance: 'removed' },
  BROKEN: { text: 'Broken', appearance: 'removed' },
  SURVIVED: { text: 'Survived these attacks', appearance: 'success' },
  NONE: { text: 'Not checked yet', appearance: 'default' },
  FAILING: { text: 'Still failing', appearance: 'removed' },
  GUARDED: { text: 'Guarded', appearance: 'success' },
  RESHAPED: { text: 'Failing a different way', appearance: 'moved' },
  NEEDS_RECONFIRM: { text: 'Needs reconfirming', appearance: 'moved' },
}

export function verdictText(verdict: string): string {
  return WORDS[verdict]?.text ?? 'Unknown'
}

export function Verdict({ verdict }: { verdict: string }) {
  const w = WORDS[verdict] ?? WORDS.UNKNOWN!
  // A verdict that changes in place (Violated to Holds, Still failing to Guarded) settles in rather than swapping; the first
  // paint does not animate. The key replays the entrance on each change.
  const first = useRef(verdict)
  return (
    <span key={verdict} className={verdict === first.current ? 'cp-verdict' : 'cp-verdict cp-verdict-changed'}>
      <Lozenge appearance={w.appearance} isBold>
        {w.text}
      </Lozenge>
    </span>
  )
}

/** Why a regression test reads Unknown, when the backend knows (review findings #1 and #2). Unknown is never a pass, so say why. */
export function StatusDetail({ test }: { test: { status: string; statusDetail?: string } }) {
  if (test.status !== 'UNKNOWN' || !test.statusDetail) return null
  return <span className="cp-subtle cp-status-detail">Unknown because: {test.statusDetail}.</span>
}
