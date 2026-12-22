/** An in-memory KvStore for tests. Values are stored as JSON, as KVS stores them, so no object is shared. */
import type { KvStore } from './kv'

export class MemoryKv implements KvStore {
  private readonly data = new Map<string, string>()

  async get<T>(key: string): Promise<T | undefined> {
    const raw = this.data.get(key)
    return raw === undefined ? undefined : (JSON.parse(raw) as T)
  }

  async set<T>(key: string, value: T, options?: { failIfExists?: boolean }): Promise<boolean> {
    if (options?.failIfExists && this.data.has(key)) return false
    this.data.set(key, JSON.stringify(value))
    return true
  }

  async delete(key: string): Promise<void> {
    this.data.delete(key)
  }

  async list<T>(prefix: string, options: { limit?: number; cursor?: string } = {}) {
    const limit = Math.min(Math.max(options.limit ?? 100, 1), 100)
    const matching = [...this.data.keys()].filter((k) => k.startsWith(prefix) && (options.cursor === undefined || k > options.cursor)).sort()
    const page = matching.slice(0, limit)
    const items = page.map((key) => ({ key, value: JSON.parse(this.data.get(key)!) as T }))
    return matching.length > limit ? { items, cursor: page[page.length - 1] } : { items }
  }

  size(): number {
    return this.data.size
  }
}
