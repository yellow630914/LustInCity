// 測試用的模組（測試基礎建設，dev/test-harness.md）：用到 kernel 每一個掛點的最小模組。
// engine 的測試與 ui 的 e2e 測試模式共用；不在任何 WorldDefinition 裡，正式遊戲不會載入。
// 寫新模組時可以照抄：事件定義（摘要、圖示、撤銷）、L1 / L2 指令、驗證與夾值、主角的重大決定（confirm）與拒絕的後果、
// 判定類的行動（judged：擲骰，萃取不能用）、亂數（擲骰的結果寫進事件 payload）、tick、prompt 片段、萃取提示、狀態欄、查詢。

import type { GameModule } from '../kernel'

export interface EnergyFixtureState {
  energy: number
  signed: boolean
  /** 拒絕簽約的次數（拒絕的後果由模組決定） */
  declined: number
  /** 上一次碰運氣擲出的點數（0：還沒擲過） */
  lastRoll: number
}

export const ENERGY_FIXTURE_ID = 'test.energy'

const slice = (state: { modules: Record<string, unknown> }) => state.modules[ENERGY_FIXTURE_ID] as EnergyFixtureState
/** 事件摘要與判定事實共用同一句 */
const luckText = (p: Record<string, unknown>) => `碰運氣：擲出 ${Number(p.roll)}（${p.success ? '成功' : '失敗'}）`
const clamp = (v: number) => Math.max(0, Math.min(100, v))

export const energyFixture: GameModule<EnergyFixtureState> = {
  id: ENERGY_FIXTURE_ID,
  name: '精力（測試）',
  tier: 'common',
  dependencies: ['core.time'],
  initState: () => ({ energy: 80, signed: false, declined: 0, lastRoll: 0 }),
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
    contract_signed: {
      reduce: (state) => void (slice(state).signed = true),
      summary: () => '簽下測試合約',
      icon: 'scroll',
    },
    contract_declined: {
      reduce: (state) => void (slice(state).declined += 1),
      summary: () => '對方記下你拒絕了',
      icon: 'frown',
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
      type: 'modify_energy',
      tier: 2,
      label: '精力變化',
      description: '正文中精力明顯變化時記下',
      params: { delta: '變化量（-30～30）' },
      validate(_ctx, cmd) {
        const d = Number(cmd.params.delta)
        if (!Number.isFinite(d)) return { ok: false, severity: 'reject', reason: '數值無效' }
        if (Math.abs(d) > 30) return { ok: false, severity: 'clamp', reason: '超出單次上限', fixed: { ...cmd, params: { delta: Math.sign(d) * 30 } } }
        return { ok: true }
      },
      resolve(ctx, cmd) {
        const cur = ctx.slice<EnergyFixtureState>(ENERGY_FIXTURE_ID)!.energy
        ctx.emit('energy_changed', { delta: clamp(cur + Number(cmd.params.delta)) - cur })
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
      type: 'sign_contract',
      tier: 1,
      label: '簽約',
      description: '簽下測試合約',
      params: {},
      validate: (ctx) => (ctx.slice<EnergyFixtureState>(ENERGY_FIXTURE_ID)!.signed ? { ok: false, severity: 'reject', reason: '已經簽過了' } : { ok: true }),
      // 主角的重大決定（ADR 0008）：玩家自己說要簽就直接簽；話有歧義時用這張確認卡問；萃取寫到的不記錄
      confirm: () => ({ title: '簽署：測試合約', summary: '簽了就不能反悔', consequences: ['每天要上工'] }),
      declined(ctx, _cmd, out) {
        ctx.emit('contract_declined')
        out.facts.push('對方臉色沉了下來')
      },
      resolve(ctx, _cmd, out) {
        ctx.emit('contract_signed')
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
  queries: { current: (ctx) => ctx.slice<EnergyFixtureState>(ENERGY_FIXTURE_ID)?.energy },
}

/** 測試模式載入的模組 */
export const FIXTURE_MODULES: GameModule[] = [energyFixture]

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
