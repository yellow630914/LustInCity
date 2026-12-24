// 清單沒列、但這種店通常會賣的東西：就在這裡買到，之後清單有這樣（05 章 §6.3）。
// 會不會賣由意圖解析判斷：寫了 price＝會賣；程式只做結構檢查。
import { describe, expect, it } from 'vitest'
import { undoChange } from '../src/pipeline/changes'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { lustincity } from '../src/worlds'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const c = (type: string, params: Record<string, unknown> = {}) => ({ type, params })

function stage(at = 'fsic_b1_market') {
  const next: { intent: unknown[] } = { intent: [] }
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她看了看。',
      extraction: () => JSON.stringify({ narrativeLine: '看了看', facts: [], commands: [] }),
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
  const play = async (input: string, intent: unknown[] = []) => {
    next.intent = [...intent]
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
