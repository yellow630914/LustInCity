// 形象圖與正文插圖（18 章）：照抄 ElondiaRPG 的 stores/portraits.ts 的核心流程（IndexedDB、預處理、排隊出圖、工作狀態），
// 去掉進階工作台與以圖生圖。圖片太大放不進 localStorage，存在 IndexedDB，以「這一局 + 角色 / 正文」為 key。
//
// key：
// - `局:portrait:角色id`：角色目前的形象圖（主角是 pc）
// - `局:scene:正文版本id`：正文插圖；同一段的第 2 張起是 `…:1`、`…:2`

import { defineStore } from 'pinia'
import { ref } from 'vue'
import { cleanPreprocessed, portraitPrompt, preprocessPrompt, type ImageServiceId, type PortraitSubject } from '@/services/image/imageInfo'
import { novelAIV4, renderImage, type ImageRequest, type ImageResult } from '@/services/image/imageProviders'
import type { Prompt } from '@/services/ai/prompt'
import type { ComfyPreset } from '@/services/image/comfy'
import { bodyRating, composeScene, paragraphsOf, parseScenes, SCENE_MAX, sceneMax, scenePrompt, sceneSemantic, type SceneCount, type SceneInput, type ScenePlan, type SceneRating, type SceneRequest, type SceneSpots, type SegmentPlan } from '@/services/image/storyboard'
import { useImageSettings } from './image'
import { isBusyError, useImageQueue } from './imageQueue'
import { AI_FEATURES, useSettings } from './settings'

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
  /** 寫分鏡、改寫描述的模型來源（名稱） */
  source?: string
  /** 分鏡、插在第幾段之後（從 0 起算）與當時給的資料：同分鏡重畫、改分鏡用 */
  plan?: ScenePlan
  after?: number
  input?: SceneInput
  /** 走成人的路由 */
  adult?: boolean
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
  source?: string
  adult?: boolean
  /** 玩家自己選段落的那一次：改走成人路由時照同樣的段落 */
  spots?: SceneSpots
}

type Trace = Pick<ImageMeta, 'thinking' | 'reply' | 'source'>
type Route = ReturnType<ReturnType<typeof useImageSettings>['sceneRoute']>
interface Board {
  plans: SegmentPlan[]
  /** 整段正文的分級 */
  rating: SceneRating
  adult: boolean
  semantic: string
}

const JSON_COPY = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
const pickTrace = (m: Partial<ImageMeta>): Partial<ImageMeta> => ({ semantic: m.semantic, thinking: m.thinking, reply: m.reply, source: m.source })

/** 先走一般、再改走成人的兩次都留著 */
function joinTraces(list: Trace[]): Trace {
  if (list.length < 2) return { ...list[0] }
  const join = (k: 'thinking' | 'reply') => list.map((t, i) => (t[k] ? `【第 ${i + 1} 次・${t.source}】\n${t[k]}` : '')).filter(Boolean).join('\n\n')
  const thinking = join('thinking')
  return { ...(thinking ? { thinking } : {}), reply: join('reply'), source: list.map((t) => t.source).join(' → ') }
}

/** 失敗的一張也看得到過程：工作狀態換成看大圖的資料 */
export const jobMeta = (j: ImageJob): Partial<ImageMeta> => ({ semantic: j.semantic, prompt: j.tags, thinking: j.thinking, reply: j.reply, source: j.source, adult: j.adult })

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
/** 同一段正文的第 n 張（從 0 起算） */
const slotKey = (key: string, n: number) => (n ? `${key}:${n}` : key)
export const slotKeys = (key: string) => Array.from({ length: SCENE_MAX }, (_, i) => slotKey(key, i))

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

  async function put(key: string, meta: ImageMeta, blob: Blob) {
    const rec: ImageRecord = { ...meta, blob }
    await idbPut(key, rec)
    show(key, rec)
  }

  async function remove(key: string) {
    await idbDelete(key)
    show(key, undefined)
  }

  async function upload(key: string, file: File) {
    await put(key, { from: 'upload', time: Date.now() }, file)
  }

  /** 請預處理用的模型寫一次。trace：思考過程與原始回覆，失敗、讀不懂時也先交出來 */
  async function ask(prompt: Prompt, adult: boolean, signal: AbortSignal, trace: (t: Trace) => void): Promise<string> {
    const settings = useSettings()
    const src = settings.sourceFor(adult ? 'tagsAdult' : 'tags')
    if (!settings.sourceReady(src.index)) throw new Error(`「${AI_FEATURES.find((f) => f.id === (adult ? 'tagsAdult' : 'tags'))!.name}」的模型來源（${src.name}）還沒設定好`)
    const { completeText } = await import('@/services/ai/providers')
    let thinking = ''
    let text = ''
    try {
      await completeText(src.provider, src.config, prompt, signal, undefined, (t) => (thinking += t), (t) => (text += t))
    } finally {
      trace({ ...(thinking ? { thinking } : {}), reply: text, source: src.name })
    }
    return text
  }

  /** 形象圖的預處理：依這個服務的指示改寫描述；沒有選預處理時原樣回傳 */
  async function preprocess(semantic: string, service: ImageServiceId, signal: AbortSignal, trace: (t: Trace) => void): Promise<string> {
    const pre = useImageSettings().preprocessorFor(service)
    if (!pre) return semantic
    const out = cleanPreprocessed(await ask(preprocessPrompt(semantic, pre.instructions), false, signal, trace), pre.output, semantic)
    if (!out) throw new Error(`模型沒有回傳預處理的結果（${pre.name}）`)
    return out
  }

  /** 用這個服務出圖：排進這個服務的佇列，一次一張；被拒絕的原因是同時生成太多時，等一下自動重試一次 */
  async function render(service: ImageServiceId, req: ImageRequest, key = '', preset?: ComfyPreset): Promise<ImageResult> {
    const image = useImageSettings()
    const use = preset ?? image.preset()
    if (!image.ready(service, use)) throw new Error('插圖生成還沒設定好（⚙️ 設定 → 插圖生成）')
    return useImageQueue().run(service, key, req.signal, async () => {
      const once = () => renderImage(service, image.configs[service], { ...req, ...(service === 'comfyui' ? { comfy: use } : {}) })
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

  /** 形象圖：描述 →（選了預處理時）改寫 → 出圖 → 存成這個 key 的圖 */
  async function generate(key: string, semantic: string, service: ImageServiceId, appearance: string) {
    const image = useImageSettings()
    let kept: Trace = {}
    await withJob(key, { stage: 'tags', semantic }, async (signal, step) => {
      if (!image.ready(service)) throw new Error('插圖生成還沒設定好（⚙️ 設定 → 插圖生成）')
      const prompt = await preprocess(semantic, service, signal, (t) => {
        kept = t
        step(t)
      })
      if (prompt !== semantic) step({ tags: prompt })
      step({ stage: 'image' })
      const out = await render(service, { prompt, signal, ...image.sizeFor(service) }, key)
      await put(key, {
        prompt, ...(prompt !== semantic ? { semantic } : {}), service, ...(out.seed !== undefined ? { seed: out.seed } : {}),
        ...kept, from: 'generate', time: Date.now(), appearance,
      }, out.blob)
    })
  }

  /** 形象圖：角色資料照形象插圖的模板組成描述 */
  async function generatePortrait(key: string, subject: PortraitSubject) {
    const image = useImageSettings()
    await generate(key, portraitPrompt(subject, image.template, image.style), image.service, subject.appearance)
  }

  const multiOf = (r: Route) => r.service === 'novelai' && novelAIV4(useImageSettings().configs.novelai.model)

  /**
   * 寫分鏡（ADR 0081）。已經知道是成人場景就走成人的路由；其他先走一般的，分鏡標成成人時整段改走成人的，
   * 兩條的模型來源與寫法不同就用成人的重寫一次。
   */
  async function storyboard(o: Omit<SceneRequest, 'format' | 'multi' | 'rules'>, adult: boolean, signal: AbortSignal, step: (p: Partial<ImageJob>) => void) {
    const image = useImageSettings()
    const settings = useSettings()
    const paragraphs = paragraphsOf(o.input.body)
    const traces: Trace[] = []
    const once = async (hot: boolean): Promise<Board> => {
      const r = image.sceneRoute(hot)
      const format = r.pre!
      const prompt = scenePrompt({ ...o, format, multi: format.output === 'layout' || multiOf(r), rules: image.sceneRules })
      step({ semantic: prompt.user, adult: hot })
      const text = await ask(prompt, hot, signal, (t) => {
        traces.push(t)
        step(joinTraces(traces))
      })
      return { plans: parseScenes(text, o.input.cast, paragraphs.length, o.max, o.spots?.after), rating: bodyRating(text), adult: hot, semantic: prompt.user }
    }
    let out = await once(adult)
    if (!adult && (out.rating !== 'general' || out.plans.some((p) => p.plan.rating !== 'general'))) {
      const next = image.sceneRoute(true)
      const same = settings.sourceFor('tags').index === settings.sourceFor('tagsAdult').index && next.pre?.id === image.sceneRoute(false).pre?.id
      // 成人的路由不預處理：沒有分鏡可寫，用這一份
      out = same || !next.pre ? { ...out, adult: true } : await once(true)
      step({ adult: true })
    }
    return { ...out, trace: joinTraces(traces) }
  }

  /** 照一份分鏡出一張圖 */
  async function drawPlan(key: string, seg: SegmentPlan, input: SceneInput, adult: boolean, extra: Partial<ImageMeta>) {
    const image = useImageSettings()
    const r = image.sceneRoute(adult)
    const { prompt, characters } = composeScene(seg.plan, r.pre?.output ?? 'text', multiOf(r), image.style)
    const shown = characters ? [prompt, ...characters.map((c) => `角色：${c.prompt}`)].join('\n') : prompt
    return withJob(key, { stage: 'image', tags: shown, adult, ...pickTrace(extra) }, async (signal) => {
      const out = await render(r.service, { prompt, ...(characters ? { characters } : {}), signal, ...image.sizeFor(r.service, true, r.preset) }, key, r.preset)
      // 分鏡與描述可能來自畫面上的狀態（reactive），存進 IndexedDB 前要換成一般物件
      await put(key, JSON_COPY({ ...pickTrace(extra), prompt: shown, service: r.service, ...(out.seed !== undefined ? { seed: out.seed } : {}), from: 'generate', time: Date.now(), plan: seg.plan, after: seg.after, input, adult }), out.blob)
      return true
    })
  }

  /** 正文插圖（貼文、照片也走這裡，只畫一張）：分鏡 → 每張各自出圖。服務不預處理時沒有分鏡，描述直接送出 */
  async function generateScene(key: string, { adult = false, max = '1', ...input }: SceneInput & { adult?: boolean; max?: SceneCount }) {
    const image = useImageSettings()
    if (busy(key)) return
    const route = image.sceneRoute(adult)
    let drawn: string[] = []
    if (!route.pre) {
      const prompt = sceneSemantic(input, image.style)
      const ok = await withJob(key, { stage: 'image', tags: prompt, adult }, async (signal) => {
        const out = await render(route.service, { prompt, signal, ...image.sizeFor(route.service, true, route.preset) }, key, route.preset)
        await put(key, { prompt, service: route.service, ...(out.seed !== undefined ? { seed: out.seed } : {}), from: 'generate', time: Date.now(), adult }, out.blob)
        return true
      })
      if (ok) drawn = [key]
    } else {
      const board = await withJob(key, { stage: 'tags' }, async (signal, step) => {
        if (!image.ready(route.service, route.preset)) throw new Error('插圖生成還沒設定好（⚙️ 設定 → 插圖生成）')
        return storyboard({ input, max: sceneMax(max, paragraphsOf(input.body)) }, adult, signal, step)
      })
      if (!board) return
      const done = await Promise.all(board.plans.map((seg, i) => drawPlan(slotKey(key, i), seg, input, board.adult, { semantic: board.semantic, ...board.trace })))
      drawn = board.plans.map((_, i) => slotKey(key, i))
      if (!done.some(Boolean)) return
    }
    // 上一次畫得比較多：多出來的那幾張拿掉
    if (drawn.length) for (const k of slotKeys(key)) if (!drawn.includes(k) && urls.value[k]) await remove(k)
  }

  /** 已經有插圖的段落 → 圖；沒記位置的算在最後一段 */
  function spotsOf(key: string, count: number): Map<number, string> {
    const m = new Map<number, string>()
    for (const k of slotKeys(key)) if (urls.value[k]) m.set(Math.min(records.value[k]?.after ?? count - 1, count - 1), k)
    return m
  }

  /**
   * 玩家自己選段落（ADR 0083）：after 是要有插圖的段落。已經有圖、沒寫要求的留著；寫了要求的照著重畫；沒選的刪掉。
   * 回傳 AI 沒有畫出來的段落
   */
  async function generateSpots(key: string, input: SceneInput, spots: SceneSpots, adult = false): Promise<number[]> {
    const image = useImageSettings()
    if (busy(key)) return []
    const have = spotsOf(key, paragraphsOf(input.body).length)
    const notes = Object.fromEntries(Object.entries(spots.notes ?? {}).filter(([, n]) => n.trim()))
    const after = [...new Set(spots.after)].sort((a, b) => a - b).slice(0, SCENE_MAX)
    const todo = after.filter((a) => !have.has(a) || notes[a])
    const kept = after.filter((a) => !todo.includes(a))
    for (const [a, k] of have) if (!after.includes(a)) await remove(k)
    if (!todo.length) return []
    // 重畫的用原本那一格；新的用空的
    const used = new Set(after.flatMap((a) => have.get(a) ?? []))
    const free = slotKeys(key).filter((k) => !used.has(k))
    const slots = new Map(todo.map((a) => [a, have.get(a) ?? free.shift()!]))
    const asked: SceneSpots = { after: todo, notes, kept }
    const first = slots.get(todo[0]!)!
    const route = image.sceneRoute(adult)
    if (!route.pre) {
      await Promise.all(todo.map((a) => {
        const prompt = sceneSemantic(input, image.style, { after: a, note: notes[a] })
        const k = slots.get(a)!
        return withJob(k, { stage: 'image', tags: prompt, adult }, async (signal) => {
          const out = await render(route.service, { prompt, signal, ...image.sizeFor(route.service, true, route.preset) }, k, route.preset)
          await put(k, { prompt, service: route.service, ...(out.seed !== undefined ? { seed: out.seed } : {}), from: 'generate', time: Date.now(), after: a, adult }, out.blob)
        })
      }))
      return []
    }
    const board = await withJob(first, { stage: 'tags', spots: { after, notes } }, async (signal, step) => {
      if (!image.ready(route.service, route.preset)) throw new Error('插圖生成還沒設定好（⚙️ 設定 → 插圖生成）')
      return storyboard({ input, max: todo.length, spots: asked }, adult, signal, step)
    })
    if (!board) return []
    await Promise.all(board.plans.map((seg) => drawPlan(slots.get(seg.after)!, seg, input, board.adult, { semantic: board.semantic, ...board.trace })))
    return todo.filter((a) => !board.plans.some((p) => p.after === a))
  }

  /** 同一份分鏡（沒有分鏡的用同一份提示詞）再畫一次：不呼叫預處理的 AI，用現在的生圖設定 */
  async function redraw(key: string) {
    const image = useImageSettings()
    const rec = records.value[key]
    if (!rec || busy(key)) return
    if (rec.plan && rec.input) return void (await drawPlan(key, { plan: rec.plan, after: rec.after ?? 0 }, rec.input, !!rec.adult, rec))
    if (!rec.prompt) return
    const portrait = key.includes(':portrait:')
    const service = (rec.service as ImageServiceId | undefined) ?? image.service
    const preset = portrait ? image.preset() : image.sceneRoute(!!rec.adult).preset
    await withJob(key, { stage: 'image', tags: rec.prompt, ...pickTrace(rec) }, async (signal) => {
      const out = await render(service, { prompt: rec.prompt!, signal, ...image.sizeFor(service, !portrait, preset) }, key, preset)
      await put(key, JSON_COPY({ ...rec, seed: out.seed, time: Date.now() }), out.blob)
    })
  }

  /** 改分鏡：照玩家的一句話改寫這一張的分鏡再畫；失敗時留著原本的圖 */
  async function revise(key: string, note: string) {
    const rec = records.value[key]
    if (!rec?.plan || !rec.input || !note.trim() || busy(key)) return
    const { plan, input } = rec
    const after = rec.after ?? 0
    const board = await withJob(key, { stage: 'tags' }, (signal, step) => {
      if (!useImageSettings().sceneRoute(!!rec.adult).pre) throw new Error('這條路由現在設定成不預處理，沒有 AI 可以改分鏡')
      return storyboard({ input, max: 1, revise: { plan, after, note } }, !!rec.adult, signal, step)
    })
    if (board) await drawPlan(key, { plan: board.plans[0]!.plan, after }, input, board.adult, { semantic: board.semantic, ...board.trace })
  }

  /** 這段正文正在畫（分鏡或任何一張） */
  const busy = (key: string) => slotKeys(key).some((k) => jobs.value[k] && jobs.value[k]!.stage !== 'error')

  /** 讀一段正文的所有插圖 */
  async function loadScene(key: string) {
    if (key in urls.value) return
    await load(key)
    try {
      for (const k of await tx<IDBValidKey[]>('readonly', (s) => s.getAllKeys(IDBKeyRange.bound(`${key}:`, `${key}:\uffff`)))) await load(String(k))
    } catch {
      // 讀不到就當作沒有圖
    }
  }

  async function removeScene(key: string) {
    for (const k of slotKeys(key)) if (urls.value[k]) await remove(k)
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

  return { urls, records, jobs, busy, load, loadScene, remove, removeScene, upload, generatePortrait, generateScene, generateSpots, spotsOf, redraw, revise, cancel, clearError, removeGame }
})
