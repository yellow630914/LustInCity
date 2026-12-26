// 一局遊戲的執行環境：狀態 + 世界 + 提示詞組 + AI 路由。

import type { AiRouter } from '../ai/router'
import { cleanBodyParts, migrateNpcNotes, newGameState, type GameState, type NpcState } from '../core/state'
import type { ActiveScene, GameEvent } from '../core/types'
import { MAIN_BRANCH } from '../core/types'
import { freezePayload, Kernel } from '../kernel/kernel'
import type { GameModule, ModuleContext } from '../kernel/types'
import { CORE_MODULES, PROTAGONIST_ID, routineOf } from '../modules/core'
import type { PromptSet } from '../prompts/types'
import type { ModuleList } from '../world/lists'
import { clampScanDepth } from '../world/lore'
import { sanitizeWorldPack } from '../world/pack'
import { usualPlace } from '../world/schedule'
import type { LocationDef, ScheduleSlot, World } from '../world/types'
import { newTimeline, savedAgeProblem, stateAt, timelineFits, type Timeline } from './timeline'

/**
 * 玩家的設定裡會影響這一局怎麼組 prompt 的項目（ADR 0025）。不進存檔、不影響重播（重播不組 prompt）；
 * 介面可以隨時直接改（例：s.options.scanDepth = 3），下一次組 prompt 就生效
 */
export interface SessionOptions {
  /**
   * 掃描深度：記憶查詢與世界知識觸發帶最近幾輪正文（0–10，0＝不用正文；玩家輸入、回想線索、目前地點、判定結果一律在）。
   * 省略時用世界包的 scanDepth（世界包也沒寫時 1）
   */
  scanDepth?: number
  /** false：場景的側欄（SceneModeDef.side；ADR 0051）不呼叫 AI，用模組準備的句子（CrowdDef.fallback）。省略＝由 AI 寫 */
  side?: boolean
}

export interface Session {
  /** 目前分支的狀態（引擎直接改它；切換分支、重生成時整個換掉） */
  state: GameState
  /** 這一局的世界。characters 是這一局自己的名單（ADR 0073）；要角色一律從這裡拿，不要拿介面目前啟用的世界包 */
  world: World
  prompts: PromptSet
  ai: AiRouter
  /** 載入的模組（核心模組 + 世界觀選的題材與世界觀模組） */
  kernel: Kernel
  /** 分支樹、根狀態、其他分支的事件（01 章 §5.2）。存檔時和 state 一起存（saveGame） */
  timeline: Timeline
  /** 每一輪開始前的快照（只在記憶體；key 是快照包含的最後一個事件序號） */
  snapshots: Map<number, GameState>
  /** 玩家的設定（掃描深度……）；不進存檔 */
  options: SessionOptions
}

/** 存檔帶的角色名單：和世界包的角色同一套清理（缺 id、未滿 18 的略過）。沒有或不是清單時 undefined */
function savedCharacters(raw: unknown): World['characters'] | undefined {
  if (!Array.isArray(raw)) return undefined
  return Object.fromEntries(sanitizeWorldPack({ characters: raw }).pack.characters.map((c) => [c.id, c]))
}

export function createSession(init: {
  world: World
  prompts: PromptSet
  ai: AiRouter
  state?: GameState
  /** 讀檔時和 state 一起給（saveGame 的輸出）；省略時以 state 為根建立新的時間線 */
  timeline?: Timeline
  /** 讀檔時：這一局的角色名單（saveGame 的輸出），取代 world.characters。省略（新遊戲、沒有名單的舊存檔）時用 world 的，下次存檔就記下來 */
  characters?: unknown
  /** 核心以外要載入的模組（通常是 WorldDefinition.modules）；核心模組一律載入 */
  modules?: GameModule[]
  /** 玩家的設定（掃描深度……）；省略時都用預設 */
  options?: SessionOptions
}): Session {
  const kernel = new Kernel([...CORE_MODULES, ...(init.modules ?? [])])
  const characters = savedCharacters(init.characters)
  const world = characters ? { ...init.world, characters } : init.world
  const state = init.state ?? newGameFromWorld(world)
  kernel.ensureState(state, world)
  // 開新局（還沒有發生過任何事、也沒有時間線）：模組補齊開局狀態，要在建立時間線的根之前
  if (!init.timeline && !state.events.length) kernel.openGame(kernel.ctx({ state, world }))
  // 沒有分支資訊的舊事件算在主分支；讀進來的事件 payload 凍結（INV-12、BND-4：JSON 讀進來的沒有凍結）
  for (const e of state.events) freezePayload(e).branchId ??= MAIN_BRANCH
  const fits = timelineFits(init.timeline, state)
  // 所有角色年滿 18 歲，存檔也不例外：有一個人不合格就不開（ADR 0074）
  const bad = savedAgeProblem(state, fits ? init.timeline : undefined)
  if (bad) throw new Error(bad)
  // 舊存檔的人物筆記（M2 之前的 notes，ADR 0024）：沒有時間線的存檔，目前的狀態就是根，直接轉（fo1、fo2…）
  const oldNotes = migrateNpcNotes(state)
  const timeline = fits ? init.timeline! : newTimeline(state)
  for (const e of timeline.offline) freezePayload(e).branchId ??= MAIN_BRANCH
  // 種子整個存檔只有一個：加入種子之前的存檔，根狀態沿用剛才補上的種子（切換分支時才不會變）
  timeline.root.state.seed ??= state.seed
  // 根狀態也補上新加的模組狀態（例：core.memory）：從根重播（kernel.replay）不經過 ensureState，少一塊時重播的結果會不完整。
  // 種子已經在上一行補好，這裡不會換掉
  kernel.ensureState(timeline.root.state, world)
  migrateNpcNotes(timeline.root.state)
  const s: Session = { state, world, prompts: init.prompts, ai: init.ai, kernel, timeline, snapshots: new Map(), options: { ...init.options } }
  // 撤銷一個決定時，kernel 要看它做之前的狀態（ADR 0070）
  kernel.past = (seq) => stateAt(s, s.state.branchId, seq)
  // 有時間線的舊存檔：目前的狀態不直接轉，從（轉好的）根重播重建（舊格式的 npc_noted 重播出 f<序號> 的事實），
  // 讀檔後的狀態和「從根重播」完全一樣（INV-3），之後的 Swipe、撤銷看到的事實 id 不會變
  if (oldNotes && fits) s.state = stateAt(s, state.branchId, state.events.at(-1)?.seq ?? timeline.root.seq)
  return s
}

/** 這一局的掃描深度（0–10）：玩家的設定優先，其次世界包的 scanDepth（ADR 0025） */
export function scanDepthOf(s: Pick<Session, 'options' | 'world'>): number {
  return clampScanDepth(s.options?.scanDepth, clampScanDepth(s.world.scanDepth))
}

/** 模組的執行環境（讀到的 state 永遠是 session 目前的狀態） */
export function moduleCtx(s: Session): ModuleContext {
  return s.kernel.ctx(s)
}

/** 產生一個事件並套用 */
export function emit(s: Session, type: string, payload: Record<string, unknown> = {}, meta: { turn?: number } = {}): GameEvent {
  return s.kernel.emit(s, type, payload, meta)
}

/** 依世界包的開局設定建立新遊戲。seed：存檔種子（省略時隨機；測試與重現問題時指定） */
export function newGameFromWorld(world: World, opts: { seed?: number } = {}): GameState {
  const start = world.start
  if (!start) throw new Error(`世界「${world.meta.name}」沒有開局設定（start）`)
  const npcs: NpcState[] = (start.npcIds ?? [])
    .map((id) => world.characters[id])
    .filter((c) => !!c)
    .map((c) => ({ id: c!.id, name: c!.name, aliases: [...(c!.aliases ?? [])], age: c!.age, description: c!.description, facts: [], origin: 'world' as const }))
  return newGameState({
    protagonist: { id: 'pc', ...start.protagonist, ...(start.protagonist.parts ? { parts: cleanBodyParts(start.protagonist.parts) } : {}) },
    locationId: start.locationId,
    time: start.time,
    npcs,
    ...(opts.seed !== undefined ? { seed: opts.seed } : {}),
    ...(start.opening ? { opening: start.opening } : {}),
  })
}

/** 世界資料的一個問題（worldProblems） */
export interface WorldProblem {
  /** 哪個模組的資料（給人看的名稱） */
  module: string
  problem: string
}

/**
 * 世界資料的問題（給世界書畫面；ADR 0046 §6）：各模組的 checkData，例：引用了不存在的人物、格式不對。遊戲會略過這些資料，不會壞；
 * 只是提醒玩家。不用先開新遊戲：給合併好的世界與要載入的模組（WorldDefinition.modules）就好。只讀
 */
export function worldProblems(world: World, modules: GameModule[] = []): WorldProblem[] {
  const kernel = new Kernel([...CORE_MODULES, ...modules])
  const names = new Map(kernel.modules.map((m) => [m.id, m.name]))
  return kernel.dataProblems(world).map(({ module, problem }) => ({ module: names.get(module) ?? module, problem }))
}

/** 玩家可以在世界書畫面編輯的清單（ADR 0072）；怎麼列、怎麼存在 world/lists.ts。不用先開新遊戲 */
export function worldLists(modules: GameModule[] = []): ModuleList[] {
  return new Kernel([...CORE_MODULES, ...modules]).lists
}

/** 地點名稱（世界包的地點與敘事生成的地點） */
export function locationName(s: Session, id = s.state.locationId): string {
  return locationOf(s, id)?.name ?? id
}

/**
 * 地點（世界包的地點與敘事生成的地點）。aliases 含世界包寫的與正文用過的別名（ADR 0009）；回傳複本。
 * 只認 id：名稱相同的地點不算（介面拿 id 來查）。由提供地點定義的模組回答（ADR 0017）
 */
export function locationOf(s: Session, id = s.state.locationId): LocationDef | undefined {
  return s.kernel.locationOf(moduleCtx(s), id)
}

/** 人物的名稱（給介面）：同名的有好幾位時加上描述分辨，例「小雅（25 歲，咖啡店店員）」（ADR 0009）。主角是主角的名字（ADR 0017） */
export function personName(s: Session, id: string): string {
  return s.kernel.personLabel(moduleCtx(s), id)
}

/** 人物的其他稱呼（主角、敘事生成的人物、世界包的角色；ADR 0009） */
export function personAliases(s: Session, id: string): string[] {
  if (id === PROTAGONIST_ID) return [...(s.state.protagonist.aliases ?? [])]
  return [...(s.state.npcs[id]?.aliases ?? s.world.characters[id]?.aliases ?? [])]
}

/** 給介面：一個人平常在哪裡（personRoutine） */
export interface PersonRoutine {
  /** 常駐地點：作息沒寫到的時間在這裡；沒有＝不固定 */
  locationId?: string
  /** 作息，由上到下第一段符合的算數（沒有是空清單）；可以改好直接當 edit_person 的 schedule */
  schedule: ScheduleSlot[]
  /** 這個時段平常在哪裡（地點 id）；不固定時沒有 */
  now?: string
}

/**
 * 這個人現在生效的作息（ADR 0077、0078）：玩家改過的、正文建檔時寫的，沒有就是世界包的；世界包的人與正文建的人都能問。
 * 已經不在的地點不列（例：撤銷了那個新地點）。回傳複本；地點的名稱用 locationName(s, id)
 */
export function personRoutine(s: Session, id: string): PersonRoutine {
  const r = routineOf(s, id)
  const real = (at: string | undefined) => (at && locationOf(s, at) ? at : undefined)
  const [home, now] = [real(r.locationId), real(usualPlace(s.world, r, s.state.time))]
  return { ...(home ? { locationId: home } : {}), schedule: structuredClone((r.schedule ?? []).filter((x) => real(x.locationId))), ...(now ? { now } : {}) }
}

/** 場景模式的名稱（給人看）：一般正文、直播、親密場景……（ADR 0014）。mode 省略時是進行中的模式 */
export function sceneLabel(s: Session, mode: string | undefined = s.state.scene?.mode): string {
  return s.kernel.sceneLabel(mode)
}

/** 給介面：進行中的場景模式（一般正文時是 null）。participants 附上名稱 */
export interface SceneView {
  mode: string
  label: string
  /** 開始的輪次與遊戲時間 */
  turn: number
  since: number
  participants: { id: string; name: string }[]
}

export function sceneOf(s: Session): SceneView | null {
  const sc = s.state.scene
  if (!sc) return null
  return {
    mode: sc.mode,
    label: sceneLabel(s, sc.mode),
    turn: sc.turn,
    since: sc.since,
    participants: sc.participants.map((id) => ({ id, name: personName(s, id) })),
  }
}

/**
 * 這一輪在哪些場景裡：進行中的在前，接著是這一輪離開的（最後離開的在前；over）。
 * 判定後、萃取前問，就是這一輪正文寫的場景；一輪結束之後問，就是剛結束的那一輪的
 */
export function turnScenes(s: Pick<Session, 'state'>): { scene: ActiveScene; over: boolean }[] {
  const { scene, events, turn } = s.state
  const out = scene ? [{ scene, over: false }] : []
  for (let i = events.length - 1; i >= 0 && events[i]!.turn >= turn; i--) if (events[i]!.type === 'scene_ended') out.push({ scene: events[i]!.payload.scene as ActiveScene, over: true })
  return out
}

/**
 * 巨集變數：提示詞組裡的 {{player}}、{{city}}……。同一局穩定的值才放這裡（system 會用到，要保住快取前綴）：
 * {{minLength}}、{{maxLength}} 一律是提示詞組的篇幅；場景模式自己的篇幅寫在正文 prompt 的 user（「篇幅」一段，ADR 0014、P-10）
 */
export function promptVars(s: Session): Record<string, string> {
  return {
    player: s.state.protagonist.name,
    // SillyTavern 世界書的巨集
    user: s.state.protagonist.name,
    city: s.world.meta.city,
    world: s.world.meta.name,
    era: s.world.meta.era,
  }
}
