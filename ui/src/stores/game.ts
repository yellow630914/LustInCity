// 進行中的遊戲：引擎的 Session（狀態 + 世界 + 提示詞組 + AI 路由）、這一輪的串流、存讀檔。
//
// 引擎直接改 session.state（還原時整個換掉），不經過 Vue 的 Proxy（structuredClone 不能處理 Proxy），
// 所以 session 用 markRaw 保存，改完之後把 tick 加一，畫面依 view 重新讀。

import { defineStore } from 'pinia'
import { computed, markRaw, ref, shallowRef, watch } from 'vue'
import { createSession, moduleCtx, sceneLabel, sceneOf, locationName, locationOf, newGameFromWorld, personAliases, personName, type Session } from '@engine/pipeline/session'
import type { Seed } from '@engine/modules/common/director/types'
import { answerCommand, recordAgain as engineRecordAgain, runInstant, turnChanges, undoChange } from '@engine/pipeline/changes'
import { auditTurn } from '@engine/pipeline/audit'
import { settleCrowds } from '@engine/pipeline/crowd'
import { rerunSide } from '@engine/pipeline/side'
import { gameSwitches } from '@engine/pipeline/switches'
import { ROUTINE_LABEL, routineClashes, runRoutine, type RoutineResult } from '@engine/pipeline/routine'
import type { SideLine } from '@engine/core/types'
import { canRewind, reextractState, reextractTurn, firstCommands, regenerateTurn, rejudgeTurn, rewindTurn, runTurn, swipeState, switchVersion, turnVersions, typedInput, type TurnCallbacks, type TurnResult, type TurnStage, type TurnVersion } from '@engine/pipeline/turn'
import { availableActions, runAction } from '@engine/pipeline/actions'
import { mapView, runTravel, travelLabel, type MapNodeView } from '@engine/pipeline/map'
import { availablePanels, runStaged, stagedLabel, STAGED_JOINER, type StagedCommand, runQuiet } from '@engine/pipeline/panels'
import { saveGame, switchBranch, type SavedGame } from '@engine/pipeline/timeline'
import { checkAge } from '@engine/core/validate'
import type { TaskId } from '@engine/prompts/types'
import { createUiRouter, type UsageTotal } from '@/services/ai/engineBridge'
import { e2eRouter, e2eScript } from '@/services/ai/e2e'
import { feedDemoModule } from '@/e2e/feedDemo'
import { storyDemoModule } from '@/e2e/storyDemo'
import { clashDemoModule } from '@/e2e/clashDemo'
import { ALL_FIXTURE_MODULES, FIXTURE_MODULES } from '@engine/testing/fixtures'
import { deleteSave, listSaves, readSave, writeSave } from '@/services/saveStore'
import { useGallery, portraitKey, sceneKey } from './gallery'
import { useImageSettings } from './image'
import { usePrompts } from './prompts'
import { useSettings } from './settings'
import { useDevice } from './device'
import { useUi } from './ui'
import { useWorld, WORLD_DEF, type GameWorld } from './world'
import { activeFacts } from '@engine/modules/core/people'
import { formatGameTime } from '@engine/core/types'
import type { ChangeLine, PanelButtonView, PanelView } from '@engine/kernel/types'
import { descriptionOf } from '@engine/modules/core/people'
import type { Drawing as PhotoDrawing } from '@engine/modules/common/photos'
import type { SceneSpots } from '@/services/image/storyboard'
import type { PortraitSubject } from '@/services/image/imageInfo'
import { applyStart, type StartChoice, type StartExtra } from '@engine/world/start'
import type { World } from '@engine/world/types'
import type { BodyPartId } from '@engine/core/state'
import type { StoryPrefs } from '@/components/ui/StoryPrefFields.vue'
import type { ChoiceDraft } from '@engine/kernel/types'
import type { ChoiceAnswer } from '@engine/pipeline/choice'

type StoryState = StoryPrefs & { direction: { id: string; text: string } | null }

export const AUTO_SLOT = 'auto'
/** 送進 prompt 的 context 預算（token） */
export const CONTEXT_BUDGET = 60000

export interface Opening {
  name: string
  age: number
  pronouns: string
  description: string
  /** 開局填的身體部位（只放有填的） */
  parts?: Partial<Record<BodyPartId, string>>
  /** 開局勾的項目（世界資料的 start.options） */
  choices?: StartChoice[]
  /** 玩家自己填的開場與數字（applyStart 的第三個參數） */
  extra?: StartExtra
  /** 開局時改過的「這一局」開關 */
  switches?: Record<string, boolean>
  /** 開局帶入的故事偏好 */
  prefs?: StoryPrefs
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

/** 引擎的部分是 saveGame 的輸出。舊存檔沒有 timeline（version 1）或角色名單（ADR 0073）：讀進來時引擎補上，下次存檔就有 */
// worlds：這一局的完整世界（ADR 0076）
type SaveData = { version: 1 | 2; gameId: string; state: SavedGame['state']; worlds?: GameWorld[] } & Partial<SavedGame>

export interface Pending {
  input: string
  stage: TurnStage
  text: string
  thinking: string
  /** true 表示這一輪會取代最新一段正文（重生成、重新判定） */
  replace: boolean
  /** true 表示再記一次：正文留在原地，只在那一輪底下顯示階段 */
  reextract?: boolean
}

const newGameId = () => `g${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`

const USAGE_KEY = 'lustincity.usage'
function loadUsage(): Record<string, UsageTotal> {
  try {
    const v = JSON.parse(localStorage.getItem(USAGE_KEY) ?? '{}') as Record<string, Partial<UsageTotal>>
    const out: Record<string, UsageTotal> = {}
    for (const [k, u] of Object.entries(v ?? {})) out[k] = { input: Number(u?.input) || 0, output: Number(u?.output) || 0, cached: Number(u?.cached) || 0 }
    return out
  } catch { return {} }
}

type Drawing = PhotoDrawing & { self: boolean; place?: string; at?: number }

export const useGame = defineStore('game', () => {
  const session = shallowRef<Session | null>(null)
  const gameId = ref('')
  /** 這一局自己的完整世界：勾選只影響新遊戲（ADR 0076） */
  const worlds = ref<GameWorld[]>([])
  const tick = ref(0)
  /** 狀態整個換掉的次數（新遊戲、讀檔、切版本、倒回）：裝置的通知據此「全部記成看過」 */
  const epoch = ref(0)
  const pending = ref<Pending | null>(null)
  const last = shallowRef<TurnResult | null>(null)
  /** 面板按鈕排進下一輪的指令（暫時的，不進存檔；送出成功、新遊戲、讀檔、Swipe 時清空） */
  const staged = shallowRef<StagedCommand[]>([])
  const error = ref('')
  const warnings = ref<string[]>([])
  // token 用量累計：範圍是「這個瀏覽器、自上次開新遊戲起」，存在 localStorage，重新整理、離開再讀檔都不歸零；開新遊戲才歸零
  const usage = ref<Record<string, UsageTotal>>(loadUsage())
  watch(usage, (u) => { try { localStorage.setItem(USAGE_KEY, JSON.stringify(u)) } catch { /* 沒有儲存空間就只在這次有效 */ } }, { deep: true })
  const saves = ref<SaveMeta[]>([])
  const savesReady = ref(false)
  let controller: AbortController | null = null
  /** 進行中的那一輪做完（或停好）才會 resolve：讀檔、匯入前先等它 */
  let settled: Promise<void> = Promise.resolve()
  /** 聊天室「再試一次」的停止鈕 */
  let sideControl: AbortController | null = null
  const ui = useUi()

  /** 引擎停下來等玩家挑做法（onChoice）；回答或那一輪結束就收掉 */
  const choice = shallowRef<{ draft: ChoiceDraft; resolve: (a: ChoiceAnswer | null) => void } | null>(null)
  const onChoice = (draft: ChoiceDraft) => new Promise<ChoiceAnswer | null>((resolve) => {
    // 手機版裝置蓋住整個畫面：收起來，挑的卡片在正文那裡
    const device = useDevice()
    if (device.isOpen) device.close()
    choice.value = { draft, resolve }
  })
  function choose(a: ChoiceAnswer | null) {
    const c = choice.value
    choice.value = null
    c?.resolve(a)
  }

  /** 故事偏好（導演模組的查詢；沒有那個模組時是 undefined） */
  const storyPrefs = computed(() => {
    void tick.value
    const s = session.value
    return s ? moduleCtx(s).query<StoryState>('director.prefs') : undefined
  })
  /** 這一局的劇情節點（會劇透）；沒有進行中的遊戲時是 undefined */
  const seeds = computed(() => {
    void tick.value
    const s = session.value
    return s ? moduleCtx(s).query<Seed[]>('director.seeds') : undefined
  })
  /** 改偏好（立刻生效），並記住「上次用的」給下一局 */
  function setStoryPrefs(patch: Partial<StoryPrefs>) {
    const why = instant({ type: 'set_story_pref', params: patch })
    if (why) return ui.notify(why)
    const p = storyPrefs.value
    if (p) useSettings().storyPrefs = { level: p.level, wish: p.wish, avoid: p.avoid, dual: !!p.dual }
  }

  /** 場景側欄（直播聊天室）邊寫邊收到的字；出現的時機由 stores/stage 決定 */
  const side = shallowRef<{ versionId: string; lines: SideLine[] } | null>(null)
  /** 一輪之中畫面要重取場景畫面的時機（正文開始寫時） */
  const mid = ref(0)
  /** 剛跑完的是安靜的一輪（快速播）：結算的每一段一行一行跳 */
  const quietRun = ref('')
  const sideRetrying = ref(false)
  // 讀檔、切版本、倒回、新遊戲：整段直接顯示，不重跳
  watch(epoch, () => { sideControl?.abort(); side.value = null; quietRun.value = '' }, { flush: 'sync' })
  /** 第一則到了：清掉那一版舊的，照新的順序重收 */
  function collect(s: Session, fresh: { done: boolean }) {
    return (line: SideLine) => {
      const versionId = s.state.narrative.at(-1)?.versionId
      if (!versionId) return
      const before = fresh.done && side.value?.versionId === versionId ? side.value.lines : []
      fresh.done = true
      side.value = { versionId, lines: [...before, line] }
    }
  }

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

  function settingsScanDepth() {
    const d = useSettings().scanDepth
    return d !== null ? { scanDepth: d } : {}
  }

  // world：開新遊戲時傳套過開局項目的那一份（模組的初始值在建立 session 時從 world.start 讀）
  // saved：一個存檔的引擎資料，角色用它自己的名單（ADR 0073），完整世界用它自己的（world；ADR 0076），擴充包照目前的勾選
  function makeSession(saved: Partial<SavedGame>, world: World = useWorld().world(worlds.value)): Session {
    const e2e = e2eScript()
    const ai = e2e?.replies ? e2eRouter(CONTEXT_BUDGET) : createUiRouter(CONTEXT_BUDGET, {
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
    return markRaw(createSession({ world, prompts: usePrompts().snapshot(), ai, modules: e2e && e2e.fixtures === 'story' ? [...WORLD_DEF.modules, storyDemoModule] : e2e && e2e.fixtures === 'clash' ? [...WORLD_DEF.modules, clashDemoModule] : e2e && e2e.fixtures === 'feed' ? [...WORLD_DEF.modules, feedDemoModule] : e2e && e2e.fixtures === 'all' ? [...WORLD_DEF.modules, ...ALL_FIXTURE_MODULES] : e2e && e2e.fixtures !== false ? [...WORLD_DEF.modules, ...FIXTURE_MODULES] : WORLD_DEF.modules, state: saved.state, timeline: saved.timeline, characters: saved.characters, options: settingsScanDepth() }))
  }

  /** 存檔用的完整世界；檔案可能被改過，只收看得懂的 */
  function worldsOf(data: SaveData): GameWorld[] {
    if (!Array.isArray(data.worlds)) return useWorld().guessWorlds(Array.isArray(data.characters) ? data.characters : undefined)
    const own = data.worlds.filter((w) => typeof w?.id === 'string').map((w) => ({ id: w.id, name: typeof w.name === 'string' ? w.name : w.id }))
    return useWorld().withExtras(own, Array.isArray(data.characters) ? data.characters : undefined)
  }

  /** 要用的完整世界不在了：照樣打得開，但要說 */
  const worldWarnings = () => useWorld().missingWorlds(worlds.value).map((w) => `這一局用的世界包「${w.name}」不在清單裡，它的地點和公司會缺資料。到「世界書 → 世界包」重新匯入就會恢復，存檔沒有壞`)

  /** 世界或提示詞改了：重建 session（狀態與這一局的角色名單保留） */
  function refresh() {
    if (!session.value) return
    session.value = makeSession(saveGame(session.value))
    touch()
  }

  function newGame(o: Opening): string | null {
    const age = checkAge(o.age)
    if (!age.ok) return age.reason ?? '年齡不合格'
    const world = useWorld().world()
    if (!world.locations[o.locationId]) return '找不到開局地點'
    stop()
    idle()
    sideControl?.abort()
    auditControl?.abort()
    const base = world.start ? applyStart(world, o.choices ?? [], o.extra) : { npcIds: [] }
    const started: World = {
      ...world,
      start: { ...base, locationId: o.locationId, time: o.time, protagonist: { name: o.name, age: o.age, pronouns: o.pronouns, description: o.description, ...(o.parts ? { parts: o.parts } : {}) } },
    }
    worlds.value = useWorld().gameWorlds()
    const state = newGameFromWorld(started, e2eScript()?.seed !== undefined ? { seed: e2eScript()!.seed } : {})
    session.value = makeSession({ state }, started)
    epoch.value++
    rewound.value = []
    gameId.value = newGameId()
    staged.value = []
    last.value = null
    warnings.value = []
    error.value = ''
    usage.value = {}
    for (const [id, on] of Object.entries(o.switches ?? {})) runInstant(session.value, { type: 'set_switch', params: { id, on } })
    // 和新局的預設（一般、兩欄空白）一樣就不用送
    if (o.prefs && (o.prefs.level !== 'normal' || o.prefs.wish || o.prefs.avoid || o.prefs.dual)) {
      useSettings().storyPrefs = o.prefs
      runInstant(session.value, { type: 'set_story_pref', params: { ...o.prefs } })
    }
    touch()
    autoSave()
    return null
  }

  /** 開新遊戲前先列出「這一局」有哪些開關（開一局不存的來讀） */
  const defaultSwitches = () => gameSwitches(makeSession({ state: newGameFromWorld(useWorld().world()) }, useWorld().world()))
  /** 進行中的這一局的開關 */
  const switches = computed(() => {
    void tick.value
    return session.value ? gameSwitches(session.value) : []
  })

  // ---- 照常過幾天（pipeline/routine）：一天一輪，中間每天讓出一次，畫面才會動、停止才按得到 ----

  async function routine(days: number, first: string | undefined, onDay: (n: number) => void): Promise<{ result?: RoutineResult; error?: string }> {
    const s = session.value
    if (!s || pending.value) return {}
    error.value = ''
    rewound.value = []
    s.prompts = usePrompts().snapshot()
    quietRun.value = ''
    pending.value = { input: ROUTINE_LABEL, stage: 'resolve', text: '', thinking: '', replace: false, reextract: false }
    const mine = (controller = new AbortController())
    let finish = () => {}
    settled = new Promise((r) => (finish = r))
    let day = 0
    try {
      const result = await runRoutine(s, {
        days,
        ...(first ? { first } : {}),
        signal: controller.signal,
        onStage: (stage) => { if (pending.value) pending.value.stage = stage },
        onText: (d) => { if (pending.value) pending.value.text += d },
        onDay: async (n) => {
          day = n
          if (pending.value) pending.value.text = ''
          touch()
          onDay(n)
          await new Promise((r) => setTimeout(r))
        },
      })
      if (session.value !== s) return {}
      if (result.last) {
        last.value = result.last
        warnings.value = result.last.warnings
        afterTurn(result.last)
      }
      return { result }
    } catch (e) {
      const why = `第 ${day} 天沒有寫成，前面的都在：${e instanceof Error ? e.message : String(e)}`
      error.value = why
      return { error: why }
    } finally {
      if (controller === mine) idle()
      finish()
      if (session.value === s) saved()
    }
  }
  /** 錢的變化：同一個方向、同一項的合成一行（金額與天數照帳目加總）；沒有金額的那幾行照引擎的句子 */
  function moneyLines(changes: readonly ChangeLine[]): string[] {
    const s = session.value
    if (!s) return []
    const byId = new Map(s.state.events.map((e) => [e.id, e]))
    const format = (n: number) => moduleCtx(s).query<string>('economy.format', n) ?? String(n)
    const sums = new Map<string, { dir: string; what: string; total: number; days: number; times: number; unpaid: number }>()
    const rest = new Map<string, number>()
    for (const c of changes) {
      if (c.icon !== 'wallet' || c.undone) continue
      const e = byId.get(c.eventId)
      const tx = e?.payload.tx as { amount: number; what?: string; category?: string } | undefined
      if (c.kind !== 'change' || !tx?.amount) {
        rest.set(c.text, (rest.get(c.text) ?? 0) + 1)
        continue
      }
      const dir = tx.amount < 0 ? '付出' : '收入'
      const what = String(e!.payload.name ?? (tx.what || tx.category || ''))
      const x = sums.get(`${dir}:${what}`) ?? { dir, what, total: 0, days: 0, times: 0, unpaid: 0 }
      x.total += Math.abs(tx.amount)
      x.days += Number(e!.payload.days) || 0
      x.unpaid += Number(e!.payload.unpaid) || 0
      x.times++
      sums.set(`${dir}:${what}`, x)
    }
    const times = (n: number) => (n > 1 ? ` × ${n}` : '')
    return [
      ...[...sums.values()].map((x) => `${x.dir} ${format(x.total)}：${x.what}${x.days ? `（${x.days} 天）` : times(x.times)}${x.unpaid ? `，有 ${format(x.unpaid)} 付不出來` : ''}`),
      ...[...rest].map(([text, n]) => `${text}${times(n)}`),
    ]
  }
  /** 會不會有兩類的事撞在一起（只讀） */
  const clashes = (days: number) => (session.value ? routineClashes(session.value, days) : { kinds: [], clashes: [] })

  /** 跑一輪（一般、重生成、重新判定共用）：建 pending、可中止、存 last / warnings、自動存檔、錯誤訊息 */
  async function play(input: string, run: (s: Session, cb: TurnCallbacks) => Promise<TurnResult>, replace = false, reextract = false): Promise<boolean> {
    const s = session.value
    if (!s || pending.value) return false
    error.value = ''
    rewound.value = []
    // 每一輪都用最新的提示詞組（設定畫面改了立刻生效）
    s.prompts = usePrompts().snapshot()
    s.options.side = useSettings().liveChatAi
    s.ai.config.extractionSplit = useSettings().extractionGroups ? 'groups' : false
    s.ai.config.extractionAudit = useSettings().extractionAudit
    auditControl?.abort()
    quietRun.value = ''
    pending.value = { input, stage: reextract ? 'extraction' : replace ? 'narration' : 'intent', text: '', thinking: '', replace, reextract }
    const mine = (controller = new AbortController())
    let finish = () => {}
    settled = new Promise((r) => (finish = r))
    try {
      const r = await run(s, {
        signal: controller.signal,
        onChoice,
        onStage: (stage) => {
          if (pending.value) pending.value.stage = stage
          if (stage === 'narration' || stage === 'extraction') mid.value++
        },
        onSide: collect(s, { done: false }),
        onText: (d) => { if (pending.value) pending.value.text += d },
      })
      // 跑的時候離開、開了新局：這一輪的結果不套到現在這一局
      if (session.value !== s) return false
      // 再記一次沒有送意圖解析與正文：檢視對話框那兩頁沿用上一次的
      if (reextract) {
        for (const k of ['intent', 'narration'] as const) {
          if (r.prompts[k]?.user) continue
          const before = last.value?.prompts[k]
          if (before) r.prompts[k] = before
          else delete r.prompts[k]
        }
      }
      last.value = r
      warnings.value = r.warnings
      if (r.quiet) quietRun.value = r.versionId
      touch()
      autoSave()
      // 再記一次的正文與版本沒變：不重畫插圖
      afterTurn(r, !reextract)
      audit(s)
      return true
    } catch (e) {
      if (session.value !== s) return false
      const why = e instanceof Error ? e.message : String(e)
      error.value = reextract
        ? controller.signal.aborted ? '已停止，原本的記錄還在' : `沒有重新記錄，原本的留著：${why}`
        : controller.signal.aborted ? '已停止，這一輪沒有寫入。' : `這一輪失敗，狀態已還原：${why}`
      touch()
      return false
    } finally {
      if (controller === mine) idle()
      finish()
    }
  }

  // 覆盤（ADR 0069）：在背景跑，畫面不等它、不顯示忙碌；下一輪、讀檔、開新局時丟掉
  let auditControl: AbortController | null = null
  function audit(s: Session) {
    const mine = (auditControl = new AbortController())
    const versionId = s.state.narrative.at(-1)?.versionId
    void auditTurn(s, { signal: mine.signal }).then((r) => {
      if (mine.signal.aborted || session.value !== s || s.state.narrative.at(-1)?.versionId !== versionId) return
      // 失敗只進除錯紀錄，不通知玩家
      if (r.errors?.length && last.value) last.value = { ...last.value, errors: [...(last.value.errors ?? []), ...r.errors] }
      if (r.items.length) saved()
    })
  }

  function idle() {
    choice.value = null
    pending.value = null
    controller = null
  }

  /** 停下進行中的工作，等它收完尾 */
  async function halt() {
    stop()
    sideControl?.abort()
    auditControl?.abort()
    await settled
  }

  // 同一輪有好幾張確認卡時，玩家先各自選好（還沒送出）；送出下一輪時一起帶上，沒選的作廢
  const picks = ref<Record<string, 'confirm' | 'decline'>>({})
  watch([session, epoch], () => (picks.value = {}))
  const picked = () => (session.value?.state.pending ?? []).flatMap((p) => (picks.value[p.id] ? [answerCommand(p.id, picks.value[p.id]!)] : []))
  /** 有選好但還沒送的回答時，不帶回答的入口（地點動作、移動、照常過幾天、安靜的按鈕）先擋著，免得選的被作廢 */
  const pickHold = computed(() => {
    void tick.value
    return picked().length ? '先按「確定回答」' : ''
  })
  function held(): boolean {
    if (pickHold.value) ui.notify(pickHold.value)
    return !!pickHold.value
  }
  function pick(requestId: string, ans: 'confirm' | 'decline') {
    const { [requestId]: old, ...rest } = picks.value
    picks.value = old === ans ? rest : { ...rest, [requestId]: ans }
  }

  async function send(input: string, opts: { commands?: { type: string; params?: Record<string, unknown> }[] } = {}) {
    const answers = opts.commands ? [] : picked()
    // 有排進下一輪的面板指令：介面指令先判定；沒打字時按鈕標籤就是這一輪的行動（不做意圖解析）。成功才清空，失敗保留
    if (!opts.commands && staged.value.length) {
      const list = [...staged.value, ...answers.map((command) => ({ label: '', command }))]
      const shown = input.trim() || list.map((x) => x.label.trim()).filter(Boolean).join(STAGED_JOINER)
      const ok = await play(shown, (s, cb) => runStaged(s, input, list, cb))
      // 只拿掉這次送出的：跑的時候新排進來的留著
      if (ok) staged.value = staged.value.filter((x) => !list.includes(x))
      return ok
    }
    const commands = opts.commands ?? (answers.length ? answers : undefined)
    return play(input, (s, cb) => runTurn(s, input, { ...cb, ...(commands ? { commands } : {}) }))
  }

  /** 立刻跑一輪這個按鈕的指令（裝置的對話、按鈕；已經排好的一起送）。成功才清掉排好的 */
  async function runNow(label: string, command: { type: string; params: Record<string, unknown> }, note = '') {
    const list = [...staged.value, ...picked().map((c) => ({ label: '', command: c })), { label, command }]
    const labels = list.map((x) => x.label.trim()).filter(Boolean).join(STAGED_JOINER)
    const shown = note ? `${labels}：${note}` : labels
    const ok = await play(shown, (s, cb) => runStaged(s, '', list, note ? { ...cb, note } : cb))
    if (ok) staged.value = staged.value.filter((x) => !list.includes(x))
    return ok
  }

  /** 下一輪開始時會先寫進故事的事（引擎給） */
  const first = computed(() => {
    void tick.value
    const s = session.value
    return s ? firstCommands(s) : []
  })
  /** 只做那件事的一輪；先讓寫到一半的回覆存好，一起寫進去 */
  async function runFirst(type: string) {
    if (held()) return
    const s = session.value
    if (!s || pending.value) return
    await settleCrowds(s)
    const c = firstCommands(s).find((x) => x.type === type)
    if (c && session.value === s) await runNow(c.label ?? '', { type, params: c.params ?? {} })
  }

  /** 安靜的一輪：只有這一個指令（裝置裡 run: 'quiet' 的按鈕） */
  const quiet = async (label: string, command: { type: string; params: Record<string, unknown> }) => !held() && play(label, (s, cb) => runQuiet(s, { label, command }, cb))

  /** 聊天室沒寫出來時再要一次：寫出第一則才清掉舊的 */
  async function retrySide() {
    const s = session.value
    if (!s || pending.value || sideRetrying.value) return
    sideRetrying.value = true
    s.options.side = useSettings().liveChatAi
    const control = new AbortController()
    sideControl = control
    // 要的是哪一版在開始時就定下來：途中切版本就停，新的字不會掛到別版底下
    const versionId = s.state.narrative.at(-1)?.versionId
    let got: SideLine[] = []
    try {
      await rerunSide(s, {
        signal: control.signal,
        onSide: (line) => {
          if (control.signal.aborted || !versionId) return
          got = [...got, line]
          side.value = { versionId, lines: got }
        },
      })
    } catch (e) {
      if (!control.signal.aborted) ui.notify(e instanceof Error ? e.message : String(e))
    } finally {
      sideRetrying.value = false
      if (session.value === s) saved()
    }
  }

  /** 引擎在一輪之外改了狀態（旁人的聲音寫完存回）：重畫、自動存檔 */
  function saved() {
    touch()
    autoSave()
  }

  /** 收起裝置時要排進下一輪的事（leaveDevice）：同一個面板的換成新的，不疊；玩家可以拿掉 */
  function setLeave(list: (StagedCommand & { panel: string })[]) {
    if (!list.length) return
    const panelsOf = new Set(list.map((x) => x.panel))
    staged.value = [...staged.value.filter((x) => !panelsOf.has((x as { panel?: string }).panel ?? '')), ...list]
  }

  // ---- 面板（ADR 0030）：按鈕排進下一輪，不立刻跑 ----

  /** 目前的面板（引擎算好每一節、每一列與按鈕灰掉的理由）；tick 變了就重算。scope 'person' 的 subject 是 'pc' 或人物 id */
  function panels(scope: 'game' | 'person' = 'game', subject?: string): PanelView[] {
    void tick.value
    const s = session.value
    return s ? availablePanels(s, scope, subject) : []
  }
  const toolbarPanels = computed(() => panels('game').filter((p) => p.toolbar))

  /** 灰掉的按鈕被按時顯示的一行（和真的送出被拒絕的一樣，INV-26） */
  function rejectionOf(button: PanelButtonView): string {
    const s = session.value
    return s && button.disabled ? s.kernel.rejectionText(button.command.type, button.disabled) : (button.disabled ?? '')
  }

  /** 把按鈕排進下一輪；有 ask 時 askValue 是玩家填的值（number 轉數字）。相同指令與參數不重複排；回傳是否新增 */
  function stage(button: PanelButtonView, askValue?: string): boolean {
    const params: Record<string, unknown> = { ...button.command.params }
    if (button.ask) {
      const text = (askValue ?? '').trim()
      if (!text) return false
      params[button.ask.param] = button.ask.kind === 'number' ? Number(text) : text
    }
    const label = stagedLabel(button, askValue)
    const key = JSON.stringify([button.command.type, params])
    if (staged.value.some((x) => JSON.stringify([x.command.type, x.command.params]) === key)) return false
    staged.value = [...staged.value, { label, command: { type: button.command.type, params } }]
    return true
  }
  const unstage = (i: number) => void (staged.value = staged.value.filter((_, j) => j !== i))
  const clearStaged = () => void (staged.value = [])

  /** 目前畫面上的地點動作按鈕（引擎給，已排序；灰掉的帶理由） */
  const actions = computed(() => {
    void tick.value
    const s = session.value
    return s ? availableActions(s) : []
  })

  /** 進行中的場景模式（一般正文時是 null） */
  const scene = computed(() => {
    void tick.value
    const s = session.value
    return s ? sceneOf(s) : null
  })
  const sceneLabelOf = (mode: string) => {
    void tick.value
    return session.value ? sceneLabel(session.value, mode) : mode
  }

  /** 按下動作按鈕：一整輪，不經意圖解析。note：輸入框裡的字，這件事怎麼做 */
  function act(id: string, note = '') {
    if (pending.value) return
    const a = actions.value.find((x) => x.id === id)
    const label = a?.label ?? id
    // 安靜的按鈕（上班等）預設由引擎寫系統紀錄；設定「上班、上課時寫正文」開了才寫一般正文
    const describe = a?.quiet === true && useSettings().workNarration
    return play(note ? `${label}：${note}` : label, (s, cb) => runAction(s, id, { ...cb, ...(describe ? { describe } : {}), ...(note ? { note } : {}) }))
  }

  /** 地圖：所有知道的地點、路程、註記與灰掉的理由（引擎算好，介面只畫） */
  const map = computed<MapNodeView[]>(() => {
    void tick.value
    const s = session.value
    return s ? mapView(s) : []
  })

  /** 點地圖前往：一整輪（預設是安靜的一輪，不等 AI；設定「移動時寫抵達描寫」開了才寫正文）。灰掉的地點照 runAction 的錯誤顯示 */
  function travel(to: string) {
    if (pending.value) return
    const name = map.value.find((n) => n.id === to)?.name ?? to
    const describe = useSettings().travelNarration
    return play(travelLabel(name), (s, cb) => runTravel(s, to, { ...cb, describe }))
  }

  /** 最新一段正文的玩家輸入（重生成、重新判定用同樣的輸入） */
  const latestInput = () => session.value?.state.narrative.at(-1)?.playerInput ?? ''

  /** 重生成：判定不變，只重寫最新一段正文 */
  function regenerate() {
    clearStaged()
    return play(latestInput(), (s, cb) => regenerateTurn(s, cb), true)
  }

  /** 重新判定：回到這一輪開始前，用同樣的輸入整輪重跑 */
  function rejudge() {
    clearStaged()
    return play(latestInput(), (s, cb) => rejudgeTurn(s, cb), true)
  }

  /** 再記一次：正文不變，只重新記錄最新一輪發生的事 */
  function reextract() {
    clearStaged()
    return play(latestInput(), (s, cb) => reextractTurn(s, cb), false, true)
  }
  /** 最新一輪能不能再記一次、有沒有沒記到 */
  const reextraction = computed<{ can: boolean; reason?: string; missed: boolean }>(() => {
    void tick.value
    const s = session.value
    if (pending.value) return { can: false, reason: '這一輪還在進行', missed: false }
    return s ? reextractState(s) : { can: false, missed: false }
  })

  /** 最新一輪能不能重生成、重新判定（不能時附原因） */
  const swipe = computed<{ canRegenerate: boolean; canRejudge: boolean; reason?: string }>(() => {
    void tick.value
    const s = session.value
    return s ? swipeState(s) : { canRegenerate: false, canRejudge: false }
  })

  /**
   * 回到這一輪之前：狀態回到最新一輪開始前（引擎在該處分出新分支，不呼叫 AI）；原本那一輪留在原分支。
   * 倒回後目前分支沒有那一輪，版本切換看不到它，所以記下原本那段正文的版本，給「切回原本那一輪」用。
   */
  const rewound = ref<{ branchId: string; turn: number }[]>([])
  const rewindReason = computed<string | null>(() => {
    void tick.value
    const s = session.value
    return s ? canRewind(s) : '沒有進行中的遊戲'
  })
  function rewind(): string | null {
    const s = session.value
    if (!s) return '沒有進行中的遊戲'
    if (pending.value) return '現在不能倒回'
    const why = canRewind(s)
    if (why) return why
    sideControl?.abort()
    const turn = s.state.turn
    let from: string | undefined
    try {
      from = rewindTurn(s).parentId ?? undefined
    } catch (e) {
      return e instanceof Error ? e.message : String(e)
    }
    clearStaged()
    last.value = null
    warnings.value = []
    error.value = ''
    if (from) rewound.value = [...rewound.value, { branchId: from, turn }]
    epoch.value++
    touch()
    autoSave()
    return null
  }
  /** 倒回之後想反悔：切回原本那一輪 */
  function unrewind() {
    const s = session.value
    const r = rewound.value.at(-1)
    if (!s || !r || pending.value) return
    sideControl?.abort()
    error.value = ''
    switchBranch(s, r.branchId)
    epoch.value++
    const rest = rewound.value.slice(0, -1)
    clearStaged()
    last.value = null
    warnings.value = []
    rewound.value = rest
    touch()
    autoSave()
  }

  /** 某一輪的各版本（Swipe） */
  function versionsOf(turn: number): TurnVersion[] {
    const s = session.value
    return s ? turnVersions(s, turn) : []
  }

  /** 切換到某一版（換到那一版所在分支的最新狀態） */
  function switchTo(versionId: string) {
    const s = session.value
    if (!s || pending.value) return
    sideControl?.abort()
    error.value = ''
    switchVersion(s, versionId)
    epoch.value++
    rewound.value = []
    clearStaged()
    last.value = null
    warnings.value = []
    touch()
    autoSave()
  }

  /** 回答確認請求：確認或拒絕的結果在這一輪判定並寫進正文（輸入框的文字一起送出） */
  function answer(requestId: string, ans: 'confirm' | 'decline', input = '') {
    return send(input, { commands: [answerCommand(requestId, ans)] })
  }

  /** 某一輪的變化清單（每次現取：撤銷、讀檔之後才不會過時） */
  function changesOf(turn: number): ChangeLine[] {
    const s = session.value
    return s ? turnChanges(s, turn) : []
  }

  /** 那一輪玩家自己打的字（倒回之前拿） */
  function typedOf(turn: number): string {
    const s = session.value
    return s ? typedInput(s, turn) : ''
  }

  /** 撤銷一項變化；不能撤銷時回傳原因 */
  /** 撤銷、補記這類「本輪變化」上的按鈕：成功回 null，不能做時回理由 */
  function onChange(run: (s: Session, eventId: string) => { ok: boolean; reason?: string }, eventId: string, verb: string): string | null {
    const s = session.value
    if (!s) return '沒有進行中的遊戲'
    if (pending.value) return `現在不能${verb}`
    const r = run(s, eventId)
    if (!r.ok) return r.reason ?? `不能${verb}`
    touch()
    autoSave()
    return null
  }
  const undo = (eventId: string) => onChange(undoChange, eventId, '撤銷')
  const recordAgain = (eventId: string) => onChange(engineRecordAgain, eventId, '補記')

  /** 立刻改資料（不花一輪；ADR 0046）。成功回 null，不能改時回理由 */
  function instant(command: { type: string; params: Record<string, unknown> }): string | null {
    const s = session.value
    if (!s) return '沒有進行中的遊戲'
    if (pending.value) return '生成中不能改，等這一輪結束'
    const r = runInstant(s, command)
    if (!r.ok) return r.reason ?? '不能改'
    touch()
    autoSave()
    return null
  }

  function stop() {
    controller?.abort()
  }

  // ---- 插圖（18 章） ----

  /** 畫主角要帶的資料（引擎算的）：photo 是相簿裡那一張當時的樣子與地點時間，沒給就是現在 */
  function drawingOf(photo?: string): Drawing {
    const s = session.value!
    const d = moduleCtx(s).query<Drawing>('photos.drawing', photo)
    return d ?? { self: true, appearance: descriptionOf(s.state.protagonist), outfit: '' }
  }

  function npcSubject(id: string): PortraitSubject | undefined {
    const s = session.value
    if (!s) return undefined
    if (id === 'pc') {
      const pc = s.state.protagonist
      const { appearance, outfit } = drawingOf()
      return { id, name: pc.name, age: pc.age, role: '主角', appearance, outfit, personality: '', background: '' }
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
      personality: [...activeFacts(n)].sort((a, b) => b.importance - a.importance || b.turn - a.turn).slice(0, 3).map((f) => f.text).join('；'),
      background: '',
    }
  }

  const castOf = (pc: { name: string; age: number }, d: Drawing) => ({ id: 'pc', name: pc.name, age: pc.age, appearance: [d.appearance, d.outfit && `穿著：${d.outfit}`].filter(Boolean).join('\n') })

  /** 相簿出圖：照拍的當下的樣子、地點、時間；沒入鏡的不帶主角 */
  async function drawPhoto(key: string, photo: string, text: string, adult = false) {
    const s = session.value
    if (!s) return
    const d = drawingOf(photo)
    const cast = d.self ? [castOf(s.state.protagonist, d)] : []
    await useGallery().generateScene(key, { location: d.place ?? '', time: d.at === undefined ? '' : formatGameTime(d.at), cast, body: text, adult })
  }

  /** 別人的貼文出圖：照圖說畫；要不要畫發文者由引擎決定（draw.by），主角不入畫 */
  async function drawPost(key: string, draw: { by?: string; place?: string; at?: number }, text: string, adult = false) {
    const who = draw.by ? npcSubject(draw.by) : undefined
    const cast = who ? [{ id: who.id, name: who.name, age: who.age, appearance: who.appearance }] : []
    await useGallery().generateScene(key, { location: draw.place ?? '', time: draw.at === undefined ? '' : formatGameTime(draw.at), cast, body: text, adult })
  }

  async function drawPortrait(id: string) {
    const subject = npcSubject(id)
    if (!subject) return
    await useGallery().generatePortrait(portraitKey(gameId.value, id), subject)
  }

  /** 這一段正文是不是親密場景（引擎記的）：插圖一開始就走成人的路由 */
  function adultEntry(recordId: string | undefined): boolean {
    const s = session.value
    return !!s && !!recordId && moduleCtx(s).query<boolean>('intimacy.inTurn', recordId) === true
  }

  /** adult 沒給就照引擎的紀錄；spots：玩家自己選的段落，沒給就由 AI 挑 */
  async function drawScene(versionId: string, adult?: boolean, spots?: SceneSpots) {
    const s = session.value
    if (!s) return
    const entry = s.state.narrative.find((n) => n.versionId === versionId)
    const record = s.state.records.find((r) => r.id === entry?.recordId)
    if (!entry) return
    const cast = (record?.characters ?? [])
      // 不在主角身邊的也給：雙視角的另一邊要畫得到（ADR 0081）；手機上隔空往來的不算
      .filter((c) => !c.apart)
      .flatMap((c) => {
        const x = npcSubject(c.id)
        return x ? [{ id: x.id, name: x.name, age: x.age, appearance: x.appearance, ...(c.role === 'present' ? {} : { aside: true }) }] : []
      })
    const pc = s.state.protagonist
    cast.unshift(castOf(pc, drawingOf()))
    const key = sceneKey(gameId.value, versionId)
    const input = { location: locationName(s, record?.location ?? ''), time: formatGameTime(record?.time ?? s.state.time), cast, body: entry.body }
    const hot = adult ?? adultEntry(record?.id)
    if (!spots) return void (await useGallery().generateScene(key, { ...input, adult: hot, max: useImageSettings().sceneCount }))
    const missed = await useGallery().generateSpots(key, input, spots, hot)
    if (missed.length) ui.notify(`AI 沒有畫${missed.map((a) => `第 ${a + 1} 段`).join('、')}，可以再選一次`)
  }

  /** 自動生成：新登場的角色畫形象圖、每一輪畫正文插圖（插圖設定的自動生成） */
  function afterTurn(r: TurnResult, scene = true) {
    const image = useImageSettings()
    const s = session.value
    if (!s) return
    if (scene && image.sceneAuto !== 'off') {
      const entry = s.state.narrative.at(-1)
      if (entry && image.sceneReady(adultEntry(entry.recordId))) void drawScene(entry.versionId)
    }
    if (image.portraitAuto && image.ready()) {
      const created = new Set(
        s.state.events.filter((e) => r.record.ownedEventIds.includes(e.id) && e.type === 'npc_created').map((e) => (e.payload.npc as { id: string }).id),
      )
      for (const id of created) void drawPortrait(id)
    }
  }

  // ---- 存讀檔 ----

  /** 載入存檔清單（第一次會把舊的 localStorage 存檔搬進 IndexedDB） */
  async function loadSaves(mergeCurrent = false) {
    try {
      const list = await listSaves()
      if (mergeCurrent) {
        // 啟動時排隊的讀取可能早於剛才的自動存檔：依 slot 合併，savedAt 新的優先
        const by = new Map(list.map((m) => [m.slot, m]))
        for (const m of saves.value) {
          const o = by.get(m.slot)
          if (!o || o.savedAt < m.savedAt) by.set(m.slot, m)
        }
        saves.value = [...by.values()]
      } else saves.value = list
    } catch (e) {
      console.warn('[saves] 讀不到存檔清單：', e)
    } finally {
      savesReady.value = true
    }
  }

  /** 存檔；回傳錯誤訊息（成功是 null）。狀態與 meta 在呼叫當下就取好，之後狀態再變不影響這份存檔 */
  async function save(slot: string, title?: string): Promise<string | null> {
    const s = session.value
    if (!s) return '沒有進行中的遊戲'
    let json: string
    try {
      const data: SaveData = { version: 2, gameId: gameId.value, worlds: worlds.value, ...saveGame(s) }
      json = JSON.stringify(data)
    } catch (e) {
      return `存檔失敗：${e instanceof Error ? e.message : String(e)}`
    }
    const meta: SaveMeta = {
      slot,
      title: title ?? saves.value.find((x) => x.slot === slot)?.title ?? (slot === AUTO_SLOT ? '自動存檔' : `存檔 ${slot}`),
      savedAt: Date.now(),
      turn: s.state.turn,
      time: formatGameTime(s.state.time),
      location: locationName(s),
      gameId: gameId.value,
    }
    // 先更新清單（寫入是排隊的，這時候讀檔也會排在這次寫入之後）；失敗再重載清單
    saves.value = [meta, ...saves.value.filter((x) => x.slot !== slot)]
    try {
      await writeSave(slot, json, meta)
      return null
    } catch (e) {
      void loadSaves()
      const quota = e instanceof DOMException && e.name === 'QuotaExceededError'
      return quota ? '存檔失敗：瀏覽器的儲存空間不夠，請先匯出或刪除舊存檔' : `存檔失敗：${e instanceof Error ? e.message : String(e)}`
    }
  }

  /** 自動存檔：不擋下一輪，失敗只放進警告 */
  function autoSave() {
    void save(AUTO_SLOT).then((err) => {
      if (err) warnings.value = [...warnings.value, err]
    })
  }

  async function load(slot: string): Promise<string | null> {
    await halt()
    try {
      const raw = await readSave(slot)
      if (!raw) return '找不到這個存檔'
      const data = JSON.parse(raw) as SaveData
      const own = worldsOf(data)
      session.value = makeSession(data, useWorld().world(own))
      worlds.value = own
      epoch.value++
      rewound.value = []
      gameId.value = data.gameId
      staged.value = []
      last.value = null
      warnings.value = worldWarnings()
      error.value = ''
      touch()
      return null
    } catch (e) {
      return `讀檔失敗：${e instanceof Error ? e.message : String(e)}`
    }
  }

  /** 刪除；回傳錯誤訊息（成功是 null） */
  async function removeSave(slot: string): Promise<string | null> {
    const meta = saves.value.find((x) => x.slot === slot)
    saves.value = saves.value.filter((x) => x.slot !== slot)
    try {
      await deleteSave(slot)
    } catch (e) {
      void loadSaves()
      return `刪除失敗：${e instanceof Error ? e.message : String(e)}`
    }
    // 沒有別的存檔用到這一局時，順便刪掉圖片
    if (meta && !saves.value.some((x) => x.gameId === meta.gameId) && meta.gameId !== gameId.value) void useGallery().removeGame(meta.gameId)
    return null
  }

  /** 匯出用的存檔文字；失敗回傳 error */
  async function exportSave(slot: string): Promise<{ text?: string; error?: string }> {
    try {
      const text = await readSave(slot)
      return text ? { text } : { error: '找不到這個存檔' }
    } catch (e) {
      return { error: `匯出失敗：${e instanceof Error ? e.message : String(e)}` }
    }
  }

  async function importSave(text: string, slot: string): Promise<string | null> {
    try {
      const data = JSON.parse(text) as SaveData
      if (!data?.state?.protagonist) return '這不是魔都迷途的存檔'
      await halt()
      const own = worldsOf(data)
      const s = makeSession(data, useWorld().world(own))
      const gid = data.gameId || newGameId()
      // 先存檔，成功才換掉目前的遊戲；失敗就留在原地
      const prevSession = session.value
      const prevGid = gameId.value
      const prevWorlds = worlds.value
      session.value = s
      gameId.value = gid
      worlds.value = own
      epoch.value++
      const err = await save(slot, '匯入的存檔')
      if (err) {
        session.value = prevSession
        gameId.value = prevGid
        worlds.value = prevWorlds
        return `匯入失敗，目前的遊戲沒有變動。${err}`
      }
      staged.value = []
      last.value = null
      warnings.value = worldWarnings()
      error.value = ''
      rewound.value = []
      touch()
      return null
    } catch (e) {
      return `匯入失敗：${e instanceof Error ? e.message : String(e)}`
    }
  }

  function quit() {
    stop()
    idle()
    sideControl?.abort()
    auditControl?.abort()
    staged.value = []
    session.value = null
    touch()
  }

  const aiReady = computed(() => !!e2eScript()?.replies || useSettings().ready())

  /** 地點名稱（含敘事生成的地點）；tick 後才會重算 */
  function placeName(id: string): string {
    void tick.value
    return session.value ? locationName(session.value, id) : id
  }

  /** 人物給人看的名稱（同名的加上描述分辨）；tick 後才會重算 */
  function personLabel(id: string): string {
    void tick.value
    return session.value ? personName(session.value, id) : id
  }

  function personAliasList(id: string): string[] {
    void tick.value
    return session.value ? personAliases(session.value, id) : []
  }

  function placeAliases(id: string): string[] {
    void tick.value
    return session.value ? (locationOf(session.value, id)?.aliases ?? []) : []
  }

  // 掃描深度是玩家的偏好：直接套用到目前的 session，不重建、不進存檔
  watch(() => useSettings().scanDepth, (d) => {
    const s = session.value
    if (!s) return
    if (d === null) delete s.options.scanDepth
    else s.options.scanDepth = d
  })

  void loadSaves(true)

  return {
    side, mid, quietRun, sideRetrying, retrySide, defaultSwitches, switches, routine, clashes, moneyLines, choice, choose, seeds, storyPrefs, setStoryPrefs,
    placeName, personName: personLabel, personAliases: personAliasList, placeAliases,
    session, gameId, epoch, first, runFirst, runNow, quiet, saved, setLeave, view, busy, pending, last, error, warnings, usage, saves, savesReady, aiReady, swipe, actions, scene, sceneLabelOf,
    staged, map, travel, panels, toolbarPanels, rejectionOf, stage, unstage, clearStaged, newGame, send, act, answer, picks, pick, pickHold, changesOf, typedOf, undo, recordAgain, instant, regenerate, rejudge, reextract, reextraction, rewind, rewindReason, rewound, unrewind, versionsOf, switchTo, stop, refresh, save, load, removeSave, exportSave, importSave, quit, drawPortrait, drawScene, adultEntry, npcSubject, drawingOf, drawPhoto, drawPost, touch,
  }
})
