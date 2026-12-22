/**
 * The slice of Forge KVS (@forge/kvs) the backend uses: get, set (optionally failing if the key exists, which is
 * keyPolicy FAIL_IF_EXISTS), delete, and a key-prefix query (WhereConditions.beginsWith) paged by cursor.
 */
export interface KvStore {
  get<T>(key: string): Promise<T | undefined>
  /** Returns false only when failIfExists is set and the key already exists. */
  set<T>(key: string, value: T, options?: { failIfExists?: boolean }): Promise<boolean>
  delete(key: string): Promise<void>
  /** Keys starting with `prefix`, in key order, at most `limit` (1 to 100), after `cursor`. */
  list<T>(prefix: string, options?: { limit?: number; cursor?: string }): Promise<{ items: { key: string; value: T }[]; cursor?: string }>
}

export async function listAll<T>(kv: KvStore, prefix: string): Promise<{ key: string; value: T }[]> {
  const out: { key: string; value: T }[] = []
  let cursor: string | undefined
  do {
    const page = await kv.list<T>(prefix, { limit: 100, cursor })
    out.push(...page.items)
    cursor = page.cursor
  } while (cursor)
  return out
}
