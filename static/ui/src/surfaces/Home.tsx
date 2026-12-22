import { when } from '../lib/when'
import Button from '@atlaskit/button/new'
import { DEFAULT_LIMITS } from '@contract'
import type { AuditEntry, LoadSampleResponse, RemoveSampleResponse, ReviewSummary, SampleLedger, SamplePreview, Settings } from '@contract'
import { useState } from 'react'
import { ErrorState, Notice, Skeleton, Working } from '../components/States'
import { Verdict } from '../components/Verdict'
import type { Capabilities, DataLayer } from '../data/types'
import { useAsync, useDialog } from '../hooks'
import { ReviewMacro } from './ReviewMacro'

interface Props {
  data: DataLayer
  caps: Capabilities
  /** True when the list is limited to what this user may read (the data layer says so). */
  partialList?: boolean
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** What removing the sample deletes, in words, from the ledger. */
function ledgerText(l: SampleLedger): string {
  const parts = [plural(l.pageIds.length, 'page'), plural(l.issueKeys.length, 'Jira issue'), plural(l.regressionIds.length, 'regression test')]
  if (l.commentIds.length) parts.push(plural(l.commentIds.length, 'comment'))
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
}

/** Keyed by string so a reason the backend adds or drops never breaks the page. */
const LOAD_FAILED: Record<string, string> = {
  EXISTS: 'The sample is already loaded.',
  NO_SPACE: 'There is no space you can create a page in, so nothing was created.',
  FAILED: 'Loading stopped part way. Whatever was created is recorded, and "Remove the sample" deletes it.',
}

export function Home({ data, caps, partialList }: Props) {
  const [list, reload] = useAsync(() => data.listReviews(), [data])
  const [preview, reloadPreview] = useAsync(() => data.previewSample(), [data])
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState<LoadSampleResponse | null>(null)
  const [removing, setRemoving] = useState(false)
  const [removed, setRemoved] = useState<RemoveSampleResponse | null>(null)
  /** A load or remove that threw: it may have stopped part way, so the page reads again and says what went wrong. */
  const [failed, setFailed] = useState<string | null>(null)
  const refresh = () => {
    reload()
    reloadPreview()
  }

  if (open) {
    return (
      <div>
        <Button appearance="subtle" onClick={() => setOpen(null)}>
          Back to designs
        </Button>
        <ReviewMacro data={data} caps={caps} pageId={open} start="workspace" />
      </div>
    )
  }

  const p: SamplePreview | undefined = preview.status === 'ready' ? preview.data : undefined
  const loadSample = async () => {
    setBusy(true)
    setRemoved(null)
    setFailed(null)
    try {
      setLoaded(await data.loadSample())
    } catch (e) {
      setLoaded(null)
      setFailed(`The sample was not loaded: ${message(e)} If part of it was created, "Remove the sample" deletes it.`)
    } finally {
      setBusy(false)
      refresh()
    }
  }
  const removeSample = async () => {
    setBusy(true)
    setFailed(null)
    try {
      const r = await data.removeSample()
      setRemoved(r)
      setLoaded(null)
      if (r.ok) setRemoving(false)
    } catch (e) {
      setRemoved(null)
      setFailed(`The sample was not removed: ${message(e)} What is still recorded is listed again; remove again to finish.`)
    } finally {
      setBusy(false)
      refresh()
    }
  }
  // The sample is recorded but not in this list: a load of yours that stopped before its review was stored (Remove cleans it
  // up), or someone else's sample in a space you cannot open (review-fixes-6 items 2 and 8). The ledger covers the site.
  const unlisted = list.status === 'ready' && p?.ok && p.exists && !list.data.some((r) => r.isSample) ? p.willDelete : undefined
  const mine = !!unlisted && !!data.viewerId && unlisted.loadedBy === data.viewerId

  const removeButton = (
    <Button
      appearance="subtle"
      onClick={() => {
        // Read the ledger again: a test saved to Jira since this page loaded adds an issue to delete (Codex (12)).
        reloadPreview()
        setRemoving(true)
      }}
    >
      Remove the sample
    </Button>
  )

  return (
    <div className="cp-home">
      <header className="cp-page-head">
        <h1 className="cp-h1">Counterplay</h1>
        <p className="cp-subtle">Play your design against every ordering of timeouts, retries, lost messages and crashes.</p>
      </header>

      {loaded?.ok && (
        <section className="cp-card cp-message cp-success" aria-label="The sample is ready">
          <h2 className="cp-h2">The sample is ready</h2>
          <p>The page “Payment retry design (Counterplay sample)” was created with its review. Press play to see where the design breaks.</p>
          <div>
            <Button appearance="primary" onClick={() => setOpen(loaded.pageId)}>
              Open the sample review
            </Button>{' '}
            <Button onClick={() => void data.openPage(loaded.pageId)}>Open design page</Button>
          </div>
        </section>
      )}
      {loaded && !loaded.ok && <Notice tone="warning">{LOAD_FAILED[loaded.reason] ?? 'The sample was not loaded.'} {loaded.detail}</Notice>}
      {removed?.ok && <Notice>The sample was removed: {ledgerText(removed.removed)}. The audit trail keeps a record of it.</Notice>}
      {removed && !removed.ok && removed.reason !== 'FAILED' && <Notice tone="warning">Nothing was removed: {removed.detail}</Notice>}
      {failed && <Notice tone="warning">{failed}</Notice>}
      {removed && !removed.ok && removed.reason === 'FAILED' && (
        <Notice tone="warning">
          Removal stopped part way: {removed.detail} {removed.remaining ? `Still to delete: ${ledgerText(removed.remaining)}.` : ''} Remove again to finish; it carries on from where
          it stopped.
        </Notice>
      )}

      {list.status === 'loading' && <Skeleton label="Loading designs" rows={3} card />}
      {list.status === 'error' && <ErrorState error={list.error} onRetry={reload} />}

      {list.status === 'ready' && list.data.length === 0 && !loaded?.ok && (
        <section className="cp-card cp-message" aria-label="No designs reviewed yet">
          <h2 className="cp-h2">No designs reviewed yet</h2>
          <p>Counterplay turns a design page into a review you can run. The quickest way to see it is the sample: a payment retry design that looks safe and is not.</p>
          {preview.status === 'loading' && <Skeleton label="Checking what the sample would create" lines={1} />}
          {p?.ok && !p.exists && (
            <>
              <p>
                Loading it creates one Confluence page, “{p.willCreate.pageTitle}”, in {p.willCreate.space === 'personal' ? 'your personal space' : 'the first space you can write to'}, with
                its review stored against it. Nothing is created in Jira. You can remove it from here at any time.
              </p>
              <div>
                <Button appearance="primary" isLoading={busy} onClick={loadSample}>
                  Load the sample design
                </Button>
              </div>
              {busy && <Working>Creating the sample page and its review. This takes a few seconds.</Working>}
            </>
          )}
          {p && !p.ok && p.reason !== 'NO_SPACE' && (
            <p>You cannot load the sample here: {p.detail} You can still add the Counterplay review macro to a design page of your own to start a review.</p>
          )}
          {p && !p.ok && p.reason === 'NO_SPACE' && <p>The sample needs a space you can create pages in, and there is none. Nothing was created.</p>}
          {preview.status === 'error' && <ErrorState error={preview.error} onRetry={reloadPreview} />}
        </section>
      )}

      {list.status === 'ready' && list.data.length > 0 && (
        <section className="cp-card" aria-labelledby="cp-designs">
          <h2 className="cp-h2" id="cp-designs">
            Your reviewed designs
          </h2>
          {partialList && <Notice>Only pages you can read are listed.</Notice>}
          <p className="cp-subtle">Each verdict is from the design’s last check; open the review to confirm it is current.</p>
          <ul className="cp-rows">
            {list.data.map((r) => (
              <li key={r.pageId}>
                <div>
                  <strong>{r.pageTitle}</strong>
                  <div className="cp-subtle">{r.isSample ? 'Sample design' : 'Confluence page'}</div>
                </div>
                <span>
                  <Verdict verdict={r.verdict} /> <span className="cp-subtle">at last check</span>
                </span>
                <span className="cp-actions">
                  <Button aria-label={`Open review: ${r.pageTitle}`} onClick={() => setOpen(r.pageId)}>
                    Open review
                  </Button>
                  {r.isSample && p?.ok && p.exists && removeButton}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {unlisted && (
        <section className="cp-card cp-message" aria-label="The sample">
          {mine ? (
            <>
              <p>Loading the sample stopped part way: what it created is recorded, but its review was not stored. Remove the sample to clean up, then load it again.</p>
              <div>{removeButton}</div>
            </>
          ) : (
            <p>Someone on this site already loaded the sample, in a space you cannot open. Ask them to remove it, or add the Counterplay review macro to a page of your own.</p>
          )}
        </section>
      )}
      {removing && p?.ok && p.exists && list.status === 'ready' && (
        <RemoveDialog ledger={p.willDelete} reviews={list.data} busy={busy} onRemove={removeSample} onCancel={() => setRemoving(false)} />
      )}

      {list.status === 'ready' && list.data.length > 0 && <AuditCard data={data} reviews={list.data} />}
      <SettingsCard data={data} />

      <div className="cp-side-notes">
        {caps.rovoEnabled && (
          <section className="cp-card">
            <h2 className="cp-h2">Ask the reviewer</h2>
            <p className="cp-subtle">In Rovo chat, ask the Counterplay reviewer to run the checker on a page, explain the failing execution or attack a fix. It only restates what the checker found.</p>
          </section>
        )}
        {!caps.jiraConnected && <Notice>Saving to Jira is unavailable because Jira is not connected. Regression tests will stay in Confluence.</Notice>}
      </div>
    </div>
  )
}

function RemoveDialog({ ledger, reviews, busy, onRemove, onCancel }: { ledger: SampleLedger; reviews: ReviewSummary[]; busy: boolean; onRemove: () => void; onCancel: () => void }) {
  const title = (id: string) => reviews.find((r) => r.pageId === id)?.pageTitle
  const dialog = useDialog<HTMLElement>(() => !busy && onCancel())
  return (
    <section ref={dialog} tabIndex={-1} role="dialog" aria-label="Remove the sample?" className="cp-confirm">
      <h3 className="cp-h3">Remove the sample?</h3>
      <p>This deletes exactly what loading the sample created, and nothing else:</p>
      <ul className="cp-list">
        {ledger.pageIds.map((id) => (
          <li key={id}>{title(id) ? `The Confluence page “${title(id)}” and its review` : `The sample's Confluence page (id ${id}) and anything stored against it`}</li>
        ))}
        {ledger.issueKeys.length > 0 && <li>Jira issues {ledger.issueKeys.join(', ')}</li>}
        {ledger.regressionIds.length > 0 && <li>{plural(ledger.regressionIds.length, 'regression test')}</li>}
        {ledger.commentIds.length > 0 && <li>{plural(ledger.commentIds.length, 'comment')}</li>}
      </ul>
      <p className="cp-subtle">The audit trail keeps a record that the sample existed and was removed.</p>
      <div className="cp-actions">
        <Button appearance="danger" isLoading={busy} onClick={onRemove}>
          Remove
        </Button>
        <Button appearance="subtle" isDisabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
      {busy && <Working>Removing the sample. This takes a few seconds.</Working>}
    </section>
  )
}

const ACTIONS: Record<AuditEntry['action'], string> = {
  saveModel: 'Saved the cards',
  adoptPolicy: 'Adopted a policy',
  createRegression: 'Saved a regression test',
  loadSample: 'Loaded the sample',
  removeSample: 'Removed the sample',
  deleteReview: 'Deleted the review',
}

function AuditCard({ data, reviews }: { data: DataLayer; reviews: ReviewSummary[] }) {
  const ids = reviews.map((r) => r.pageId).join(',')
  const [state, reload] = useAsync(async () => {
    const pages = await Promise.all(reviews.map(async (r) => ({ r, page: await data.getAudit(r.pageId) })))
    return pages
      .flatMap(({ r, page }) => (page.access === 'OK' ? page.entries.map((e) => ({ e, title: r.pageTitle })) : []))
      .sort((a, b) => b.e.at.localeCompare(a.e.at))
      .slice(0, 10)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, ids])
  const short = (h?: string) => (h ? h.slice(0, 8) : 'none')
  return (
    <section className="cp-card" aria-label="Recent changes">
      <h2 className="cp-h2">Recent changes</h2>
      {state.status === 'loading' && <Skeleton label="Loading recent changes" lines={2} />}
      {state.status === 'error' && <ErrorState error={state.error} onRetry={reload} />}
      {state.status === 'ready' && state.data.length === 0 && <p className="cp-subtle">No changes recorded yet.</p>}
      {state.status === 'ready' && state.data.length > 0 && (
        <ul className="cp-rows cp-audit">
          {state.data.map(({ e, title }, i) => (
            <li key={i}>
              <div>
                <strong>{ACTIONS[e.action]}</strong> on {title}
                {e.cardIds.length > 0 && <span className="cp-subtle"> · cards: {e.cardIds.join(', ')}</span>}
                <div className="cp-subtle">
                  {when(e.at)} by {data.viewerId && e.accountId === data.viewerId ? 'you' : `account …${e.accountId.slice(-4)}`}
                  {(e.hashBefore || e.hashAfter) && ` · design before ${short(e.hashBefore)}, after ${short(e.hashAfter)}`}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/**
 * The settings in force, for everyone; an edit form for site admins only (coord's queue item 6). canEdit comes from the
 * backend's admin check; without it the card is read-only (fails closed).
 */
function SettingsCard({ data }: { data: DataLayer }) {
  const [state, reload] = useAsync(() => data.getSettings(), [data])
  const settings = state.status === 'ready' && state.data.ok ? state.data.settings : {}
  // canEdit === true only: an answer without it (an older backend) is read-only.
  const canEdit = state.status === 'ready' && state.data.ok && state.data.canEdit === true
  const limits = { ...DEFAULT_LIMITS.browser, ...settings.limits }
  return (
    <section className="cp-card" aria-label="Settings">
      <h2 className="cp-h2">Settings</h2>
      {state.status === 'loading' && <Skeleton label="Loading settings" lines={2} />}
      {state.status === 'error' && <ErrorState error={state.error} onRetry={reload} />}
      {state.status === 'ready' && (
        <>
          {!settings.limits && !settings.jiraProjectId && <Notice>Using default settings.</Notice>}
          <ul className="cp-list">
            <li>
              The check in the browser stops at {limits.maxStates.toLocaleString()} states or {limits.maxMs / 1000} seconds, and answers Unknown at that point rather than guess. A
              deep check on the server can go further.
            </li>
            <li>Jira project: {settings.jiraProjectId ?? 'chosen when someone first saves a regression test to Jira'}.</li>
          </ul>
          {canEdit ? <SettingsForm data={data} settings={settings} onSaved={reload} /> : <p className="cp-subtle">Only a site admin can change these.</p>}
        </>
      )}
    </section>
  )
}

/** The form's bounds: the browser stays responsive, and maxMs never goes above what the backend allows (CR-011). */
const STATES = { min: 1_000, max: DEFAULT_LIMITS.consumer.maxStates }
const SECONDS = { min: 1, max: DEFAULT_LIMITS.resolver.maxMs / 1000 }
const SETTINGS_REFUSED: Record<string, string> = {
  NOT_ADMIN: 'Only a site admin can change the settings, so nothing was saved.',
  INVALID: 'The settings were not saved:',
}
const whole = (s: string) => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : NaN)

function SettingsForm({ data, settings, onSaved }: { data: DataLayer; settings: Settings; onSaved: () => void }) {
  const limits = { ...DEFAULT_LIMITS.browser, ...settings.limits }
  const [states, setStates] = useState(String(limits.maxStates))
  const [seconds, setSeconds] = useState(String(limits.maxMs / 1000))
  const [projectId, setProjectId] = useState(settings.jiraProjectId ?? '')
  const [issueTypeId, setIssueTypeId] = useState(settings.issueTypeId ?? '')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [projects] = useAsync(() => data.listJiraTargets(), [data])
  const [types] = useAsync(() => (projectId ? data.listJiraTargets(projectId) : Promise.resolve(null)), [data, projectId])
  const projectList = projects.status === 'ready' && projects.data.ok ? projects.data.projects ?? [] : []
  const typeList = types.status === 'ready' && types.data?.ok ? types.data.issueTypes ?? [] : []
  const jiraOff = projects.status === 'ready' && !projects.data.ok

  const n = whole(states)
  const s = whole(seconds)
  const statesBad = !(n >= STATES.min && n <= STATES.max)
  const secondsBad = !(s >= SECONDS.min && s <= SECONDS.max)

  const save = async () => {
    const next: Settings = {}
    if (projectId) next.jiraProjectId = projectId
    if (projectId && issueTypeId) next.issueTypeId = issueTypeId
    next.limits = { ...settings.limits, maxStates: n, maxMs: s * 1000 }
    setBusy(true)
    setNote(null)
    try {
      const r = await data.saveSettings(next)
      if (r.ok) {
        setNote('Settings saved.')
        onSaved()
      } else setNote(`${SETTINGS_REFUSED[r.reason] ?? 'The settings were not saved.'} ${r.detail}`)
    } catch (e) {
      setNote(`The settings were not saved: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="cp-settings-form">
      <label className="cp-field">
        States the browser check may explore
        <input type="number" inputMode="numeric" min={STATES.min} max={STATES.max} step={1} value={states} onChange={(e) => setStates(e.target.value)} />
      </label>
      {statesBad && <p className="cp-subtle">States must be a whole number from {STATES.min.toLocaleString()} to {STATES.max.toLocaleString()}.</p>}
      <label className="cp-field">
        Seconds the browser check may run
        <input type="number" inputMode="numeric" min={SECONDS.min} max={SECONDS.max} step={1} value={seconds} onChange={(e) => setSeconds(e.target.value)} />
      </label>
      {secondsBad && <p className="cp-subtle">Seconds must be a whole number from {SECONDS.min} to {SECONDS.max}.</p>}
      {jiraOff ? (
        <p className="cp-subtle">Jira is not connected to this site, so there is no Jira project to choose.</p>
      ) : (
        <>
          <label className="cp-field">
            Jira project
            <select value={projectId} onChange={(e) => (setProjectId(e.target.value), setIssueTypeId(''))}>
              <option value="">Chosen when a test is first saved to Jira</option>
              {projectList.map((p) => (
                <option key={p.id} value={p.id}>{`${p.name} (${p.key})`}</option>
              ))}
            </select>
          </label>
          {projectId && (
            <label className="cp-field">
              Issue type
              <select value={issueTypeId} onChange={(e) => setIssueTypeId(e.target.value)}>
                <option value="">Chosen when a test is first saved to Jira</option>
                {typeList.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </>
      )}
      <div>
        <Button appearance="primary" isLoading={busy} isDisabled={statesBad || secondsBad} onClick={save}>
          Save the settings
        </Button>
      </div>
      {busy && <Working>Saving the settings.</Working>}
      {note && <p role="status">{note}</p>}
    </div>
  )
}
