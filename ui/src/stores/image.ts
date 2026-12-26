// 插圖生成的設定：用哪個生圖服務（各自的 key 與參數）、形象插圖的提示詞、生圖提示詞的預處理（內建與自訂的指示）。
// 和模型來源一樣只存在這個瀏覽器的 localStorage。

import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import {
  BUILTIN_PREPROCESSORS, DEFAULT_PORTRAIT_TEMPLATE, LEGACY_PORTRAIT_TEMPLATES, DEFAULT_STYLE, DEFAULT_TAG_INSTRUCTIONS, IMAGE_SERVICES, imageServiceInfo,
  type ImagePreprocessor, type ImageServiceConfig, type ImageServiceId,
} from '@/services/image/imageInfo'
import {
  comfyServer, fetchComfyOptions, newPreset, presetFromLegacy, presetFromWorkflow, presetIssues, sanitizePreset,
  type ComfyMode, type ComfyOptions, type ComfyPreset, type ImportedPreset,
} from '@/services/image/comfy'
import { SCENE_COUNTS, type SceneCount } from '@/services/image/storyboard'

const KEY = 'lustincity.image'

export const SCENE_AUTO = ['off', 'adult', 'all'] as const
export type SceneAuto = (typeof SCENE_AUTO)[number]

interface SavedImageSettings {
  /** 形象插圖用的服務（也是正文插圖沒有另外指定時用的） */
  service: ImageServiceId
  configs: Record<ImageServiceId, ImageServiceConfig>
  /** 各服務用哪一份預處理指示（空字串是不預處理；預處理後直接送出結果，不再套提示詞模板） */
  preprocess: Record<ImageServiceId, string>
  /** 玩家自己建立的預處理指示 */
  preprocessors: ImagePreprocessor[]
  /** 形象插圖的提示詞模板（{name} 等代號） */
  template: string
  /** 畫風（模板的 {style}） */
  style: string
  /** ComfyUI 的設定組合（每個主模一組）與目前用的那一組 */
  comfyPresets: ComfyPreset[]
  comfyActive: string
  /** 正文插圖用哪個服務（空字串是和形象插圖一樣） */
  sceneGeneralService: ImageServiceId | ''
  /** 正文插圖：成人場景改用哪個服務（空字串是和一般的正文插圖一樣） */
  sceneAdultService: ImageServiceId | ''
  /** 成人場景用哪一組 ComfyUI 設定（空字串是和目前用的一樣） */
  sceneAdultPreset: string
  /** 成人場景用哪一份寫法（null 是和那個服務一樣） */
  sceneAdultPreprocess: string | null
  /** 分鏡的規則（空字串是預設） */
  sceneRules: string
  /** 正文插圖的自動生成：關閉、只畫成人場景、每一則寫出正文的日誌 */
  sceneAuto: SceneAuto
  /** 正文插圖交給 AI 自動分段時畫幾張：1 張、依長度、最多 2～4 張（手動分段不看這個） */
  sceneCount: SceneCount
  /** 第一次和 NPC 產生關係（人際關係多了這個人）時，自動畫他的形象圖（他已經有形象圖時不畫） */
  portraitAuto: boolean
}

function defaultConfigs(): Record<ImageServiceId, ImageServiceConfig> {
  return Object.fromEntries(IMAGE_SERVICES.map((s) => [s.id, { apiKey: '', ...s.defaults }])) as Record<ImageServiceId, ImageServiceConfig>
}

function defaults(): SavedImageSettings {
  return {
    service: 'openai',
    configs: defaultConfigs(),
    preprocess: Object.fromEntries(IMAGE_SERVICES.map((s) => [s.id, s.preprocess])) as Record<ImageServiceId, string>,
    preprocessors: [],
    template: DEFAULT_PORTRAIT_TEMPLATE,
    style: DEFAULT_STYLE,
    comfyPresets: [],
    comfyActive: '',
    sceneGeneralService: '',
    sceneAdultService: '',
    sceneAdultPreset: '',
    sceneAdultPreprocess: null,
    sceneRules: '',
    sceneAuto: 'off',
    sceneCount: '1',
    portraitAuto: false,
  }
}

/** 設定組合：舊版只有一份 ComfyUI 工作流程，轉成第一組 */
function loadPresets(saved: Partial<SavedImageSettings> | null, comfy: ImageServiceConfig): { presets: ComfyPreset[]; active: string } {
  const list = Array.isArray(saved?.comfyPresets) ? saved!.comfyPresets.map((p, i) => sanitizePreset(p, `p-${i + 1}`)) : []
  // id 重複時重新編號
  const seen = new Set<string>()
  for (const p of list) {
    while (seen.has(p.id)) p.id = `${p.id}-x`
    seen.add(p.id)
  }
  const presets = list.length ? list : [presetFromLegacy(comfy)]
  const active = presets.some((p) => p.id === saved?.comfyActive) ? saved!.comfyActive! : presets[0]!.id
  return { presets, active }
}

function load(): SavedImageSettings {
  const base = defaults()
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return { ...base, ...presetsOf(loadPresets(null, base.configs.comfyui)) }
    const saved = JSON.parse(raw) as Partial<SavedImageSettings> & LegacyImageSettings
    const configs = defaultConfigs()
    for (const id of Object.keys(configs) as ImageServiceId[]) configs[id] = { ...configs[id], ...saved.configs?.[id] }
    return {
      ...base, ...saved,
      service: IMAGE_SERVICES.some((s) => s.id === saved.service) ? saved.service! : base.service,
      sceneGeneralService: IMAGE_SERVICES.some((s) => s.id === saved.sceneGeneralService) ? saved.sceneGeneralService! : '',
      sceneAdultService: IMAGE_SERVICES.some((s) => s.id === saved.sceneAdultService) ? saved.sceneAdultService! : '',
      sceneAdultPreset: typeof saved.sceneAdultPreset === 'string' ? saved.sceneAdultPreset : '',
      sceneAdultPreprocess: typeof saved.sceneAdultPreprocess === 'string' ? saved.sceneAdultPreprocess : null,
      sceneRules: typeof saved.sceneRules === 'string' ? saved.sceneRules : '',
      sceneAuto: SCENE_AUTO.includes(saved.sceneAuto as SceneAuto) ? saved.sceneAuto! : 'off',
      sceneCount: SCENE_COUNTS.includes(saved.sceneCount as SceneCount) ? saved.sceneCount! : '1',
      portraitAuto: saved.portraitAuto === true,
      // 沒改過的舊預設模板（構圖寫死 upper body）：換成新的預設
      template: typeof saved.template === 'string' && !LEGACY_PORTRAIT_TEMPLATES.includes(saved.template) ? saved.template : base.template,
      configs,
      ...loadPreprocess(saved, base),
      ...presetsOf(loadPresets(saved, configs.comfyui)),
    }
  } catch {
    return { ...base, ...presetsOf(loadPresets(null, base.configs.comfyui)) }
  }
}

/** 舊版：各服務勾選「先轉成 Danbooru 標籤」，指示只有一份（可以修改） */
interface LegacyImageSettings {
  danbooru?: Partial<Record<ImageServiceId, boolean>>
  tagInstructions?: string
}

const OUTPUTS = ['tags', 'text', 'layout'] as const

function sanitizePreprocessor(p: Partial<ImagePreprocessor>, i: number): ImagePreprocessor {
  return {
    id: typeof p.id === 'string' && p.id && !BUILTIN_PREPROCESSORS.some((b) => b.id === p.id) ? p.id : `c-${i + 1}`,
    name: String(p.name || '自訂的預處理').slice(0, 30),
    instructions: String(p.instructions ?? ''),
    output: OUTPUTS.includes(p.output as never) ? p.output! : 'text',
  }
}

/** 預處理的設定：舊版的勾選轉成「Danbooru 標籤」；改過的指示變成一份自訂的 */
function loadPreprocess(saved: Partial<SavedImageSettings> & LegacyImageSettings, base: SavedImageSettings): Pick<SavedImageSettings, 'preprocess' | 'preprocessors'> {
  const preprocessors = (Array.isArray(saved.preprocessors) ? saved.preprocessors : []).map(sanitizePreprocessor)
  const known = (id: string) => !id || BUILTIN_PREPROCESSORS.some((b) => b.id === id) || preprocessors.some((p) => p.id === id)
  if (saved.preprocess) {
    const preprocess = { ...base.preprocess }
    for (const id of Object.keys(preprocess) as ImageServiceId[]) {
      const v = saved.preprocess[id]
      if (typeof v === 'string' && known(v)) preprocess[id] = v
    }
    return { preprocess, preprocessors }
  }
  if (!saved.danbooru) return { preprocess: base.preprocess, preprocessors }
  let tagId = 'danbooru'
  if (saved.tagInstructions && saved.tagInstructions.trim() !== DEFAULT_TAG_INSTRUCTIONS.trim()) {
    tagId = 'c-legacy'
    preprocessors.push({ id: tagId, name: 'Danbooru 標籤（自訂）', instructions: saved.tagInstructions, output: 'tags' })
  }
  const preprocess = { ...base.preprocess }
  for (const id of Object.keys(preprocess) as ImageServiceId[]) {
    if (saved.danbooru[id] !== undefined) preprocess[id] = saved.danbooru[id] ? tagId : ''
  }
  return { preprocess, preprocessors }
}

const presetsOf = (x: { presets: ComfyPreset[]; active: string }) => ({ comfyPresets: x.presets, comfyActive: x.active })

export const useImageSettings = defineStore('image', () => {
  const initial = load()
  const service = ref(initial.service)
  const configs = ref(initial.configs)
  const preprocess = ref(initial.preprocess)
  const preprocessors = ref<ImagePreprocessor[]>(initial.preprocessors)
  const template = ref(initial.template)
  const style = ref(initial.style)
  const comfyPresets = ref<ComfyPreset[]>(initial.comfyPresets)
  const comfyActive = ref(initial.comfyActive)
  const sceneGeneralService = ref<ImageServiceId | ''>(initial.sceneGeneralService)
  const sceneAdultService = ref<ImageServiceId | ''>(initial.sceneAdultService)
  const sceneAdultPreset = ref(initial.sceneAdultPreset)
  const sceneAdultPreprocess = ref<string | null>(initial.sceneAdultPreprocess)
  const sceneRules = ref(initial.sceneRules)
  const sceneAuto = ref<SceneAuto>(initial.sceneAuto)
  const sceneCount = ref<SceneCount>(initial.sceneCount)
  const portraitAuto = ref(initial.portraitAuto)
  /** 從 ComfyUI 讀到的清單（不保存，每次開啟設定時再讀） */
  const comfyOptions = ref<ComfyOptions | null>(null)
  const comfyLoading = ref(false)
  const comfyError = ref<string | null>(null)

  watch([service, configs, preprocess, preprocessors, template, style, comfyPresets, comfyActive, sceneGeneralService, sceneAdultService, sceneAdultPreset, sceneAdultPreprocess, sceneRules, sceneAuto, sceneCount, portraitAuto], () => {
    const data: SavedImageSettings = {
      service: service.value, configs: configs.value, preprocess: preprocess.value, preprocessors: preprocessors.value,
      template: template.value, style: style.value,
      comfyPresets: comfyPresets.value, comfyActive: comfyActive.value, sceneGeneralService: sceneGeneralService.value, sceneAdultService: sceneAdultService.value, sceneAdultPreset: sceneAdultPreset.value, sceneAdultPreprocess: sceneAdultPreprocess.value, sceneRules: sceneRules.value, sceneAuto: sceneAuto.value, sceneCount: sceneCount.value,
      portraitAuto: portraitAuto.value,
    }
    try {
      localStorage.setItem(KEY, JSON.stringify(data))
    } catch {
      // 寫不進去時只在本次有效
    }
  }, { deep: true })

  /** 目前的服務設定 */
  const config = () => configs.value[service.value]
  /** 設定完成了嗎（有網址；需要 key 的服務有 key；ComfyUI 的設定組合選好了模型） */
  function ready(id: ImageServiceId = service.value, use: ComfyPreset = preset()): boolean {
    const info = imageServiceInfo(id)
    const c = configs.value[id]
    return !!c.baseURL && (!!c.apiKey || !!info.keyOptional) && (id !== 'comfyui' || !presetIssues(use).length)
  }

  /** 這個服務出圖的尺寸（ComfyUI 看設定組合）；landscape：場景插圖用橫的（長邊當寬） */
  function sizeFor(id: ImageServiceId = service.value, landscape = false, use: ComfyPreset = preset()): { width: number; height: number } {
    const c = id === 'comfyui' ? use : configs.value[id]
    const [a, b] = [c.width, c.height]
    if (!landscape) return { width: a, height: b }
    // OpenAI 只有固定的幾種尺寸：橫的是 1536 × 1024
    if (id === 'openai') return { width: 1536, height: 1024 }
    return { width: Math.max(a, b), height: Math.min(a, b) }
  }

  /** 這個服務預設的負面提示詞（ComfyUI 看設定組合；OpenAI 沒有） */
  function negativeFor(id: ImageServiceId = service.value): string {
    if (id === 'openai') return ''
    return id === 'comfyui' ? preset().negative : configs.value[id].negative
  }

  /** 正文插圖用哪個服務：沒有另外指定時和形象插圖一樣；成人場景可以再另外指定 */
  function sceneService(adult: boolean): ImageServiceId {
    const general = sceneGeneralService.value || service.value
    return adult && sceneAdultService.value ? sceneAdultService.value : general
  }

  /** 正文插圖的一條路由（ADR 0081）：一般與成人各有生圖服務、ComfyUI 設定組合、寫法；預處理的模型來源在 settings 的 tags、tagsAdult */
  function sceneRoute(adult: boolean): { service: ImageServiceId; preset: ComfyPreset; pre: ImagePreprocessor | undefined } {
    const id = sceneService(adult)
    const own = adult ? comfyPresets.value.find((p) => p.id === sceneAdultPreset.value) : undefined
    const pick = adult ? sceneAdultPreprocess.value : null
    // 選的那一份已經刪掉：照服務的
    const pre = pick === null ? preprocessorFor(id) : pick === '' ? undefined : (allPreprocessors().find((p) => p.id === pick) ?? preprocessorFor(id))
    return { service: id, preset: own ?? preset(), pre }
  }
  const sceneReady = (adult: boolean): boolean => {
    const r = sceneRoute(adult)
    return ready(r.service, r.preset)
  }

  /** 用到的服務（形象插圖、正文插圖、成人場景），不重複 */
  function usedServices(): ImageServiceId[] {
    return [...new Set([service.value, sceneService(false), sceneService(true)])]
  }

  // ---- ComfyUI 的設定組合 ----

  /** 目前用的設定組合 */
  function preset(): ComfyPreset {
    return comfyPresets.value.find((p) => p.id === comfyActive.value) ?? comfyPresets.value[0]!
  }

  function newId(): string {
    let n = comfyPresets.value.length + 1
    while (comfyPresets.value.some((p) => p.id === `p-${n}`)) n++
    return `p-${n}`
  }

  function uniqueName(name: string): string {
    let out = name.trim() || '新的設定'
    for (let i = 2; comfyPresets.value.some((p) => p.name === out); i++) out = `${name.trim() || '新的設定'} ${i}`
    return out
  }

  function addPreset(mode: ComfyMode = 'checkpoint'): ComfyPreset {
    const p = newPreset(newId(), uniqueName('新的設定'), mode)
    comfyPresets.value.push(p)
    comfyActive.value = p.id
    return p
  }

  function duplicatePreset(): ComfyPreset {
    const p = { ...JSON.parse(JSON.stringify(preset())) as ComfyPreset, id: newId() }
    p.name = uniqueName(`${preset().name} 複製`)
    comfyPresets.value.push(p)
    comfyActive.value = p.id
    return p
  }

  /** 刪掉目前這組（至少留一組） */
  function removePreset() {
    if (comfyPresets.value.length <= 1) throw new Error('至少要留一組設定')
    comfyPresets.value = comfyPresets.value.filter((p) => p.id !== comfyActive.value)
    comfyActive.value = comfyPresets.value[0]!.id
  }

  /** 從玩家的工作流程（API 格式）匯入成新的一組 */
  function importPreset(text: string): ImportedPreset & { added: ComfyPreset } {
    const result = presetFromWorkflow(text, comfyOptions.value?.loras ?? [])
    const added = sanitizePreset({ ...result.preset, id: newId(), name: uniqueName(result.name) })
    comfyPresets.value.push(added)
    comfyActive.value = added.id
    return { ...result, added }
  }

  /** 讀取 ComfyUI 上的模型、LoRA、取樣器清單 */
  async function loadComfyOptions() {
    comfyLoading.value = true
    comfyError.value = null
    try {
      comfyOptions.value = await fetchComfyOptions(comfyServer(configs.value.comfyui))
    } catch (e) {
      comfyError.value = e instanceof Error ? e.message : String(e)
    } finally {
      comfyLoading.value = false
    }
  }

  /** 這個服務恢復預設的參數（保留 key；ComfyUI 的設定組合不動） */
  function resetService(id: ImageServiceId) {
    configs.value[id] = { apiKey: configs.value[id].apiKey, ...imageServiceInfo(id).defaults }
  }

  // ---- 生圖提示詞的預處理 ----

  /** 內建的在前，再來是自訂的 */
  function allPreprocessors(): ImagePreprocessor[] {
    return [...BUILTIN_PREPROCESSORS, ...preprocessors.value]
  }

  /** 這個服務用的預處理指示（不預處理時是 undefined） */
  function preprocessorFor(id: ImageServiceId = service.value): ImagePreprocessor | undefined {
    const pick = preprocess.value[id]
    return pick ? allPreprocessors().find((p) => p.id === pick) : undefined
  }

  /** 新增一份自訂的指示；從現有的複製時，原本用那一份的服務改用複製出來的（之後改的才有作用） */
  function addPreprocessor(copyFrom?: ImagePreprocessor): ImagePreprocessor {
    let n = preprocessors.value.length + 1
    while (preprocessors.value.some((p) => p.id === `c-${n}`)) n++
    const p: ImagePreprocessor = {
      id: `c-${n}`,
      name: (copyFrom ? `${copyFrom.name}（自訂）` : '自訂的預處理').slice(0, 30),
      instructions: copyFrom?.instructions ?? '',
      output: copyFrom?.output ?? 'text',
    }
    preprocessors.value.push(p)
    if (copyFrom) {
      for (const s of Object.keys(preprocess.value) as ImageServiceId[]) {
        if (preprocess.value[s] === copyFrom.id) preprocess.value[s] = p.id
      }
    }
    return p
  }

  /** 刪掉自訂的指示；用它的服務改成不預處理 */
  function removePreprocessor(id: string) {
    preprocessors.value = preprocessors.value.filter((p) => p.id !== id)
    for (const s of Object.keys(preprocess.value) as ImageServiceId[]) {
      if (preprocess.value[s] === id) preprocess.value[s] = ''
    }
  }

  return {
    service, configs, preprocess, preprocessors, template, style, config, ready, resetService, sizeFor, negativeFor,
    sceneGeneralService, sceneAdultService, sceneAdultPreset, sceneAdultPreprocess, sceneRules, sceneService, sceneRoute, sceneReady, usedServices, sceneAuto, sceneCount, portraitAuto,
    allPreprocessors, preprocessorFor, addPreprocessor, removePreprocessor,
    comfyPresets, comfyActive, comfyOptions, comfyLoading, comfyError,
    preset, addPreset, duplicatePreset, removePreset, importPreset, loadComfyOptions,
  }
})
