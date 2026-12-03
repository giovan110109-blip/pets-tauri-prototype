import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ChatFriends, ChatMessage, ChatPage } from './pet-chat'

type History = { page: ChatPage; at: number }
type Snapshot = { directory?: ChatFriends; histories: Record<string, History>; previews: Record<string, ChatMessage>; view?: string; pushCursor?: number }
const MAX_BYTES = 8 * 1024 * 1024

export function createChatDataCache(root: string, getAccountId: () => string | undefined) {
  let account: string | undefined
  let snapshot: Snapshot | undefined

  function get() {
    const id = getAccountId()
    if (id === account) return snapshot
    account = id
    snapshot = undefined
    if (!id || !/^[a-f0-9]{24}$/.test(id)) return
    snapshot = { histories: {}, previews: {} }
    const file = join(root, id + '.json')
    try {
      if (statSync(file).size > MAX_BYTES) return snapshot
      const saved = JSON.parse(readFileSync(file, 'utf8')) as Snapshot
      if (saved.histories && typeof saved.histories === 'object' && !Array.isArray(saved.histories) &&
          Object.values(saved.histories).every((item) => Array.isArray(item?.page?.messages) && Number.isFinite(item.at)) &&
          saved.previews && typeof saved.previews === 'object' && !Array.isArray(saved.previews) &&
          (!saved.directory || Array.isArray(saved.directory.friendships) && Array.isArray(saved.directory.requests))) {
        if (typeof saved.view !== 'string') delete saved.view
        if (!Number.isSafeInteger(saved.pushCursor) || saved.pushCursor! < 0) delete saved.pushCursor
        snapshot = saved
      }
    } catch { /* 首次使用或缓存损坏时重新同步。 */ }
    return snapshot
  }

  function save() {
    const data = get()
    if (!data || !account) return
    const file = join(root, account + '.json')
    const temp = file + '.tmp'
    try {
      const json = JSON.stringify(data)
      if (Buffer.byteLength(json) > MAX_BYTES) return
      mkdirSync(root, { recursive: true, mode: 0o700 })
      writeFileSync(temp, json, { mode: 0o600 })
      renameSync(temp, file)
    } catch { /* 磁盘不可用时继续使用内存中的数据。 */ }
    finally { try { rmSync(temp, { force: true }) } catch { /* 清理失败不影响聊天。 */ } }
  }

  return { get, save }
}
