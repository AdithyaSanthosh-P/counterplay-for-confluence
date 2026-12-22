import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { ErrorState, Skeleton, SlowStart, StartupSkeleton } from './components/States'
import { createFixtureData } from './data/fixtureData'
import { createForgeData } from './data/forgeData'
import { SCENARIO_PAGE_IDS, devConfigToSearch, parseDevConfig } from './data/devConfig'
import type { DevConfig } from './data/devConfig'
import type { Capabilities, DataLayer } from './data/types'
import { DevBar } from './dev/DevBar'
import { editingFromContext, enableTheme, issueKeyFromContext, loadForgeContext, pageIdFromContext, surfaceFromContext } from './forge/context'
import type { ForgeContext, SurfaceId } from './forge/context'
import { useAsync } from './hooks'
// Each surface loads on its own, so the Jira panel and the macro card do not wait for the workspace.
const Home = lazy(() => import('./surfaces/Home').then((m) => ({ default: m.Home })))
const JiraPanel = lazy(() => import('./surfaces/JiraPanel').then((m) => ({ default: m.JiraPanel })))
const ReviewMacro = lazy(() => import('./surfaces/ReviewMacro').then((m) => ({ default: m.ReviewMacro })))

export interface AppDeps {
  loadContext: () => Promise<ForgeContext | null>
  /** Fixtures may only stand in for Forge in development or with ?fixtures=1. */
  fixturesAllowed: boolean
  search: string
  delayMs?: number
  /** Builds the Forge data layer; tests substitute their own. */
  createForgeData?: (ctx: ForgeContext) => DataLayer
}

const defaultDeps = (): AppDeps => ({
  loadContext: loadForgeContext,
  fixturesAllowed: import.meta.env.DEV || new URLSearchParams(location.search).has('fixtures'),
  search: location.search,
})

type Boot = { status: 'loading' } | { status: 'forge'; ctx: ForgeContext } | { status: 'outside' }

export function App({ deps: given }: { deps?: AppDeps }) {
  // Built once: a fresh object on every render restarted every effect and memo below it, and the page asked the backend forever.
  const [deps] = useState<AppDeps>(() => given ?? defaultDeps())
  const [boot, setBoot] = useState<Boot>({ status: 'loading' })
  useEffect(() => {
    let live = true
    void deps.loadContext().then(async (ctx) => {
      await enableTheme(ctx !== null)
      if (live) setBoot(ctx ? { status: 'forge', ctx } : { status: 'outside' })
    })
    return () => {
      live = false
    }
  }, [deps])

  // A cold start after an update can take a while: after 5 seconds the startup skeletons say so.
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 5000)
    return () => clearTimeout(t)
  }, [])

  let body: JSX.Element
  if (boot.status === 'loading') body = <StartupSkeleton label="Starting Counterplay" />
  else if (boot.status === 'outside') {
    body = deps.fixturesAllowed ? <Preview deps={deps} /> : <p className="cp-card cp-message">Open Counterplay from Confluence or Jira. It does not run on its own.</p>
  } else body = <InForge ctx={boot.ctx} deps={deps} />
  return <SlowStart.Provider value={slow}>{body}</SlowStart.Provider>
}

function InForge({ ctx, deps }: { ctx: ForgeContext; deps: AppDeps }) {
  const surface = surfaceFromContext(ctx)
  const data = useMemo(() => (deps.createForgeData ?? createForgeData)(ctx), [ctx, deps])
  if (!surface) return <p className="cp-card cp-message">Counterplay does not know this module ({ctx.moduleKey}). Reinstall or update the app.</p>
  return <Surface surface={surface} data={data} pageId={pageIdFromContext(ctx)} issueKey={issueKeyFromContext(ctx)} editing={editingFromContext(ctx)} />
}

function Preview({ deps }: { deps: AppDeps }) {
  const [config, setConfig] = useState<DevConfig>(() => parseDevConfig(deps.search))
  const data = useMemo(() => createFixtureData(config, { delayMs: deps.delayMs }), [config.state, config.scenario, config.admin, deps.delayMs])
  const change = (c: DevConfig) => {
    setConfig(c)
    if (typeof history !== 'undefined') history.replaceState(null, '', devConfigToSearch(c))
  }
  return (
    <>
      <DevBar config={config} onChange={change} />
      <Surface key={`${config.surface}-${config.state}-${config.scenario}`} surface={config.surface} data={data} pageId={SCENARIO_PAGE_IDS[config.scenario]} issueKey="CP-1" partialList={config.state === 'no-permission'} />
    </>
  )
}

function Surface(props: { surface: SurfaceId; data: DataLayer; pageId?: string; issueKey?: string; partialList?: boolean; editing?: boolean }) {
  // The Jira panel uses no capability: it starts without the Rovo and settings probes, which slowed its first load (review-fixes-6 (7)).
  if (props.surface === 'jira') {
    return (
      <Suspense fallback={<Skeleton label="Loading" lines={2} />}>
        <JiraPanel data={props.data} issueKey={props.issueKey} pageId={props.pageId} />
      </Suspense>
    )
  }
  return <WithCapabilities {...props} />
}

function WithCapabilities({ surface, data, pageId, issueKey, partialList, editing }: { surface: SurfaceId; data: DataLayer; pageId?: string; issueKey?: string; partialList?: boolean; editing?: boolean }) {
  const [caps, reload] = useAsync<Capabilities>(() => data.capabilities(), [data])
  if (caps.status === 'loading') return <StartupSkeleton label="Loading" />
  if (caps.status === 'error') return <ErrorState error={caps.error} onRetry={reload} />
  return (
    <Suspense fallback={<Skeleton label="Loading" lines={2} />}>
      <SurfaceBody surface={surface} data={data} pageId={pageId} issueKey={issueKey} partialList={partialList} editing={editing} caps={caps.data} />
    </Suspense>
  )
}

function SurfaceBody({ surface, data, pageId, issueKey, partialList, editing, caps }: { surface: SurfaceId; data: DataLayer; pageId?: string; issueKey?: string; partialList?: boolean; editing?: boolean; caps: Capabilities }) {
  switch (surface) {
    case 'home':
      return <Home data={data} caps={caps} partialList={partialList} />
    case 'macro':
      return <ReviewMacro data={data} caps={caps} pageId={pageId ?? ''} editing={editing} />
    case 'jira':
      return <JiraPanel data={data} issueKey={issueKey} pageId={pageId} />
  }
}
