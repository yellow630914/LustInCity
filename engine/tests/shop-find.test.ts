// 網購搜尋找得到各家網店的固定商品；電子用品買了真的有用（05 章 §6.6、10 章 §4.3、§5.2）。

import { describe, expect, it } from 'vitest'
import { shopHits } from '../src/modules/common/shop/find'
import { runInstant } from '../src/pipeline/changes'
import { availablePanels, runStaged } from '../src/pipeline/panels'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { loadWorld } from '../src/world/load'
import { lustincity } from '../src/worlds'
import { eachBranchReplays, testSession, fullPacks } from './helpers'

const any = (x: unknown) => x as any
const loaded = loadWorld(fullPacks() as any)
function stage(): Session {
  const world = structuredClone(any(loaded.world))
  world.start.modules.economy = { ...world.start.modules.economy, accounts: [{ id: 'bank', name: '銀行卡', kind: 'bank', balance: 100000 }], expenses: [] }
  return testSession({ intent: () => '{"commands":[]}', narration: () => '一天平平淡淡地過去。'.repeat(4), extraction: () => '{}' }, lustincity.modules, { world: () => world }).session
}
const names = (s: Session, query: string) => shopHits(moduleCtx(s), query).map((h) => h.goods.name)
const act = (s: Session, type: string, params: object) => runStaged(s, '', [{ label: type, command: { type, params: params as any } }])

describe('搜尋各家網店', () => {
  it('情趣用品、電子用品、自家的固定商品都找得到；名稱對到的在前；只寫顏色或對不到時不列', () => {
    const s = stage()
    expect(loaded.problems).toEqual([])
    expect(names(s, '遙控跳蛋')).toContain('無線遙控跳蛋')
    expect(names(s, '黑色 口球')).toEqual(expect.arrayContaining(['矽膠口球', '鏤空透氣口球']))
    expect(names(s, '補光燈')).toEqual(expect.arrayContaining(['補光燈', '柔光補光燈雙燈組']))
    expect(names(s, '情趣用品')).toHaveLength(12)
    const hits = shopHits(moduleCtx(s), '手機')
    expect(hits[0]!.named).toBe(true)
    expect(hits.map((h) => h.named)).toEqual(hits.map((h) => h.named).sort((a, b) => Number(b) - Number(a)))
    for (const q of ['紅色', '露背洋裝', '床單', ' ']) expect(names(s, q)).toEqual([])
  })

  it('面板：列在搜尋結果裡、標出店名，直接下單會送到', async () => {
    const s = stage()
    runInstant(s, { type: 'shop_search', params: { shop: 'shop_online', query: '麥克風' } } as any)
    const rows = any(availablePanels(s)).find((p: any) => p.id === 'shop.online').sections.find((x: any) => x.id === 'shop_online:search').rows
    expect(rows[0].text).toMatch(/找到 \d+ 款/)
    const row = rows.find((r: any) => r.label === '電容麥克風組')
    expect(row.tags).toEqual(['數位生活館'])
    expect(rows.find((r: any) => r.label === '藍牙麥克風').tags).toBeUndefined()
    const { command } = row.buttons[0]
    await act(s, command.type, command.params)
    expect(any(s.state.modules.shop).orders[0]).toMatchObject({ goods: { name: '電容麥克風組' } })
    eachBranchReplays(s)
  })
})

describe('電子用品', () => {
  it('器材的名稱對得上直播與拍照的比對字；別的不會誤中', () => {
    const { shop, livestream, photos } = any(loaded.world).modules
    const of = (list: any[], name: string) => list.find((r) => r.match.some((m: string) => name.includes(m)))
    const got: Record<string, unknown> = {}
    for (const g of shop.shops.shop_tech.goods) {
      const [live, photo] = [of(livestream.rigs, g.name)?.boost, of(photos.gear, g.name)?.score]
      if (live || photo) got[g.name] = [live, photo]
    }
    expect(got).toEqual({
      桌面直播電腦: [1.05, undefined], 雙機位直播主機: [1.08, undefined],
      二手相機: [1.04, 65], 翻轉螢幕微單相機: [1.08, 80],
      電容麥克風組: [1.06, undefined], 雙耳收音麥克風: [1.08, undefined],
      落地環形燈: [undefined, 85], 柔光補光燈雙燈組: [undefined, 85],
    })
  })
})
