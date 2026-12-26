// 形象圖與正文插圖（18 章）：照抄 ElondiaRPG 的 stores/portraits.ts 的核心流程（IndexedDB、預處理、排隊出圖、工作狀態），
// 去掉進階工作台與以圖生圖。圖片太大放不進 localStorage，存在 IndexedDB，以「這一局 + 角色 / 正文」為 key。
//
// key：
// - `局:portrait:角色id`：角色目前的形象圖（主角是 pc）
// - `局:scene:正文版本id`：正文插圖

import { defineStore } from 'pinia'
import { ref } from 'vue'
import { cleanPreprocessed, portraitPrompt, preprocessPrompt, type ImageServiceId, type PortraitSubject } from '@/services/image/imageInfo'
import { renderImage, type ImageRequest, type ImageResult } from '@/services/image/imageProviders'
import { sceneSemantic, type SceneCastMember } from '@/services/image/sceneInfo'
import { useImageSettings } from './image'
import { isBusyError, useImageQueue } from './imageQueue'
import { useSettings } from './settings'

const DB = 'lustincity-images'
const STORE = 'images'
const BUSY_RETRY_MS = 8000

export interface ImageRecord {
  blob: Blob
  prompt?: string
  semantic?: string
  service?: string
  seed?: number
  from?: 'generate' | 'upload'
  /** 形象圖生成時用的外貌文字：之後外貌改了，介面提示可以重畫 */
  appearance?: string
  /** 預處理的 AI 回傳的思考過程（服務有回傳才有） */
  thinking?: string
  /** 預處理的 AI 的原始回覆（整理之前；MOSS 的 plan 只在這裡看得到） */
  reply?: string
  time: number
}

export type ImageMeta = Omit<ImageRecord, 'blob'>

export interface ImageJob {
  stage: 'tags' | 'image' | 'error'
  error?: string
  semantic?: string
  tags?: string
  thinking?: string
  reply?: string
}

/** 失敗的一張也看得到過程：工作狀態換成看大圖的資料 */
export const jobMeta = (j: ImageJob): Partial<ImageMeta> => ({ semantic: j.semantic, prompt: j.tags, thinking: j.thinking, reply: j.reply })

let dbPromise: Promise<IDBDatabase> | null = null
function db(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') return reject(new Error('這個瀏覽器不能保存圖片（沒有 IndexedDB）'))
      const req = indexedDB.open(DB, 1)
      req.onupgradeneeded = () => req.result.createObjectStore(STORE)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error ?? new Error('打不開圖片資料庫'))
    })
  }
  return dbPromise
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db()
  return new Promise((resolve, reject) => {
    const req = fn(d.transaction(STORE, mode).objectStore(STORE))
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('圖片資料庫出錯'))
  })
}

const idbGet = <T>(key: string) => tx<T | undefined>('readonly', (s) => s.get(key))
const idbPut = (key: string, value: unknown) => tx('readwrite', (s) => s.put(value, key))
const idbDelete = (key: string) => tx('readwrite', (s) => s.delete(key))
const idbKeys = async (): Promise<string[]> => (await tx<IDBValidKey[]>('readonly', (s) => s.getAllKeys())).map(String)

export const portraitKey = (gameId: string, id: string) => `${gameId}:portrait:${id}`
export const sceneKey = (gameId: string, versionId: string) => `${gameId}:scene:${versionId}`

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(t)
      reject(new DOMException('取消了', 'AbortError'))
    }, { once: true })
  })
}

export const useGallery = defineStore('gallery', () => {
  /** key → 圖片網址（object URL）；null 表示查過了、沒有圖 */
  const urls = ref<Record<string, string | null>>({})
  const records = ref<Record<string, ImageMeta>>({})
  const jobs = ref<Record<string, ImageJob>>({})
  const controllers = new Map<string, AbortController>()

  function show(key: string, rec: ImageRecord | undefined) {
    const old = urls.value[key]
    if (old?.startsWith('blob:')) URL.revokeObjectURL(old)
    urls.value[key] = rec ? URL.createObjectURL(rec.blob) : null
    if (rec) {
      const { blob: _b, ...meta } = rec
      records.value[key] = meta
    } else delete records.value[key]
  }

  /** 讀取一張圖（第一次顯示時） */
  async function load(key: string) {
    if (key in urls.value) return
    urls.value[key] = null
    try {
      show(key, await idbGet<ImageRecord>(key))
    } catch {
      // 讀不到就當作沒有圖
    }
  }

  async function put(key: string, rec: ImageRecord) {
    await idbPut(key, rec)
    show(key, rec)
  }

  async function remove(key: string) {
    await idbDelete(key)
    show(key, undefined)
  }

  async function upload(key: string, file: File) {
    await put(key, { blob: file, from: 'upload', time: Date.now() })
  }

  /** 預處理：請大語言模型依這個服務的指示改寫描述；沒有選預處理時原樣回傳。trace：思考過程與原始回覆，失敗、讀不懂時也先交出來 */
  async function preprocess(semantic: string, service: ImageServiceId, signal: AbortSignal, trace: (t: { thinking?: string; reply?: string }) => void): Promise<string> {
    const image = useImageSettings()
    const pre = image.preprocessorFor(service)
    if (!pre) return semantic
    const settings = useSettings()
    const src = settings.sourceFor('tags')
    if (!settings.sourceReady(src.index)) throw new Error(`「插圖提示詞預處理」的模型來源（${src.name}）還沒設定好`)
    const { completeText } = await import('@/services/ai/providers')
    let thinking = ''
    let text = ''
    try {
      await completeText(src.provider, src.config, preprocessPrompt(semantic, pre.instructions), signal, undefined, (t) => (thinking += t), (t) => (text += t))
    } finally {
      trace({ ...(thinking ? { thinking } : {}), reply: text })
    }
    const out = cleanPreprocessed(text, pre.output, semantic)
    if (!out) throw new Error(`模型沒有回傳預處理的結果（${pre.name}）`)
    return out
  }

  /** 用這個服務出圖：排進這個服務的佇列，一次一張；被拒絕的原因是同時生成太多時，等一下自動重試一次 */
  async function render(service: ImageServiceId, req: ImageRequest, key = ''): Promise<ImageResult> {
    const image = useImageSettings()
    if (!image.ready(service)) throw new Error('插圖生成還沒設定好（⚙️ 設定 → 插圖生成）')
    return useImageQueue().run(service, key, req.signal, async () => {
      const once = () => renderImage(service, image.configs[service], { ...req, ...(service === 'comfyui' ? { comfy: image.preset() } : {}) })
      try {
        return await once()
      } catch (e) {
        if (req.signal?.aborted || !isBusyError(e)) throw e
        await wait(BUSY_RETRY_MS, req.signal)
        return once()
      }
    })
  }

  /** 生成的流程：記下工作狀態、可以取消、出錯時留下訊息 */
  async function withJob<T>(key: string, job: ImageJob, fn: (signal: AbortSignal, step: (patch: Partial<ImageJob>) => void) => Promise<T>): Promise<T | undefined> {
    if (jobs.value[key] && jobs.value[key]!.stage !== 'error') return undefined
    const controller = new AbortController()
    controllers.set(key, controller)
    jobs.value[key] = job
    try {
      const out = await fn(controller.signal, (patch) => { jobs.value[key] = { ...jobs.value[key]!, ...patch } })
      delete jobs.value[key]
      return out
    } catch (e) {
      if (controller.signal.aborted) delete jobs.value[key]
      else jobs.value[key] = { ...jobs.value[key]!, stage: 'error', error: e instanceof Error ? e.message : String(e) }
      return undefined
    } finally {
      controllers.delete(key)
    }
  }

  /** 描述 →（選了預處理時）改寫 → 出圖 → 存成這個 key 的圖 */
  async function generate(key: string, semantic: string, service: ImageServiceId, landscape = false, appearance?: string) {
    const image = useImageSettings()
    let kept: { thinking?: string; reply?: string } = {}
    await withJob(key, { stage: 'tags', semantic }, async (signal, step) => {
      if (!image.ready(service)) throw new Error('插圖生成還沒設定好（⚙️ 設定 → 插圖生成）')
      const prompt = await preprocess(semantic, service, signal, (t) => {
        kept = t
        step(t)
      })
      if (prompt !== semantic) step({ tags: prompt })
      step({ stage: 'image' })
      const out = await render(service, { prompt, signal, ...image.sizeFor(service, landscape) }, key)
      await put(key, {
        blob: out.blob, prompt, ...(prompt !== semantic ? { semantic } : {}), service, ...(out.seed !== undefined ? { seed: out.seed } : {}),
        ...kept, from: 'generate', time: Date.now(), ...(appearance !== undefined ? { appearance } : {}),
      })
    })
  }

  /** 形象圖：角色資料照形象插圖的模板組成描述 */
  async function generatePortrait(key: string, subject: PortraitSubject) {
    const image = useImageSettings()
    await generate(key, portraitPrompt(subject, image.template, image.style), image.service, false, subject.appearance)
  }

  /** 正文插圖：地點、時間、登場角色與正文 */
  async function generateScene(key: string, { adult, ...o }: { location: string; time: string; cast: SceneCastMember[]; body: string; adult?: boolean }) {
    const image = useImageSettings()
    await generate(key, sceneSemantic({ ...o, style: image.style }), image.sceneService(!!adult), true)
  }

  function cancel(key: string) {
    controllers.get(key)?.abort()
  }

  function clearError(key: string) {
    if (jobs.value[key]?.stage === 'error') delete jobs.value[key]
  }

  /** 刪掉一局的所有圖片（刪除存檔時） */
  async function removeGame(gameId: string): Promise<number> {
    const keys = (await idbKeys()).filter((k) => k.startsWith(`${gameId}:`))
    for (const k of keys) {
      await idbDelete(k)
      delete urls.value[k]
    }
    return keys.length
  }

  return { urls, records, jobs, load, put, remove, upload, generate, generatePortrait, generateScene, cancel, clearError, removeGame }
})
