// 旁人的聲音在畫面上的樣子（ADR 0052）：收到一則畫一則、下一頁、失敗的理由，以及還沒存進這一局的路人貼文。
// 只放在介面記憶體裡：收起裝置後留著，換局、讀檔清掉。要寫什麼、寫幾則、存不存都在引擎（pipeline/crowd）。

import { defineStore } from 'pinia'
import { reactive, watch } from 'vue'
import { crowdCard, runCrowd } from '@engine/pipeline/crowd'
import { useDevice } from './device'
import { useGame } from './game'

/** 一份清單最多留幾則 */
const MAX = 200

export interface FeedEntry {
  id: string
  item: any
  /** 引擎的畫面給的（沒了就跟著拿掉）；否則只有介面記著 */
  kept: boolean
  /** 雙欄版面放哪一欄（放進來時決定，之後不換欄） */
  col: 0 | 1
}

export interface Feed {
  entries: FeedEntry[]
  loading: boolean
  /** 沒有照平常寫完的理由（原文） */
  reason: string
  /** 錯誤的原文（除錯紀錄的那一份） */
  detail?: string
  /** 沒寫出來的那一份要法（JSON.stringify(more)）：同一份不自動再要，玩家按「再試一次」才要 */
  failed?: string
  /** 玩家按了停止 */
  halted?: boolean
  /** 停下或失敗前寫出的那幾則存回去了：存回引起的下一份要法也不自動要 */
  held?: boolean
  /** 要過幾次了 */
  asked: number
  /** 這一批開始前清單的高度（算「這一頁的六成」用） */
  pageStart: number
  scroll: number
}

/** 服務回的錯誤或拒答的原文；引擎記的「AI 寫了什麼、有沒有存回」不給玩家看 */
const serviceErrors = (errors?: { detail: string }[]) => errors?.map((e) => e.detail).filter((d) => !/^(讀不出任何一則|沒有存回)：/.test(d)).join('\n')

export const useCrowd = defineStore('crowd', () => {
  const game = useGame()
  const device = useDevice()
  const feeds = reactive(new Map<string, Feed>())
  /** 表單打到一半的值 */
  const forms = reactive(new Map<string, Record<string, unknown>>())
  const running = new Map<AbortController, { key: string; asked: string }>()
  /** 每一份最近一批收尾了沒（存回也做完） */
  const settled = new Map<string, Promise<void>>()

  function feed(key: string): Feed {
    if (!feeds.has(key)) feeds.set(key, { entries: [], loading: false, reason: '', asked: 0, pageStart: 0, scroll: 0 })
    return feeds.get(key)!
  }

  const column = (f: Feed): 0 | 1 => (f.entries.filter((e) => e.col === 0).length <= f.entries.length / 2 ? 0 : 1)

  function add(f: Feed, item: any, id: string = item.id) {
    const had = f.entries.find((e) => e.id === id)
    if (had) return void (had.item = item)
    f.entries.push({ id, item, kept: false, col: column(f) })
    if (f.entries.length > MAX) f.entries.splice(0, f.entries.length - MAX)
  }

  /** 引擎重新給了這一頁：同一個 id 原地換掉，沒有的放最前面（atEnd：放最後，留言用），引擎拿掉的跟著拿掉 */
  function merge(key: string, given: readonly { id: string; keep?: unknown }[], atEnd = false) {
    const f = feed(key)
    const next = new Map(given.map((x) => [x.id, x]))
    // 邊寫邊出時用的是暫時的 id（new:誰:內容）；存回之後換了 id，同一則原地換過去，不留兩份
    for (const x of given as readonly { id: string; who?: unknown; text?: unknown }[]) {
      if (f.entries.some((e) => e.id === x.id)) continue
      const temp = f.entries.find((e) => !next.has(e.id) && e.id.startsWith('new:') && e.item.who === x.who && e.item.text === x.text)
      if (temp) temp.id = x.id
    }
    const had = new Set(f.entries.map((e) => e.id))
    const first = !f.entries.length
    f.entries = f.entries.filter((e) => !e.kept || next.has(e.id))
    for (const e of f.entries) {
      const item = next.get(e.id)
      if (item) Object.assign(e, { item, kept: !item.keep })
    }
    const fresh: FeedEntry[] = []
    let i = 0
    for (const item of given) {
      if (had.has(item.id)) continue
      fresh.push({ id: item.id, item, kept: !item.keep, col: first ? ((i++ % 2) as 0 | 1) : column(f) })
    }
    if (fresh.length) f.entries = atEnd ? [...f.entries, ...fresh].slice(-MAX) : [...fresh, ...f.entries].slice(0, MAX)
  }

  /** 清單照引擎給的順序排（打開時、一批寫完時）：邊寫邊出的接在後面，寫完歸位。引擎沒給的（只有介面記著的）留在原位 */
  function order(key: string, given: readonly { id: string }[]) {
    const f = feed(key)
    const at = new Map(given.map((x, i) => [x.id, i]))
    const sorted = f.entries.filter((e) => at.has(e.id)).sort((a, b) => at.get(a.id)! - at.get(b.id)!)
    let n = 0
    f.entries = f.entries.map((e) => (at.has(e.id) ? sorted[n++]! : e))
  }

  /** auto：不是玩家按的（打開、換頁）；上次沒寫出來的同一份就不再要（INV-121） */
  async function load(key: string, more: { crowd: string; params: Record<string, unknown> }, auto = false) {
    const f = feed(key)
    const s = game.session
    if (!s || f.loading || game.busy) return
    if (auto && f.failed === JSON.stringify(more)) return
    f.reason = ''
    f.detail = ''
    f.halted = f.held = false
    if (!game.aiReady) return void (f.reason = '目前連不上')
    const control = new AbortController()
    const asked = JSON.stringify(more)
    running.set(control, { key, asked })
    let end = () => {}
    settled.set(key, new Promise<void>((r) => (end = r)))
    f.loading = true
    f.asked++
    const gameId = game.gameId
    const params = JSON.parse(JSON.stringify(more.params)) as Record<string, unknown>
    let n = 0
    try {
      const r = await runCrowd(s, more.crowd, params, {
        signal: control.signal,
        onItem: (raw) => {
          if (game.gameId !== gameId) return
          const card = crowdCard(s, more.crowd, raw, params) as any
          // 對話的一行沒有 id
          if (card) add(f, card, card.id ?? `${f.asked}:${n++}`)
        },
      })
      if (game.session !== s) return
      if (r.source !== 'none') game.saved()
      f.held = !!r.items.length && (control.signal.aborted ? !!f.halted : !!r.reason)
      if (control.signal.aborted) return
      f.failed = r.reason ? asked : undefined
      if (r.reason) Object.assign(f, { reason: r.reason, detail: serviceErrors(r.errors) })
    } catch (e) {
      if (control.signal.aborted) return
      f.reason = e instanceof Error ? e.message : String(e)
      f.failed = asked
    } finally {
      f.loading = false
      running.delete(control)
      end()
    }
  }

  const stop = () => running.forEach((_, c) => c.abort())
  /** 停下這一份、等寫好的存完（之後要改它寫的東西時） */
  async function settle(key: string) {
    for (const [c, job] of running) if (job.key === key) c.abort()
    await settled.get(key)
  }
  /** 玩家按停止：停下這一批（寫好的留著），同一份不自動再要 */
  function halt(key: string) {
    for (const [c, job] of running) {
      if (job.key !== key) continue
      Object.assign(feed(key), { failed: job.asked, halted: true })
      c.abort()
    }
  }
  // 切頁、收起裝置、開始一輪：停下還在寫的（收到的留著）。
  // 要在改的當下就停（sync）：晚一步會把新那一頁剛開始的請求一起停掉
  watch([() => device.isOpen, () => device.appId, () => JSON.stringify(device.at), () => game.busy], stop, { flush: 'sync' })
  watch([() => game.gameId, () => game.epoch], () => {
    stop()
    feeds.clear()
    forms.clear()
  })

  return { feed, merge, order, load, halt, settle, forms }
})
