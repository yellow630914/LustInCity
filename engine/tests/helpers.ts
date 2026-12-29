import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { AiRouter, defaultAiConfig } from '../src/ai/router'
import { createFakeProvider, type FakeReply } from '../src/ai/fake'
import { defaultPromptSet } from '../src/prompts/defaults'
import { createSession, newGameFromWorld, type Session } from '../src/pipeline/session'
import { allEvents, lineageOf, saveGame, stateAt } from '../src/pipeline/timeline'
import { afterEach, expect } from 'vitest'
import { loadWorld } from '../src/world/load'
import { mergeModuleData } from '../src/world/pack'
import { lustincity } from '../src/worlds/lustincity'
import type { TaskId } from '../src/prompts/types'
import type { GameModule } from '../src/kernel/types'
import type { GameState } from '../src/core/state'
import type { World } from '../src/world/types'
import type { NarrativeBrief, StoryHook } from '../src/core/types'
import { ENERGY_FIXTURE_ID, type EnergyFixtureState } from '../src/testing/fixtures'

export const dataPath = (p: string) => resolve(import.meta.dirname, '../src/worlds/lustincity/data', p)
export const readJson = (p: string) => JSON.parse(readFileSync(p, 'utf8'))

/**
 * 測試用的世界：內建世界沒有人物（ADR 0085），測試照舊用附帶的「原本的人物」那一包疊上去。
 * fullBase：內建的 base 包併上它；fullPacks：再加上其他內建的包
 */
export const fullPacks = (): unknown[] => [fullBase(), ...lustincity.packs.slice(1)]
export function fullBase(): any {
  const [base, cast] = [readJson(dataPath('base.json')), JSON.parse(JSON.stringify(lustincity.extras![0]))]
  const over = (a: { id: string }[], b: { id: string }[]) => [...a.filter((x) => !b.some((y) => y.id === x.id)), ...b]
  return { ...base, locations: over(base.locations, cast.locations), characters: cast.characters, start: cast.start, modules: mergeModuleData(base.modules, cast.modules) }
}

/** 測試預設的存檔種子（測試結果固定；要隨機種子的性質測試自己給） */
export const TEST_SEED = 20251216

/** 測機制的測試用固定站位，內建人物的作息改了也不影響；要測真的作息時用 opts.schedules（built-in-schedules.test.ts） */
const POSTS: Record<string, string> = {
  roommate_zhou: 'old_compound', bartender_ken: 'fsic_1f', resident_xu: 'fsic_23f', manager_gu: 'fsic_1f', startup_jiang: 'fsic_15f_startup', ops_fang: 'fsic_15f_studio',
  boss_shao: 'fsic_15f_studio_b', laundry_he: 'fsic_b1', guard_liang: 'fsic_1f', consultant_ye: 'fsic_b3', dorm_lu: 'university_dorm', dorm_song: 'university_dorm',
  sister_su: 'fsic_2312', lead_luo: 'fsic_15f_ktv', manager_qin: 'fsic_15f_club',
}
function standStill(w: World): void {
  for (const c of Object.values(w.characters)) {
    delete c.schedule
    delete c.knownOnly
    if (POSTS[c.id]) c.locationId = POSTS[c.id]
    else delete c.locationId
  }
}

/**
 * 測試用 Session：魔都迷途的世界包、預設提示詞組、假的 AI 服務，加上要測的模組。
 * opts.seed：存檔種子（預設 TEST_SEED）；opts.world：改世界（例：換曆法）。
 * 主角的描述預設當作已經抄進部位（partWork.seeded）：不然每個測試的第一輪最後都會多一次 summarization（ADR 0048）；
 * 要測那一次時用 opts.unsorted
 */
export function testSession(replies: Partial<Record<TaskId, FakeReply>>, modules: GameModule[] = [], opts: { seed?: number; world?: (w: World) => World; unsorted?: boolean; schedules?: boolean } = {}) {
  const loaded = loadWorld([fullBase(), readJson(dataPath('worldbook.json'))]).world
  if (!opts.schedules) standStill(loaded)
  const world = opts.world ? opts.world(loaded) : loaded
  const fake = createFakeProvider(replies, 'anthropic')
  const ai = new AiRouter(defaultAiConfig(), [fake])
  const state = newGameFromWorld(world, { seed: opts.seed ?? TEST_SEED })
  if (!opts.unsorted) state.protagonist.partWork = { notes: [], steps: {}, seeded: true }
  return { session: watched(createSession({ world, prompts: defaultPromptSet(), ai, modules, state })), fake }
}

/**
 * 寫給 AI 的話（StoryHook.ai，和 player 不同的）出現在玩家看得到的地方（INV-135、ADR 0071）：紀要、系統紀錄、本輪變化、確認卡、
 * 照常過停下的理由。回傳漏出去的那幾句。比的是「哪一欄寫的」，不看字詞。
 * 用 testSession、saveAndLoad 開的局每個測試之後都會自動檢查一次（下面的 afterEach）
 */
export function aiOnlyShown(s: Session): string[] {
  const events = allEvents(s)
  const secret = new Set<string>()
  const shown: string[] = []
  for (const e of events) {
    if (e.summary && e.visibility !== 'hidden') shown.push(e.summary)
    if (e.type === 'turn_resolved') {
      const b = e.payload.brief as NarrativeBrief
      b.hooks?.forEach((h, i) => b.happened && h !== b.happened[i] && secret.add(h))
      shown.push(...b.facts, ...(b.carried ?? []), ...(b.happened ?? []))
    } else if (e.type === 'record_written' || e.type === 'record_revised') {
      const p = e.payload as { record?: { facts: string[]; text: string }; facts?: string[]; text?: string; carry?: { hooks?: StoryHook[] } }
      shown.push(...(p.record?.facts ?? p.facts ?? []), p.record?.text ?? p.text ?? '')
      for (const h of p.carry?.hooks ?? []) if (h.ai !== h.player) secret.add(h.ai)
    } else if (e.type === 'confirmation_requested') {
      const r = e.payload.request as { title: string; summary: string; consequences: string[] }
      shown.push(r.title, r.summary, ...r.consequences)
    }
  }
  return [...secret].filter((x) => shown.some((t) => t.includes(x)))
}

const opened: Session[] = []
/** 故意漏出去的局（測這個檢查本身的）：不要自動檢查 */
export const unwatched = (s: Session): Session => {
  opened.splice(opened.indexOf(s), 1)
  return s
}
function watched(s: Session): Session {
  opened.push(s)
  return s
}
afterEach(() => {
  for (const s of opened.splice(0)) expect(aiOnlyShown(s), '寫給 AI 的話出現在玩家看得到的地方（INV-135）').toEqual([])
})

/** 存檔（JSON）→ 讀檔：同一個世界、提示詞組與 AI，模組照原 session。edit：讀之前改存檔（例：改成舊版本存的樣子） */
export function saveAndLoad(s: Session, edit?: (data: ReturnType<typeof saveGame>) => void): Session {
  const data = JSON.parse(JSON.stringify(saveGame(s))) as ReturnType<typeof saveGame>
  edit?.(data)
  return watched(createSession({ world: s.world, prompts: s.prompts, ai: s.ai, modules: s.kernel.modules.filter((m) => m.tier !== 'core'), ...data }))
}

/** 測試模組（src/testing/fixtures.ts）的精力 */
export const energy = (s: { state: Pick<GameState, 'modules'> }) => (s.state.modules[ENERGY_FIXTURE_ID] as EnergyFixtureState).energy

/** 結果相關的狀態（不含事件日誌與序號）：重播一致（INV-3）比的就是這些 */
export const coreOf = (st: GameState) => ({ turn: st.turn, time: st.time, protagonist: st.protagonist, locationId: st.locationId, facts: st.facts, npcs: st.npcs, records: st.records, narrative: st.narrative, pending: st.pending, scene: st.scene, seed: st.seed, modules: st.modules })

/** 每一個分支都能從根重播出它最新的狀態（INV-3 在分支上的版本） */
export function eachBranchReplays(s: Session) {
  const all = allEvents(s)
  for (const b of s.timeline.branches) {
    const lin = lineageOf(s.timeline, all, b.id)
    const tip = lin.at(-1)?.seq ?? s.timeline.root.seq
    // 根已經包含 root.seq 以前的事件（舊存檔讀進來時的狀態）
    const fromRoot = s.kernel.replay(s.timeline.root.state, lin.filter((e) => e.seq > s.timeline.root.seq))
    expect(coreOf(fromRoot), b.id).toEqual(coreOf(stateAt(s, b.id, tip)))
  }
}
