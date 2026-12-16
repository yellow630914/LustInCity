// 進行中的遊戲：引擎的 Session（狀態 + 世界 + 提示詞組 + AI 路由）、這一輪的串流、存讀檔。
//
// 引擎直接改 session.state（還原時整個換掉），不經過 Vue 的 Proxy（structuredClone 不能處理 Proxy），
// 所以 session 用 markRaw 保存，改完之後把 tick 加一，畫面依 view 重新讀。

import { defineStore } from 'pinia'
import { computed, markRaw, ref, shallowRef } from 'vue'
import { createSession, newGameFromWorld, type Session } from '@engine/pipeline/session'
import { runTurn, type TurnResult, type TurnStage } from '@engine/pipeline/turn'
import type { GameState } from '@engine/core/state'
import { checkAge } from '@engine/core/validate'
import type { TaskId } from '@engine/prompts/types'
import { createUiRouter, type UsageTotal } from '@/services/ai/engineBridge'
import { useGallery, portraitKey, sceneKey } from './gallery'
import { useImageSettings } from './image'
import { usePrompts } from './prompts'
import { useSettings } from './settings'
import { useWorld, WORLD_DEF } from './world'
import { formatGameTime } from '@engine/core/types'
import type { PortraitSubject } from '@/services/image/imageInfo'

const SAVE_INDEX = 'lustincity.saves'
const SAVE_PREFIX = 'lustincity.save.'
export const AUTO_SLOT = 'auto'
/** 送進 prompt 的 context 預算（token） */
export const CONTEXT_BUDGET = 60000

export interface Opening {
  name: string
  age: number
  pronouns: string
  description: string
  locationId: string
  time: number
}

export interface SaveMeta {
  slot: string
  title: string
  savedAt: number
  turn: number
  time: string
  location: string
  gameId: string
}

interface SaveData {
  version: 1
  gameId: string
  state: GameState
}

export interface Pending {
  input: string
  stage: TurnStage
  text: string
  thinking: string
}

function readIndex(): SaveMeta[] {
  try {
    return JSON.parse(localStorage.getItem(SAVE_INDEX) ?? '[]') as SaveMeta[]
  } catch {
    return []
  }
}

const newGameId = () => `g${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`

export const useGame = defineStore('game', () => {
  const session = shallowRef<Session | null>(null)
  const gameId = ref('')
  const tick = ref(0)
  const pending = ref<Pending | null>(null)
  const last = shallowRef<TurnResult | null>(null)
  const error = ref('')
  const warnings = ref<string[]>([])
  const usage = ref<Record<string, UsageTotal>>({})
  const saves = ref<SaveMeta[]>(readIndex())
  /** 上一輪開始前的狀態與輸入（重寫用） */
  let before: { state: GameState; input: string } | null = null
  const canReroll = ref(false)
  let controller: AbortController | null = null

  /** 畫面讀這個：tick 變了就重新取（每次都是新物件，下游的 computed 才會更新） */
  const view = computed(() => {
    void tick.value
    const s = session.value
    return s ? { state: s.state, world: s.world } : null
  })
  const busy = computed(() => !!pending.value)

  function touch() {
    tick.value++
  }

  function makeSession(state?: GameState): Session {
    const world = useWorld().world()
    const ai = createUiRouter(CONTEXT_BUDGET, {
      onUsage: (task: TaskId, u) => {
        const t = (usage.value[task] ??= { input: 0, output: 0, cached: 0 })
        t.input += u.input
        t.output += u.output
        t.cached += u.cached
      },
      onThinking: (task, text) => {
        if (task === 'narration' && pending.value) pending.value.thinking += text
      },
    })
    return markRaw(createSession({ world, prompts: usePrompts().snapshot(), ai, modules: WORLD_DEF.modules, ...(state ? { state } : {}) }))
  }

  /** 世界或提示詞改了：重建 session（狀態保留） */
  function refresh() {
    if (!session.value) return
    session.value = makeSession(session.value.state)
    touch()
  }

  function newGame(o: Opening): string | null {
    const age = checkAge(o.age)
    if (!age.ok) return age.reason ?? '年齡不合格'
    const s = makeSession()
    const world = s.world
    if (!world.locations[o.locationId]) return '找不到開局地點'
    const state = newGameFromWorld({ ...world, start: { ...(world.start ?? { npcIds: [] }), locationId: o.locationId, time: o.time, protagonist: { name: o.name, age: o.age, pronouns: o.pronouns, description: o.description } } })
    s.state = state
    session.value = s
    gameId.value = newGameId()
    last.value = null
    before = null
    canReroll.value = false
    warnings.value = []
    error.value = ''
    usage.value = {}
    touch()
    save(AUTO_SLOT)
    return null
  }

  async function send(input: string, opts: { reroll?: boolean } = {}) {
    const s = session.value
    if (!s || pending.value) return
    error.value = ''
    // 每一輪都用最新的提示詞組（設定畫面改了立刻生效）
    s.prompts = usePrompts().snapshot()
    const snapshot = structuredClone(s.state)
    pending.value = { input, stage: 'intent', text: '', thinking: '' }
    controller = new AbortController()
    try {
      const r = await runTurn(s, input, {
        signal: controller.signal,
        onStage: (stage) => { if (pending.value) pending.value.stage = stage },
        onText: (d) => { if (pending.value) pending.value.text += d },
      })
      last.value = r
      warnings.value = r.warnings
      if (!opts.reroll || !before) before = { state: snapshot, input }
      canReroll.value = true
      touch()
      save(AUTO_SLOT)
      afterTurn(r)
    } catch (e) {
      error.value = controller.signal.aborted ? '已停止，這一輪沒有寫入。' : `這一輪失敗，狀態已還原：${e instanceof Error ? e.message : String(e)}`
      touch()
    } finally {
      pending.value = null
      controller = null
    }
  }

  /** 重寫上一輪：回到上一輪開始前，用同樣的輸入再跑一次 */
  async function reroll() {
    const s = session.value
    if (!s || !before || pending.value) return
    s.state = structuredClone(before.state)
    touch()
    await send(before.input, { reroll: true })
  }

  function stop() {
    controller?.abort()
  }

  // ---- 插圖（18 章） ----

  function npcSubject(id: string): PortraitSubject | undefined {
    const s = session.value
    if (!s) return undefined
    if (id === 'pc') {
      const pc = s.state.protagonist
      return { id, name: pc.name, age: pc.age, role: '主角', appearance: pc.description, outfit: '', personality: '', background: '' }
    }
    const n = s.state.npcs[id]
    const def = s.world.characters[id]
    if (!n && !def) return undefined
    return {
      id,
      name: n?.name ?? def!.name,
      age: n?.age ?? def!.age,
      role: def?.tags?.join('、') ?? '',
      appearance: n?.description || def?.description || '',
      outfit: '',
      personality: (n?.notes ?? []).slice(-3).join('；'),
      background: '',
    }
  }

  async function drawPortrait(id: string) {
    const subject = npcSubject(id)
    if (!subject) return
    await useGallery().generatePortrait(portraitKey(gameId.value, id), subject)
  }

  async function drawScene(versionId: string) {
    const s = session.value
    if (!s) return
    const entry = s.state.narrative.find((n) => n.versionId === versionId)
    const record = s.state.records.find((r) => r.id === entry?.recordId)
    if (!entry) return
    const cast = (record?.characters ?? [])
      .filter((c) => c.role === 'present')
      .map((c) => npcSubject(c.id))
      .filter((x): x is PortraitSubject => !!x)
      .map((x) => ({ name: x.name, age: x.age, appearance: x.appearance }))
    const pc = s.state.protagonist
    cast.unshift({ name: pc.name, age: pc.age, appearance: pc.description })
    await useGallery().generateScene(sceneKey(gameId.value, versionId), {
      location: s.world.locations[record?.location ?? '']?.name ?? record?.location ?? '',
      time: formatGameTime(record?.time ?? s.state.time),
      cast,
      body: entry.body,
    })
  }

  /** 自動生成：新登場的角色畫形象圖、每一輪畫正文插圖（插圖設定的自動生成） */
  function afterTurn(r: TurnResult) {
    const image = useImageSettings()
    const s = session.value
    if (!s) return
    if (image.sceneAuto !== 'off' && image.ready(image.sceneService(false))) {
      const entry = s.state.narrative.at(-1)
      if (entry) void drawScene(entry.versionId)
    }
    if (image.portraitAuto && image.ready()) {
      const created = new Set(
        s.state.events.filter((e) => r.record.ownedEventIds.includes(e.id) && e.type === 'npc_created').map((e) => (e.payload.npc as { id: string }).id),
      )
      for (const id of created) void drawPortrait(id)
    }
  }

  // ---- 存讀檔 ----

  function writeIndex() {
    try {
      localStorage.setItem(SAVE_INDEX, JSON.stringify(saves.value))
    } catch {
      // 容量滿了
    }
  }

  function save(slot: string, title?: string): string | null {
    const s = session.value
    if (!s) return '沒有進行中的遊戲'
    const data: SaveData = { version: 1, gameId: gameId.value, state: s.state }
    try {
      localStorage.setItem(SAVE_PREFIX + slot, JSON.stringify(data))
    } catch (e) {
      return `存檔失敗（瀏覽器的空間可能滿了）：${e instanceof Error ? e.message : String(e)}`
    }
    const meta: SaveMeta = {
      slot,
      title: title ?? saves.value.find((x) => x.slot === slot)?.title ?? (slot === AUTO_SLOT ? '自動存檔' : `存檔 ${slot}`),
      savedAt: Date.now(),
      turn: s.state.turn,
      time: formatGameTime(s.state.time),
      location: s.world.locations[s.state.locationId]?.name ?? s.state.locationId,
      gameId: gameId.value,
    }
    saves.value = [meta, ...saves.value.filter((x) => x.slot !== slot)]
    writeIndex()
    return null
  }

  function load(slot: string): string | null {
    try {
      const raw = localStorage.getItem(SAVE_PREFIX + slot)
      if (!raw) return '找不到這個存檔'
      const data = JSON.parse(raw) as SaveData
      session.value = makeSession(data.state)
      gameId.value = data.gameId
      last.value = null
      before = null
      canReroll.value = false
      warnings.value = []
      error.value = ''
      touch()
      return null
    } catch (e) {
      return `讀檔失敗：${e instanceof Error ? e.message : String(e)}`
    }
  }

  function removeSave(slot: string) {
    const meta = saves.value.find((x) => x.slot === slot)
    localStorage.removeItem(SAVE_PREFIX + slot)
    saves.value = saves.value.filter((x) => x.slot !== slot)
    writeIndex()
    // 沒有別的存檔用到這一局時，順便刪掉圖片
    if (meta && !saves.value.some((x) => x.gameId === meta.gameId) && meta.gameId !== gameId.value) void useGallery().removeGame(meta.gameId)
  }

  function exportSave(slot: string): string | null {
    return localStorage.getItem(SAVE_PREFIX + slot)
  }

  function importSave(text: string, slot: string): string | null {
    try {
      const data = JSON.parse(text) as SaveData
      if (!data?.state?.protagonist) return '這不是魔都迷途的存檔'
      localStorage.setItem(SAVE_PREFIX + slot, JSON.stringify(data))
      const s = makeSession(data.state)
      session.value = s
      gameId.value = data.gameId || newGameId()
      save(slot, '匯入的存檔')
      touch()
      return null
    } catch (e) {
      return `匯入失敗：${e instanceof Error ? e.message : String(e)}`
    }
  }

  function quit() {
    stop()
    session.value = null
    touch()
  }

  const aiReady = computed(() => useSettings().ready())

  return {
    session, gameId, view, busy, pending, last, error, warnings, usage, saves, canReroll, aiReady,
    newGame, send, reroll, stop, refresh, save, load, removeSave, exportSave, importSave, quit, drawPortrait, drawScene, npcSubject, touch,
  }
})
