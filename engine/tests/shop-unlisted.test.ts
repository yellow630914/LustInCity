// 清單沒列、但這種店通常會賣的東西：就在這裡買到，之後清單有這樣（05 章 §6.3）。
// 會不會賣由意圖解析判斷：寫了 price＝會賣；程式只做結構檢查。
import { describe, expect, it } from 'vitest'
import { runInstant, undoChange } from '../src/pipeline/changes'
import { availablePanels } from '../src/pipeline/panels'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { lustincity } from '../src/worlds'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const c = (type: string, params: Record<string, unknown> = {}) => ({ type, params })

function stage(at = 'fsic_b1_market') {
  const next: { intent: unknown[]; extraction: unknown[] } = { intent: [], extraction: [] }
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她看了看。',
      extraction: () => JSON.stringify({ narrativeLine: '看了看', facts: [], commands: next.extraction.splice(0) }),
      summarization: '{"parts":[]}',
      crowd: '{"lines":[]}',
    },
    lustincity.modules as any,
    {
      world: (w) => {
        const x = structuredClone(any(w))
        x.start = { ...x.start, locationId: at, time: 10 * 60 }
        ;['cash', 'wechat', 'bank'].forEach((id, i) => (x.start.modules.economy.accounts.find((a: any) => a.id === id).balance = [500, 500, 5000][i]))
        return x
      },
    },
  )
  const play = async (input: string, intent: unknown[] = [], extraction: unknown[] = []) => {
    next.intent = [...intent]
    next.extraction = [...extraction]
    return runTurn(s, input)
  }
  const last = (task: string) => {
    const x = fake.calls.filter((y) => y.task === task).at(-1)!
    return `${x.system}\n${x.user}`
  }
  return { s, play, last }
}

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const total = (s: Session) => ['cash', 'wechat', 'bank'].reduce((a, id) => a + q(s, 'economy.balance', id), 0)
const names = (s: Session, shop: string) => (q(s, 'shop.get', shop).goods as any[]).map((g) => g.name)
const listed = (s: Session, shop: string, name: string) => (q(s, 'shop.get', shop).goods as any[]).find((g) => g.name === name)
const got = (s: Session, from: number) => s.state.events.slice(from).filter((e) => e.type === 'item_created').map((e) => any(e.payload).item)
const rows = (s: Session, from: number) => s.kernel.changeLines(moduleCtx(s), s.state.events.slice(from)).map((l: any) => l.text).join('\n')
const RAMEN = { item: '箱裝泡麵', price: 48, kind: '消耗品', description: '一箱十二桶', account: 'bank' }

describe('清單沒列、這種店會賣', () => {
  it('超市買一箱泡麵：就在這裡付錢、拿到東西，清單之後有這樣，沒有移動', async () => {
    const { s, play, last } = stage()
    const n = s.state.events.length
    const before = total(s)
    await play('買一箱泡麵', [c('buy', RAMEN)])
    expect(s.state.locationId).toBe('fsic_b1_market')
    expect(before - total(s)).toBe(48)
    expect(got(s, n)).toHaveLength(1)
    expect(got(s, n)[0]).toMatchObject({ name: '箱裝泡麵', quantity: 1 })
    expect(got(s, n)[0].components.consumable).toBeTruthy()
    expect(listed(s, 'shop_market', '箱裝泡麵')).toMatchObject({ price: 48, description: '一箱十二桶' })
    expect(rows(s, n)).toContain('四季鮮集生鮮超市：箱裝泡麵 ¥48')
    expect(last('narration')).toContain('在四季鮮集生鮮超市買了箱裝泡麵×1（¥48）')
    expect(last('narration')).not.toContain('沒有賣')
    // 之後照清單價：寫了別的價錢也不算
    const again = total(s)
    await play('再買一箱', [c('buy', { item: '箱裝泡麵', price: 999 })])
    expect(again - total(s)).toBe(48)
    expect(names(s, 'shop_market').filter((x) => x === '箱裝泡麵')).toHaveLength(1)
    eachBranchReplays(s)
    expect(names(saveAndLoad(s), 'shop_market')).toContain('箱裝泡麵')
  })

  it('別家有同名商品：價錢與份量照那一家的', async () => {
    const { s, play } = stage()
    const before = total(s)
    await play('買把雨傘', [c('buy', { item: '雨傘', price: 100 })])
    expect(before - total(s)).toBe(39)
    expect(listed(s, 'shop_market', '雨傘')).toMatchObject({ price: 39, description: '折疊的便利店雨傘。' })
  })

  it('同名但另寫了份量（整箱）：照寫的，不當成別家的一份', async () => {
    const { s, play } = stage()
    const before = total(s)
    await play('買一箱泡麵', [c('buy', { item: '泡麵', price: 96, description: '一箱二十四桶', account: 'bank' })])
    expect(before - total(s)).toBe(96)
    expect(listed(s, 'shop_market', '泡麵')).toMatchObject({ price: 96, description: '一箱二十四桶' })
    const m = stage()
    const at = total(m.s)
    await m.play('買一箱泡麵', [c('buy', { item: '泡麵', price: 7, quantity: 24, account: 'bank' })])
    expect(at - total(m.s)).toBe(168)
  })

  it('清單上有的照清單價，寫了 price 不理', async () => {
    const { s, play } = stage('fsic_b1_cvs')
    const n = s.state.events.length
    const before = total(s)
    await play('買雨傘', [c('buy', { item: '雨傘', price: 100 })])
    expect(before - total(s)).toBe(39)
    expect(s.state.events.slice(n).map((e) => e.type)).not.toContain('goods_stocked')
  })

  it('按鈕開的清單也一樣；加進去的那一行可以撤銷', async () => {
    const { s, play } = stage('fsic_b1')
    s.kernel.withCause({ source: 'ui' }, () => s.kernel.emit(s, 'shop_opened', { place: 'fsic_b1', name: '雜貨攤' }))
    const n = s.state.events.length
    await play('買蠟燭', [c('buy', { item: '蠟燭', price: 5 })])
    expect(listed(s, 'place:fsic_b1', '蠟燭')).toMatchObject({ price: 5 })
    const added = s.state.events.slice(n).find((e) => e.type === 'goods_stocked')!
    expect(undoChange(s, added.id).ok).toBe(true)
    expect(names(s, 'place:fsic_b1')).not.toContain('蠟燭')

    const m = stage()
    const at = m.s.state.events.length
    await m.play('買蠟燭', [c('buy', { item: '蠟燭', price: 5 })])
    const line = m.s.state.events.slice(at).find((e) => e.type === 'goods_stocked')!
    expect(undoChange(m.s, line.id).ok).toBe(true)
    expect(names(m.s, 'shop_market')).not.toContain('蠟燭')
  })
})

describe('不會在這裡買到', () => {
  it('不寫 price（超市的機車）：回沒有賣，不扣錢、不移動、清單不變', async () => {
    const { s, play, last } = stage()
    const n = s.state.events.length
    const before = total(s)
    await play('買一台機車', [c('buy', { item: '機車' })])
    expect(rows(s, n)).toContain('四季鮮集生鮮超市沒有賣機車')
    expect(last('narration')).toContain('沒有賣機車')
    expect(total(s)).toBe(before)
    expect(got(s, n)).toEqual([])
    expect(s.state.locationId).toBe('fsic_b1_market')
    expect(names(s, 'shop_market')).not.toContain('機車')
  })

  it('看不懂的 price 當沒寫', async () => {
    for (const price of ['很貴', -5, 0]) {
      const { s, play } = stage()
      const n = s.state.events.length
      await play('買機車', [c('buy', { item: '機車', price })])
      expect(rows(s, n)).toContain('沒有賣機車')
    }
  })

  it('網路商店不收清單外的', async () => {
    const { s, play } = stage()
    const n = s.state.events.length
    await play('網購泡麵', [c('buy', { shop: 'shop_online', item: '箱裝泡麵', price: 48 })])
    expect(rows(s, n)).toContain('沒有賣箱裝泡麵')
    expect(s.state.events.slice(n).map((e) => e.type)).not.toContain('order_placed')
  })

  it('不在那家店：要到了才能買，清單不變；先走過去就買得到', async () => {
    const { s, play } = stage('fsic_b1')
    const n = s.state.events.length
    await play('買泡麵', [c('buy', { shop: 'shop_market', ...RAMEN })])
    expect(rows(s, n)).toContain('才能買')
    expect(names(s, 'shop_market')).not.toContain('箱裝泡麵')
    await play('去超市買泡麵', [c('move', { to: 'fsic_b1_market' }), c('buy', RAMEN)])
    expect(listed(s, 'shop_market', '箱裝泡麵')).toBeTruthy()
  })
})

describe('意圖解析的說明', () => {
  it('在店裡：清單沒有、會賣的在這裡買，不為此換一家', async () => {
    const { play, last } = stage()
    await play('看看')
    expect(last('intent')).toContain('「這裡的店」沒列的（別處有賣也算）照樣送 buy')
    expect(last('intent')).toContain('不寫別處的 shop、不 move')
    expect(last('extraction')).not.toContain('通常會賣')
  })
})

const BOX = { item: '泡麵', price: 150, description: '一箱二十四桶', kind: '消耗品', account: 'bank' }

describe('同名、份量不同是另一樣', () => {
  it('買了一箱再買一桶：照別家一桶的價錢，整箱那一樣不動', async () => {
    const { s, play } = stage()
    await play('買一箱泡麵', [c('buy', BOX)])
    const before = total(s)
    const n = s.state.events.length
    await play('買一桶泡麵', [c('buy', { item: '泡麵', description: '一桶', price: 30 })])
    expect(before - total(s)).toBe(7)
    expect(got(s, n)[0]).toMatchObject({ name: '泡麵（一桶）', quantity: 1 })
    expect(listed(s, 'shop_market', '泡麵（一桶）')).toMatchObject({ price: 7, description: '一桶熱水沖泡的麵。' })
    expect(listed(s, 'shop_market', '泡麵')).toMatchObject({ price: 150, description: '一箱二十四桶' })
    // 之後：整箱、一桶各照各的價錢，不再多記
    for (const [params, cost] of [
      [{ item: '泡麵' }, 150],
      [{ item: '泡麵', description: '一箱二十四桶泡麵', price: 140 }, 150],
      [{ item: '泡麵', description: '一桶' }, 7],
      [{ item: '泡麵', description: '一桶熱水沖泡的麵', price: 7 }, 7],
      [{ item: '泡麵', description: '一桶泡麵（單桶）', price: 10 }, 7],
      [{ item: '泡麵（一桶）' }, 7],
    ] as const) {
      const at = total(s)
      await play('再買', [c('buy', { ...params, account: 'bank' })])
      expect(at - total(s), JSON.stringify(params)).toBe(cost)
    }
    expect(names(s, 'shop_market').filter((x) => x.startsWith('泡麵'))).toEqual(['泡麵', '泡麵（一桶）'])
    eachBranchReplays(s)
  })

  it('清單上是一桶、要一箱：照估價另記一樣', async () => {
    const { s, play } = stage('fsic_b1_cvs')
    const before = total(s)
    await play('買一箱泡麵', [c('buy', { item: '泡麵', description: '一箱十二桶', price: 80 })])
    expect(before - total(s)).toBe(80)
    expect(listed(s, 'shop_cvs', '泡麵')).toMatchObject({ price: 7 })
    expect(listed(s, 'shop_cvs', '泡麵（一箱十二桶）')).toMatchObject({ price: 80, description: '一箱十二桶' })
  })

  it('份量沒變、只是另寫一次：照清單價，不另記', async () => {
    const { s, play } = stage()
    for (const params of [{ item: '雞蛋', description: '一盒十顆雞蛋', price: 22 }, { item: '雞蛋', description: '一盒', price: 22 }, { item: '白米', description: '一袋', price: 60 }]) {
      const n = s.state.events.length
      const at = total(s)
      await play('買', [c('buy', { ...params, account: 'bank' })])
      expect(at - total(s), JSON.stringify(params)).toBe(params.item === '雞蛋' ? 18 : 60)
      expect(s.state.events.slice(n).map((e) => e.type)).not.toContain('goods_stocked')
    }
  })

  it('買到才記下的那一樣：份量不同、沒估價、別家也沒有那一份：沒有賣，不扣錢', async () => {
    const { s, play } = stage()
    await play('買一箱泡麵', [c('buy', BOX)])
    const n = s.state.events.length
    const before = total(s)
    await play('買一打泡麵', [c('buy', { item: '泡麵', description: '一打' })])
    expect(total(s)).toBe(before)
    expect(rows(s, n)).toContain('四季鮮集生鮮超市沒有賣泡麵（一打）')
  })

  it('清單原有的只多寫一句、沒寫價錢：照清單，不擋', async () => {
    const { s, play } = stage('fsic_b1_cvs')
    const before = total(s)
    await play('買泡麵', [c('buy', { item: '泡麵', description: '一碗' })])
    expect(before - total(s)).toBe(7)
  })

  it('意圖解析的說明：清單上有買到才記下的，才提醒份量', async () => {
    const { play, last } = stage()
    await play('看看')
    expect(last('intent')).not.toContain('的份量照括號寫的')
    await play('買一箱泡麵', [c('buy', BOX)])
    await play('看看')
    expect(last('intent')).toContain('「泡麵」的份量照括號寫的')
    expect(last('narration')).not.toContain('的份量照括號寫的')
  })
})

describe('清單外的商品玩家可以改價、刪掉', () => {
  const buttons = (s: Session, shop: string, name: string) =>
    availablePanels(s, 'game')
      .find((p) => p.id === 'shop.here')!
      .sections.find((x) => x.id === shop)!
      .rows.find((r) => r.name === name)!.buttons!

  it('只有清單外的那幾樣有按鈕；改價後照新價，刪掉就沒有了', async () => {
    const { s, play } = stage()
    await play('買蠟燭', [c('buy', { item: '蠟燭', price: 5 })])
    expect(buttons(s, 'shop_market', '雞蛋').map((b) => b.label)).toEqual(['買'])
    const mine = buttons(s, 'shop_market', '蠟燭')
    expect(mine.map((b) => [b.label, !!b.instant])).toEqual([['買', false], ['改價', true], ['刪掉', true]])
    expect(runInstant(s, { type: 'edit_goods', params: { ...mine[1]!.command.params, price: 9 } }).ok).toBe(true)
    const at = total(s)
    await play('再買', [c('buy', { item: '蠟燭' })])
    expect(at - total(s)).toBe(9)
    expect(runInstant(s, { type: 'edit_goods', params: { ...mine[2]!.command.params } }).ok).toBe(true)
    expect(names(s, 'shop_market')).not.toContain('蠟燭')
    expect(runInstant(s, { type: 'edit_goods', params: { shop: 'shop_market', name: '雞蛋', price: 1 } }).ok).toBe(false)
    eachBranchReplays(s)
  })

  it('按鈕開的清單也可以', async () => {
    const { s, play } = stage('fsic_b1')
    s.kernel.withCause({ source: 'ui' }, () => s.kernel.emit(s, 'shop_opened', { place: 'fsic_b1', name: '雜貨攤' }))
    await play('買蠟燭', [c('buy', { item: '蠟燭', price: 5 })])
    expect(runInstant(s, { type: 'edit_goods', params: { shop: 'place:fsic_b1', name: '蠟燭', price: 6 } }).ok).toBe(true)
    expect(listed(s, 'place:fsic_b1', '蠟燭')).toMatchObject({ price: 6 })
  })
})

describe('意圖解析直接建「花錢買到」的東西：錢要扣', () => {
  const NOODLE = { name: '泡麵', kind: '消耗品', quantity: 12, price: 7, bought: 84, from: '整點便利店' }

  it('扣 bought 那筆錢；正文再記同一筆不扣第二次', async () => {
    const { s, play } = stage('fsic_b1_drugstore')
    const n = s.state.events.length
    const before = total(s)
    await play('買一箱泡麵', [c('create_item', NOODLE)], [c('spend', { amount: 84, what: '泡麵', category: '購物' })])
    expect(before - total(s)).toBe(84)
    expect(got(s, n)).toHaveLength(1)
  })

  it('撤銷拿到的東西：錢一起退', async () => {
    const { s, play } = stage('fsic_b1')
    const n = s.state.events.length
    const before = total(s)
    await play('買', [c('create_item', NOODLE)])
    const item = s.state.events.slice(n).find((e) => e.type === 'item_created')!
    expect(undoChange(s, item.id).ok).toBe(true)
    expect(total(s)).toBe(before)
  })

  it('只寫 true：照單價×數量', async () => {
    const { s, play } = stage('fsic_b1')
    const before = total(s)
    await play('買', [c('create_item', { ...NOODLE, bought: true })])
    expect(before - total(s)).toBe(84)
  })

  it('錢不夠：不給、不記欠款；不知道多少錢也不給', async () => {
    for (const params of [{ ...NOODLE, bought: 99999 }, { name: '泡麵', bought: true }]) {
      const { s, play } = stage('fsic_b1')
      const n = s.state.events.length
      const before = total(s)
      await play('買', [c('create_item', params)])
      expect(total(s)).toBe(before)
      expect(got(s, n)).toEqual([])
      expect(s.state.events.slice(n).map((e) => e.type)).not.toContain('bill_overdue')
    }
  })

  it('同一批又送了 spend：不管先後只扣一次', async () => {
    const spend = c('spend', { amount: 84, what: '泡麵' })
    for (const batch of [[spend, c('create_item', NOODLE)], [c('create_item', NOODLE), spend]]) {
      const { s, play } = stage('fsic_b1')
      const n = s.state.events.length
      const before = total(s)
      await play('買', batch)
      expect(before - total(s)).toBe(84)
      expect(got(s, n)).toHaveLength(1)
    }
  })

  it('同一批又送了 buy 同一樣：只有 buy 那一份', async () => {
    const buy = c('buy', { item: '雨傘' })
    const extra = c('create_item', { name: '雨傘', bought: 39 })
    for (const batch of [[buy, extra], [extra, buy]]) {
      const { s, play } = stage('fsic_b1_cvs')
      const n = s.state.events.length
      const before = total(s)
      await play('買傘', batch)
      expect(before - total(s)).toBe(39)
      expect(got(s, n)).toHaveLength(1)
    }
  })

  it('撿到、別人送的（沒寫 bought）不扣', async () => {
    const { s, play } = stage('fsic_b1')
    const before = total(s)
    await play('撿起來', [c('create_item', { name: '打火機', price: 5 })])
    expect(total(s)).toBe(before)
  })
})
