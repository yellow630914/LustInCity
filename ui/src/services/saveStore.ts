// 存檔的儲存：IndexedDB（資料庫 lustincity-saves）。localStorage 約 5MB 的上限放不下長局的存檔。
//
// - meta：鍵 = slot，值 = SaveMeta；data：鍵 = slot，值 = 存檔的 JSON 字串（存檔當下就 stringify，匯出直接用）。
// - 寫入依呼叫順序排隊；讀取也排在已排隊的寫入之後，剛存完立刻讀得到。
// - 沒有 IndexedDB（或打不開）時退回 localStorage（舊寫法），並 console.warn 一次。
// - 第一次 listSaves 時，把舊的 localStorage 存檔搬進來，全部成功後才刪舊的。

import type { SaveMeta } from '@/stores/game'

const DB = 'lustincity-saves'
const META = 'meta'
const DATA = 'data'
const LS_INDEX = 'lustincity.saves'
const LS_PREFIX = 'lustincity.save.'

let dbPromise: Promise<IDBDatabase | null> | null = null
let warned = false

function fallbackWarn(why: unknown) {
  if (warned) return
  warned = true
  console.warn('[saveStore] IndexedDB 不能用，存檔退回 localStorage：', why)
}

function openDb(): Promise<IDBDatabase | null> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') {
        fallbackWarn('沒有 IndexedDB')
        return resolve(null)
      }
      try {
        const req = indexedDB.open(DB, 1)
        req.onupgradeneeded = () => {
          req.result.createObjectStore(META)
          req.result.createObjectStore(DATA)
        }
        req.onsuccess = () => {
          try { void navigator.storage?.persist?.()?.catch?.(() => {}) } catch { /* 不管 */ }
          resolve(req.result)
        }
        req.onerror = () => {
          fallbackWarn(req.error)
          resolve(null)
        }
        req.onblocked = () => {
          fallbackWarn('資料庫被擋住')
          resolve(null)
        }
      } catch (e) {
        fallbackWarn(e)
        resolve(null)
      }
    })
  }
  return dbPromise
}

// 所有操作（寫、讀、搬家）依序執行
let chain: Promise<unknown> = Promise.resolve()
function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn)
  chain = run.catch(() => {})
  return run
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('存檔資料庫出錯'))
    tx.onabort = () => reject(tx.error ?? new Error('存檔資料庫中止'))
  })
}
function reqDone<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('存檔資料庫出錯'))
  })
}

// ---- localStorage 的舊寫法（退路與搬家來源） ----

function lsIndex(): SaveMeta[] {
  try {
    return JSON.parse(localStorage.getItem(LS_INDEX) ?? '[]') as SaveMeta[]
  } catch {
    return []
  }
}

async function dbPut(db: IDBDatabase, slot: string, json: string, meta: SaveMeta) {
  const tx = db.transaction([META, DATA], 'readwrite')
  tx.objectStore(DATA).put(json, slot)
  tx.objectStore(META).put(meta, slot)
  await txDone(tx)
}

let migrated = false
async function migrate(db: IDBDatabase) {
  if (migrated) return
  const old = lsIndex()
  if (localStorage.getItem(LS_INDEX) === null) {
    migrated = true
    return
  }
  try {
    const keys: string[] = []
    for (const meta of old) {
      const json = localStorage.getItem(LS_PREFIX + meta.slot)
      if (json === null) continue
      // 搬家失敗之後，玩家可能已在 IndexedDB 存了同名的新檔：已有的不比舊的早就跳過，不用舊存檔蓋掉
      const cur = (await reqDone(db.transaction(META).objectStore(META).get(meta.slot))) as SaveMeta | undefined
      if (!cur || cur.savedAt < meta.savedAt) await dbPut(db, meta.slot, json, meta)
      keys.push(LS_PREFIX + meta.slot)
    }
    for (const k of keys) localStorage.removeItem(k)
    localStorage.removeItem(LS_INDEX)
    migrated = true
  } catch (e) {
    console.warn('[saveStore] 舊存檔搬家失敗，下次再試：', e)
  }
}

export function listSaves(): Promise<SaveMeta[]> {
  return enqueue(async () => {
    const db = await openDb()
    if (!db) return lsIndex()
    await migrate(db)
    return (await reqDone(db.transaction(META).objectStore(META).getAll())) as SaveMeta[]
  })
}

export function readSave(slot: string): Promise<string | undefined> {
  return enqueue(async () => {
    const db = await openDb()
    if (!db) return localStorage.getItem(LS_PREFIX + slot) ?? undefined
    await migrate(db)
    return (await reqDone(db.transaction(DATA).objectStore(DATA).get(slot))) as string | undefined
  })
}

export function writeSave(slot: string, json: string, meta: SaveMeta): Promise<void> {
  return enqueue(async () => {
    const db = await openDb()
    if (!db) {
      localStorage.setItem(LS_PREFIX + slot, json)
      localStorage.setItem(LS_INDEX, JSON.stringify([meta, ...lsIndex().filter((m) => m.slot !== slot)]))
      return
    }
    await dbPut(db, slot, json, meta)
  })
}

export function deleteSave(slot: string): Promise<void> {
  return enqueue(async () => {
    const db = await openDb()
    if (!db) {
      localStorage.removeItem(LS_PREFIX + slot)
      localStorage.setItem(LS_INDEX, JSON.stringify(lsIndex().filter((m) => m.slot !== slot)))
      return
    }
    const tx = db.transaction([META, DATA], 'readwrite')
    tx.objectStore(DATA).delete(slot)
    tx.objectStore(META).delete(slot)
    await txDone(tx)
  })
}
