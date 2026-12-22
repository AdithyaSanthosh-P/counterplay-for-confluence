/**
 * Stands in for @forge/bridge in tests (vite.config.ts test.alias). The real package throws when it loads outside Atlassian.
 * A test sets `globalThis.__forgeBridge` to what the host would answer.
 */
type Host = { getContext: () => Promise<unknown>; invoke: (name: string, payload?: unknown) => Promise<unknown> }
const host = (): Host => (globalThis as unknown as { __forgeBridge: Host }).__forgeBridge
export const view = { getContext: () => host().getContext(), theme: { enable: async () => {} } }
export const invoke = (name: string, payload?: unknown) => host().invoke(name, payload)
export const rovo = { isEnabled: async () => false, open: async () => {} }
export const router = { open: async () => {} }
export const requestConfluence = async () => new Response('{}', { status: 404 })
