// 模型來源與功能路由（照抄 ElondiaRPG 的 stores/settings.ts，只留 AI 服務的部分）。
// API key 只存在這個瀏覽器的 localStorage，請求直接從瀏覽器送到各服務。

import type { StoryPrefs } from '@/components/ui/StoryPrefFields.vue'
import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { clampScanDepth } from '@engine/world/lore'
import { PROVIDERS, type ProviderConfig, type ProviderId } from '@/services/ai/providerInfo'

const KEY = 'lustincity.settings'

/** 會呼叫 AI 的功能：引擎的任務（engine/src/prompts/types.ts 的 TaskId），加上生圖提示詞預處理 */
export type AiFeature = 'narration' | 'intent' | 'extraction' | 'summarization' | 'crowd' | 'tags' | 'tagsAdult'

export const AI_FEATURES: { id: AiFeature; name: string; desc: string; prose: boolean }[] = [
  { id: 'narration', name: '敘事正文', desc: '依引擎的判定摘要寫出每一輪的正文（串流顯示）', prose: true },
  { id: 'intent', name: '意圖解析', desc: '把玩家輸入轉成引擎指令（只回傳 JSON），可以用便宜快速的模型', prose: false },
  { id: 'extraction', name: '記憶萃取', desc: '讀正文，萃取一句話摘要、人物、新事實與新角色（JSON），寫進回合紀要', prose: false },
  { id: 'summarization', name: '章節摘要', desc: '每隔一段時間把回合紀要壓縮成章節摘要，並整理人物筆記（JSON），可以用便宜的模型', prose: false },
  { id: 'crowd', name: '社群與聊天室', desc: '寫貼文、留言、聊天室（JSON），可以用便宜的模型', prose: false },
  { id: 'tags', name: '插圖提示詞預處理', desc: '生成形象圖前改寫描述、替正文插圖寫分鏡與分級', prose: false },
  { id: 'tagsAdult', name: '插圖預處理（成人場景）', desc: '親密場景、成人類別的貼文與照片，或分鏡標成成人的插圖，改用這個來源寫分鏡', prose: false },
]

/** 模型來源：一組服務、key 與模型。每個來源對各服務各自保存設定，切換服務不會弄丟 key。 */
export interface ModelSource {
  name: string
  provider: ProviderId
  configs: Record<ProviderId, ProviderConfig>
}

export const SOURCE_COUNT = 3
export const SOURCE_MAX = 8

interface SavedSettings {
  sources: ModelSource[]
  /** 各功能使用哪一個來源（索引） */
  routes: Record<AiFeature, number>
  /** 正文字體大小（px） */
  fontSize: number
  /** 世界書掃描最近幾輪正文；null＝用世界包的預設 */
  scanDepth: number | null
  /** 點地圖移動時寫一段抵達的正文（呼叫 AI）；預設關：由系統直接記錄抵達 */
  travelNarration: boolean
  /** 按「上班」等安靜的按鈕時也寫一段正文（呼叫 AI）；預設關：由系統直接記錄 */
  workNarration: boolean
  /** 聊天室由 AI 寫；關掉時用通用的句子 */
  liveChatAi: boolean
  /** 試驗中（ADR 0069；只在檢視對話框）：萃取分三組送 */
  extractionGroups: boolean
  /** 試驗中（ADR 0069）：記完再對一次，提醒可能漏掉的 */
  extractionAudit: boolean
  /** 照常過幾天：撞在一起時上次選的哪一類優先 */
  routineFirst: string
  /** 故事偏好上次用的（開新局帶入）；沒改過是 null */
  storyPrefs: StoryPrefs | null
}

function defaultConfigs(): Record<ProviderId, ProviderConfig> {
  return Object.fromEntries(
    PROVIDERS.map((p) => [p.id, { apiKey: '', model: p.defaultModel, ...(p.presets ? { baseURL: p.presets[0]!.baseURL } : {}) }]),
  ) as Record<ProviderId, ProviderConfig>
}

function defaultRoutes(): Record<AiFeature, number> {
  return Object.fromEntries(AI_FEATURES.map((f) => [f.id, 0])) as Record<AiFeature, number>
}

function cloneSource(s: ModelSource, name: string): ModelSource {
  return { name, provider: s.provider, configs: JSON.parse(JSON.stringify(s.configs)) as Record<ProviderId, ProviderConfig> }
}

function defaults(): SavedSettings {
  const first: ModelSource = { name: '來源 1', provider: 'anthropic', configs: defaultConfigs() }
  return {
    sources: [first, cloneSource(first, '來源 2'), cloneSource(first, '來源 3')],
    routes: defaultRoutes(),
    fontSize: 17,
    scanDepth: null,
    travelNarration: false,
    workNarration: false,
    liveChatAi: true,
    extractionGroups: false,
    extractionAudit: false,
    routineFirst: '',
    storyPrefs: null,
  }
}

function load(): SavedSettings {
  const base = defaults()
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return base
    const saved = JSON.parse(raw) as Partial<SavedSettings>
    let sources = Array.isArray(saved.sources) && saved.sources.length ? saved.sources : base.sources
    sources = sources.slice(0, SOURCE_MAX).map((s, i) => ({
      name: typeof s.name === 'string' ? s.name : `來源 ${i + 1}`,
      provider: PROVIDERS.some((p) => p.id === s.provider) ? s.provider : 'anthropic',
      configs: { ...defaultConfigs(), ...s.configs },
    }))
    const routes = { ...defaultRoutes(), ...saved.routes }
    // 舊設定沒有的路由：章節摘要、社群與聊天室沿用記憶萃取的來源，成人場景的預處理沿用一般的
    if (saved.routes?.summarization === undefined) routes.summarization = routes.extraction
    if (saved.routes?.crowd === undefined) routes.crowd = routes.extraction
    if (saved.routes?.tagsAdult === undefined) routes.tagsAdult = routes.tags
    for (const k of Object.keys(routes) as AiFeature[]) if (!(routes[k] >= 0 && routes[k] < sources.length)) routes[k] = 0
    const scanDepth = typeof saved.scanDepth === 'number' ? clampScanDepth(saved.scanDepth) : null
    return { ...base, ...saved, sources, routes, scanDepth, travelNarration: saved.travelNarration === true, workNarration: saved.workNarration === true, liveChatAi: saved.liveChatAi !== false, extractionGroups: saved.extractionGroups === true, extractionAudit: saved.extractionAudit === true, routineFirst: typeof saved.routineFirst === 'string' ? saved.routineFirst : '', storyPrefs: saved.storyPrefs && typeof saved.storyPrefs.level === 'string' ? saved.storyPrefs : null }
  } catch {
    return base
  }
}

export const useSettings = defineStore('settings', () => {
  const initial = load()
  const sources = ref(initial.sources)
  const routes = ref(initial.routes)
  const fontSize = ref(initial.fontSize)
  const scanDepth = ref<number | null>(initial.scanDepth)
  const travelNarration = ref(initial.travelNarration)
  const workNarration = ref(initial.workNarration)
  const liveChatAi = ref(initial.liveChatAi)
  const extractionGroups = ref(initial.extractionGroups)
  const extractionAudit = ref(initial.extractionAudit)
  const routineFirst = ref(initial.routineFirst)
  const storyPrefs = ref(initial.storyPrefs)
  function setScanDepth(v: number | null) {
    scanDepth.value = v === null ? null : clampScanDepth(v)
  }

  watch(
    [sources, routes, fontSize, scanDepth, travelNarration, workNarration, liveChatAi, extractionGroups, extractionAudit, routineFirst, storyPrefs],
    () => {
      try {
        localStorage.setItem(KEY, JSON.stringify({ sources: sources.value, routes: routes.value, fontSize: fontSize.value, scanDepth: scanDepth.value, travelNarration: travelNarration.value, workNarration: workNarration.value, liveChatAi: liveChatAi.value, extractionGroups: extractionGroups.value, extractionAudit: extractionAudit.value, routineFirst: routineFirst.value, storyPrefs: storyPrefs.value }))
      } catch {
        // 無痕模式等情況下寫不進去，設定只在本次有效
      }
    },
    { deep: true },
  )

  function sourceReady(i: number): boolean {
    const s = sources.value[i]
    if (!s) return false
    const cfg = s.configs[s.provider]
    const info = PROVIDERS.find((p) => p.id === s.provider)!
    return !!cfg.model && (!!cfg.apiKey || !!info.keyOptional) && (!info.needsBaseURL || !!cfg.baseURL)
  }

  /** 功能使用的來源 */
  function sourceIndex(feature: AiFeature): number {
    return routes.value[feature] ?? 0
  }

  /** 呼叫 AI 用的服務與設定 */
  function sourceFor(feature: AiFeature): { index: number; name: string; provider: ProviderId; config: ProviderConfig } {
    const index = sourceIndex(feature)
    const s = sources.value[index] ?? sources.value[0]!
    return { index, name: s.name, provider: s.provider, config: s.configs[s.provider] }
  }

  /** 功能的來源設定完成了嗎（不指定時：管線的三個任務都能用） */
  const ready = (feature?: AiFeature) =>
    feature ? sourceReady(sourceIndex(feature)) : (['narration', 'intent', 'extraction'] as const).every((f) => sourceReady(sourceIndex(f)))

  function addSource(): number {
    if (sources.value.length >= SOURCE_MAX) return -1
    const names = new Set(sources.value.map((s) => s.name))
    let n = sources.value.length + 1
    while (names.has(`來源 ${n}`)) n++
    sources.value.push(cloneSource(sources.value[0]!, `來源 ${n}`))
    return sources.value.length - 1
  }

  function removeSource(index: number) {
    if (sources.value.length <= 1 || !sources.value[index]) return
    sources.value.splice(index, 1)
    for (const k of Object.keys(routes.value) as AiFeature[]) {
      const r = routes.value[k]
      routes.value[k] = r === index ? 0 : r > index ? r - 1 : r
    }
  }

  function copySource(from: number, to: number) {
    const src = sources.value[from]
    if (!src || !sources.value[to] || from === to) return
    sources.value[to] = cloneSource(src, sources.value[to]!.name)
  }

  return { sources, routes, fontSize, scanDepth, travelNarration, workNarration, liveChatAi, extractionGroups, extractionAudit, routineFirst, storyPrefs, setScanDepth, sourceReady, sourceIndex, sourceFor, ready, addSource, removeSource, copySource }
})
