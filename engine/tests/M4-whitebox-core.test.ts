// M4 白箱（真 AI）之後的核心修正（dev/reviews/whitebox-2026-12-18-M4-stage.md 建議 1、3、7；ADR 0038「實作」第 11 點）：
// - 建議 1／M4-WB-01 方向 A（使用者：先這樣試試看）：萃取照正文新建的地點沒有寫上層時，預設掛在萃取當時所在的地點底下
//   （當時所在的地點自己沒有上層、在城市層級時仍是獨立的地點）；有上層的新地點和上層相連、路程 1 分鐘。名單上已有的地點不變。
// - 建議 3／AI 問題 Q3：「推門進去」一間清單上沒有的房間也是移動——意圖解析的規則 I5 寫明先 create_location（上層寫目前所在的地點）
//   再 move。限制寫在提示詞，程式不檢查（ADR 0019）。
// - 建議 7：名稱以英數字結尾時，移動的事實（系統紀錄）與別名的摘要在名稱後面空一格（「四季國際中心 23F 來到…」）。

import { describe, expect, it } from 'vitest'
import { spaceAfter } from '../src/kernel'
import { DEFAULT_TRAVEL_MINUTES, NESTED_TRAVEL_MINUTES } from '../src/modules/core/space'
import { turnChanges } from '../src/pipeline/changes'
import { sceneSegment } from '../src/pipeline/extract'
import { mapView, runTravel } from '../src/pipeline/map'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { defaultPromptSet } from '../src/prompts/defaults'
import { loadPromptSet } from '../src/prompts/promptset'
import { lustincity } from '../src/worlds/lustincity'
import type { LocationDef, World } from '../src/world/types'
import { saveAndLoad, testSession } from './helpers'

const NONE = '{"commands":[]}'
const startAt = (locationId: string) => (w: World): World => ({ ...w, start: { ...w.start!, locationId } })
const places = (s: Session) => moduleCtx(s).query<LocationDef[]>('core.space.places')!
const made = (s: Session) => places(s).at(-1)!
const node = (s: Session, id: string) => mapView(s).find((n) => n.id === id)!

/** 從 start 開局；萃取依序回這些時空段（魔都迷途的模組：門禁、時段、偶遇都在） */
function scenes(start: string, list: Record<string, unknown>[], modules = lustincity.modules) {
  const q = list.map((scene) => JSON.stringify({ narrativeLine: '她走進去', scene }))
  return testSession({ intent: NONE, narration: '（正文）', extraction: () => q.shift() ?? '{}' }, modules, { world: startAt(start) })
}

describe('建議 1／M4-WB-01：萃取新建的地點沒有寫上層，預設掛在當時所在的地點底下', () => {
  it('在 23F：沒寫 parentId 的儲藏室掛在 23F、和 23F 相連 1 分鐘；地圖回得了 23F、大堂、老小區；讀檔一樣', async () => {
    const { session: s } = scenes('fsic_23f', [{ location: '23F 走廊盡頭的儲藏室', tags: ['儲藏室'] }])
    const r = await runTurn(s, '我推門進去看看')
    const room = made(s)
    expect(room).toMatchObject({ name: '23F 走廊盡頭的儲藏室', parentId: 'fsic_23f', links: [{ to: 'fsic_23f', minutes: NESTED_TRAVEL_MINUTES }] })
    expect(s.state.locationId).toBe(room.id)
    expect(r.rejected).toEqual([])
    // 地圖畫在 23F 底下；走得出去（只是走出一間儲藏室，不必再「進入」居住層）
    expect(node(s, room.id).parentId).toBe('fsic_23f')
    for (const id of ['fsic_23f', 'fsic_1f', 'old_compound']) expect(node(s, id).disabled, id).toBeNull()
    expect(node(s, 'fsic_23f').route).toEqual({ minutes: NESTED_TRAVEL_MINUTES, via: [] })
    // 預設的上層寫在 location_created 裡：讀檔（重播）一樣
    expect(places(saveAndLoad(s)).map((l) => l.parentId)).toEqual(['fsic_23f'])
    const back = await runTravel(s, 'fsic_1f')
    expect(back.rejected).toEqual([])
    expect(s.state.locationId).toBe('fsic_1f')
  })

  it('在單位裡（KTV）建的掛那個單位；寫了不認得的上層時也用預設（不拒絕）', async () => {
    const { session: s } = scenes('fsic_15f_ktv', [{ location: '最裡面的 8 號包廂' }, { location: '包廂後面的小倉庫', parentId: '不存在的地方' }], [])
    await runTurn(s, '跟著服務生進包廂')
    expect(made(s)).toMatchObject({ name: '最裡面的 8 號包廂', parentId: 'fsic_15f_ktv' })
    const box = made(s).id
    const r = await runTurn(s, '我推開後門')
    expect(r.rejected).toEqual([])
    expect(made(s)).toMatchObject({ name: '包廂後面的小倉庫', parentId: box, links: [{ to: box, minutes: NESTED_TRAVEL_MINUTES }] })
    expect(moduleCtx(s).query('core.space.ancestors', made(s).id)).toEqual([box, 'fsic_15f_ktv', 'fsic_15f', 'fsic_mixed', 'fsic'])
  })

  it('寫了別的上層（下樓到大堂的酒吧）：掛那裡、和那裡相連 1 分鐘，不和當時所在的 23F 相連（從酒吧出來不必經過居住層）', async () => {
    const { session: s } = scenes('fsic_23f', [{ location: '大堂角落的小酒吧', parentId: 'fsic_1f' }])
    await runTurn(s, '下樓喝一杯')
    const bar = made(s)
    expect(bar).toMatchObject({ parentId: 'fsic_1f', links: [{ to: 'fsic_1f', minutes: NESTED_TRAVEL_MINUTES }] })
    for (const id of ['fsic_1f', 'old_compound']) expect(node(s, id).disabled, id).toBeNull()
    expect(node(s, 'fsic_1f').route).toEqual({ minutes: NESTED_TRAVEL_MINUTES, via: [] })
  })

  it('當時在城市層級（老小區，沒有上層）：仍是獨立的地點，和老小區相連（預設路程）', async () => {
    const { session: s } = scenes('old_compound', [{ location: '巷口的麵館' }])
    await runTurn(s, '去吃碗麵')
    const shop = made(s)
    expect(shop.parentId).toBeUndefined()
    expect(shop.links).toEqual([{ to: 'old_compound', minutes: DEFAULT_TRAVEL_MINUTES }])
  })

  it('名單上已有的地點不變：到了 15F 寫 parentId 也不改它的上層，不新建地點', async () => {
    const { session: s } = scenes('fsic_23f', [{ location: 'fsic_15f', parentId: 'fsic_23f' }], [])
    await runTurn(s, '下樓')
    expect(s.state.locationId).toBe('fsic_15f')
    expect(places(s)).toEqual([])
    expect(moduleCtx(s).query<LocationDef>('core.space.find', 'fsic_15f')!.parentId).toBe('fsic_mixed')
  })

  it('萃取的時空段說明：新地點要寫 parentId，房間、包廂、角落寫主角剛才所在的地點，去了別處寫真正所在的地點（不再說「獨立在外的省略」）', () => {
    const { session: s } = testSession({})
    const spec = sceneSegment.spec(s)
    expect(spec).toContain('名單上沒有的新地點寫 parentId：它在名單上哪個地點裡面，寫那個地點的 id。')
    expect(spec).toContain('主角剛才所在的地點裡面的房間、包廂、角落，寫主角剛才所在的地點')
    expect(spec).toContain('寫它真正所在的地點')
    expect(spec).not.toContain('獨立在外的地方省略')
  })
})

describe('建議 3／Q3：推門進去一間清單上沒有的房間，意圖解析先 create_location（上層寫目前所在的地點）再 move', () => {
  const i5 = () => defaultPromptSet().tasks.intent.rules.find((r) => r.id === 'I5')!

  it('規則 I5 寫明推門進去、走進眼前的房間也是要去那裡；意圖解析的 system 看得到；create_location 的上層說明寫目前所在的地點', async () => {
    const rule = i5()
    for (const t of ['推門進去', '走進', '房間、店面、角落', 'create_location（parentId 寫目前所在的地點 id）', '再 move']) expect(rule.text).toContain(t)
    expect(rule.on).toBe(true)
    const { session: s } = testSession({ intent: NONE, narration: '正文。', extraction: '{}' }, [], { world: startAt('fsic_23f') })
    const r = await runTurn(s, '我在走廊盡頭發現一間沒有門牌的小儲藏室，推門進去看看')
    expect(r.prompts.intent!.system).toContain(rule.text)
    expect(r.prompts.intent!.user).toContain('目前所在的地點裡的房間、店面、角落寫目前地點的 id')
  })

  it('舊的提示詞組（I5 是以前的預設、沒改過）載入時換成新的；玩家改過的照舊', () => {
    const OLD =
      '玩家要去「所有地點」裡沒有的地方：這個地方在這個世界合理存在、主角知道怎麼去（附近的店、某條街、公共場所），先用 create_location 照玩家的描述建立（估計從目前的地點過去幾分鐘），再用 move 前往；同一個地方已經在清單上（叫法不同）就直接 move 過去。不合理的（這個世界不存在、主角不知道在哪裡）不要建立，照玩家的話用 move，遊戲會判定去不了。'
    const withI5 = (text: string) => {
      const raw = JSON.parse(JSON.stringify(defaultPromptSet()))
      raw.tasks.intent.rules = raw.tasks.intent.rules.map((r: { id: string }) => (r.id === 'I5' ? { ...r, text } : r))
      return loadPromptSet(raw).tasks.intent.rules.find((r) => r.id === 'I5')!.text
    }
    expect(withI5(OLD)).toBe(i5().text)
    expect(withI5('我的寫法')).toBe('我的寫法')
  })
})

describe('建議 7：名稱以英數字結尾時，後面接中文要空一格', () => {
  it('spaceAfter：英數字結尾補一個空格，其他原樣', () => {
    expect(spaceAfter('四季國際中心 23F')).toBe('四季國際中心 23F ')
    expect(spaceAfter('霓虹唱享 KTV')).toBe('霓虹唱享 KTV ')
    expect(spaceAfter('阿Ken')).toBe('阿Ken ')
    expect(spaceAfter('大堂')).toBe('大堂')
    expect(spaceAfter('B1（生活層）')).toBe('B1（生活層）')
    expect(spaceAfter('')).toBe('')
  })

  it('地圖從 23F 到大堂：系統紀錄（移動的事實）寫「四季國際中心 23F 來到…」', async () => {
    const { session: s } = testSession({ intent: NONE, narration: '正文。', extraction: '{}' }, [], { world: startAt('fsic_23f') })
    const r = await runTravel(s, 'fsic_1f')
    expect(r.brief.facts).toContain('主角從四季國際中心 23F 來到四季國際中心 1F 大堂（經電梯，約 4 分鐘）')
    expect(r.quiet).toBe(true)
    expect(s.state.narrative.at(-1)!.body).toContain('四季國際中心 23F 來到')
  })

  it('地點的新叫法：本輪變化寫「四季國際中心 23F 又叫「…」」', async () => {
    const ex = JSON.stringify({ narrativeLine: '上樓', scene: { location: 'fsic_23f', aliases: ['住戶那層'] } })
    const { session: s } = testSession({ intent: NONE, narration: '她搭電梯到了住戶那層。', extraction: ex })
    await runTurn(s, '上樓')
    expect(turnChanges(s).map((c) => c.text)).toContain('四季國際中心 23F 又叫「住戶那層」')
  })
})
