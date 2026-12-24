// 測試用的模組（測試基礎建設，dev/test-harness.md）：用到 kernel 每一個掛點的最小模組。
// engine 的測試與 ui 的 e2e 測試模式共用；不在任何 WorldDefinition 裡，正式遊戲不會載入。
// 名稱不得和正式模組的指令、事件相同（e2e 的測試模式同時載世界模組與測試模組，名稱全域唯一，重複時 kernel 丟錯）；
// 撞到正式模組要用的名稱時改成 test_ 開頭（ADR 0041 §3：test_sign_contract、test_contract_signed、test_contract_declined）。
// 寫新模組時可以照抄：事件定義（摘要、圖示、撤銷）、L1 / L2 指令、驗證與值域的夾值、主角的重大決定（confirm）與拒絕的後果、
// 判定類的行動（judged：擲骰，萃取不能用）、亂數（擲骰的結果寫進事件 payload）、tick、prompt 片段、萃取提示、狀態欄、查詢、
// 地點動作的按鈕（actions，ADR 0013）、記憶掛點與事件的重要度下限（memory、EventDef.importance，ADR 0010）。
// 另外幾個不在 FIXTURE_MODULES 的範例：事件訂閱與後續指令（scheduleFixture，ADR 0012）、場景模式（sceneFixture，ADR 0014）、
// 面板與狀態欄的面板入口、摺疊、檔位字、分頁（panelFixture，ADR 0030、0035）、裝置（mailboxFixture，ADR 0052），
// 以及旁人的聲音、App 動作、有自己的畫面與側欄的場景（boardFixture，ADR 0051、0052）。

import type { AppBlock, AppCard, AppRow, ChatLine, GameModule, GameTime, ModuleContext, Notice, Resolution, SceneScreen, SideLine } from '../kernel'
import { chatLines, dayNumberOf, dayStart, formatWorldTime } from '../kernel'

export interface EnergyFixtureState {
  energy: number
  signed: boolean
  /** 拒絕簽約的次數（拒絕的後果由模組決定） */
  declined: number
  /** 上一次碰運氣擲出的點數（0：還沒擲過） */
  lastRoll: number
  /** 上一次上班結束的遊戲時間（-1：還沒上過班；舊的測試存檔沒有） */
  lastWork?: number
}

export const ENERGY_FIXTURE_ID = 'test.energy'

const slice = (state: { modules: Record<string, unknown> }) => state.modules[ENERGY_FIXTURE_ID] as EnergyFixtureState
/** 事件摘要與判定事實共用同一句 */
const luckText = (p: Record<string, unknown>) => `碰運氣：擲出 ${Number(p.roll)}（${p.success ? '成功' : '失敗'}）`
const clamp = (v: number) => Math.max(0, Math.min(100, v))
/** 上一次班花的時間與精力 */
export const WORK_MINUTES = 120
export const WORK_COST = 15
const energyOf = (ctx: ModuleContext) => ctx.slice<EnergyFixtureState>(ENERGY_FIXTURE_ID)!.energy
/** 精力低於這個值時，記憶掛點提供「精力透支」 */
export const TIRED_BELOW = 30

export const energyFixture: GameModule<EnergyFixtureState> = {
  id: ENERGY_FIXTURE_ID,
  name: '精力（測試）',
  tier: 'common',
  dependencies: ['core.time'],
  initState: () => ({ energy: 80, signed: false, declined: 0, lastRoll: 0, lastWork: -1 }),
  events: {
    // payload 的 delta 是實際的變化量（resolve 先夾好值），撤銷時反向就能精確還原
    energy_changed: {
      reduce(state, e) {
        const st = slice(state)
        st.energy = clamp(st.energy + Number(e.payload.delta))
      },
      summary: (e) => (Number(e.payload.delta) ? `精力 ${Number(e.payload.delta) > 0 ? '+' : ''}${Number(e.payload.delta)}` : null),
      icon: 'heart',
      undo: (ctx, e) => void ctx.emit('energy_changed', { delta: -Number(e.payload.delta) }),
    },
    test_contract_signed: {
      reduce: (state) => void (slice(state).signed = true),
      summary: () => '簽下測試合約',
      icon: 'scroll',
      // 主角的一個決定：撤銷時 kernel 連它帶出的一切改回去，不用寫反向（ADR 0070）
      undo: true,
      // 涉及合約的紀要重要度至少 4（02 章 §2.2.1）：萃取給得再低，這一輪的紀要也是 4
      importance: 4,
    },
    test_contract_declined: {
      reduce: (state) => void (slice(state).declined += 1),
      summary: () => '對方記下你拒絕了',
      icon: 'frown',
    },
    // 上班（引擎判定的結果，不寫 undo）：{ end }
    worked: {
      reduce: (state, e) => void (slice(state).lastWork = Number(e.payload.end)),
      summary: () => '上了一段班',
      icon: 'briefcase',
    },
    // 擲骰的結果寫在 payload：reducer 只讀 payload，重播不擲骰（ADR 0005）。引擎判定的結果，不寫 undo
    luck_rolled: {
      reduce: (state, e) => void (slice(state).lastRoll = Number(e.payload.roll)),
      summary: (e) => luckText(e.payload),
      icon: 'shuffle',
    },
  },
  commands: [
    {
      type: 'rest',
      tier: 1,
      label: '休息',
      description: '休息，恢復精力',
      params: {},
      resolve(ctx, _cmd, out) {
        ctx.emit('time_advanced', { minutes: 60 })
        const cur = ctx.slice<EnergyFixtureState>(ENERGY_FIXTURE_ID)!.energy
        ctx.emit('energy_changed', { delta: clamp(cur + 20) - cur })
        out.facts.push('休息了一小時')
      },
    },
    {
      // AI 的輸出照記，不限制「一次變多少」（ADR 0019、0021）：
      // - 一次變多少是故事上的判斷，寫在參數說明（提示詞），意圖解析與萃取都看得到；
      // - 精力的值域 0–100 是模組的規則（結構），在 resolve 夾好，事件記實際的變化量（撤銷時反向才精確）；
      // - validate 只擋看不懂的數字。
      type: 'modify_energy',
      tier: 2,
      label: '精力變化',
      description: '正文中精力明顯變化時記下',
      params: { delta: '變化量（正數恢復、負數消耗，照正文的程度估計，一般一次在 ±30 以內）' },
      validate(_ctx, cmd) {
        const d = Number(cmd.params.delta)
        if (!Number.isFinite(d)) return { ok: false, severity: 'reject', reason: '數值無效' }
        return { ok: true }
      },
      resolve(ctx, cmd) {
        const cur = ctx.slice<EnergyFixtureState>(ENERGY_FIXTURE_ID)!.energy
        ctx.emit('energy_changed', { delta: clamp(cur + Number(cmd.params.delta)) - cur })
      },
    },
    {
      // 花時間、扣精力的行動：介面按鈕（actions 的 test.work）與玩家打字（意圖解析）都送它（附錄 C 階段 1 的驗證）
      type: 'work',
      tier: 1,
      label: '上班',
      description: `上班（花 ${WORK_MINUTES / 60} 小時，精力 −${WORK_COST}）`,
      params: {},
      // 花多久由引擎決定：萃取不能用（正文寫的上班，萃取用 modify_energy、advance_time 照正文記錄）
      judged: true,
      // 合不合理（寫正文之前）：精力不夠就不能上班。按鈕灰掉的理由也是這一句（ADR 0013）
      plausibility: (ctx) => (energyOf(ctx) < WORK_COST ? { ok: false, severity: 'reject', reason: '精力不夠' } : { ok: true }),
      resolve(ctx, _cmd, out) {
        ctx.emit('time_advanced', { minutes: WORK_MINUTES })
        const cur = energyOf(ctx)
        ctx.emit('energy_changed', { delta: clamp(cur - WORK_COST) - cur })
        ctx.emit('worked', { end: ctx.state.time })
        out.facts.push(`上了 ${WORK_MINUTES / 60} 小時的班`)
      },
    },
    {
      type: 'try_luck',
      tier: 1,
      label: '碰運氣',
      description: '碰運氣（擲 1–100，不超過精力就成功）',
      params: {},
      // 擲骰的行動：結果在寫正文之前由引擎決定，萃取不能用（ADR 0007）
      judged: true,
      resolve(ctx, _cmd, out) {
        const target = ctx.slice<EnergyFixtureState>(ENERGY_FIXTURE_ID)!.energy
        // 亂數只在 resolve 裡擲，由「存檔種子 + 下一個事件（luck_rolled）的序號」決定
        const roll = ctx.rng.int(1, 100)
        const payload = { roll, target, success: roll <= target }
        ctx.emit('luck_rolled', payload)
        out.facts.push(luckText(payload))
      },
    },
    {
      type: 'test_sign_contract',
      tier: 1,
      label: '簽約',
      description: '簽下測試合約',
      params: {},
      validate: (ctx) => (ctx.slice<EnergyFixtureState>(ENERGY_FIXTURE_ID)!.signed ? { ok: false, severity: 'reject', reason: '已經簽過了' } : { ok: true }),
      // 主角的重大決定（ADR 0008）：玩家自己說要簽就直接簽；話有歧義時用這張確認卡問；正文寫主角簽了的照記、通知玩家（ADR 0068）
      confirm: () => ({ title: '簽署：測試合約', summary: '簽了就不能反悔', consequences: ['每天要上工'] }),
      declined(ctx, _cmd, out) {
        ctx.emit('test_contract_declined')
        out.facts.push('對方臉色沉了下來')
      },
      resolve(ctx, _cmd, out) {
        ctx.emit('test_contract_signed')
        out.facts.push('簽了約')
      },
    },
  ],
  ticks: [
    {
      id: 'drain',
      interval: 'hour',
      run(ctx, span) {
        const hours = Math.floor(span.to / 60) - Math.floor(span.from / 60)
        const cur = ctx.slice<EnergyFixtureState>(ENERGY_FIXTURE_ID)!.energy
        const delta = clamp(cur - 2 * hours) - cur
        if (delta) ctx.emit('energy_changed', { delta })
      },
    },
  ],
  prompt: [{ id: 'energy', title: '精力', placement: 'state', tasks: ['narration'], render: (ctx) => `精力 ${ctx.slice<EnergyFixtureState>(ENERGY_FIXTURE_ID)?.energy}` }],
  extraction: [{ id: 'energy', text: '主角明顯變累或恢復精神時，用 modify_energy 記下' }],
  status: [{ id: 'energy', title: '身體', render: (ctx) => [{ label: '精力', kind: 'meter', value: ctx.slice<EnergyFixtureState>(ENERGY_FIXTURE_ID)!.energy, max: 100 }] }],
  // 記憶掛點（ADR 0010）：會一直累積、要讓 AI 想起的東西用 memory（打分與裝填由核心做），不用 prompt 片段。
  // 範例：精力透支時提供一段記憶（模組自己寫入選理由）
  memory: [
    {
      id: 'tired',
      collect: (ctx) =>
        energyOf(ctx) < TIRED_BELOW ? [{ id: `${ENERGY_FIXTURE_ID}:tired`, kind: 'body', text: '主角最近精力透支，做什麼都提不起勁', importance: 3, reasons: ['身體狀態'] }] : [],
    },
  ],
  queries: {
    current: (ctx) => ctx.slice<EnergyFixtureState>(ENERGY_FIXTURE_ID)?.energy,
    /** 上一次上班結束的遊戲時間（沒上過班：-1） */
    lastWork: (ctx) => ctx.slice<EnergyFixtureState>(ENERGY_FIXTURE_ID)?.lastWork ?? -1,
  },
  // 地點動作（ADR 0013）：按鈕送 L1 指令，不經意圖解析。規則（花多久、扣多少）在指令裡，這裡只描述按鈕
  actions: [
    { id: 'test.rest', label: '休息', command: 'rest', icon: 'bed', hint: '休息一小時，精力 +20', order: 10 },
    {
      id: 'test.work',
      label: '上班',
      command: 'work',
      icon: 'briefcase',
      hint: `花 ${WORK_MINUTES / 60} 小時，精力 −${WORK_COST}`,
      order: 20,
      // 不寫 blocked：引擎用 work 的合理性檢查試算，精力不夠時灰掉，理由「精力不夠」
    },
  ],
}

/** 測試模式載入的模組 */
export const FIXTURE_MODULES: GameModule[] = [energyFixture]

// ---- 事件訂閱與後續指令（ADR 0012）：之後的組織排班、帳單、課表照這個寫 ----

export interface ScheduleFixtureState {
  /** 排過的班：模組自己的鍵 → 班 */
  shifts: Record<string, { ref: string; title: string; start: number; status: 'scheduled' | 'done' | 'missed' }>
}

export const SCHEDULE_FIXTURE_ID = 'test.schedule'
/** 簽約後的第一次上工：隔天 09:00，四小時 */
export const FIRST_SHIFT = { ref: 'first_shift', title: '第一次上工', hour: 9, minutes: 240 }

type Shift = ScheduleFixtureState['shifts'][string]
/** 事件摘要與判定的事實共用同一句（「第一次上工：缺席」） */
const checkedText = (title: string | undefined, attended: boolean) => `${title ?? '上工'}：${attended ? '有到' : '缺席'}`
const shiftsOf = (state: { modules: Record<string, unknown> }) => state.modules[SCHEDULE_FIXTURE_ID] as ScheduleFixtureState
const shiftOf = (p: Record<string, unknown>) => p.shift as Shift

/**
 * 測試用的排班模組：聽別的模組的事件（不 import 它們），用後續指令排進行事曆，再聽行事曆的結束判定有沒有到。
 * 要讓正文與記憶知道的判定結果，訂閱自己寫 out.facts（和事件摘要同一句）；單是事件摘要只進本輪變化面板（P-14）。
 * - 合約簽下（test.energy 的 test_contract_signed）→ 自己記一筆班（shift_planned）→ 後續指令 add_calendar_entry（ref 是班的鍵）
 * - 行事曆項目結束（core.calendar 的 calendar_entry_ended，owner 是自己）→ 查上一次上班的時間（test.energy.lastWork）→ 有到／缺席
 * 不在 FIXTURE_MODULES 裡（介面的測試模式不載入）。
 */
export const scheduleFixture: GameModule<ScheduleFixtureState> = {
  id: SCHEDULE_FIXTURE_ID,
  name: '排班（測試）',
  tier: 'common',
  dependencies: ['core.calendar'],
  initState: () => ({ shifts: {} }),
  events: {
    shift_planned: {
      reduce: (state, e) => void (shiftsOf(state).shifts[shiftOf(e.payload).ref] = structuredClone(shiftOf(e.payload))),
      summary: (e) => `排班：${shiftOf(e.payload).title}`,
      icon: 'briefcase',
    },
    /** { ref, attended } */
    shift_checked: {
      reduce(state, e) {
        const sh = shiftsOf(state).shifts[String(e.payload.ref)]
        if (sh) shiftsOf(state).shifts[sh.ref] = { ...sh, status: e.payload.attended ? 'done' : 'missed' }
      },
      summary: (e, ctx) => checkedText(ctx.slice<ScheduleFixtureState>(SCHEDULE_FIXTURE_ID)?.shifts[String(e.payload.ref)]?.title, !!e.payload.attended),
      icon: 'briefcase',
    },
  },
  subscribe: [
    {
      id: 'schedule.on_signed',
      events: ['test_contract_signed'],
      run(ctx, _e, out) {
        const start = dayStart(dayNumberOf(ctx.state.time) + 1) + FIRST_SHIFT.hour * 60
        const shift: Shift = { ref: FIRST_SHIFT.ref, title: FIRST_SHIFT.title, start, status: 'scheduled' }
        ctx.emit('shift_planned', { shift })
        // 要讓正文與記憶知道的結果寫進 out.facts（事件摘要只進本輪變化面板；P-14）
        out.facts.push(`排班：${shift.title}`)
        // 行事曆屬於別的模組：不直接改它的狀態，送它的指令（走同一條匯流排與驗證）
        ctx.dispatch('add_calendar_entry', { title: shift.title, start, minutes: FIRST_SHIFT.minutes, remind: 60, ref: shift.ref })
      },
    },
    {
      id: 'schedule.on_ended',
      events: ['calendar_entry_ended'],
      run(ctx, e, out) {
        if (e.payload.owner !== SCHEDULE_FIXTURE_ID) return
        const sh = ctx.slice<ScheduleFixtureState>(SCHEDULE_FIXTURE_ID)?.shifts[String(e.payload.ref)]
        if (!sh || sh.status !== 'scheduled') return
        const last = ctx.query<number>('test.energy.lastWork') ?? -1
        const attended = last >= sh.start
        ctx.emit('shift_checked', { ref: sh.ref, attended })
        // 判定的結果：正文與記憶都要知道（判定時進這一輪的判定摘要；萃取推進時間時進紀要，並留給下一輪的判定摘要）
        out.facts.push(checkedText(sh.title, attended))
      },
    },
  ],
}

// ---- 場景模式（ADR 0014）：之後的親密場景、直播、手機對話、電梯短場景照這個寫 ----

export interface SceneFixtureState {
  /** 這一次約會進行到第幾回合 */
  round: number
  /** 上一回合擲出的氣氛（1–6） */
  mood: number
}

export const SCENE_FIXTURE_ID = 'test.scene'
/** 約會最多幾回合（之後由引擎結束） */
export const DATE_ROUNDS = 3
export const DATE_ROUND_MINUTES = 10

const dateOf = (state: { modules: Record<string, unknown> }) => state.modules[SCENE_FIXTURE_ID] as SceneFixtureState

/**
 * 測試用的場景模式：
 * - 約會（test_date，要玩家開口）：start_date（L1）進入；模式中只能用 date_act、wait（和 kernel 的回答確認、撤銷、結束場景）；
 *   每一輪由模式的 turn 推進 10 分鐘、擲一次氣氛；第 3 回合後引擎結束（「時間到了」）；正文篇幅 300–600；
 *   模式中的 prompt 片段只在約會中出現。玩家隨時可以按「結束約會」（kernel 的 end_scene）。
 * - 偶遇（test_encounter，引擎也可以開始）：碰運氣成功（test.energy 的 luck_rolled）時由訂閱進入；下一輪結束。
 * 不在 FIXTURE_MODULES 裡（介面的測試模式不載入）。
 */
export const sceneFixture: GameModule<SceneFixtureState> = {
  id: SCENE_FIXTURE_ID,
  name: '場景（測試）',
  tier: 'common',
  dependencies: ['core.time', 'core.people'],
  initState: () => ({ round: 0, mood: 0 }),
  scenes: [
    {
      id: 'test_date',
      label: '約會',
      enter: 'player',
      commands: ['date_act', 'wait'],
      length: { min: 300, max: 600 },
      prompt: [
        {
          id: 'test_date.rule',
          title: '約會中',
          placement: 'state',
          tasks: ['narration'],
          render: (ctx) => `約會的第 ${ctx.slice<SceneFixtureState>(SCENE_FIXTURE_ID)?.round ?? 0} 回合：只寫這 ${DATE_ROUND_MINUTES} 分鐘，停在還在進行的時刻。`,
        },
      ],
      turn(ctx, out) {
        // 先算好再發事件（ctx.slice 是即時的狀態，發完事件就變了）
        const round = ctx.slice<SceneFixtureState>(SCENE_FIXTURE_ID)!.round + 1
        const mood = ctx.rng.int(1, 6)
        ctx.emit('time_advanced', { minutes: DATE_ROUND_MINUTES })
        ctx.emit('date_round', { round, mood })
        out.facts.push(`約會第 ${round} 回合，氣氛 ${mood}`)
        if (round >= DATE_ROUNDS) ctx.scene.exit('時間到了')
      },
    },
    {
      id: 'test_encounter',
      label: '偶遇',
      enter: 'engine',
      length: { min: 100, max: 300 },
      turn: (ctx) => ctx.scene.exit('擦身而過'),
    },
  ],
  events: {
    /** { with }：約會開始（回合歸零） */
    date_started: {
      reduce: (state) => void Object.assign(dateOf(state), { round: 0, mood: 0 }),
    },
    /** { round, mood }：一回合（擲骰的結果在 payload） */
    date_round: {
      reduce: (state, e) => void Object.assign(dateOf(state), { round: Number(e.payload.round), mood: Number(e.payload.mood) }),
      summary: (e) => `約會第 ${Number(e.payload.round)} 回合：氣氛 ${Number(e.payload.mood)}`,
      icon: 'heart',
    },
  },
  commands: [
    {
      type: 'start_date',
      tier: 1,
      label: '約會',
      description: '和某人開始約會（進入約會場景）',
      params: { with: '對象的人物 id 或名字' },
      validate(ctx, cmd) {
        const hit = ctx.entities.find('npc', cmd.params.with)[0]
        if (!hit) return { ok: false, severity: 'reject', reason: '沒有這個人' }
        return hit.id === cmd.params.with ? { ok: true } : { ok: false, severity: 'clamp', reason: '以名字指定對象', fixed: { ...cmd, params: { with: hit.id } } }
      },
      resolve(ctx, cmd, out) {
        const id = String(cmd.params.with)
        // 先進入模式（不允許時 kernel 把這個指令改成被拒絕的一行），再發自己的事件
        ctx.scene.enter('test_date', { participants: [id] })
        ctx.emit('date_started', { with: id })
        out.facts.push(`和${ctx.query<string>('core.people.label', id) ?? id}開始約會`)
      },
    },
    {
      type: 'date_act',
      tier: 1,
      label: '約會的行動',
      description: '約會中的一個行動',
      params: { act: '做什麼' },
      scenes: ['test_date'],
      resolve(_ctx, cmd, out) {
        out.facts.push(`主角${String(cmd.params.act ?? '').trim() || '靠近了一點'}`)
      },
    },
  ],
  subscribe: [
    {
      // 引擎開始的被動遭遇：碰運氣成功 → 偶遇（訂閱的事件記在 system 帳上；要玩家開口的模式這裡進不去）
      id: 'scene.encounter',
      events: ['luck_rolled'],
      run(ctx, e) {
        if (e.payload.success && !ctx.scene.current) ctx.scene.enter('test_encounter')
      },
    },
  ],
  actions: [
    {
      id: 'test.start_date',
      label: '約會',
      command: 'start_date',
      icon: 'heart',
      order: 30,
      // 對象：最近見過的人
      params: (ctx) => ({ with: latestNpc(ctx) ?? '' }),
      when: (ctx) => !ctx.scene.current && !!latestNpc(ctx),
    },
    { id: 'test.hold_hands', label: '牽手', command: 'date_act', params: { act: '牽起對方的手' }, icon: 'hand', order: 31 },
  ],
}

/** 最近見過的人（沒有見過任何人時：第一個人物） */
function latestNpc(ctx: ModuleContext): string | undefined {
  const list = Object.values(ctx.state.npcs)
  return [...list].sort((a, b) => (b.lastSeenTurn ?? -1) - (a.lastSeenTurn ?? -1))[0]?.id
}

// ---- 面板（ADR 0030）：之後的帳務、衣櫃、關係頁、經歷時間軸、手機 App 照這個寫 ----

export interface PanelFixtureState {
  coins: number
  notes: string[]
}

export const PANEL_FIXTURE_ID = 'test.panel'
/** 數值條的上限 */
export const PANEL_COINS_MAX = 10

const panelOf = (state: { modules: Record<string, unknown> }) => state.modules[PANEL_FIXTURE_ID] as PanelFixtureState
const coinsOf = (ctx: ModuleContext) => ctx.slice<PanelFixtureState>(PANEL_FIXTURE_ID)!.coins
/** 事件摘要與判定的事實共用同一句 */
const spentText = (n: number) => `花掉 ${n} 枚硬幣`
const noteText = (text: string) => `記下：${text}`

/**
 * 測試用的面板模組（介面的 e2e 用 fixtures: 'all' 載入；dev/work/M3-panels-ui.md）。示範：
 * - 面板（panels）：遊戲的面板（工具列的入口、分節、數值條、按鈕、要先問玩家一個值的按鈕、收起的節、淡色的列）與人物頁（scope person）；
 * - 按鈕灰掉的理由由引擎用指令的驗證試算（「花掉 99 枚」：硬幣不夠），和真的送出時被拒絕的一行相同（INV-26）；
 * - 狀態欄的群組打開面板（panel）、預設摺疊（collapsed）、數值條旁的字（note）。
 * 不在 FIXTURE_MODULES 裡（介面的測試模式預設不載入）。
 */
export const panelFixture: GameModule<PanelFixtureState> = {
  id: PANEL_FIXTURE_ID,
  name: '面板（測試）',
  tier: 'common',
  initState: () => ({ coins: 5, notes: [] }),
  events: {
    /** { amount } */
    coins_spent: {
      reduce: (state, e) => void (panelOf(state).coins -= Number(e.payload.amount)),
      summary: (e) => spentText(Number(e.payload.amount)),
      icon: 'clipboard',
    },
    /** { text } */
    note_added: {
      reduce: (state, e) => void panelOf(state).notes.push(String(e.payload.text)),
      summary: (e) => noteText(String(e.payload.text)),
      icon: 'notes',
    },
  },
  commands: [
    {
      type: 'test_spend',
      tier: 1,
      label: '花硬幣',
      description: '花掉幾枚測試用的硬幣',
      params: { amount: '幾枚（正整數）' },
      // 可以當 App 動作的後續（ADR 0052）：布告欄的「打賞」
      afterApp: true,
      // 硬幣不會是負的：欄位的值域，所有來源都檢查（結構）。按鈕灰掉的理由也是這一句
      validate(ctx, cmd) {
        const n = Number(cmd.params.amount)
        if (!Number.isInteger(n) || n < 1) return { ok: false, severity: 'reject', reason: '數量無效' }
        const have = coinsOf(ctx)
        if (n > have) return { ok: false, severity: 'reject', reason: `硬幣不夠（只有 ${have} 枚）` }
        return { ok: true }
      },
      resolve(ctx, cmd, out) {
        const n = Number(cmd.params.amount)
        ctx.emit('coins_spent', { amount: n })
        out.facts.push(spentText(n))
      },
    },
    {
      type: 'test_note',
      tier: 1,
      label: '記一筆',
      description: '記下一件事',
      params: { text: '要記的事' },
      validate: (_ctx, cmd) => (typeof cmd.params.text === 'string' && cmd.params.text.trim() ? { ok: true } : { ok: false, severity: 'reject', reason: '沒有內容' }),
      resolve(ctx, cmd, out) {
        const text = String(cmd.params.text).trim()
        ctx.emit('note_added', { text })
        out.facts.push(noteText(text))
      },
    },
  ],
  // 分頁（ADR 0035）：遊戲面板與狀態欄群組在「測試」頁；人物頁沒有指定，在預設分頁
  tabs: [{ id: 'test', title: '測試', icon: 'clipboard', order: 900 }],
  panels: [
    {
      id: 'test.panel.main',
      title: '測試面板',
      icon: 'clipboard',
      order: 50,
      toolbar: true,
      tab: 'test',
      render(ctx) {
        const st = ctx.slice<PanelFixtureState>(PANEL_FIXTURE_ID)!
        return [
          { id: 'coins', title: '硬幣', rows: [{ id: 'coins', label: '硬幣', kind: 'meter', value: st.coins, max: PANEL_COINS_MAX }] },
          {
            id: 'acts',
            title: '動作',
            rows: [
              { id: 'spend1', text: '花一枚', buttons: [{ label: '花掉 1 枚', command: 'test_spend', params: { amount: 1 } }] },
              // 不寫能不能按：引擎用 test_spend 的驗證試算，硬幣不夠時灰掉
              { id: 'spend99', text: '花很多', buttons: [{ label: '花掉 99 枚', command: 'test_spend', params: { amount: 99 } }] },
              {
                id: 'note',
                text: '記一筆',
                // 要先問玩家一個值：介面把輸入填進 params.text；參數還沒有，引擎不試算
                buttons: [{ label: '記一筆', command: 'test_note', ask: { param: 'text', label: '要記什麼', kind: 'text', placeholder: '例：買牛奶' } }],
              },
            ],
          },
          {
            id: 'notes',
            title: '記下的',
            collapsed: true,
            rows: st.notes.length ? st.notes.map((text, i) => ({ id: `n${i}`, text })) : [{ id: 'none', text: '還沒有', muted: true }],
          },
        ]
      },
    },
    {
      // 人物對話框裡的一頁：subject 是 'pc'（主角）或人物 id
      id: 'test.panel.person',
      title: '測試人物頁',
      scope: 'person',
      render(ctx, subject) {
        if (!subject) return null
        const name = subject === 'pc' ? ctx.state.protagonist.name : (ctx.query<string>('core.people.label', subject) ?? ctx.state.npcs[subject]?.name ?? ctx.world.characters[subject]?.name ?? subject)
        return [{ id: 'who', rows: [{ id: 'who', label: '對象', text: name }] }]
      },
    },
  ],
  status: [
    {
      id: PANEL_FIXTURE_ID,
      title: '測試面板',
      icon: 'clipboard',
      order: 90,
      tab: 'test',
      // 點群組標題打開面板；預設摺疊；數值條旁的字（檔位）
      panel: 'test.panel.main',
      collapsed: true,
      render: (ctx) => {
        const coins = coinsOf(ctx)
        return [{ label: '硬幣', kind: 'meter', value: coins, max: PANEL_COINS_MAX, note: coins >= 3 ? '夠用' : '不多了' }]
      },
    },
  ],
}

// ---- 裝置（ADR 0052）：手機照這個寫；奇幻世界的信匣也是 ----

export interface MailboxFixtureState {
  /** 主角寄出的信；對方的回信就是那一輪的正文，不另外存 */
  sent: { to: string; text: string; turn: number; at: GameTime }[]
  /** 還沒看的來信 */
  unread: { from: string; at: GameTime }[]
  taken: string[]
  /** 信匣不在身上 */
  away: boolean
}

export const MAILBOX_FIXTURE_ID = 'test.mailbox'
/** 開局就有來信的那一位（不是人物） */
export const MAILBOX_OFFICE = 'office'

const mailOf = (state: { modules: Record<string, unknown> }) => state.modules[MAILBOX_FIXTURE_ID] as MailboxFixtureState
const mail = (ctx: ModuleContext) => ctx.slice<MailboxFixtureState>(MAILBOX_FIXTURE_ID)!
const senderOf = (ctx: ModuleContext, id: string) => (id === MAILBOX_OFFICE ? '委託所' : (ctx.query<string>('core.people.label', id) ?? id))
const LETTERS = `${MAILBOX_FIXTURE_ID}.letters`
const JOBS = [{ id: 'cat', title: '找一隻走丟的貓' }]
const SEALS = [{ key: 'red', title: '紅封印', glyph: '紅', accent: '#b23a48' }, { key: 'blue', title: '藍封印', glyph: '藍', accent: '#3a6eb2' }]

/**
 * 測試用的裝置「信匣」（ADR 0052；介面的 e2e 用 fixtures: 'all' 載入）。示範：
 * - 裝置分頁（layout: 'device'）、整個放進去的分頁（委託板：TabDef.app）、一個面板好幾個圖示（apps）；
 * - App 的畫面（app）：清單頁與對話頁；寄信＝立刻跑一輪，帶的話是這一輪的輸入（CommandHandler.input），回信由那一輪的正文算出來（chatLines）；
 * - 通知（notices）、不在手上（deviceOff、online）、聯絡人頁的按鈕（jump）。
 */
export const mailboxFixture: GameModule<MailboxFixtureState> = {
  id: MAILBOX_FIXTURE_ID,
  name: '信匣（測試）',
  tier: 'common',
  initState: (_world, state) => ({ sent: [], unread: [{ from: MAILBOX_OFFICE, at: state.time }], taken: [], away: false }),
  events: {
    /** { to, text, at }：寄出，那個人的來信也看過了 */
    letter_sent: {
      reduce(state, e) {
        const m = mailOf(state)
        const to = String(e.payload.to)
        m.sent.push({ to, text: String(e.payload.text), turn: e.turn, at: Number(e.payload.at) })
        m.unread = m.unread.filter((x) => x.from !== to)
      },
    },
    /** { id } */
    commission_taken: { reduce: (state, e) => void mailOf(state).taken.push(String(e.payload.id)), summary: () => '接下一件委託', icon: 'clipboard' },
    /** { away } */
    mailbox_moved: { reduce: (state, e) => void (mailOf(state).away = !!e.payload.away), summary: (e) => (e.payload.away ? '把信匣留在家裡' : '帶上信匣'), icon: 'mail' },
  },
  commands: [
    {
      type: 'test_send_letter',
      tier: 1,
      label: '寄信',
      description: '寄一封信',
      sources: ['ui'],
      input: 'text',
      params: { to: '寄給誰', text: '信的內容' },
      validate(ctx, cmd) {
        if (mail(ctx).away) return { ok: false, severity: 'reject', reason: '信匣不在身上' }
        return typeof cmd.params.text === 'string' && cmd.params.text.trim() ? { ok: true } : { ok: false, severity: 'reject', reason: '信是空的' }
      },
      resolve(ctx, cmd, out) {
        const to = String(cmd.params.to)
        ctx.emit('letter_sent', { to, text: String(cmd.params.text).trim(), at: ctx.state.time })
        out.facts.push(`寄信給${senderOf(ctx, to)}`)
      },
    },
    {
      type: 'test_take_job',
      tier: 1,
      label: '接委託',
      description: '接下委託板上的一件事',
      sources: ['ui'],
      params: { id: '哪一件' },
      validate: (ctx, cmd) => (mail(ctx).taken.includes(String(cmd.params.id)) ? { ok: false, severity: 'reject', reason: '已經接下了' } : { ok: true }),
      resolve(ctx, cmd, out) {
        ctx.emit('commission_taken', { id: String(cmd.params.id) })
        out.facts.push('接下一件委託')
      },
    },
    {
      type: 'test_move_mailbox',
      tier: 1,
      label: '信匣',
      description: '把信匣留在家裡或帶上',
      sources: ['ui'],
      params: { away: 'true 或 false' },
      validate: (ctx, cmd) => (mail(ctx).away === !!cmd.params.away ? { ok: false, severity: 'reject', reason: mail(ctx).away ? '已經留在家裡了' : '就在身上' } : { ok: true }),
      resolve(ctx, cmd, out) {
        ctx.emit('mailbox_moved', { away: !!cmd.params.away })
        out.facts.push(cmd.params.away ? '把信匣留在家裡' : '帶上信匣')
      },
    },
  ],
  tabs: [
    { id: 'mailbox', title: '信匣', icon: 'mail', order: 910, layout: 'device' },
    { id: 'board', title: '委託板', icon: 'clipboard', order: 920, app: { on: 'mailbox', group: '委託', order: 20 } },
  ],
  contributes: {
    deviceOff: (ctx, tab) => (tab === 'mailbox' && mail(ctx).away ? '信匣留在家裡' : null),
    notices: (ctx): Notice[] =>
      mail(ctx).unread.map((m) => ({ id: `test:letter:${m.from}:${m.at}`, app: LETTERS, title: senderOf(ctx, m.from), text: '寄來一封信', at: m.at, to: { page: 'letter', id: m.from } })),
  },
  panels: [
    {
      id: LETTERS,
      title: '信',
      icon: 'mail',
      order: 10,
      tab: 'mailbox',
      group: 'dock',
      online: true,
      badge: (ctx) => mail(ctx).unread.length,
      render: () => null,
      app(ctx, at) {
        const m = mail(ctx)
        if (at.page === 'letter' && at.id) {
          const id = at.id
          const name = senderOf(ctx, id)
          const body = (turn: number) => ctx.state.narrative.filter((n) => n.turn === turn).at(-1)?.body ?? ''
          return {
            at,
            title: name,
            back: {},
            blocks: [
              {
                kind: 'chat',
                with: id,
                rounds: m.sent.filter((x) => x.to === id).map((x) => ({ turn: x.turn, at: formatWorldTime(ctx.world.calendar, x.at), me: x.text, lines: chatLines(body(x.turn), [name]) })),
                send: { label: `寄給${name}`, run: 'turn', command: 'test_send_letter', params: { to: id }, param: 'text', placeholder: '寫一封信' },
              },
            ],
          }
        }
        const people = [...new Set([...m.unread.map((x) => x.from), ...m.sent.map((x) => x.to).reverse()])]
        return {
          at: {},
          title: '信',
          blocks: [
            {
              kind: 'rows',
              rows: people.map((id): AppRow => {
                const unread = m.unread.filter((x) => x.from === id).length
                return { id, title: senderOf(ctx, id), text: unread ? '寄來一封信' : `你：${m.sent.filter((x) => x.to === id).at(-1)!.text}`, ...(unread ? { badge: unread } : {}), ...(id === MAILBOX_OFFICE ? {} : { face: id }), open: { page: 'letter', id } }
              }),
            },
          ],
        }
      },
    },
    {
      id: `${MAILBOX_FIXTURE_ID}.seals`,
      title: '封印',
      icon: 'key',
      order: 30,
      tab: 'mailbox',
      group: '封印',
      render: () => null,
      apps: () => SEALS,
      app(_ctx, at) {
        const seal = SEALS.find((x) => x.key === at.key)
        return seal ? { at: { key: seal.key }, title: seal.title, accent: seal.accent, blocks: [{ kind: 'text', text: `${seal.title}還沒打開。` }], bar: [{ label: '問問信匣', run: 'say', text: `我想打開${seal.title}` }] } : null
      },
    },
    {
      id: `${MAILBOX_FIXTURE_ID}.jobs`,
      title: '委託',
      icon: 'clipboard',
      order: 10,
      tab: 'board',
      render: () => [
        { id: 'jobs', title: '委託', rows: JOBS.map((j) => ({ id: j.id, text: j.title, buttons: [{ label: '接下', command: 'test_take_job', params: { id: j.id } }] })) },
        {
          id: 'mailbox',
          title: '信匣',
          rows: [{ id: 'move', buttons: [{ label: '留在家裡', command: 'test_move_mailbox', params: { away: true } }, { label: '拿回來', command: 'test_move_mailbox', params: { away: false } }] }],
        },
      ],
    },
    {
      // 人物面板：在裝置的聯絡人頁是一顆按鈕，在人物對話框裡照舊是一頁
      id: `${MAILBOX_FIXTURE_ID}.person`,
      title: '書信',
      icon: 'mail',
      scope: 'person',
      tab: 'mailbox',
      when: (_ctx, subject) => !!subject && subject !== 'pc',
      render: (ctx, subject) => [{ id: 'letters', rows: [{ id: 'n', text: `寄過 ${mail(ctx).sent.filter((x) => x.to === subject).length} 封信` }] }],
      jump: (_ctx, subject) => ({ app: LETTERS, to: { page: 'letter', id: subject }, label: '寫信' }),
    },
  ],
}

// ---- 旁人的聲音、App 動作（ADR 0052）：社群、聊天室照這個寫；酒館的閒話也是 ----

/** 布告欄上的一張字條；office：引擎排的告示（不是 AI 寫的） */
export interface BoardNote {
  id: string
  who: string
  text: string
  office?: true
}

/** 說書的一段 */
export interface TaleRound {
  turn: number
  at: number
  hearers: [from: number, to: number]
  tips: { who: string; coins: number }[]
  /** 有人起鬨 */
  heckled?: true
}

export interface BoardTale {
  rounds: TaleRound[]
  /** 請大家喝一杯：在哪一輪之後按的（App 動作，立刻生效） */
  treats: number[]
}

export interface BoardFixtureState {
  /** 看過的每一頁：寫好就不再變 */
  pages: Record<string, BoardNote[]>
  liked: string[]
  tipped: string[]
  mine: string[]
  /** 看了幾分鐘，還沒算進時間 */
  minutes: number
  /** 正在說書；說完了搬到 told */
  tale: BoardTale | null
  told: BoardTale | null
}

export const BOARD_FIXTURE_ID = 'test.board'
/** 一頁幾張（不含告示）、看一頁幾分鐘 */
export const BOARD_PAGE = 4
export const BOARD_MINUTES = 5
/** 說書：一段幾分鐘、最多幾段 */
export const TALE_MINUTES = 20
export const TALE_ROUNDS = 3
const HEARERS = ['老鐵匠', '挑夫', '賣花的', '守夜人', '小學徒']

const boardOf = (state: { modules: Record<string, unknown> }) => state.modules[BOARD_FIXTURE_ID] as BoardFixtureState
const board = (ctx: ModuleContext) => ctx.slice<BoardFixtureState>(BOARD_FIXTURE_ID)!
const noteOf = (ctx: ModuleContext, id: unknown) => Object.values(board(ctx).pages).flat().find((n) => n.id === id)
const written = (v: unknown): v is { who: string; text: string } => {
  const x = v as { who?: unknown; text?: unknown } | null
  return typeof x?.who === 'string' && !!x.who.trim() && typeof x.text === 'string' && !!x.text.trim()
}
const noNote = { ok: false, severity: 'reject', reason: '沒有這張字條' } as const

/**
 * 測試用的「布告欄」（介面的 e2e 用 fixtures: 'all' 載入；裝進信匣）。示範：
 * - 旁人的聲音（crowd）：一頁字條（voice：排好的告示、存回、引擎寫的退路、收到一張就畫）、看一眼給幾分（judge）、大家在聊（chat）；
 * - App 動作（app）：按讚；打賞＝花錢的後續指令（afterApp），硬幣不夠時整個退回；
 * - 安靜的一輪（貼一張）、收起裝置時排一件事（leave）；
 * - 有自己的畫面與側欄的場景（ADR 0051）：在布告欄前說書，圍觀的人在旁邊你一言我一語，引擎決定誰丟了幾枚硬幣。
 */
export const boardFixture: GameModule<BoardFixtureState> = {
  id: BOARD_FIXTURE_ID,
  name: '布告欄（測試）',
  tier: 'common',
  dependencies: [PANEL_FIXTURE_ID, MAILBOX_FIXTURE_ID],
  initState: () => ({ pages: {}, liked: [], tipped: [], mine: [], minutes: 0, tale: null, told: null }),
  events: {
    /** { page, notes }：一頁寫好了 */
    board_page_kept(state, e) {
      const b = boardOf(state)
      const page = String(e.payload.page)
      if (!b.pages[page]) b.minutes += BOARD_MINUTES
      b.pages[page] = structuredClone(e.payload.notes as BoardNote[])
    },
    /** { id, on } */
    board_liked(state, e) {
      const b = boardOf(state)
      b.liked = b.liked.filter((x) => x !== e.payload.id)
      if (e.payload.on) b.liked.push(String(e.payload.id))
    },
    /** { id } */
    board_tipped: { reduce: (state, e) => void boardOf(state).tipped.push(String(e.payload.id)), summary: () => '打賞了一張字條', icon: 'clipboard' },
    /** { text } */
    board_posted: { reduce: (state, e) => void boardOf(state).mine.push(String(e.payload.text)), summary: () => '在布告欄貼了一張字條', icon: 'clipboard' },
    board_read: (state) => void (boardOf(state).minutes = 0),
    tale_started: (state) => void Object.assign(boardOf(state), { tale: { rounds: [], treats: [] }, told: null }),
    /** TaleRound */
    tale_round: (state, e) => void boardOf(state).tale?.rounds.push(structuredClone(e.payload) as unknown as TaleRound),
    /** { turn }：App 動作，每個分支都有；沒有在說書的分支略過 */
    tale_treated: (state, e) => void (boardOf(state).tale ?? boardOf(state).told)?.treats.push(Number(e.payload.turn)),
    tale_closed: (state) => void Object.assign(boardOf(state), { tale: null, told: boardOf(state).tale }),
  },
  scenes: [
    {
      id: 'test_tale',
      label: '說書',
      enter: 'player',
      length: { min: 200, max: 400 },
      side: `${BOARD_FIXTURE_ID}.hearers`,
      prompt: [
        {
          // 上一段最後，圍觀的人說的（這一輪的正文還沒寫，最後一筆就是上一輪）
          id: 'test_tale.last',
          title: '圍觀的人剛才說',
          placement: 'state',
          tasks: ['narration'],
          render: (ctx) => (ctx.state.narrative.at(-1)?.side?.lines ?? []).slice(-2).map((l) => `${l.who}：${l.text}`).join('\n'),
        },
      ],
      turn(ctx, out) {
        taleRound(ctx, out)
        if (board(ctx).tale!.rounds.length >= TALE_ROUNDS) ctx.scene.exit('天黑了')
      },
      view: (ctx) => taleView(ctx),
    },
  ],
  subscribe: [
    {
      id: 'board.tale_closed',
      events: ['scene_ended'],
      run(ctx, e, out) {
        const { tale } = board(ctx)
        if ((e.payload.scene as { mode?: string }).mode !== 'test_tale' || !tale) return
        out.facts.push(`說完了，一共收到 ${taleCoins(tale)} 枚硬幣`)
        ctx.emit('tale_closed', {})
      },
    },
  ],
  commands: [
    {
      // 存回：立刻生效、不列給 AI；只由 runCrowd 送
      type: 'test_board_keep',
      tier: 1,
      label: '布告欄',
      description: '存下看過的一頁',
      sources: ['ui'],
      instant: true,
      unlisted: true,
      params: { page: '第幾頁', items: '字條' },
      resolve: (ctx, cmd) => void ctx.emit('board_page_kept', { page: cmd.params.page, notes: cmd.params.items }),
    },
    {
      type: 'test_board_like',
      tier: 1,
      label: '按讚',
      description: '按讚或收回',
      sources: ['ui'],
      app: true,
      params: { id: '哪一張' },
      validate: (ctx, cmd) => (noteOf(ctx, cmd.params.id) ? { ok: true } : noNote),
      resolve: (ctx, cmd) => void ctx.emit('board_liked', { id: cmd.params.id, on: !board(ctx).liked.includes(String(cmd.params.id)) }),
    },
    {
      type: 'test_board_tip',
      tier: 1,
      label: '打賞',
      description: '打賞幾枚硬幣',
      sources: ['ui'],
      app: true,
      params: { id: '哪一張', amount: '幾枚' },
      validate: (ctx, cmd) => (noteOf(ctx, cmd.params.id) ? { ok: true } : noNote),
      resolve(ctx, cmd) {
        ctx.emit('board_tipped', { id: cmd.params.id })
        ctx.dispatch('test_spend', { amount: cmd.params.amount })
      },
    },
    {
      type: 'test_board_post',
      tier: 1,
      label: '貼字條',
      description: '貼一張字條',
      sources: ['ui'],
      params: { text: '寫什麼' },
      validate: (_ctx, cmd) => (typeof cmd.params.text === 'string' && cmd.params.text.trim() ? { ok: true } : { ok: false, severity: 'reject', reason: '沒有內容' }),
      resolve(ctx, cmd, out) {
        ctx.emit('board_posted', { text: String(cmd.params.text).trim() })
        out.facts.push('在布告欄貼了一張字條')
      },
    },
    {
      type: 'test_board_read',
      tier: 1,
      label: '看布告欄',
      description: '看布告欄花掉的時間',
      sources: ['ui'],
      params: { minutes: '幾分鐘' },
      validate: (ctx) => (board(ctx).minutes ? { ok: true } : { ok: false, severity: 'reject', reason: '沒有看過' }),
      resolve(ctx, cmd, out) {
        ctx.emit('board_read', {})
        ctx.emit('time_advanced', { minutes: Number(cmd.params.minutes) })
        out.facts.push(`看了 ${Number(cmd.params.minutes)} 分鐘的布告欄`)
      },
    },
    {
      type: 'test_tale_start',
      tier: 1,
      label: '說書',
      description: '在布告欄前說書',
      sources: ['ui'],
      params: {},
      resolve(ctx, _cmd, out) {
        ctx.scene.enter('test_tale')
        ctx.emit('tale_started', {})
        taleRound(ctx, out)
      },
    },
    {
      type: 'test_tale_treat',
      tier: 1,
      label: '請大家喝一杯',
      description: '請圍觀的人喝一杯',
      sources: ['ui'],
      app: true,
      params: {},
      validate: (ctx) => (board(ctx).tale ? { ok: true } : { ok: false, severity: 'reject', reason: '沒有人在聽' }),
      resolve(ctx) {
        ctx.emit('tale_treated', { turn: ctx.state.turn })
        ctx.dispatch('test_spend', { amount: 1 })
      },
    },
  ],
  crowd: [
    {
      id: `${BOARD_FIXTURE_ID}.page`,
      build(ctx, params) {
        if (board(ctx).pages[String(params.page)]) return null
        return {
          task: `替布告欄寫 ${BOARD_PAGE} 張字條，一張一行：{"who":"署名","text":"內容"}`,
          context: `第 ${Number(params.page)} 頁。主角：${ctx.state.protagonist.name}。`,
          max: BOARD_PAGE,
          fixed: [
            { after: 2, item: { id: `${Number(params.page)}-office`, who: '布告欄管理員', text: '張貼滿七天的字條會收走。', office: true } satisfies BoardNote },
          ],
        }
      },
      parse: (_ctx, raw, params, index): BoardNote | null => (written(raw) ? { id: `${Number(params.page)}-${index}`, who: raw.who.trim(), text: raw.text.trim() } : null),
      save: 'test_board_keep',
      fallback: (_ctx, params): BoardNote[] => [{ id: `${Number(params.page)}-blank`, who: '（看不清楚）', text: '字條被雨淋濕了。' }],
      card: (ctx, item) => boardCard(ctx, item as BoardNote),
    },
    {
      id: `${BOARD_FIXTURE_ID}.grade`,
      kind: 'judge',
      build(ctx, params) {
        const note = noteOf(ctx, params.id)
        return note ? { task: '照下面的資料寫一行：{"level":1}，1 到 5，越大越像在說謊。', context: `${note.who}：${note.text}`, max: 1 } : null
      },
      parse(_ctx, raw) {
        const level = (raw as { level?: unknown } | null)?.level
        return typeof level === 'number' && level >= 1 && level <= 5 ? { level: Math.round(level) } : null
      },
    },
    {
      id: `${BOARD_FIXTURE_ID}.talk`,
      kind: 'chat',
      build: (ctx, params) => {
        const note = noteOf(ctx, params.id)
        return note ? { context: `大家圍著看的字條——${note.who}：${note.text}`, task: '照上面的資料，寫圍觀的人說的話，三則，一行一則：{"who":"誰","text":"說什麼"}', max: 3 } : null
      },
      parse: (_ctx, raw) => (written(raw) ? { who: raw.who.trim(), text: raw.text.trim() } : null),
      card: (_ctx, item): ChatLine => ({ who: 'them', name: (item as BoardNote).who, text: (item as BoardNote).text }),
    },
    {
      // 場景的側欄（SceneModeDef.side）：params 是 { brief, body }
      id: `${BOARD_FIXTURE_ID}.hearers`,
      kind: 'chat',
      build(ctx, params) {
        const { tale, told } = board(ctx)
        const t = tale ?? told
        const round = t?.rounds.at(-1)
        // 這一輪沒有說新的一段（例：直接收攤）：沒有側欄
        if (!round || round.turn !== ctx.state.turn) return null
        const fixed: { after: number; item: SideLine }[] = [
          // 上一段之後按的，排在最前面
          ...t!.treats.filter((n) => n === round.turn - 1).map(() => ({ after: 0, item: treatLine(ctx) })),
          ...round.tips.map((x, i) => ({ after: i + 1, item: { who: x.who, text: '丟了硬幣', kind: 'gift' as const, amount: `${x.coins} 枚`, value: x.coins } })),
          ...(round.heckled ? [{ after: 3, item: { who: '', text: '有人起鬨', kind: 'event' as const, hot: true as const } }] : []),
        ]
        return {
          context: `正文：\n${String(params.body)}\n圍觀的人：${HEARERS.join('、')}`,
          task: '照上面的正文，寫圍觀的人說的話，三則，一行一則：{"who":"誰","text":"說什麼"}',
          max: 3,
          fixed,
          pace: Math.min(1, round.hearers[1] / 20),
        }
      },
      parse: (ctx, raw): SideLine | null => (written(raw) && raw.who.trim() !== ctx.state.protagonist.name ? { who: raw.who.trim(), text: raw.text.trim(), ...(raw.who.trim() === HEARERS[0] ? { regular: true } : {}) } : null),
      fallback: (): SideLine[] => [{ who: HEARERS[1]!, text: '好！' }, { who: HEARERS[2]!, text: '再來一段' }],
    },
  ],
  // 和信匣模組宣告同一頁：名稱以先載入的為準
  tabs: [{ id: 'mailbox', title: '信匣', icon: 'mail', order: 910, layout: 'device' }],
  panels: [
    {
      id: `${BOARD_FIXTURE_ID}.wall`,
      title: '布告欄',
      icon: 'clipboard',
      order: 40,
      tab: 'mailbox',
      group: '委託',
      render: () => null,
      app(ctx, at) {
        const b = board(ctx)
        const note = at.page === 'talk' ? noteOf(ctx, at.id) : undefined
        if (note) {
          const params = { id: note.id }
          return {
            at,
            title: note.who,
            back: {},
            blocks: [
              { kind: 'chat', with: note.who, rounds: [{ at: '剛剛', me: note.text, lines: [] }], more: { crowd: `${BOARD_FIXTURE_ID}.talk`, params }, attach: { label: '附上封印', run: 'say', text: '我附上一枚封印' } },
            ],
          }
        }
        const pages = Object.values(b.pages)
        const wall: AppBlock = {
          kind: 'cards',
          layout: 'masonry',
          cards: pages.flat().map((n) => boardCard(ctx, n)),
          more: { crowd: `${BOARD_FIXTURE_ID}.page`, params: { page: pages.length + 1 }, ahead: true },
        }
        return { at: {}, title: '布告欄', blocks: [wall], bar: [{ label: '貼一張', run: 'quiet', command: 'test_board_post', ask: { param: 'text', label: '寫什麼', kind: 'text' } }, { label: '說書', run: 'turn', command: 'test_tale_start' }] }
      },
      leave(ctx) {
        const { minutes } = board(ctx)
        return minutes ? { label: `看布告欄 ${minutes} 分鐘`, command: { type: 'test_board_read', params: { minutes } } } : null
      },
    },
  ],
}

const treatLine = (ctx: ModuleContext): SideLine => ({ who: ctx.state.protagonist.name, text: '請大家喝了一杯', kind: 'me', hot: true })
const taleCoins = (t: BoardTale) => t.rounds.flatMap((r) => r.tips).reduce((n, x) => n + x.coins, 0)

/** 說一段：引擎決定來了幾個人、誰丟了幾枚 */
function taleRound(ctx: ModuleContext, out: Resolution): void {
  const from = board(ctx).tale!.rounds.at(-1)?.hearers[1] ?? 2
  const to = Math.max(1, from + ctx.rng.int(-2, 6))
  const tips = ctx.rng.shuffle(HEARERS).slice(0, ctx.rng.int(1, 2)).map((who) => ({ who, coins: ctx.rng.int(1, 3) }))
  const heckled = ctx.rng.chance(0.3)
  ctx.emit('tale_round', { turn: ctx.state.turn, at: ctx.state.time, hearers: [from, to], tips, ...(heckled ? { heckled } : {}) })
  ctx.emit('time_advanced', { minutes: TALE_MINUTES })
  out.facts.push(`說了一段：${to} 個人在聽；${tips.map((x) => `${x.who}丟了 ${x.coins} 枚`).join('、')}${heckled ? '；有人起鬨' : ''}`)
}

function taleView(ctx: ModuleContext): SceneScreen | null {
  const { tale, told } = board(ctx)
  const t = tale ?? told
  const last = t?.rounds.at(-1)
  if (!t || !last) return null
  const coins = taleCoins(t)
  const stats: SceneScreen['stats'] = [
    { icon: 'users', label: '聽眾', value: last.hearers[1], from: last.hearers[0] },
    { icon: 'coins', label: '收到', value: coins, from: coins - last.tips.reduce((n, x) => n + x.coins, 0), by: 'lines' },
  ]
  const segments = t.rounds.map((r, i) => ({ turn: r.turn, text: `第 ${i + 1} 段` }))
  // 說完了：結算
  if (!tale) return { title: '說完了', stats, segments, rows: t.rounds.map((r, i) => ({ id: String(i + 1), label: `第 ${i + 1} 段`, text: `${r.hearers[1]} 個人在聽`, side: `${r.tips.reduce((n, x) => n + x.coins, 0)} 枚` })) }
  return {
    title: '布告欄前',
    stats,
    segments,
    gauge: { kind: 'gauge', steps: 3, at: t.rounds.length, lines: [{ at: TALE_ROUNDS, label: '天黑', tone: 'warn' }], text: '天黑就收攤' },
    progress: { label: '天黑以前', done: t.rounds.length, total: TALE_ROUNDS },
    pic: { scene: 'street', text: '布告欄前圍了一圈人' },
    ...(last.heckled ? { cards: [{ id: 'heckle', title: '有人起鬨', text: '他說這個故事他聽過。', tone: 'warn' as const }] } : {}),
    ...(t.treats.includes(ctx.state.turn) ? { lines: t.treats.filter((n) => n === ctx.state.turn).map(() => treatLine(ctx)) } : {}),
    chips: [{ label: `回${last.tips[0]!.who}`, text: `我對${last.tips[0]!.who}點點頭` }],
    buttons: [{ label: '收攤', run: 'turn', command: 'end_scene', tone: 'danger' }],
    tools: [{ label: '請大家喝一杯', run: 'app', command: 'test_tale_treat' }],
    placeholder: '接下來說什麼？',
  }
}

function boardCard(ctx: ModuleContext, n: BoardNote): AppCard {
  const b = board(ctx)
  return {
    id: n.id,
    who: { name: n.who },
    text: n.text,
    ...(b.liked.includes(n.id) ? { liked: true } : {}),
    open: { page: 'talk', id: n.id },
    ...(n.office
      ? {}
      : { buttons: [{ label: b.liked.includes(n.id) ? '收回讚' : '讚', run: 'app', command: 'test_board_like', params: { id: n.id } }, ...(b.tipped.includes(n.id) ? [] : [{ label: '打賞 2 枚', run: 'app' as const, command: 'test_board_tip', params: { id: n.id, amount: 2 } }])] }),
  }
}

/** 全部的測試模組（介面的測試模式要測按鈕、場景模式、訂閱、面板、裝置、旁人的聲音時載入） */
export const ALL_FIXTURE_MODULES: GameModule[] = [energyFixture, scheduleFixture, sceneFixture, panelFixture, mailboxFixture, boardFixture]

// ---- L3 實體（ADR 0009）：之後的店家、組織……照這個寫 ----

export interface ShopFixture {
  id: string
  name: string
  aliases: string[]
  /** 所在地點的 id（ref 欄位：AI 可以寫地點的 id、名稱或別名，結構檢查換成 id） */
  locationId: string
  category: string
  price?: number
}

export interface ShopFixtureState {
  shops: Record<string, ShopFixture>
}

export const SHOP_FIXTURE_ID = 'test.shop'

const shopsOf = (state: { modules: Record<string, unknown> }) => state.modules[SHOP_FIXTURE_ID] as ShopFixtureState
const shopOf = (p: Record<string, unknown>) => p.shop as ShopFixture

/**
 * 測試用的店家模組：示範一種新的 L3 實體怎麼登記（entities）、怎麼用 schema 做結構檢查（ctx.entities.check）、
 * 同名就是同一家（sameName: merge）、名單放在萃取的哪一段。不在 FIXTURE_MODULES 裡（介面的測試模式不載入）。
 */
export const shopFixture: GameModule<ShopFixtureState> = {
  id: SHOP_FIXTURE_ID,
  name: '店家（測試）',
  tier: 'common',
  dependencies: ['core.space'],
  initState: () => ({ shops: {} }),
  entities: [
    {
      kind: 'shop',
      label: '店家',
      nameMax: 20,
      segment: 'events',
      fields: {
        location: { type: 'ref', label: '所在地點', kind: 'location', required: true },
        category: { type: 'enum', label: '類型', options: ['餐飲', '服飾', '便利'], required: true },
        price: { type: 'number', label: '價位', min: 1, max: 5, integer: true },
      },
      list: (ctx) =>
        Object.values(ctx.slice<ShopFixtureState>(SHOP_FIXTURE_ID)?.shops ?? {}).map((x) => ({ id: x.id, name: x.name, aliases: [...x.aliases], hint: x.category, origin: 'narrative' as const })),
    },
  ],
  events: {
    shop_created: {
      reduce: (state, e) => void (shopsOf(state).shops[shopOf(e.payload).id] = structuredClone(shopOf(e.payload))),
      summary: (e) => `新店家：${shopOf(e.payload).name}`,
      icon: 'store',
      undo: (ctx, e) => void ctx.emit('shop_removed', { id: shopOf(e.payload).id }),
    },
    shop_removed: (state, e) => void delete shopsOf(state).shops[String(e.payload.id)],
  },
  commands: [
    {
      type: 'create_shop',
      tier: 3,
      label: '新店家',
      description: '正文裡出現的新店家',
      params: { name: '店名', location: '所在地點', category: '餐飲／服飾／便利', price: '價位 1–5', aliases: '其他叫法（清單）' },
      validate(ctx, cmd) {
        // 結構檢查交給 schema：名字、別名、參照、選項、數字夾值
        const r = ctx.entities.check('shop', cmd.params)
        if (!r.ok) return { ok: false, severity: 'reject', reason: r.reason }
        if (r.draft.same[0]) return { ok: false, severity: 'reject', reason: `已經有「${r.draft.same[0].name}」` }
        const fixed = { name: r.draft.name, aliases: r.draft.aliases, ...r.draft.fields }
        return JSON.stringify(fixed) === JSON.stringify(cmd.params) ? { ok: true } : { ok: false, severity: 'clamp', reason: '整理店家', fixed: { ...cmd, params: fixed } }
      },
      resolve(ctx, cmd) {
        const p = cmd.params
        ctx.emit('shop_created', {
          shop: { id: `shop_${ctx.state.nextSeq}`, name: String(p.name), aliases: [...(p.aliases as string[])], locationId: String(p.location), category: String(p.category), ...(p.price !== undefined ? { price: Number(p.price) } : {}) },
        })
      },
    },
  ],
}
