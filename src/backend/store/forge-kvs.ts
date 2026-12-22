/**
 * KvStore over Forge KVS (@forge/kvs 2.1.4 typings: get, set with keyPolicy, delete, query().where('key',
 * WhereConditions.beginsWith(p)).limit(n).cursor(c).getMany() -> { results, nextCursor }).
 */
import kvs, { WhereConditions } from '@forge/kvs'
import type { KvStore } from './kv'

export const forgeKv: KvStore = {
  get: <T>(key: string) => kvs.get<T>(key),

  async set<T>(key: string, value: T, options?: { failIfExists?: boolean }) {
    if (!options?.failIfExists) {
      await kvs.set(key, value)
      return true
    }
    try {
      await kvs.set(key, value, { keyPolicy: 'FAIL_IF_EXISTS' })
      return true
    } catch (e) {
      // The typings do not name the error code for an existing key, so read the key back instead of guessing it.
      if ((await kvs.get(key)) !== undefined) return false
      throw e
    }
  },

  delete: (key: string) => kvs.delete(key),

  async list<T>(prefix: string, options: { limit?: number; cursor?: string } = {}) {
    let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(Math.min(Math.max(options.limit ?? 100, 1), 100))
    if (options.cursor) q = q.cursor(options.cursor)
    const page = await q.getMany<T>()
    return { items: page.results.map((r) => ({ key: r.key, value: r.value })), ...(page.nextCursor ? { cursor: page.nextCursor } : {}) }
  },
}
