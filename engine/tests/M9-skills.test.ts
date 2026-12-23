// M9-skills 的驗收測試（dev/work/M9-skills.md「要測的」；13 章 §2；ADR 0053、0046、0060；INV-79、INV-122）。
// 清單是測試自己的（和世界包的數字無關）。「讀某個代號的模組」用替身。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { skillsModule } from '../src/modules/common/skills'
import { runInstant, turnChanges, undoChange } from '../src/pipeline/changes'
import { availablePanels } from '../src/pipeline/panels'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { reextractTurn, regenerateTurn, runTurn, switchVersion, turnVersions, type TurnResult } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const KINDS = [
  { id: 'stream', name: '直播', hint: '鏡頭表現、帶氣氛' },
  { id: 'post', name: '貼文', hint: '拍照、剪輯' },
  { id: 'service', name: '服務', hint: '按摩、待客' },
  { id: 'haggle', name: '議價', hint: '殺價' },
  { id: 'poise', name: '應對', hint: '打圓場' },
  { id: 'intimacy', name: '性愛', hint: '床上的技巧', waits: true },
]
type Cmd = { type: string; params?: Record<string, unknown> }
const record = (params: Record<string, unknown>): Cmd => ({ type: 'record_skill', params })
const reader = any({ id: 'x.read', name: '讀性愛的替身', tier: 'common', contributes: { skillReads: () => ['intimacy'] } }) as GameModule

interface Opt {
  start?: object[]
  data?: object | null
  modules?: GameModule[]
  bare?: boolean
}
function stage(o: Opt = {}) {
  let extraction: Cmd[] = []
  const world = (w: World): World => {
    const x = structuredClone(any(w))
    x.modules = { ...x.modules }
    if (o.data === null) delete x.modules.skills
    else x.modules.skills = o.data ?? { kinds: KINDS }
    x.start.modules = { ...x.start.modules, ...(o.start ? { skills: { items: o.start } } : {}) }
    return x
  }
  const { session: s } = testSession(
    {
      intent: '{"commands":[]}',
      narration: '過了一會兒。',
      extraction: () => JSON.stringify({ narrativeLine: '過了一會兒', facts: [], commands: extraction }),
      summarization: '{"text":"摘要","keyFacts":[],"parts":[],"facts":[]}',
    },
    o.bare ? [] : [skillsModule as GameModule, ...(o.modules ?? [])],
    { world },
  )
  const play = (commands: Cmd[] = [], input = '繼續') => {
    extraction = commands
    return runTurn(s, input)
  }
  const again = (commands: Cmd[] = []) => {
    extraction = commands
    return reextractTurn(s)
  }
  const redo = (commands: Cmd[] = []) => {
    extraction = commands
    return regenerateTurn(s)
  }
  return { s, play, again, redo }
}

const items = (s: Session): any[] => any(s.state.modules.skills).items
const only = (s: Session) => {
  expect(items(s)).toHaveLength(1)
  return items(s)[0]
}
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const events = (s: Session, type: string) => s.state.events.filter((e) => e.type === type)
const panel = (s: Session) => any(availablePanels(s).find((p) => p.id === 'skills.cards'))
const rows = (s: Session): any[] => panel(s)?.sections.flatMap((x: any) => x.rows) ?? []
const whole = (r: TurnResult, name: 'intent' | 'narration' | 'extraction') => {
  const p = any(r.prompts)[name]
  return p ? `${p.system}\n${p.user}` : ''
}
const ui = (s: Session, type: string, params: Record<string, unknown>) => runInstant(s, { type, params })

describe('record_skill', () => {
  it('新增、同名更新（全形、空白不分）、省略的欄位不動、和現在一樣不發事件', async () => {
    const { s, play } = stage()
    await play([record({ name: '調酒', note: '調得出幾款基本的', bonus: [{ to: 'service', level: 1 }] })])
    expect(only(s)).toMatchObject({ name: '調酒', note: '調得出幾款基本的', bonus: [{ to: 'service', level: 1 }], at: expect.any(Number) })
    await play([record({ name: ' 調酒 ', note: '客人開始點她調的' })])
    expect(only(s)).toMatchObject({ note: '客人開始點她調的', bonus: [{ to: 'service', level: 1 }] })
    const before = events(s, 'skill_recorded').length
    await play([record({ name: '調酒', note: '客人開始點她調的', bonus: [{ to: 'service', level: 1 }] })])
    expect(events(s, 'skill_recorded')).toHaveLength(before)
    eachBranchReplays(s)
  })

  it('id 不認得：照名稱找，找不到就新增；沒有名稱就不記', async () => {
    const { s, play } = stage()
    await play([record({ name: '瑜伽' })])
    await play([record({ id: 'nope', name: '瑜伽', note: '做得完整套' })])
    expect(only(s)).toMatchObject({ note: '做得完整套' })
    await play([record({ id: 'nope', name: '插花' })])
    expect(items(s).map((x) => x.name)).toEqual(['瑜伽', '插花'])
    const r = await play([record({ id: 'nope', note: '不知道是哪一個' })])
    expect(items(s)).toHaveLength(2)
    expect(r.rejected).toHaveLength(1)
  })

  it('只寫 bonus：有 id 就整份換掉；沒有 id 也沒有名稱就不記', async () => {
    const { s, play } = stage()
    await play([record({ name: '鏡頭表現', note: '能聊', bonus: [{ to: 'stream', level: 1 }, { to: 'poise', level: 1 }] })])
    const id = only(s).id
    await play([record({ id, bonus: [{ to: 'post', level: 2 }] })])
    expect(only(s)).toMatchObject({ name: '鏡頭表現', note: '能聊', bonus: [{ to: 'post', level: 2 }] })
    await play([record({ bonus: [{ to: 'stream', level: 3 }] })])
    expect(only(s).bonus).toEqual([{ to: 'post', level: 2 }])
  })

  it('清單外的代號略過；level 夾在 1–3；最多兩項', async () => {
    const { s, play } = stage()
    await play([record({ name: '甲', bonus: [{ to: 'fly', level: 2 }, { to: 'stream', level: 0 }] })])
    await play([record({ name: '乙', bonus: [{ to: 'stream', level: 9 }] })])
    await play([record({ name: '丙', bonus: [{ to: 'stream', level: '2' }] })])
    await play([record({ name: '丁', bonus: [{ to: 'stream', level: 1 }, { to: 'post', level: 1 }, { to: 'haggle', level: 1 }] })])
    await play([record({ name: '戊', bonus: [{ to: 'intimacy', level: 2 }] })])
    expect(items(s).map((x) => x.bonus)).toEqual([
      [{ to: 'stream', level: 1 }],
      [{ to: 'stream', level: 3 }],
      [{ to: 'stream', level: 2 }],
      [{ to: 'stream', level: 1 }, { to: 'post', level: 1 }],
      [],
    ])
  })
})

describe('查詢', () => {
  it('同一項只算最高的；perLevel 每級；上限 0.3；沒有是 0', async () => {
    const { s, play } = stage()
    await play([1, 3, 2].map((level, i) => record({ name: `技${i}`, bonus: [{ to: 'stream', level }] })))
    expect(q(s, 'skills.bonus', 'stream')).toBe(0.3)
    expect(q(s, 'skills.bonus', 'post')).toBe(0)
    expect(q(s, 'skills.bonus', 'nope')).toBe(0)
    const copy = q(s, 'skills.items')
    copy[0].name = '改掉'
    expect(items(s)[0].name).toBe('技0')
    const big = stage({ data: { kinds: KINDS, perLevel: 0.2 } })
    await big.play([record({ name: '甲', bonus: [{ to: 'post', level: 1 }, { to: 'stream', level: 3 }] })])
    expect(q(big.s, 'skills.bonus', 'post')).toBe(0.2)
    expect(q(big.s, 'skills.bonus', 'stream')).toBe(0.3)
  })
})

describe('玩家改的', () => {
  it('新增、改、刪：立刻生效；加成的字用名稱或代號都可以', async () => {
    const { s, play } = stage()
    await play()
    const turn = s.state.turn
    expect(ui(s, 'add_skill', { name: '調酒' })).toEqual({ ok: true })
    expect(ui(s, 'add_skill', { name: '調酒' }).ok).toBe(false)
    const id = only(s).id
    expect(ui(s, 'edit_skill', { id, name: '花式調酒', note: '能表演', bonus: '直播 2、應對 1' })).toEqual({ ok: true })
    expect(only(s)).toMatchObject({ name: '花式調酒', note: '能表演', bonus: [{ to: 'stream', level: 2 }, { to: 'poise', level: 1 }] })
    expect(ui(s, 'edit_skill', { id, bonus: 'service 3' })).toEqual({ ok: true })
    expect(only(s).bonus).toEqual([{ to: 'service', level: 3 }])
    expect(ui(s, 'edit_skill', { id, bonus: '飛行 1' }).ok).toBe(false)
    expect(ui(s, 'edit_skill', { id, bonus: '性愛 1' }).ok).toBe(false)
    expect(ui(s, 'edit_skill', { id, bonus: '' })).toEqual({ ok: true })
    expect(only(s).bonus).toEqual([])
    ui(s, 'add_skill', { name: '瑜伽' })
    expect(ui(s, 'edit_skill', { id, name: '瑜伽' }).ok).toBe(false)
    expect(ui(s, 'delete_skill', { id })).toEqual({ ok: true })
    expect(only(s).name).toBe('瑜伽')
    expect(ui(s, 'delete_skill', { id }).ok).toBe(false)
    expect(s.state.turn).toBe(turn)
    eachBranchReplays(s)
  })

  it('改名之後用舊名稱新增：另外一張', async () => {
    const { s } = stage({ start: [{ name: '調酒' }] })
    ui(s, 'edit_skill', { id: only(s).id, name: '花式調酒' })
    expect(ui(s, 'add_skill', { name: '調酒' })).toEqual({ ok: true })
    expect(items(s).map((x) => x.name)).toEqual(['花式調酒', '調酒'])
    eachBranchReplays(s)
  })

  it('重生成、切換版本、存讀檔之後都還在', async () => {
    const { s, play, redo } = stage()
    const x = [record({ name: '調酒', note: '會一點' })]
    await play(x)
    ui(s, 'edit_skill', { id: only(s).id, note: '我改的' })
    ui(s, 'add_skill', { name: '自己加的' })
    // 新的正文沒有再提到時照舊（提到了的話，和別的資料一樣以新的發展為準，ADR 0060）
    await redo()
    expect(items(s).map((i) => [i.name, i.note])).toEqual([['調酒', '我改的'], ['自己加的', undefined]])
    switchVersion(s, turnVersions(s, s.state.turn)[0]!.versionId)
    expect(items(s).map((i) => [i.name, i.note])).toEqual([['調酒', '我改的'], ['自己加的', undefined]])
    expect(items(saveAndLoad(s))).toEqual(items(s))
    eachBranchReplays(s)
  })

  it('撤銷萃取的那一筆：新增的拿掉、改過的退回；玩家之後改過就不能撤銷', async () => {
    const { s, play } = stage()
    const line = () => turnChanges(s).find((c) => c.undoable)!
    await play([record({ name: '調酒', note: '一' })])
    await play([record({ name: '調酒', note: '二' })])
    expect(undoChange(s, line().eventId).ok).toBe(true)
    expect(only(s).note).toBe('一')
    await play([record({ name: '瑜伽' })])
    expect(undoChange(s, line().eventId).ok).toBe(true)
    expect(only(s).name).toBe('調酒')
    await play([record({ name: '插花' })])
    ui(s, 'edit_skill', { id: items(s).at(-1).id, note: '玩家寫的' })
    expect(turnChanges(s).filter((c) => c.undoable)).toEqual([])
    eachBranchReplays(s)
  })

  it('再記一次又記到同一項：只有一項、是玩家改的（改過名稱也一樣）', async () => {
    const { s, play, again } = stage()
    const x = [record({ name: '調酒', note: '萃取寫的', bonus: [{ to: 'service', level: 1 }] })]
    await play(x)
    ui(s, 'edit_skill', { id: only(s).id, name: '花式調酒', note: '我改的', bonus: '直播 2' })
    expect((await again(x)).warnings.filter((w) => w.includes('對不上'))).toEqual([])
    expect(only(s)).toMatchObject({ name: '花式調酒', note: '我改的', bonus: [{ to: 'stream', level: 2 }] })
    await again(x)
    expect(only(s)).toMatchObject({ name: '花式調酒', note: '我改的' })
    eachBranchReplays(s)
  })

  it('再記一次：刪掉的不再出現；改名之後又刪也一樣', async () => {
    for (const rename of [false, true]) {
      const { s, play, again } = stage()
      const x = [record({ name: '調酒', note: '萃取寫的' })]
      await play(x)
      const id = only(s).id
      if (rename) ui(s, 'edit_skill', { id, name: '花式調酒' })
      ui(s, 'delete_skill', { id })
      expect((await again(x)).warnings.filter((w) => w.includes('對不上'))).toEqual([])
      expect(items(s), String(rename)).toEqual([])
      eachBranchReplays(s)
    }
  })
})

describe('開局、舊存檔、沒有清單', () => {
  it('開局資料：有 id、加成夾好、讀得到', () => {
    const { s } = stage({ start: [{ name: '舞蹈', note: '學過幾年', bonus: [{ to: 'stream', level: 5 }] }, { name: '煮飯' }, { note: '沒有名字' }] })
    expect(items(s)).toMatchObject([{ name: '舞蹈', note: '學過幾年', bonus: [{ to: 'stream', level: 3 }] }, { name: '煮飯', bonus: [] }])
    expect(new Set(items(s).map((x) => x.id)).size).toBe(2)
    expect(q(s, 'skills.bonus', 'stream')).toBe(0.3)
  })

  it('舊存檔（沒有這個模組時存的）：讀得起來、照樣能記', async () => {
    const old = stage({ bare: true })
    await old.play()
    const loaded = saveAndLoad(old.s)
    const fresh = stage()
    const s = saveAndLoad({ ...loaded, kernel: fresh.s.kernel, world: fresh.s.world })
    expect(q(s, 'skills.items')).toEqual([])
    expect(q(s, 'skills.bonus', 'stream')).toBe(0)
    expect(ui(s, 'add_skill', { name: '調酒' })).toEqual({ ok: true })
    expect(q(s, 'skills.items')).toHaveLength(1)
  })

  it('沒有 kinds：萃取沒有那一段，加成一律不收；面板照用', async () => {
    for (const data of [null, {}, { kinds: [] }]) {
      const { s, play } = stage({ data })
      const r = await play([record({ name: '調酒', bonus: [{ to: 'stream', level: 1 }] })])
      expect(whole(r, 'extraction')).not.toContain('record_skill')
      expect(only(s).bonus).toEqual([])
      expect(rows(s).some((x) => x.text === '調酒')).toBe(true)
    }
  })
})

describe('要有人讀才列的代號（waits）', () => {
  const START = [{ name: '床技', bonus: [{ to: 'intimacy', level: 1 }, { to: 'poise', level: 1 }] }]

  it('沒有人讀：提示詞沒有、AI 寫了略過、面板沒有；查詢照存檔回答', async () => {
    const { s, play } = stage({ start: START })
    const r = await play([record({ name: '另一項', bonus: [{ to: 'intimacy', level: 2 }] })])
    for (const task of ['intent', 'narration', 'extraction'] as const) expect(whole(r, task)).not.toMatch(/intimacy|性愛/)
    expect(items(s)[1].bonus).toEqual([])
    expect(rows(s).find((x) => x.text === '床技').tags).toEqual(['應對・懂一點'])
    expect(q(s, 'skills.bonus', 'intimacy')).toBe(0.1)
  })

  it('看不到的那一項不會被改掉', async () => {
    const { s, play } = stage({ start: START })
    const id = items(s)[0].id
    await play([record({ id, bonus: [{ to: 'post', level: 1 }] })])
    ui(s, 'edit_skill', { id, bonus: '直播 1' })
    expect(q(s, 'skills.bonus', 'intimacy')).toBe(0.1)
    expect(q(s, 'skills.bonus', 'stream')).toBe(0.1)
  })

  it('有模組說在讀：提示詞、記錄、面板都有，每級 0.1', async () => {
    const { s, play } = stage({ modules: [reader] })
    for (const level of [1, 2, 3]) {
      const r = await play([record({ name: '床技', bonus: [{ to: 'intimacy', level }] })])
      expect(whole(r, 'extraction')).toContain('intimacy 性愛（床上的技巧）')
      expect(q(s, 'skills.bonus', 'intimacy')).toBeCloseTo(level * 0.1)
    }
    expect(rows(s).find((x) => x.text === '床技').tags).toEqual(['性愛・拿手'])
    expect(ui(s, 'edit_skill', { id: items(s)[0].id, bonus: '性愛 1' })).toEqual({ ok: true })
  })
})

describe('提示詞與畫面', () => {
  it('沒有技能時，正文與意圖解析和沒載入時一字不差', async () => {
    const a = await stage().play([], '到處看看')
    const b = await stage({ bare: true }).play([], '到處看看')
    for (const task of ['intent', 'narration'] as const) expect(whole(a, task), task).toBe(whole(b, task))
    expect(whole(a, 'extraction')).not.toContain('【會的本事】')
  })

  it('有技能時：三種提示詞都有名稱與一句話，只有萃取帶 id 與加成；萃取的說明照清單組', async () => {
    const { s, play } = stage()
    await play([record({ name: '鏡頭表現', note: '對著鏡頭能聊上一陣子', bonus: [{ to: 'stream', level: 1 }] })])
    const id = only(s).id
    const r = await play()
    for (const task of ['intent', 'narration'] as const) {
      expect(whole(r, task)).toContain('【會的本事】\n鏡頭表現：對著鏡頭能聊上一陣子')
      expect(whole(r, task)).not.toContain(id)
      expect(whole(r, task)).not.toContain('直播 1')
    }
    const extraction = whole(r, 'extraction')
    expect(extraction).toContain(`[${id}] 鏡頭表現：對著鏡頭能聊上一陣子，直播 1`)
    expect(extraction).toContain('record_skill')
    expect(extraction).toContain('stream 直播（鏡頭表現、帶氣氛）；post 貼文（拍照、剪輯）')
  })

  it('面板：分頁「角色狀態」，一項一列（名稱、一句話、標籤）；改資料的按鈕只在編輯時出現', async () => {
    const { s, play } = stage()
    await play()
    // 沒有技能：只有「新增」這顆改資料的按鈕，沒有可看的字
    expect(rows(s).every((x) => !x.text && x.buttons.every((b: any) => b.instant))).toBe(true)
    expect(rows(s).flatMap((x) => x.buttons).map((b: any) => b.command.type)).toEqual(['add_skill'])
    await play([record({ name: '調酒', note: '會一點', bonus: [{ to: 'service', level: 2 }] })])
    expect(panel(s)).toMatchObject({ title: '技能', tab: 'condition' })
    const row = rows(s).find((x) => x.text === '調酒')
    expect(row).toMatchObject({ sub: '會一點', tags: ['服務・熟練'] })
    expect(row.buttons.every((b: any) => b.instant)).toBe(true)
    expect(row.buttons.map((b: any) => b.command.type)).toEqual(expect.arrayContaining(['edit_skill', 'delete_skill']))
    expect(row.buttons.find((b: any) => b.ask?.param === 'bonus').ask.value).toBe('服務 2')
  })
})
