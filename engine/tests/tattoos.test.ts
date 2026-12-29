// 刺青與紋身（07 章 §2.8）：身體位置上的欄位、店裡刺改除、貼紙、到期、遮不遮得住、正文記的。

import { describe, expect, it } from 'vitest'
import { spotOf } from '../src/modules/common/tattoos/logic'
import { answerCommand, turnChanges, runInstant } from '../src/pipeline/changes'
import { availablePanels, runStaged } from '../src/pipeline/panels'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { loadWorld } from '../src/world/load'
import { lustincity } from '../src/worlds'
import { eachBranchReplays, saveAndLoad, testSession, fullPacks } from './helpers'

const any = (x: unknown) => x as any
const loaded = loadWorld(fullPacks() as any)

function stage(o: { at?: string; body?: string; intent?: unknown[]; time?: number } = {}) {
  const world = structuredClone(any(loaded.world))
  world.start.modules.economy = { ...world.start.modules.economy, accounts: [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: 100000 }], expenses: [] }
  if (o.at) world.start.locationId = o.at
  const next = { ext: [] as unknown[], intent: o.intent ?? [], body: o.body ?? '屋裡安靜下來，燈還亮著。'.repeat(4) }
  const { session: s, fake } = testSession(
    { intent: () => JSON.stringify({ commands: next.intent.splice(0) }), narration: () => next.body, extraction: () => JSON.stringify({ commands: next.ext.splice(0) }) },
    lustincity.modules,
    { world: () => world },
  )
  const prompt = (task: string) => { const c = any(fake.calls.filter((x: any) => x.task === task).at(-1)); return `${c.system}\n${c.user}` }
  return { s, next, prompt }
}
const st = (s: Session) => any(s.state.modules.tattoos)
const q = (s: Session, name: string, ...a: unknown[]) => any(moduleCtx(s)).query(name, ...a)
const act = (s: Session, type: string, params: object, text = '') => runStaged(s, text, [{ label: type, command: { type, params: params as any } }])
const panel = (s: Session, id: string) => any(availablePanels(s)).find((p: any) => p.id === id)
const cash = (s: Session) => any(s.state.modules.economy).accounts[0].balance
const item = (s: Session, name: string) => any(s.state.modules.inventory).items.find((i: any) => i.name === name)
const ROSE = '細線小玫瑰，黑灰'

describe('刺青與紋身', () => {
  it('資料沒有問題；位置照名稱、別名、包含的字找', () => {
    expect(loaded.problems).toEqual([])
    const ctx = moduleCtx(stage().s)
    for (const [ref, id] of [['腳踝', 'ankle'], ['左邊腳踝內側', 'ankle'], ['腰後', 'lower_back'], ['左手手腕', 'wrist'], ['大腿內側', 'inner_thigh'], ['腳背', 'foot']]) expect(spotOf(ctx, ref)?.id, ref).toBe(id)
    expect(spotOf(ctx, '天花板')).toBeUndefined()
    const slots = new Set(any(loaded.world).modules.wardrobe.slots.map((x: any) => x.id))
    for (const p of any(loaded.world).modules.tattoos.spots) for (const c of p.coveredBy ?? []) expect(slots.has(c), c).toBe(true)
  })

  it('身上沒有、也沒提到時：不加提示詞、沒有面板', async () => {
    const { s, prompt } = stage()
    await act(s, 'wait', { minutes: 30 })
    for (const t of ['narration', 'extraction']) expect(prompt(t)).not.toMatch(/record_tattoo|主角身上的刺青|這裡可以刺青|看起來：/)
    expect(panel(s, 'tattoos.body')).toBeUndefined()
    expect(panel(s, 'tattoos.studio')).toBeUndefined()
  })

  it('店裡：挑圖案刺上去，錢只扣一次、花時間；身上的面板只能看；店裡能改圖、除掉', async () => {
    const { s, next, prompt } = stage({ at: 'tattoo_studio' })
    s.state.time = Math.floor(s.state.time / 1440) * 1440 + 14 * 60
    const rows = panel(s, 'tattoos.studio').sections.flatMap((x: any) => x.rows)
    const { command, ask } = rows.find((r: any) => r.label === ROSE).buttons[0]
    expect(ask.options).toContain('腳踝')
    const [money, time] = [cash(s), s.state.time]
    // 正文寫到付錢，萃取又送了一次花錢與刺青
    next.ext = [{ type: 'spend', params: { amount: 600, what: '刺青' } }, { type: 'record_tattoo', params: { kind: '刺青', spot: '腳踝', text: '小玫瑰' } }]
    await act(s, command.type, { ...command.params, spot: '腳踝' }, '刺腳踝')
    expect(st(s).ink.ankle.text).toBe(ROSE)
    expect(cash(s)).toBe(money - 600)
    expect(s.state.time).toBeGreaterThanOrEqual(time + 60)
    expect(prompt('narration')).toContain('這裡可以刺青')
    expect(panel(s, 'tattoos.body').sections[0].rows[0]).toMatchObject({ label: '腳踝', text: ROSE })
    expect(panel(s, 'tattoos.body').sections[0].rows[0].buttons ?? []).toEqual([])
    await act(s, 'get_tattoo', { kind: 'ink', spot: 'ankle', text: '紅玫瑰與蛇' })
    expect(st(s).ink.ankle.text).toBe('紅玫瑰與蛇')
    await act(s, 'get_tattoo', { kind: 'ink', spot: 'ankle', cleared: true })
    expect(st(s).ink).toEqual({})
    eachBranchReplays(s)
  })

  it('不在店裡、沒開門、錢不夠都刺不了；打字說定了由意圖送', async () => {
    const away = stage()
    await act(away.s, 'get_tattoo', { kind: 'ink', spot: '腳踝', text: ROSE })
    expect(st(away.s).ink).toEqual({})
    const closed = stage({ at: 'tattoo_studio' })
    closed.s.state.time = Math.floor(closed.s.state.time / 1440) * 1440 + 4 * 60
    await act(closed.s, 'get_tattoo', { kind: 'ink', spot: '腳踝', text: ROSE })
    expect(st(closed.s).ink).toEqual({})
    const { s, next, prompt } = stage({ at: 'tattoo_studio' })
    s.state.time = Math.floor(s.state.time / 1440) * 1440 + 14 * 60
    next.intent = [{ type: 'get_tattoo', params: { kind: '刺青', spot: '後頸', text: '一隻藍色的鯨魚', size: '中' } }]
    const before = cash(s)
    await runTurn(s, '在後頸刺一隻藍色鯨魚，中的')
    expect(prompt('intent')).toContain('get_tattoo')
    expect(st(s).ink.nape.text).toBe('一隻藍色的鯨魚')
    expect(before - cash(s)).toBe(1800)
    any(s.state.modules.economy).accounts[0].balance = 10
    await act(s, 'get_tattoo', { kind: 'ink', spot: '腳踝', text: ROSE })
    expect(st(s).ink.ankle).toBeUndefined()
  })

  it('紋身貼紙：貼上用掉一張，同一處換成新的；隨時清空；過幾天自己消失', async () => {
    const { s, next } = stage()
    next.ext = [{ type: 'create_item', params: { name: '緞帶蝴蝶結紋身貼紙', kind: '消耗品', detail: '粉色', quantity: 2 } }, { type: 'create_item', params: { name: '唇印紋身貼紙', kind: '消耗品', detail: '正紅' } }]
    await runStaged(s, '收下', [])
    const { command } = panel(s, 'tattoos.body').sections.find((x: any) => x.id === 'stickers').rows[0].buttons[0]
    await act(s, command.type, { ...command.params, spot: '大腿' })
    expect(st(s).temp.thigh.text).toBe('緞帶蝴蝶結，粉色')
    expect(item(s, '緞帶蝴蝶結紋身貼紙').quantity).toBe(1)
    await act(s, 'apply_sticker', { item: '唇印紋身貼紙', spot: '大腿' })
    expect(st(s).temp.thigh.text).toBe('唇印，正紅')
    expect(item(s, '唇印紋身貼紙')).toBeUndefined()
    const row = panel(s, 'tattoos.body').sections[0].rows[0]
    expect(row.tags).toEqual(expect.arrayContaining(['紋身', '還有 5 天']))
    expect(runInstant(s, row.buttons[0].command).ok).toBe(true)
    expect(st(s).temp).toEqual({})
    await act(s, 'apply_sticker', { item: '緞帶蝴蝶結紋身貼紙', spot: '大腿' })
    for (let i = 0; i < 12 && st(s).temp.thigh; i++) await act(s, 'wait', { minutes: 720 })
    expect(st(s).temp).toEqual({})
    eachBranchReplays(s)
  })

  it('正文：寫主角刺了、改了、除掉了就記並通知（ADR 0068）；紋身照記不通知；可以撤銷', async () => {
    const { s, next, prompt } = stage({ body: '朋友拿出刺青機，在燈下替你描圖。'.repeat(3) })
    const say = async (text: string, params: object) => { next.ext = [{ type: 'record_tattoo', params }]; await runTurn(s, text) }
    const notices = () => turnChanges(s).flatMap((l) => (l.notice ? [l.notice] : []))
    await say('看看就好', { kind: '刺青', spot: '左側腰', text: '常春藤，墨綠' })
    expect(prompt('extraction')).toContain('record_tattoo { kind, spot, text }')
    expect(st(s).ink.waist.text).toBe('常春藤，墨綠')
    expect(notices()).toEqual(['主角在側腰刺了青：「常春藤，墨綠」。'])
    // 下一輪換句話描述同一個決定：之前就記過，不改、不通知（真的改了可以補記）
    await say('讓朋友看著辦', { kind: '刺青', spot: '側腰', text: '常春藤開了白花' })
    expect(st(s).ink.waist.text).toBe('常春藤，墨綠')
    expect(notices()).toEqual([])
    expect(turnChanges(s).find((l) => l.again)?.text).toContain('之前就記過')
    for (let i = 0; i < 3; i++) await runTurn(s, '嗯')
    await say('讓朋友看著辦', { kind: '刺青', spot: '側腰', text: '常春藤開了白花' })
    expect(st(s).ink.waist.text).toBe('常春藤開了白花')
    expect(notices()).toEqual(['主角把側腰的刺青改成「常春藤開了白花」。'])
    await say('畫一個', { kind: '紋身', spot: '手背', text: '海娜花，棕色' })
    expect(st(s).temp.hand.text).toBe('海娜花，棕色')
    expect(notices()).toEqual([])
    await say('洗掉', { kind: '刺青', spot: '側腰', cleared: true })
    expect(st(s).ink).toEqual({})
    expect(notices()).toEqual(['主角除掉了側腰的刺青。'])
    eachBranchReplays(s)
  })

  it('除掉、改圖和店裡是同一個決定：卡還在等或按了不要，正文寫成做了也不記（花錢那筆寫在前後都一樣）', async () => {
    for (const [change, title] of [[{ cleared: true }, '除掉腳踝刺青'], [{ text: '大蛇' }, '腳踝刺青']] as const) {
      for (const first of [true, false]) {
        const { s, next } = stage({ at: 'tattoo_studio' })
        s.state.time = Math.floor(s.state.time / 1440) * 1440 + 14 * 60
        any(s.state.modules.tattoos).ink.ankle = { text: ROSE, at: 0 }
        const told = { type: 'record_tattoo', params: { kind: '刺青', spot: '腳踝', ...change } }
        const spend = { type: 'spend', params: { amount: 200, what: '手續費' } }
        const batch = () => (first ? [told, spend] : [spend, told])
        next.intent = [{ type: 'get_tattoo', params: { kind: '刺青', spot: '腳踝', ...change }, ask: true }]
        next.ext = batch()
        await runTurn(s, '要不要呢……')
        expect(s.state.pending.map((p) => p.title)).toEqual([title])
        expect(st(s).ink.ankle.text).toBe(ROSE)
        next.ext = batch()
        await runTurn(s, '', { commands: [answerCommand(s.state.pending[0]!.id, 'decline')] })
        expect(st(s).ink.ankle.text).toBe(ROSE)
        expect(turnChanges(s).flatMap((l) => (l.notice ? [l.notice] : []))).toEqual([])
        eachBranchReplays(s)
      }
    }
  })

  it('店裡問了、玩家這一輪說不要：正文寫成刺好了也不記', async () => {
    const { s, next } = stage({ at: 'tattoo_studio', intent: [{ type: 'get_tattoo', params: { kind: '刺青', spot: '腳踝', text: ROSE }, ask: true }] })
    s.state.time = Math.floor(s.state.time / 1440) * 1440 + 14 * 60
    await runTurn(s, '要不要刺呢……')
    expect(s.state.pending.map((p) => p.title)).toEqual(['腳踝刺青'])
    next.ext = [{ type: 'record_tattoo', params: { kind: '刺青', spot: '腳踝', text: ROSE } }]
    await runTurn(s, '', { commands: [answerCommand(s.state.pending[0]!.id, 'decline')] })
    expect(st(s).ink).toEqual({})
    eachBranchReplays(s)
  })

  it('萃取說明：身上有刺青或紋身時一律送；沒有時提到海娜、彩繪也送', async () => {
    const quiet = async (body: string, ink = false) => {
      const { s, prompt } = stage({ body })
      if (ink) any(s.state.modules.tattoos).ink.ankle = { text: ROSE, at: 0 }
      await runTurn(s, '我把腳伸過去')
      return prompt('extraction').includes('record_tattoo')
    }
    expect(await quiet('她拿起針筆，在舊圖旁邊添了一截藤蔓。'.repeat(3))).toBe(false)
    expect(await quiet('她拿起針筆，在舊圖旁邊添了一截藤蔓。'.repeat(3), true)).toBe(true)
    expect(await quiet('她拿海娜膏在你手背畫了朵花。'.repeat(3))).toBe(true)
    expect(await quiet('她替你做人體彩繪。'.repeat(3))).toBe(true)
  })

  it('紋身貼紙記成其他東西（舊物品）也一樣：貼一次少一張', async () => {
    const { s, next } = stage()
    next.ext = [{ type: 'create_item', params: { name: '蝴蝶紋身貼紙', kind: '其他', quantity: 2 } }]
    await runStaged(s, '收下', [])
    await act(s, 'apply_sticker', { item: '蝴蝶紋身貼紙', spot: '手背' })
    expect(item(s, '蝴蝶紋身貼紙').quantity).toBe(1)
    expect(turnChanges(s).map((c) => c.text).join()).not.toContain('丟掉')
    const r = await act(s, 'apply_sticker', { item: '蝴蝶紋身貼紙', spot: '腳踝' })
    expect(any(r).rejected).toEqual([])
    expect(item(s, '蝴蝶紋身貼紙')).toBeUndefined()
    expect(Object.keys(st(s).temp).sort()).toEqual(['ankle', 'hand'])
    eachBranchReplays(s)
  })

  it('看不看得到照穿著：短版露出側腰；聊天室只看得到沒遮住的；形象圖不含私密位置與紋身', async () => {
    const { s, next, prompt } = stage({ body: '刺青師收起工具，擦掉多餘的墨。'.repeat(3) })
    const said = '腰上刺蝴蝶，下腹刺愛心，手背畫星星'
    next.ext = [
      { type: 'record_tattoo', params: { kind: '刺青', spot: '側腰', text: '蝴蝶' } },
      { type: 'record_tattoo', params: { kind: '刺青', spot: '下腹', text: '愛心' } },
      { type: 'record_tattoo', params: { kind: '紋身', spot: '手背', text: '星星' } },
      { type: 'create_item', params: { name: '短版細肩帶上衣', kind: '衣物', wear: '上衣' } },
    ]
    await runTurn(s, said)
    const looks = () => q(s, 'wardrobe.appearance')
    expect(looks().looks.join()).toContain('紋身（手背：星星）')
    expect(looks().looks.join()).not.toContain('蝴蝶')
    expect(looks().hiddenLooks.join()).toContain('側腰：蝴蝶')
    await act(s, 'equip', { item: item(s, '短版細肩帶上衣').id })
    expect(looks().looks.join()).toContain('側腰：蝴蝶')
    expect(q(s, 'wardrobe.seen').join()).toContain('側腰：蝴蝶')
    expect(q(s, 'wardrobe.seen').join()).not.toContain('下腹')
    expect(prompt('narration')).toMatch(/只有你知道.*下腹：愛心/)
    expect(q(s, 'tattoos.lines')).toEqual(['刺青（側腰）：蝴蝶'])
  })

  it('舊存檔沒有這份清單：讀得進來、照樣能記', async () => {
    const { s, next } = stage()
    await act(s, 'wait', { minutes: 10 })
    delete any(s.state.modules).tattoos
    const again = saveAndLoad(s)
    expect(q(again, 'tattoos.lines')).toEqual([])
    next.ext = [{ type: 'record_tattoo', params: { kind: '紋身', spot: '手背', text: '星星' } }]
    await runTurn(again, '畫上去')
    expect(st(again).temp.hand.text).toBe('星星')
  })
})
