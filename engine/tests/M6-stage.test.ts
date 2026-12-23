// M6 舞台的整合測試（dev/work/M6-wiring.md；附錄 C 階段 7；M6-overview §11）：魔都迷途的世界包與 lustincity.modules
// （登錄後的十四個題材模組）、假 AI。電梯偶遇的機率改成 0（結果固定）；需要時把主動傳訊息改成 0 或一定會傳。


import { describe, expect, it } from 'vitest'
import { MINUTES_PER_DAY } from '../src/kernel'
import { availableActions, runAction } from '../src/pipeline/actions'
import { answerCommand, runInstant } from '../src/pipeline/changes'
import { runCrowd } from '../src/pipeline/crowd'
import { appView } from '../src/pipeline/device'
import { availablePanels } from '../src/pipeline/panels'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { lustincity } from '../src/worlds/lustincity'
import type { World } from '../src/world/types'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const at = (h: number, m = 0) => h * 60 + m
const DAY = MINUTES_PER_DAY
const STAGE = ['inventory', 'wardrobe', 'body', 'economy', 'relations', 'access', 'hours', 'encounters', 'occupation', 'contract', 'organization', 'housing', 'phone', 'shop']
const ZHOU = 'roommate_zhou'

type Patch = (w: any) => void

const startAt = (locationId: string, time?: number): Patch => (w) => {
  w.start = { ...w.start, locationId, ...(time !== undefined ? { time } : {}) }
}

/** 銀行卡的餘額 */
const bank = (amount: number): Patch => (w) => {
  const eco = w.start.modules.economy
  w.start.modules = { ...w.start.modules, economy: { ...eco, accounts: eco.accounts.map((a: any) => (a.id === 'bank' ? { ...a, balance: amount } : a)) } }
}

const noEncounters: Patch = (w) => {
  const enc = structuredClone(w.modules.encounters)
  for (const t of enc.tables) t.chance = 0
  w.modules = { ...w.modules, encounters: enc }
}

/** 主動傳訊息：perDay 0 → 不傳；24（清醒時段 0–24）→ 每推進一小時一定傳（還沒有未讀、不在聊天時） */
const proactive = (perDay: number): Patch => (w) => {
  const phone = structuredClone(w.modules.phone)
  phone.proactive = { ...phone.proactive, perDay, ...(perDay > 0 ? { hours: [0, 24] } : {}) }
  for (const p of Object.values<any>(phone.people ?? {})) delete p.perDay
  w.modules = { ...w.modules, phone }
}

const haggleAlways: Patch = (w) => {
  w.modules = { ...w.modules, shop: { ...w.modules.shop, haggle: { ...(w.modules.shop.haggle ?? {}), chance: 1 } } }
}

function stage(...patches: Patch[]) {
  const next: { intent: unknown[]; narration: string; reply: string; extraction: Record<string, unknown> } = { intent: [], narration: '過了一會兒。', reply: '{"text":"好啊，那週六見！我想吃火鍋。"}', extraction: {} }
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    for (const p of [noEncounters, ...patches]) p(x)
    return x
  }
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      // 寫對方訊息的那一次呼叫也用正文的模型（ADR 0062），靠角色說明認得
      narration: (req) => (req.system.includes('用手機傳給主角的訊息') ? next.reply : next.narration),
      extraction: () => JSON.stringify(next.extraction),
    },
    lustincity.modules,
    { world },
  )
  const play = (intent: unknown[] = [], input = '繼續') => {
    next.intent = [...intent]
    return runTurn(s, input)
  }
  /** 介面送的指令（按鈕、確認卡） */
  const ui = (...commands: { type: string; params?: Record<string, unknown> }[]) => runTurn(s, '', { commands })
  /** 對話頁送出一句（App 動作）、打開對話頁請對方說話 */
  const send = (text: string, who = ZHOU) => runInstant(s, { type: 'send_message', params: { with: who, text } })
  const reply = async (who = ZHOU) => {
    const { more } = any(appView(s, 'phone.messages', { page: 'chat', id: who })).blocks[0]
    await runCrowd(s, more.crowd, more.params)
  }
  /** 正文這一輪送出的 prompt（system ＋ user） */
  const narrationPrompt = () => {
    const c = fake.calls.filter((x) => x.task === 'narration').at(-1)!
    return `${c.system}\n${c.user}`
  }
  return { s, next, play, ui, send, reply, narrationPrompt }
}

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const panel = (s: Session, id: string) => any(availablePanels(s).find((p) => p.id === id))
const total = (s: Session) => q(s, 'economy.accounts').reduce((a: number, x: any) => a + x.balance, 0)
const items = (s: Session) => q(s, 'inventory.items') as { id: string; def?: string; name: string; container: string; quantity: number }[]
/** 從現在等到明天的某個時刻（分鐘數） */
const untilTomorrow = (s: Session, clock: number) => DAY - (s.state.time % DAY) + clock

describe('M6 舞台（魔都迷途）', () => {
  it('載入十四個題材模組；資料沒有問題；開局聯絡人；手機分頁（訊息、網購）', () => {
    const ids = lustincity.modules.map((m) => m.id)
    for (const id of STAGE) expect(ids, id).toContain(id)
    const { s } = stage()
    expect(s.kernel.dataProblems(s.world)).toEqual([])
    expect(q(s, 'phone.contacts')).toEqual([ZHOU])
    expect(any(s.kernel.tabs(s.world).find((t) => t.id === 'phone'))).toMatchObject({ title: '手機', layout: 'device' })
    expect(panel(s, 'phone.messages')?.tab).toBe('phone')
    expect(panel(s, 'shop.online')?.tab).toBe('phone')
  })

  it('附錄 C 驗證一：訊息說「週六見」→ 下一輪記進行事曆；紀要標隔空的人', async () => {
    const x = stage(startAt('fsic_1f', at(20)), proactive(0))
    x.send('週六晚上一起吃火鍋？')
    await x.reply()
    const r = await x.play([{ type: 'add_calendar_entry', params: { title: '和周以寧吃火鍋', day: '週六', time: '19:00' } }])
    expect(r.rejected).toEqual([])
    const entry = q(x.s, 'core.calendar.entries').find((e: any) => e.title === '和周以寧吃火鍋')
    expect(entry).toBeDefined()
    expect(q(x.s, 'core.calendar.date', entry.start).weekdayName).toContain('六')
    expect(x.s.state.scene).toBeUndefined()
    expect(r.record.characters).toContainEqual(expect.objectContaining({ id: ZHOU, role: 'remote', apart: true }))
    expect(x.narrationPrompt()).toContain('週六晚上一起吃火鍋？')
  })

  it('附錄 C 驗證二：隔天回到老小區和周以寧見面，正文的 prompt 有昨天訊息的內容', async () => {
    const x = stage(startAt('fsic_1f', at(20)), proactive(0))
    x.send('週六晚上一起吃火鍋？')
    await x.reply()
    // 睡一覺：按鈕的行動，對話在它之前寫進故事
    x.next.narration = '一夜過去了。'
    await x.ui({ type: 'wait', params: { minutes: untilTomorrow(x.s, at(10)) } })
    x.next.narration = '周以寧從房間探出頭來。'
    // 人物標籤（在場）由萃取標；假的萃取預設回 {}，這裡讓它標周以寧在場（引擎只負責帶進 prompt 與記憶）
    x.next.extraction = { characters: [{ id: ZHOU, role: 'present' }] }
    const r = await x.play([{ type: 'move', params: { to: 'old_compound' } }], '回家')
    expect(x.s.state.locationId).toBe('old_compound')
    // 紀要的 present 標籤是假萃取的回覆，只確認它記下了；引擎依 D15 算出的在場（前一晚的隔空標籤不算、她回到常駐地點）看 brief.participants
    expect(r.record.characters).toContainEqual(expect.objectContaining({ id: ZHOU, role: 'present' }))
    expect(r.brief.participants).toContain(ZHOU)
    const prompt = x.narrationPrompt()
    expect(prompt).toContain('週六晚上一起吃火鍋？')
    expect(prompt).toContain('那週六見')
  })

  it('主動傳訊息：一定會傳時，等一小時就有周以寧的未讀（角標）；打開對話時照理由寫', async () => {
    const x = stage(startAt('university', at(10)), proactive(24))
    await x.ui({ type: 'wait', params: { minutes: 60 } })
    expect(q(x.s, 'phone.unread', ZHOU)).toBeGreaterThanOrEqual(1)
    expect(panel(x.s, 'phone.messages').badge).toBeGreaterThanOrEqual(1)
    const reasons: string[] = [...(any(x.s.world.modules)?.phone.people?.[ZHOU]?.reasons ?? []), ...any(x.s.world.modules)?.phone.proactive.reasons]
    x.next.reply = '{"text":"晚上回來吃飯嗎？"}'
    await x.reply()
    expect(q(x.s, 'phone.unread', ZHOU)).toBe(0)
    expect(reasons.some((t) => x.narrationPrompt().includes(t))).toBe(true)
  })

  it('實體店：B1 便利店買飯糰（立即、扣錢、目錄物品）', async () => {
    const x = stage(startAt('fsic_b1_cvs', at(10)), proactive(0))
    const before = total(x.s)
    const r = await x.ui({ type: 'buy', params: { shop: 'shop_cvs', item: '便利店飯糰' } })
    expect(r.rejected).toEqual([])
    expect(total(x.s)).toBe(before - 8)
    expect(items(x.s).find((i) => i.def === 'rice_ball' && i.container === 'carried')).toBeDefined()
  })

  it('網購：下單 → 24 小時後在老小區的「待收包裹」', async () => {
    const x = stage(startAt('university', at(10)), proactive(0))
    const goods = q(x.s, 'shop.get', 'shop_online').goods[0]
    const before = total(x.s)
    const r = await x.ui({ type: 'buy', params: { shop: 'shop_online', item: goods.name } })
    expect(r.rejected).toEqual([])
    expect(total(x.s)).toBe(before - goods.unit)
    expect(items(x.s).some((i) => i.container.startsWith('parcels:'))).toBe(false)
    x.next.narration = '一天過去了。'
    await x.ui({ type: 'wait', params: { minutes: DAY + 60 } })
    const box = q(x.s, 'inventory.containers').find((c: any) => c.id === 'parcels:old_compound')
    expect(box).toMatchObject({ name: '待收包裹', location: 'old_compound' })
    expect(items(x.s).filter((i) => i.container === 'parcels:old_compound')).toHaveLength(1)
  })

  it('正文議價：精品店（機率 1）→ 85 折；大額要確認，確認後照折扣扣錢', async () => {
    const x = stage(startAt('fsic_1f_boutique', at(11)), proactive(0), haggleAlways, bank(100000))
    const r = await x.play([{ type: 'haggle', params: {} }], '我常來的，能不能便宜一點？')
    expect(r.rejected).toEqual([])
    expect(r.brief.facts.join('\n')).toContain('85 折')
    const shop = q(x.s, 'shop.get', 'shop_boutique')
    const big = shop.goods.filter((g: any) => g.price >= 3000).sort((a: any, b: any) => b.price - a.price)[0]
    expect(big.unit).toBe(Math.round(big.price * 0.85))
    const ask = await x.play([{ type: 'buy', params: { item: big.name }, ask: true }], `那${big.name}我要了，可以嗎？`)
    expect(ask.pending).toHaveLength(1)
    const before = total(x.s)
    await x.ui(answerCommand(ask.pending[0]!.id, 'confirm'))
    expect(total(x.s)).toBe(before - big.unit)
    expect(items(x.s).some((i) => i.name === big.name)).toBe(true)
  })

  it('「在這裡購物」：商圈有按鈕；那一輪的正文寫商品、萃取記下；之後按鈕消失、可以買', async () => {
    const x = stage(startAt('shopping_district', at(15)), proactive(0))
    expect(availableActions(x.s).map((a) => a.id)).toContain('shop.open')
    x.next.narration = '商圈的騎樓下，飾品攤掛滿了髮夾，奶茶店的招牌寫著第二杯半價。'
    x.next.extraction = {
      commands: [
        { type: 'stock_goods', params: { name: '珍珠髮夾', price: 25, kind: '其他' } },
        { type: 'stock_goods', params: { name: '芋泥奶茶', price: 22, kind: '消耗品' } },
      ],
    }
    await runAction(x.s, 'shop.open')
    expect(q(x.s, 'shop.get', 'place:shopping_district').goods.map((g: any) => g.name)).toEqual(['珍珠髮夾', '芋泥奶茶'])
    expect(availableActions(x.s).map((a) => a.id)).not.toContain('shop.open')
    expect(q(x.s, 'core.space.tags', 'shopping_district')).toContain('商店')
    x.next.extraction = {}
    const before = total(x.s)
    await x.ui({ type: 'buy', params: { shop: 'place:shopping_district', item: '芋泥奶茶' } })
    expect(total(x.s)).toBe(before - 22)
  })

  it('存讀檔、每個分支都能重播', async () => {
    const x = stage(startAt('fsic_b1_cvs', at(20)), proactive(0))
    await x.ui({ type: 'buy', params: { shop: 'shop_cvs', item: '便利店飯糰' } })
    await x.ui({ type: 'buy', params: { shop: 'shop_online', item: q(x.s, 'shop.get', 'shop_online').goods[0].name } })
    x.send('我在樓下便利店，要帶什麼回去嗎？')
    await x.reply()
    await x.ui({ type: 'wait', params: { minutes: DAY } })
    const loaded = saveAndLoad(x.s)
    expect(loaded.state.modules.phone).toEqual(x.s.state.modules.phone)
    expect(loaded.state.modules.shop).toEqual(x.s.state.modules.shop)
    eachBranchReplays(x.s)
  })
})
