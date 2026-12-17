// M1 裁決批（使用者 2026-12-16；ADR 0019、0020）：
// - P-4：預設的正文篇幅回到設計書的 1500–2000 字（00 章、01 章 §4.3、14 章）；場景模式自己的篇幅不變。
// - BND-9：名單上的人（含還沒登場的世界包角色）的名字或稱呼不記成主角的稱呼；提示詞補一句正面說明。
// - WB-3：世界包角色在常駐地點，以萃取最後一次記錄她的紀要為準，到下一個時段才回到常駐地點；時段由世界包定（預設 04 章 §5）。
// - 萃取的事實用提示詞收斂（只記之後用得到的），程式不限條數。
// - 使用者裁決「不設限制」的：8 位數的 day 照記（新人物的年齡、每輪等待合計、事實條數在 tests/boundary/m1-systems.test.ts）。
// 原則：AI 輸出的故事性限制寫在提示詞，程式只做結構檢查（ADR 0019）。

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../src/kernel/types'
import { presentNpcIds } from '../src/pipeline/context'
import { DEFAULT_DAY_PARTS, dayNumberOf, dayPartIndex, dayPartOf } from '../src/world/calendar'
import { loadWorld } from '../src/world/load'
import { mergePacks, sanitizeWorldPack } from '../src/world/pack'
import type { DayPartDef, World } from '../src/world/types'
import { defaultPromptSet } from '../src/prompts/defaults'
import { loadPromptSet } from '../src/prompts/promptset'
import { PROMPTSET_VERSION } from '../src/prompts/types'
import { runTurn } from '../src/pipeline/turn'
import { sceneFixture } from '../src/testing/fixtures'
import { dataPath, readJson, saveAndLoad, testSession } from './helpers'

const NONE = '{"commands":[]}'
const BODY = '兩個人在屋裡說了一會兒話，窗外的天色慢慢變了。'.repeat(4)
const j = (o: unknown) => JSON.stringify(o)
const HOUR = 60
const DAY = 24 * HOUR
const ZHOU = 'roommate_zhou'

/** 每一個 AI 任務的回應可以在測試中途換（函式讀這個物件） */
function scripted(modules: GameModule[] = [], opts: Parameters<typeof testSession>[2] = {}) {
  const ai = { intent: NONE, narration: BODY, extraction: '{}' }
  const { session, fake } = testSession({ intent: () => ai.intent, narration: () => ai.narration, extraction: () => ai.extraction }, modules, opts)
  return { s: session, ai, fake }
}

const lastCall = (fake: { calls: { task: string; system: string; user: string }[] }, task: string) => fake.calls.filter((c) => c.task === task).at(-1)!

describe('P-4：預設的正文篇幅是 1500–2000 字（00 章、01 章 §4.3、14 章）', () => {
  it('預設提示詞組與正文的 prompt', async () => {
    expect(defaultPromptSet().narrationLength).toEqual({ min: 1500, max: 2000 })
    const { s, fake } = scripted()
    await runTurn(s, '看看四周')
    expect(lastCall(fake, 'narration').system).toContain('正文約 1500–2000 字')
  })

  it('場景模式自己的篇幅不變（約會 300–600，寫在正文的 user）', async () => {
    const { s, fake, ai } = scripted([sceneFixture])
    ai.intent = j({ commands: [{ type: 'start_date', params: { with: ZHOU } }] })
    await runTurn(s, '約周以寧出去走走')
    expect(s.state.scene?.mode).toBe('test_date')
    expect(lastCall(fake, 'narration').user).toContain('正文約 300–600 字')
    expect(lastCall(fake, 'narration').system).toContain('正文約 1500–2000 字')
  })

  it('讀舊的提示詞組：第 1 版、篇幅還是舊預設（600–1500）的換成新預設；玩家改過的、第 2 版的照舊', () => {
    const v1 = (narrationLength: { min: number; max: number }, version: number | undefined = 1) => {
      const raw: Record<string, unknown> = { ...defaultPromptSet(), narrationLength }
      if (version === undefined) delete raw.version
      else raw.version = version
      return loadPromptSet(raw)
    }
    expect(PROMPTSET_VERSION).toBe(3)
    expect(v1({ min: 600, max: 1500 }).narrationLength).toEqual({ min: 1500, max: 2000 })
    expect(v1({ min: 600, max: 1500 }, undefined).narrationLength).toEqual({ min: 1500, max: 2000 })
    expect(v1({ min: 800, max: 1200 }).narrationLength).toEqual({ min: 800, max: 1200 })
    expect(v1({ min: 600, max: 1500 }, 2).narrationLength).toEqual({ min: 600, max: 1500 })
    // 讀進來之後就是新版：存回去再讀不會再改
    expect(v1({ min: 600, max: 1500 }).version).toBe(PROMPTSET_VERSION)
  })
})

describe('BND-9：名單上的人的名字或稱呼不記成主角的稱呼（ADR 0019、INV-23）', () => {
  it('世界包還沒登場的角色的稱呼、已登場角色的名字 → 不記，各一條警告；名單上沒有的稱呼照記', async () => {
    const { s, ai } = scripted()
    expect(s.state.npcs.bartender_ken).toBeUndefined()
    ai.extraction = j({ characters: [{ id: 'pc', aliases: ['Ken哥', '周以寧', '夏夏'] }] })
    const r = await runTurn(s, '大家都在叫我')
    expect(s.state.protagonist.aliases).toEqual(['夏夏'])
    expect(r.warnings).toContain('「Ken哥」是阿Ken的稱呼，沒有記成林夏的稱呼')
    expect(r.warnings).toContain('「周以寧」是周以寧的名字，沒有記成林夏的稱呼')
    expect(r.changes.map((c) => c.text)).toContain('林夏又叫「夏夏」')
  })

  it('主角已經有的稱呼再寫一次：不警告、不重複記', async () => {
    const { s, ai } = scripted()
    ai.extraction = j({ characters: [{ id: 'pc', aliases: ['夏夏'] }] })
    await runTurn(s, '第一次')
    const r = await runTurn(s, '第二次')
    expect(s.state.protagonist.aliases).toEqual(['夏夏'])
    expect(r.warnings.filter((w) => w.includes('夏夏'))).toEqual([])
  })

  it('萃取的角色一段有正面的說明', async () => {
    const { s } = scripted()
    const r = await runTurn(s, '看看')
    expect(r.prompts.extraction!.user).toContain('主角的 aliases 只放正文用來叫主角的稱呼；名單上每個人的名字與稱呼都屬於那個人，寫在那個人的那一筆。')
  })
})

describe('萃取的事實：用提示詞收斂，程式不限條數（ADR 0019）', () => {
  it('事件與狀態一段寫明只記之後用得到的事、瑣碎的感官細節留在正文', async () => {
    const { s } = scripted()
    const r = await runTurn(s, '看看')
    const u = r.prompts.extraction!.user
    expect(u).toContain('facts 只記過了這一輪仍然成立、之後的劇情或判定用得到的事')
    // M2-WB-06：瑣碎、一次性的小事（感官細節、場所的設施、一般的價錢、一時的狀態）留在正文
    expect(u).toContain('瑣碎、一次性的小事留在正文裡，不寫進 facts')
    expect(u).toContain('當下的畫面、聲音與氣味')
    expect(u).toContain('一輪通常 0–2 條')
  })

  it('寫了 30 條就記 30 條（條數不設上限）', async () => {
    const { s, ai } = scripted()
    ai.extraction = j({ facts: Array.from({ length: 30 }, (_, i) => `事實${i}`) })
    await runTurn(s, '回想')
    expect(s.state.facts).toHaveLength(30)
  })
})

describe('使用者裁決不設限制：8 位數的 day（ADR 0019）', () => {
  it('萃取寫 day: 20250903 → 照記到第 20250903 天（只擋超出遊戲能記錄的範圍，GAME_TIME_MAX）', async () => {
    const { s, ai } = scripted()
    ai.extraction = j({ scene: { time: '08:00', day: '20250903' } })
    const r = await runTurn(s, '睡了很久很久')
    expect(r.rejected).toEqual([])
    expect(dayNumberOf(s.state.time)).toBe(20250903)
  })
})

describe('時段（04 章 §5；ADR 0020）', () => {
  const at = (day: number, h: number, m = 0) => (day - 1) * DAY + h * HOUR + m

  it('預設是 04 章 §5 的五個時段；跨過午夜的時段前後兩天算同一個', () => {
    expect(DEFAULT_DAY_PARTS.map((p) => [p.id, p.start])).toEqual([
      ['late_night', '02:00'],
      ['morning', '06:00'],
      ['day', '09:00'],
      ['evening', '18:00'],
      ['night', '22:00'],
    ])
    const id = (t: number) => dayPartOf(undefined, t).id
    expect([at(1, 0), at(1, 1, 59), at(1, 2), at(1, 5, 59), at(1, 6), at(1, 9), at(1, 17, 59), at(1, 18), at(1, 22), at(1, 23, 59)].map(id)).toEqual([
      'night', 'night', 'late_night', 'late_night', 'morning', 'day', 'day', 'evening', 'night', 'night',
    ])
    expect(dayPartIndex(undefined, at(1, 23))).toBe(dayPartIndex(undefined, at(2, 1)))
    expect(dayPartIndex(undefined, at(2, 2))).toBe(dayPartIndex(undefined, at(2, 1)) + 1)
    expect(dayPartIndex(undefined, at(1, 9))).not.toBe(dayPartIndex(undefined, at(1, 8, 59)))
  })

  it('編號只增不減，每跨過一個界線加一', () => {
    let prev = dayPartIndex(undefined, 0)
    let crossed = 0
    for (let t = 7; t <= 3 * DAY; t += 7) {
      const i = dayPartIndex(undefined, t)
      expect(i - prev === 0 || i - prev === 1).toBe(true)
      crossed += i - prev
      prev = i
    }
    expect(crossed).toBe(15)
  })

  it('世界包的 base 包可以自己定；寫錯的設定不採用、列出問題、用預設', () => {
    const base = readJson(dataPath('base.json'))
    const parts: DayPartDef[] = [
      { id: 'dark', name: '夜', start: '19:00' },
      { id: 'light', name: '晝', start: '07:00' },
    ]
    const good = loadWorld([{ ...base, dayParts: parts }])
    expect(good.problems).toEqual([])
    expect(good.world.dayParts).toEqual(parts)
    expect(dayPartOf(good.world.dayParts, at(1, 6)).id).toBe('dark')
    expect(dayPartOf(good.world.dayParts, at(1, 7)).id).toBe('light')
    expect(dayPartIndex(good.world.dayParts, at(1, 20))).toBe(dayPartIndex(good.world.dayParts, at(2, 6)))
    for (const bad of [[{ id: 'a', name: 'A', start: '25:00' }], [{ id: 'a', start: '06:00' }, { id: 'b', start: '6:00' }], [], ['x']]) {
      const r = sanitizeWorldPack({ ...base, dayParts: bad })
      expect(r.pack.dayParts, JSON.stringify(bad)).toBeUndefined()
      expect(r.problems.some((p) => p.where === 'dayParts')).toBe(true)
    }
    // 只有 base 包的有效
    const addon = sanitizeWorldPack({ format: base.format, version: 1, kind: 'addon', meta: { id: 'x' }, dayParts: parts }).pack
    expect(mergePacks([sanitizeWorldPack(base).pack, addon]).dayParts).toBeUndefined()
    // 沒有設定時用預設
    expect(dayPartOf(undefined, at(1, 12)).id).toBe('day')
  })
})

describe('WB-3：世界包角色在常駐地點的在場（ADR 0020、INV-32）', () => {
  /** 周以寧的常駐地點是開局的合租房；開局 09:00（白天） */
  it('開局：還沒有紀要，世界包角色在常駐地點', () => {
    const { s } = scripted()
    expect(s.state.locationId).toBe('old_compound')
    expect(presentNpcIds(s)).toContain(ZHOU)
  })

  it('萃取標她被提到（出門了）→ 同一個時段不在場（狀態欄、正文的在場人物、判定摘要）；到了下一個時段回到常駐地點', async () => {
    const { s, ai, fake } = scripted()
    ai.narration = '周以寧拎起包，說了聲「走了」，關上門下樓上班去了。屋裡只剩你一個人。'.repeat(2)
    ai.extraction = j({ characters: [{ id: ZHOU, role: 'mentioned' }] })
    await runTurn(s, '我送周以寧出門')
    expect(presentNpcIds(s)).not.toContain(ZHOU)
    ai.extraction = '{}'
    const r2 = await runTurn(s, '整理房間')
    expect(r2.brief.participants).not.toContain(ZHOU)
    // 「在場人物」一段沒有她（她的檔案仍可能以「被提到的人」出現在相關記憶）
    expect(lastCall(fake, 'narration').user).not.toMatch(/【在場人物】\n周以寧/)
    // 等到晚上（白天 09:00–18:00 → 晚上 18:00–22:00）：回到常駐地點
    ai.intent = j({ commands: [{ type: 'wait', params: { minutes: 600, activity: '睡午覺' } }] })
    const r3 = await runTurn(s, '睡到傍晚')
    expect(dayPartOf(s.world.dayParts, s.state.time).id).toBe('evening')
    expect(r3.brief.participants).toContain(ZHOU)
    expect(lastCall(fake, 'narration').user).toMatch(/【在場人物】\n周以寧（24 歲/)
  })

  it('萃取標她遠端聯絡（傳訊息來）→ 同一個時段不在場', async () => {
    const { s, ai } = scripted()
    ai.extraction = j({ characters: [{ id: ZHOU, role: 'remote' }] })
    await runTurn(s, '回她的訊息')
    expect(presentNpcIds(s)).not.toContain(ZHOU)
  })

  it('同一個時段先標在場、之後的紀要沒提到她 → 仍在場（最後一次記錄為準，不只看上一筆）', async () => {
    const { s, ai } = scripted()
    ai.extraction = j({ characters: [{ id: ZHOU, role: 'present' }] })
    await runTurn(s, '和她聊天')
    ai.extraction = '{}'
    await runTurn(s, '看手機')
    expect(s.state.records.at(-1)!.characters).toEqual([])
    expect(presentNpcIds(s)).toContain(ZHOU)
    // 只由紀要與時間推導：存讀檔一致
    expect(presentNpcIds(saveAndLoad(s))).toEqual(presentNpcIds(s))
  })

  it('她跟著主角去了別的地方、主角在同一個時段先回家 → 她不在家（最後一次記錄的在場是在別的地方）', async () => {
    const { s, ai } = scripted()
    ai.intent = j({ commands: [{ type: 'move', params: { to: 'shopping_district' } }] })
    ai.extraction = j({ characters: [{ id: ZHOU, role: 'present' }] })
    await runTurn(s, '和周以寧一起去商圈')
    expect(presentNpcIds(s)).toContain(ZHOU)
    ai.intent = j({ commands: [{ type: 'move', params: { to: 'old_compound' } }] })
    ai.extraction = '{}'
    const r = await runTurn(s, '我先回家')
    expect(s.state.locationId).toBe('old_compound')
    expect(r.brief.participants).not.toContain(ZHOU)
    expect(presentNpcIds(s)).not.toContain(ZHOU)
    expect(presentNpcIds(saveAndLoad(s))).not.toContain(ZHOU)
  })

  it('時段照世界包的設定：一天只有一個時段（04:00 起）時，等到晚上也還沒回來', async () => {
    const oneDay = (w: World): World => ({ ...w, dayParts: [{ id: 'all', name: '一天', start: '04:00' }] })
    const { s, ai } = scripted([], { world: oneDay })
    ai.extraction = j({ characters: [{ id: ZHOU, role: 'mentioned' }] })
    await runTurn(s, '我送周以寧出門')
    ai.extraction = '{}'
    ai.intent = j({ commands: [{ type: 'wait', params: { minutes: 600 } }] })
    const r = await runTurn(s, '睡到傍晚')
    expect(r.brief.participants).not.toContain(ZHOU)
    // 隔天 04:00 之後回到常駐地點
    ai.intent = j({ commands: [{ type: 'wait', params: { minutes: 600 } }] })
    const r2 = await runTurn(s, '睡到隔天早上')
    expect(dayNumberOf(s.state.time)).toBe(2)
    expect(r2.brief.participants).toContain(ZHOU)
  })

  it('敘事生成的人物照舊：只看上一筆紀要（沒有常駐地點）', async () => {
    const { s, ai } = scripted()
    ai.extraction = j({ characters: [{ new: true, name: '小雅', age: 25, description: '樓下咖啡店店員', role: 'present' }] })
    await runTurn(s, '下樓買咖啡')
    const ya = Object.values(s.state.npcs).find((n) => n.name === '小雅')!.id
    expect(presentNpcIds(s)).toContain(ya)
    ai.extraction = '{}'
    await runTurn(s, '回到屋裡')
    expect(presentNpcIds(s)).not.toContain(ya)
  })
})
