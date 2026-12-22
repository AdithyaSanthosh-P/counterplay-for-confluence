/**
 * Saving a failing execution as a regression test (T-113), and the tests saved for a design.
 * The backend replays the schedule on the stored design before it stores anything, and every status shown here is the
 * backend's: nothing is decided in the browser.
 */
import Button from '@atlaskit/button/new'
import { useState } from 'react'
import type { CreateRegressionRequest, CreateRegressionResponse, Regression, Trace } from '@contract'
import { toSchedule } from '@engine/trace'
import { Notice, Working } from '../components/States'
import { StatusDetail, Verdict } from '../components/Verdict'
import type { DataLayer } from '../data/types'
import { useAsync, useDialog } from '../hooks'

export interface SaveTarget {
  requirement: string
  label: string
  trace: Trace
}

type Where = 'confluence' | 'new' | 'existing'

const REFUSED: Record<string, string> = {
  NOT_REPRODUCED: 'This execution no longer breaks the saved design, so nothing was stored.',
  READ_ONLY: 'You can view this page but not edit it, so nothing was stored.',
  NOT_VISIBLE: 'You can no longer read this page, so nothing was stored.',
  NOT_FOUND: 'This page has no saved review, so nothing was stored.',
  INVALID: 'The test could not be stored as given:',
}

/** What happened, in words, after an ok answer. A Jira failure is the backend's own sentence, shown as it is. */
export function savedText(r: Extract<CreateRegressionResponse, { ok: true }>): string {
  switch (r.jira) {
    case 'CREATED':
      return `Saved, and Jira issue ${r.regression.issueKey ?? ''} was created for it.`
    case 'ATTACHED':
      return `Saved, and attached to ${r.regression.issueKey ?? 'the issue'}.`
    case 'FAILED':
      return r.detail ?? 'The test is saved in Confluence. Jira did not take it.'
    default:
      return 'Saved in Confluence.'
  }
}

/** "Open Jira issue CP-1": the key in its name tells each row's link apart. */
export function IssueLink({ data, issueKey }: { data: DataLayer; issueKey: string }) {
  return (
    <Button appearance="subtle" spacing="compact" onClick={() => void data.openIssue(issueKey)}>
      {`Open Jira issue ${issueKey}`}
    </Button>
  )
}

export function SaveTestDialog({
  data,
  pageId,
  target,
  jiraConnected,
  onSaved,
  onCancel,
}: {
  data: DataLayer
  pageId: string
  target: SaveTarget
  jiraConnected: boolean
  onSaved: (r: Extract<CreateRegressionResponse, { ok: true }>) => void
  onCancel: () => void
}) {
  const [title, setTitle] = useState(target.label)
  const [where, setWhere] = useState<Where>('confluence')
  const [projectId, setProjectId] = useState('')
  const [issueTypeId, setIssueTypeId] = useState('')
  const [issueKey, setIssueKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)
  const dialog = useDialog<HTMLElement>(() => !busy && onCancel())
  const [projects] = useAsync(() => (jiraConnected ? data.listJiraTargets() : Promise.resolve(null)), [data, jiraConnected])
  const [types] = useAsync(() => (projectId ? data.listJiraTargets(projectId) : Promise.resolve(null)), [data, projectId])

  const jiraAnswer = projects.status === 'ready' ? projects.data : null
  const jiraOk = jiraAnswer?.ok === true
  const projectList = jiraAnswer?.ok ? jiraAnswer.projects ?? [] : []
  const typeList = types.status === 'ready' && types.data?.ok ? types.data.issueTypes ?? [] : []
  const ready = title.trim().length > 0 && (where === 'confluence' || (where === 'new' && projectId && issueTypeId) || (where === 'existing' && /^[A-Z][A-Z0-9_]*-\d+$/.test(issueKey.trim())))

  const save = async () => {
    const req: CreateRegressionRequest = { pageId, title: title.trim(), requirement: target.requirement, schedule: toSchedule(target.trace.steps) }
    if (where === 'new') req.jira = { projectId, issueTypeId }
    if (where === 'existing') req.jira = { issueKey: issueKey.trim() }
    setBusy(true)
    setRefused(null)
    try {
      const r = await data.createRegression(req)
      if (r.ok) onSaved(r)
      else setRefused(`${REFUSED[r.reason] ?? 'Nothing was stored.'} ${r.detail}`)
    } catch (e) {
      setRefused(`The test was not saved: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section ref={dialog} tabIndex={-1} role="dialog" aria-label="Save as a regression test" className="cp-card cp-confirm">
      <h3 className="cp-h3">Save as a regression test</h3>
      <p>
        The execution that breaks “{target.label}” is saved with the design. Every later save replays it, so the test turns Guarded once a fix stops it, and Still failing
        if a change brings it back.
      </p>
      <label className="cp-field">
        Test title
        <input type="text" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <fieldset className="cp-field">
        <legend>Where to keep it</legend>
        <label>
          <input type="radio" name="where" checked={where === 'confluence'} onChange={() => setWhere('confluence')} /> Confluence only
        </label>
        {jiraOk && (
          <>
            <label>
              <input type="radio" name="where" checked={where === 'new'} onChange={() => setWhere('new')} /> A new Jira issue
            </label>
            <label>
              <input type="radio" name="where" checked={where === 'existing'} onChange={() => setWhere('existing')} /> An existing Jira issue
            </label>
          </>
        )}
      </fieldset>
      {(!jiraConnected || (jiraAnswer && !jiraAnswer.ok)) && <p className="cp-subtle">Jira is not available here, so the test stays in Confluence.</p>}
      {where === 'new' && (
        <>
          <label className="cp-field">
            Project
            <select value={projectId} onChange={(e) => (setProjectId(e.target.value), setIssueTypeId(''))}>
              <option value="">Choose a project</option>
              {projectList.map((p) => (
                <option key={p.id} value={p.id}>{`${p.name} (${p.key})`}</option>
              ))}
            </select>
          </label>
          {projectId && (
            <label className="cp-field">
              Issue type
              <select value={issueTypeId} onChange={(e) => setIssueTypeId(e.target.value)}>
                <option value="">Choose a type</option>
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
      {where === 'existing' && (
        <label className="cp-field">
          Issue key
          <input type="text" value={issueKey} placeholder="ABC-123" onChange={(e) => setIssueKey(e.target.value.toUpperCase())} />
        </label>
      )}
      {where !== 'confluence' && <p className="cp-subtle">The test title is visible to anyone who can see the Jira issue.</p>}
      {/* What the backend writes (regressions.ts scenarioAdf), said before Create (review-fixes-6 (9)). */}
      {where === 'new' && (
        <p className="cp-subtle">A new Jira issue also gets the requirement, the steps of the execution in words and a link to this page in its description.</p>
      )}
      {refused && (
        <p className="cp-notice cp-notice-warning" role="status">
          {refused}
        </p>
      )}
      <div className="cp-actions">
        <Button appearance="primary" isLoading={busy} isDisabled={!ready} onClick={save}>
          Save the test
        </Button>
        <Button appearance="subtle" isDisabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
      {busy && <Working>Saving the test: it is replayed on the saved design first{where !== 'confluence' ? ', then sent to Jira' : ''}.</Working>}
    </section>
  )
}

/** The tests saved for this design, with the statuses the backend stored, and a rerun on the design as it is now. */
export function RegressionsCard({
  data,
  pageId,
  regressions,
  jiraConnected,
  canRerun,
  onRerun,
  unsaved = false,
}: {
  data: DataLayer
  pageId: string
  regressions: Regression[]
  jiraConnected?: boolean
  canRerun: boolean
  onRerun: (r: Regression[]) => void
  /** The design on screen has unsaved edits: the statuses are from the last save, so none is shown as current (Codex (4)). */
  unsaved?: boolean
}) {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const rerun = async () => {
    setBusy(true)
    setNote(null)
    try {
      const r = await data.rerunRegressions(pageId)
      if (!r.ok) return setNote(`Nothing was rerun: ${r.detail}`)
      onRerun(r.regressions)
      setNote(
        r.jiraBehind?.length
          ? `Rerun just now. Jira issues ${r.jiraBehind.join(', ')} could not be updated, so their statuses there are older than these.`
          : 'Rerun just now.',
      )
    } catch (e) {
      setNote(`Nothing was rerun: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="cp-card" aria-label="Regression tests">
      <h2 className="cp-h2">Regression tests</h2>
      {regressions.length === 0 ? (
        <p className="cp-subtle">None saved for this design yet. Save a failing execution from the result above to keep it as a test.</p>
      ) : (
        <>
          {unsaved && <p className="cp-subtle">You have unsaved changes: these statuses are from the last save.</p>}
          <ul className="cp-list">
            {regressions.map((r) => (
              <li key={r.id}>
                {r.title} {r.issueKey && <IssueLink data={data} issueKey={r.issueKey} />}{' '}
                {unsaved && r.status === 'GUARDED' ? (
                  // Guarded is a pass: not claimed for edits the tests have not been run on.
                  <>
                    <Verdict verdict="UNKNOWN" /> <span className="cp-subtle">Guarded at the last save; save to rerun it on your changes.</span>
                  </>
                ) : (
                  <>
                    <Verdict verdict={r.status} /> {unsaved && <span className="cp-subtle">at last save</span>} <StatusDetail test={r} />
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {note && <p className="cp-subtle">{note}</p>}
      {canRerun && regressions.length > 0 && (
        <div>
          <Button isLoading={busy} onClick={rerun}>
            Rerun the tests
          </Button>
          {busy && <Working>Replaying every test on the design as it is now.</Working>}
        </div>
      )}
      {jiraConnected === false && <Notice>Jira is not connected, so regression tests stay in Confluence only.</Notice>}
    </section>
  )
}
