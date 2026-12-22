import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import type { CheckResult, CreateRegressionRequest, CreateRegressionResponse, JiraTargetsResponse } from '@contract'
import { toSchedule } from '@engine'
import { createFixtureData } from '../src/data/fixtureData'
import type { DataLayer } from '../src/data/types'
import { ReviewMacro } from '../src/surfaces/ReviewMacro'

const caps = { rovoEnabled: false, jiraConnected: true, configured: true }
const fixtures = (state = 'ok') => createFixtureData({ surface: 'macro', state, scenario: 'v0' } as never, { delayMs: 0 })
const TITLE_NOTE = 'The test title is visible to anyone who can see the Jira issue.'

async function openReview(data: DataLayer) {
  render(<ReviewMacro data={data} caps={caps} pageId="page-sample" start="workspace" />)
  await screen.findByRole('region', { name: 'Verdict' })
}
const saveButtons = () => screen.getAllByRole('button', { name: /^Save as regression test: / })
const dialog = () => screen.getByRole('dialog', { name: 'Save as a regression test' })

describe('saving a failing execution as a regression test (T-113)', () => {
  it('offers it on every requirement that breaks, and sends the engine trace as the schedule', async () => {
    const base = fixtures()
    const sent: CreateRegressionRequest[] = []
    let checked: CheckResult | undefined
    const data: DataLayer = {
      ...base,
      compute: { ...base.compute, check: async (m, o) => (checked = await base.compute.check(m, o)) },
      createRegression: async (req) => {
        sent.push(req)
        return base.createRegression(req)
      },
    }
    await openReview(data)
    const violated = checked!.requirements.filter((r) => r.trace)
    expect(saveButtons()).toHaveLength(violated.length)
    await userEvent.click(saveButtons()[0]!)
    const d = dialog()
    const title = within(d).getByRole('textbox', { name: 'Test title' })
    await userEvent.clear(title)
    await userEvent.type(title, 'Charged twice after a lost reply')
    await userEvent.click(within(d).getByRole('button', { name: 'Save the test' }))
    expect(await screen.findByText(/Saved in Confluence\./)).toBeInTheDocument()
    expect(sent[0]).toEqual({ pageId: 'page-sample', title: 'Charged twice after a lost reply', requirement: violated[0]!.id, schedule: toSchedule(violated[0]!.trace!.steps) })
    expect(within(screen.getByRole('region', { name: 'Regression tests' })).getByText('Charged twice after a lost reply')).toBeInTheDocument()
  })

  it('creates a Jira issue in the chosen project and type, warning first that the title shows on the issue', async () => {
    const base = fixtures()
    const sent: CreateRegressionRequest[] = []
    const data: DataLayer = { ...base, createRegression: async (req) => (sent.push(req), base.createRegression(req)) }
    await openReview(data)
    await userEvent.click(saveButtons()[0]!)
    const d = dialog()
    expect(d).not.toHaveTextContent(TITLE_NOTE)
    await userEvent.click(within(d).getByRole('radio', { name: 'A new Jira issue' }))
    expect(d).toHaveTextContent(TITLE_NOTE)
    await userEvent.selectOptions(await within(d).findByRole('combobox', { name: 'Project' }), 'Checkout platform (CP)')
    await userEvent.selectOptions(await within(d).findByRole('combobox', { name: 'Issue type' }), 'Bug')
    await userEvent.click(within(d).getByRole('button', { name: 'Save the test' }))
    expect(await screen.findByText(/Saved, and Jira issue CP-\d+ was created for it\./)).toBeInTheDocument()
    expect(sent[0]!.jira).toEqual({ projectId: '10000', issueTypeId: '10001' })
  })

  it('attaches to an existing issue by key', async () => {
    const base = fixtures()
    const sent: CreateRegressionRequest[] = []
    const data: DataLayer = { ...base, createRegression: async (req) => (sent.push(req), base.createRegression(req)) }
    await openReview(data)
    await userEvent.click(saveButtons()[0]!)
    await userEvent.click(within(dialog()).getByRole('radio', { name: 'An existing Jira issue' }))
    expect(dialog()).toHaveTextContent(TITLE_NOTE)
    await userEvent.type(within(dialog()).getByRole('textbox', { name: 'Issue key' }), 'CP-42')
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Save the test' }))
    expect(await screen.findByText(/Saved, and attached to CP-42\./)).toBeInTheDocument()
    expect(sent[0]!.jira).toEqual({ issueKey: 'CP-42' })
  })

  it('when Jira does not take it, says so with the backend detail verbatim; the test is still listed', async () => {
    const base = fixtures()
    const data: DataLayer = {
      ...base,
      createRegression: async (req) => {
        const r = await base.createRegression({ ...req, jira: undefined })
        return r.ok ? ({ ...r, jira: 'FAILED', detail: 'The test is saved in Confluence. Jira did not take it: project CP is archived.' } as CreateRegressionResponse) : r
      },
    }
    await openReview(data)
    await userEvent.click(saveButtons()[0]!)
    await userEvent.click(within(dialog()).getByRole('radio', { name: 'An existing Jira issue' }))
    await userEvent.type(within(dialog()).getByRole('textbox', { name: 'Issue key' }), 'CP-42')
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Save the test' }))
    expect(await screen.findByText('The test is saved in Confluence. Jira did not take it: project CP is archived.')).toBeInTheDocument()
    expect(screen.queryByText(/Error id/)).not.toBeInTheDocument()
  })

  it.each([
    ['NOT_REPRODUCED', /This execution no longer breaks the saved design, so nothing was stored\./],
    ['READ_ONLY', /You can view this page but not edit it, so nothing was stored\./],
    ['NOT_VISIBLE', /You can no longer read this page, so nothing was stored\./],
  ] as const)('a refusal of %s is said in words, the dialog stays open', async (reason, words) => {
    const base = fixtures()
    const data: DataLayer = { ...base, createRegression: async () => ({ ok: false, reason, detail: 'From the backend.' }) }
    await openReview(data)
    await userEvent.click(saveButtons()[0]!)
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Save the test' }))
    expect(await within(dialog()).findByText(words)).toBeInTheDocument()
    expect(within(dialog()).getByText(/From the backend\./)).toBeInTheDocument()
  })

  it('a failed call says nothing was stored, never an error screen', async () => {
    const base = fixtures()
    const data: DataLayer = { ...base, createRegression: () => Promise.reject(new Error('Network down')) }
    await openReview(data)
    await userEvent.click(saveButtons()[0]!)
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Save the test' }))
    expect(await within(dialog()).findByText(/The test was not saved: Network down/)).toBeInTheDocument()
  })

  it('without Jira only Confluence is offered, and says why', async () => {
    const base = fixtures()
    const none: JiraTargetsResponse = { ok: false, reason: 'NO_JIRA', detail: 'No Jira site is connected.' }
    const data: DataLayer = { ...base, listJiraTargets: async () => none }
    await openReview(data)
    await userEvent.click(saveButtons()[0]!)
    expect(await within(dialog()).findByText(/Jira is not available here, so the test stays in Confluence\./)).toBeInTheDocument()
    expect(within(dialog()).queryByRole('radio', { name: 'A new Jira issue' })).not.toBeInTheDocument()
  })

  it('is not offered to a reader', async () => {
    await openReview(fixtures('read-only'))
    expect(screen.queryAllByRole('button', { name: /^Save as regression test: / })).toHaveLength(0)
  })

  it('with unsaved edits, says to save first and does not offer saving a test', async () => {
    await openReview(fixtures())
    await userEvent.click(screen.getByRole('button', { name: 'Cards' }))
    await userEvent.click(screen.getByRole('button', { name: 'Edit Charges made' }))
    const readers = within(screen.getByRole('form', { name: 'Edit Charges made' })).getByRole('group', { name: 'Who can read it' })
    await userEvent.click(within(readers).getByRole('checkbox', { name: 'Checkout service' }))
    await userEvent.click(screen.getByRole('button', { name: 'Review' }))
    const verdict = await screen.findByRole('region', { name: 'Verdict' })
    expect(await within(verdict).findByText('Save your changes first: a test is replayed on the saved design.')).toBeInTheDocument()
    const buttons = within(verdict).getAllByRole('button', { name: /^Save as regression test: / })
    expect(buttons.length).toBeGreaterThan(0)
    for (const b of buttons) expect(b).toBeDisabled()
  })

  it('reruns the saved tests on the design as it is now', async () => {
    await openReview(fixtures())
    const card = screen.getByRole('region', { name: 'Regression tests' })
    await userEvent.click(within(card).getByRole('button', { name: 'Rerun the tests' }))
    expect(await within(card).findByText(/Rerun just now\./)).toBeInTheDocument()
    expect(within(card).getByText('Customer charged twice after a lost confirmation')).toBeInTheDocument()
  })
})

describe('links to the Jira issue, and what a new issue receives (review-fixes-6 items 6 and 9)', () => {
  const DESCRIPTION_NOTE = /A new Jira issue also gets the requirement, the steps of the execution in words and a link to this page in its description\./

  it('before Create, says what goes into the description of a new issue (and not for an existing one)', async () => {
    await openReview(fixtures())
    await userEvent.click(saveButtons()[0]!)
    await userEvent.click(within(dialog()).getByRole('radio', { name: 'An existing Jira issue' }))
    expect(dialog()).not.toHaveTextContent(DESCRIPTION_NOTE)
    await userEvent.click(within(dialog()).getByRole('radio', { name: 'A new Jira issue' }))
    expect(dialog()).toHaveTextContent(DESCRIPTION_NOTE)
  })

  it('after Save as test, and on each regression row with an issue, Open Jira issue opens it', async () => {
    const base = fixtures()
    const opened: string[] = []
    await openReview({ ...base, openIssue: async (key) => void opened.push(key) })
    const rows = screen.getByRole('region', { name: 'Regression tests' })
    for (const key of ['CP-1', 'CP-2', 'CP-3', 'CP-4']) expect(within(rows).getByRole('button', { name: `Open Jira issue ${key}` })).toBeInTheDocument()
    await userEvent.click(within(rows).getByRole('button', { name: 'Open Jira issue CP-3' }))
    expect(opened).toEqual(['CP-3'])

    await userEvent.click(saveButtons()[0]!)
    const d = dialog()
    await userEvent.click(within(d).getByRole('radio', { name: 'A new Jira issue' }))
    await userEvent.selectOptions(await within(d).findByRole('combobox', { name: 'Project' }), 'Checkout platform (CP)')
    await userEvent.selectOptions(await within(d).findByRole('combobox', { name: 'Issue type' }), 'Bug')
    await userEvent.click(within(d).getByRole('button', { name: 'Save the test' }))
    const note = await screen.findByText(/Saved, and Jira issue (CP-\d+) was created for it\./)
    const key = note.textContent!.match(/CP-\d+/)![0]
    const link = within(note.parentElement!).getByRole('button', { name: `Open Jira issue ${key}` })
    await userEvent.click(link)
    expect(opened).toEqual(['CP-3', key])
  })

  it('a test kept in Confluence only has no Jira link', async () => {
    await openReview(fixtures())
    await userEvent.click(saveButtons()[0]!)
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Save the test' }))
    const note = await screen.findByText('Saved in Confluence.')
    expect(within(note.parentElement!).queryByRole('button', { name: /^Open Jira issue/ })).not.toBeInTheDocument()
  })
})
