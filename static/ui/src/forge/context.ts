/**
 * The Forge side of boot: read `view.getContext()` and decide which surface to show.
 * `@forge/bridge` throws when it is imported outside an Atlassian product (it looks for the
 * bridge at import time), so it is only ever loaded with a dynamic import inside a try.
 */
export type SurfaceId = 'home' | 'macro' | 'jira'

/** The slice of `FullContext` this app reads. */
export interface ForgeContext {
  moduleKey: string
  extension: Record<string, any>
  accountId?: string
  siteUrl?: string
  locale?: string
}

const BY_TYPE: Record<string, SurfaceId> = {
  'confluence:globalPage': 'home',
  macro: 'macro',
  'jira:issuePanel': 'jira',
}

/** Module keys from manifest.yml, used when the extension type is absent. */
const BY_KEY: Record<string, SurfaceId> = {
  'counterplay-home': 'home',
  'counterplay-review': 'macro',
  'counterplay-regressions': 'jira',
  // T-207: the byline chip opens the macro's review card in a popup, for the page in extension.content.id.
  'counterplay-byline': 'macro',
}

export function surfaceFromContext(ctx: ForgeContext): SurfaceId | null {
  const type = ctx.extension?.type
  if (typeof type === 'string' && BY_TYPE[type]) return BY_TYPE[type]!
  return BY_KEY[ctx.moduleKey] ?? null
}

/** Page id of a macro, or the design page a Jira panel was opened from. */
export function pageIdFromContext(ctx: ForgeContext): string | undefined {
  const id = ctx.extension?.content?.id
  return typeof id === 'string' ? id : undefined
}

/** True while the macro's page is in the editor. */
export const editingFromContext = (ctx: ForgeContext): boolean => ctx.extension?.isEditing === true

export function issueKeyFromContext(ctx: ForgeContext): string | undefined {
  const key = ctx.extension?.issue?.key
  return typeof key === 'string' ? key : undefined
}

/** Resolves to the context inside Forge and to null anywhere else. Never throws. */
export async function loadForgeContext(): Promise<ForgeContext | null> {
  // Forge always runs Custom UI in an iframe; a top-level page has no host to answer, so do not wait for one.
  if (typeof window !== 'undefined' && window.parent === window) return null
  try {
    const { view } = await import('@forge/bridge')
    return (await view.getContext()) as ForgeContext
  } catch {
    return null
  }
}

/** Atlassian design tokens: Forge applies the host theme, anywhere else follow the system. */
export async function enableTheme(inForge: boolean): Promise<void> {
  try {
    if (inForge) {
      const { view } = await import('@forge/bridge')
      await view.theme.enable()
      return
    }
  } catch {
    // fall through to the local theme
  }
  try {
    const { setGlobalTheme } = await import('@atlaskit/tokens/set-global-theme')
    await setGlobalTheme({ light: 'light', dark: 'dark', colorMode: 'auto', spacing: 'spacing', typography: 'typography' })
  } catch {
    // The CSS fallbacks in styles.css still give a readable light theme; never block start-up on the theme.
  }
}
