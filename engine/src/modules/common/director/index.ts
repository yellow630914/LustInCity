// director（題材模組）：每隔幾輪請便宜的 AI 給正文一句方向，和玩家的「想看到／不想看到」
// （dev/work/M10-director.md；ADR 0055、0058 §1；INV-105、106、114）。
//
// - 只給方向，不改任何別的資料：方向是正文的提示詞片段（不進判定摘要的鉤子），意圖解析、萃取、整理記憶看不到。
// - 劇本的鉤子到日子直接變成方向（時間推進的 tick），不叫 AI；鉤子給完以前不另外問。
// - 開新局是「一般」（onNewGame）；initState 是「關」，加這個模組之前的存檔與它的時間線根狀態補出來都是關。
// - 玩家的設定與「拿掉」是立刻生效的指令（每個分支都有）；事件都沒有 summary，不進本輪變化（方向會劇透）。
// - 查詢：director.prefs（給介面：檔位、兩段話、目前的方向）。

import type { GameModule, GameState, ModuleContext } from '../../../kernel'
import { clipText, earlier } from '../../../kernel'
import { directorJob } from './ask'
import { dataProblems, seedProblem, startSeeds } from './data'
import { dueSeed, liveDirection, removedFilter, stateOf, visibleTurn } from './logic'
import { DIRECTION_MAX, DIRECTOR_ID, LEVELS, PAST_MAX, PREF_MAX, type DirectorLevel, type DirectorState, type Seed } from './types'

export { DIRECTOR_ID } from './types'
export type { Direction, DirectorLevel, DirectorState, Seed } from './types'

/** 正文片段：試寫定稿（改過的 D2） */
const DIRECTION_NOTE =
  '這只是一個方向，不是一定要寫。先把玩家這一輪說的事寫到做成：要去哪裡就寫到了那裡，不在出門前攔住主角。接得上才帶進一點，放在過程中或結尾；人不在場、接不上就先不寫，不要為了它讓人提早出現。最近的正文已經寫過這件事，就不再提，除非玩家自己問起。寫到主角要回應或決定的地方就停。'
/** 雙視角（ADR 0080；使用者 2026-12-26） */
const DUAL_NOTE =
  '玩家開著雙視角：這一輪在場的人心裡有主角看不到的東西（盤算、瞞著主角的事、對主角的看法）時，正文裡插一段那個人的視角，用第三人稱寫他看到的、心裡想的，前後各空一行，一開頭就讓人看得出是誰。一輪最多一段，篇幅不超過三分之一；沒有值得寫的就不寫。其他段落照原本的人稱。主角不會因為這一段知道任何事，後面的反應只照主角自己看到、聽到的寫；正文仍然結束在主角這邊。'
const AVOID_NOTE = '劇情不往這裡帶；走到了就換個方向或一句帶過，不要解釋為什麼。'

const slice = (state: GameState) => state.modules[DIRECTOR_ID] as DirectorState
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const reject = (reason: string) => ({ ok: false as const, severity: 'reject' as const, reason })

/** 拿到一個新方向：放在手上，記進「前幾次」 */
function take(st: DirectorState, id: string, text: string, turn: number) {
  st.current = { id, text, turn }
  st.past = [...st.past, text].slice(-PAST_MAX)
}

/** 玩家要改的欄位（沒給的不在裡面） */
interface PrefPatch { level?: DirectorLevel; wish?: string; avoid?: string; dual?: boolean }
function prefsOf(p: Record<string, unknown>): PrefPatch | string {
  const out: PrefPatch = {}
  if (p.dual !== undefined) {
    if (typeof p.dual !== 'boolean') return '雙視角只有開、關'
    out.dual = p.dual
  }
  if (p.level !== undefined) {
    if (!LEVELS.includes(p.level as DirectorLevel)) return '故事的推力只有關、少、一般'
    out.level = p.level as DirectorLevel
  }
  for (const k of ['wish', 'avoid'] as const) {
    if (p[k] === undefined) continue
    if (typeof p[k] !== 'string') return '要寫文字'
    out[k] = clipText((p[k] as string).trim(), PREF_MAX)
  }
  return Object.keys(out).length ? out : '沒有要改的東西'
}

function prefs(ctx: ModuleContext) {
  const st = stateOf(ctx)
  const d = st.level === 'off' ? null : liveDirection(ctx)
  return { level: st.level, wish: st.wish, avoid: st.avoid, dual: !!st.dual, direction: d && !removedFilter(ctx)(d.text) ? { id: d.id, text: d.text } : null }
}

export const directorModule: GameModule<DirectorState> = {
  id: DIRECTOR_ID,
  name: '導演與故事偏好',
  tier: 'common',
  chapter: '14 章 §2、16 章 §3',
  dependencies: ['core.time'],
  initState: (world) => ({ level: 'off', wish: '', avoid: '', current: null, seeds: startSeeds(world), asked: null, past: [] }),
  onNewGame: (ctx) => {
    if (stateOf(ctx).level !== 'normal') ctx.emit('story_pref_set', { level: 'normal' })
  },
  checkData: (world) => dataProblems(world),
  events: {
    /** { level?, wish?, avoid? }：改完的值 */
    story_pref_set: {
      reduce(state, e) {
        const st = slice(state)
        if (e.payload.level !== undefined) st.level = e.payload.level as DirectorLevel
        if (e.payload.wish !== undefined) st.wish = str(e.payload.wish)
        if (e.payload.avoid !== undefined) st.avoid = str(e.payload.avoid)
        if (e.payload.dual === true) st.dual = true
        else if (e.payload.dual === false) delete st.dual
      },
      hidden: true,
    },
    /** { id, text, turn, askedTurn, time }：問過 AI 了；text 空的是「這次不用」 */
    direction_noted: {
      reduce(state, e) {
        const st = slice(state)
        st.asked = { turn: Number(e.payload.askedTurn), time: Number(e.payload.time) }
        const text = str(e.payload.text)
        if (text) take(st, str(e.payload.id), text, Number(e.payload.turn))
        else st.current = null
      },
      hidden: true,
    },
    /** { seed, id, text, turn }：到日子的鉤子變成方向 */
    direction_seeded: {
      reduce(state, e) {
        const st = slice(state)
        const seed = st.seeds.find((s) => s.id === e.payload.seed)
        if (seed) seed.used = true
        take(st, str(e.payload.id), str(e.payload.text), Number(e.payload.turn))
      },
      hidden: true,
    },
    /** { id, day, text } 或 { id, removed: true }：玩家改這一局的劇情節點（ADR 0086）。已經給過的留著「給過」 */
    seed_edited: {
      reduce(state, e) {
        const st = slice(state)
        const id = str(e.payload.id)
        const at = st.seeds.findIndex((s) => s.id === id)
        if (e.payload.removed) {
          if (at >= 0) st.seeds.splice(at, 1)
          return
        }
        const next: Seed = { id, day: Number(e.payload.day), text: str(e.payload.text), ...(st.seeds[at]?.used ? { used: true } : {}) }
        if (at >= 0) st.seeds[at] = next
        else st.seeds.push(next)
      },
      hidden: true,
    },
    /** { id, seed?, turn }：玩家拿掉的。套到別的分支時手上可能不是它：不動手上的，鉤子一樣算用掉 */
    direction_dropped: {
      reduce(state, e) {
        const st = slice(state)
        const seed = st.seeds.find((s) => s.id === e.payload.seed)
        if (seed) seed.used = true
        if (st.current?.id !== e.payload.id) return
        st.current = null
        st.freed = earlier(Number(e.payload.turn), state.turn)
      },
      hidden: true,
    },
  },
  commands: [
    {
      type: 'set_story_pref',
      tier: 1,
      label: '故事偏好',
      description: '改故事的推力與想看到、不想看到的',
      sources: ['ui'],
      instant: true,
      params: { level: 'off、light 或 normal', wish: '想看到的', avoid: '不想看到的', dual: 'true／false：雙視角' },
      validate(_ctx, cmd) {
        const p = prefsOf(cmd.params)
        return typeof p === 'string' ? reject(p) : { ok: true }
      },
      resolve(ctx, cmd) {
        const p = prefsOf(cmd.params)
        if (typeof p !== 'string') ctx.emit('story_pref_set', { ...p })
      },
    },
    {
      type: 'edit_seed',
      tier: 1,
      label: '劇情節點',
      description: '新增、修改或刪掉這一局的劇情節點',
      sources: ['ui'],
      instant: true,
      params: { id: '哪一個；省略＝新增', day: '第幾天', text: '會發生什麼', remove: 'true：刪掉' },
      validate(ctx, cmd) {
        const { id, day, text, remove } = cmd.params
        if (id !== undefined) {
          const seed = stateOf(ctx).seeds.find((s) => s.id === id)
          if (!seed) return reject('沒有這個劇情節點')
          if (seed.used) return reject('這一個已經給過正文了')
        }
        if (remove === true) return id === undefined ? reject('沒有寫要刪哪一個') : { ok: true }
        const why = seedProblem(day, text)
        return why ? reject(why) : { ok: true }
      },
      resolve(ctx, cmd) {
        const { id, day, text, remove } = cmd.params
        if (remove === true) ctx.emit('seed_edited', { id, removed: true })
        else ctx.emit('seed_edited', { id: id ?? `mine${ctx.state.nextSeq}`, day: Number(day), text: String(text).trim() })
      },
    },
    {
      type: 'drop_direction',
      tier: 1,
      label: '拿掉目前的方向',
      description: '拿掉導演目前給的方向',
      sources: ['ui'],
      instant: true,
      params: {},
      validate: (ctx) => (liveDirection(ctx) ? { ok: true } : reject('現在沒有方向')),
      resolve(ctx) {
        const d = liveDirection(ctx)!
        ctx.emit('direction_dropped', { id: d.id, ...(d.id.startsWith('seed:') ? { seed: d.id.slice('seed:'.length) } : {}), turn: ctx.state.turn })
      },
    },
    {
      type: 'note_direction',
      tier: 1,
      label: '故事的方向',
      description: '收 AI 想的方向',
      sources: ['system'],
      unlisted: true,
      params: { result: 'AI 回的 JSON 物件' },
      validate(ctx, cmd) {
        const r = cmd.params.result as Record<string, unknown> | null | undefined
        if (typeof r?.direction !== 'string') return reject('沒有 direction')
        return liveDirection(ctx) ? reject('手上已經有方向') : { ok: true }
      },
      resolve(ctx, cmd) {
        const raw = str((cmd.params.result as Record<string, unknown>).direction)
        const text = clipText(raw.replace(/\s+/g, ' ').trim(), DIRECTION_MAX)
        ctx.emit('direction_noted', { id: `d${ctx.state.nextSeq}`, text, turn: visibleTurn(ctx), askedTurn: ctx.state.turn, time: ctx.state.time })
      },
    },
  ],
  ticks: [
    {
      // 每次時間推進都看：到日子那一刻不能給（場景中、手上有方向）的，之後能給時補上
      id: 'director.seeds',
      interval: 'on_time_advance',
      run(ctx) {
        const seed = dueSeed(ctx)
        if (seed) ctx.emit('direction_seeded', { seed: seed.id, id: `seed:${seed.id}`, text: seed.text, turn: visibleTurn(ctx) })
      },
    },
  ],
  contributes: {
    upkeepJobs: (ctx) => directorJob(ctx),
  },
  prompt: [
    {
      // 只給正文（tasks 省略）：意圖解析與萃取看不到（INV-106）
      id: 'director.avoid',
      title: '玩家不想看到的',
      placement: 'state',
      order: 900,
      render: (ctx) => {
        const { avoid } = stateOf(ctx)
        return avoid ? `${avoid}\n${AVOID_NOTE}` : null
      },
    },
    {
      id: 'director.dual',
      title: '雙視角',
      placement: 'state',
      order: 905,
      render: (ctx) => (stateOf(ctx).dual ? DUAL_NOTE : null),
    },
    {
      id: 'director.direction',
      title: '接下來可以發生',
      placement: 'state',
      order: 910,
      render: (ctx) => {
        if (stateOf(ctx).level === 'off' || ctx.state.scene) return null
        const d = liveDirection(ctx)
        return d && !removedFilter(ctx)(d.text) ? `${d.text}\n${DIRECTION_NOTE}` : null
      },
    },
  ],
  queries: {
    /** → { level, wish, avoid, direction: { id, text } | null }（介面的故事偏好；方向會劇透，收起來放） */
    prefs: (ctx) => prefs(ctx),
    /** → Seed[]：這一局的劇情節點（會劇透） */
    seeds: (ctx) => structuredClone(stateOf(ctx).seeds),
  },
}
