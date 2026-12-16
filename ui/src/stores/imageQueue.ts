// 生圖的佇列（玩家回報：批量補生圖時提示目前有任務，只能人工等前一張畫完再按；docs/PORTRAITS.md 第 8 節）。
// 每個生圖服務一條佇列，一次只送一張（NovelAI 一個帳號同時只能畫一張，ComfyUI 本來就排隊）：
// 形象圖的生成、微調、進階工作台與日誌插圖都經過 portraits.ts 的 render 排進來。
// 卡片上看得到前面還有幾張；按取消（中止）時排隊中的直接拿掉；一張出錯不擋後面的。

import { defineStore } from 'pinia'
import { ref } from 'vue'

interface Entry {
  key: string
  start: () => void
}

/** 被拒絕的原因是「同時生成太多」：等一下自動重試一次 */
export function isBusyError(e: unknown): boolean {
  const m = e instanceof Error ? e.message : String(e)
  return /\b429\b|concurrent|too many requests|already generating|locked|當前有任務|当前有任务|正在生成/i.test(m)
}

/** 排隊中的說明：前面還有幾張 */
export function queueText(ahead: number): string {
  return ahead > 0 ? `排隊中（前面還有 ${ahead} 張）…` : '排隊中…'
}

const abortError = () => new DOMException('取消了', 'AbortError')

export const useImageQueue = defineStore('imageQueue', () => {
  /** 服務 → 排隊中的 key（依序；畫面用） */
  const waiting = ref<Record<string, string[]>>({})
  /** 服務 → 正在畫的 key */
  const running = ref<Record<string, string | undefined>>({})
  const lines = new Map<string, Entry[]>()

  function sync(service: string) {
    waiting.value[service] = (lines.get(service) ?? []).map((e) => e.key)
  }

  function pump(service: string) {
    if (running.value[service] !== undefined) return
    const next = lines.get(service)?.shift()
    sync(service)
    if (!next) return
    running.value[service] = next.key
    next.start()
  }

  /**
   * 排進這個服務的佇列，輪到時執行 fn。key 是工作的 key（形象圖、日誌插圖），畫面據此寫出前面還有幾張；
   * signal 中止時：還在排隊就拿掉，已經在畫就交給 fn 自己處理
   */
  async function run<T>(service: string, key: string, signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T> {
    if (signal?.aborted) throw abortError()
    await new Promise<void>((resolve, reject) => {
      const line = lines.get(service) ?? []
      lines.set(service, line)
      const onAbort = () => {
        const i = line.indexOf(entry)
        if (i >= 0) line.splice(i, 1)
        sync(service)
        reject(abortError())
      }
      const entry: Entry = {
        key,
        start: () => {
          signal?.removeEventListener('abort', onAbort)
          resolve()
        },
      }
      line.push(entry)
      sync(service)
      signal?.addEventListener('abort', onAbort, { once: true })
      pump(service)
    })
    try {
      return await fn()
    } finally {
      running.value[service] = undefined
      pump(service)
    }
  }

  /**
   * 這個工作還在排隊時，前面有幾張（正在畫的那張也算）；沒有在排隊時 undefined。
   * key 也對得上它底下的工作（一則日誌的插圖是 `key#n`）
   */
  function ahead(key: string): number | undefined {
    for (const [service, list] of Object.entries(waiting.value)) {
      const i = list.findIndex((k) => k === key || k.startsWith(`${key}#`))
      if (i >= 0) return i + (running.value[service] !== undefined ? 1 : 0)
    }
    return undefined
  }

  /** 排隊中與正在畫的總張數（設定頁、除錯用） */
  function size(): number {
    return Object.values(waiting.value).reduce((n, l) => n + l.length, 0) + Object.values(running.value).filter((k) => k !== undefined).length
  }

  return { waiting, running, run, ahead, size }
})
