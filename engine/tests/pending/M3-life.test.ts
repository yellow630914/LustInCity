// M3 生活基盤的整合測試（dev/work/M3-wiring.md；附錄 C 階段 3）：魔都迷途的世界包與 lustincity.modules（登錄後的五個題材模組）、假 AI。
// 工單完成前會失敗（模組還沒登錄、資料還沒寫）；型別上用 any 存取，讓 typecheck 照樣通過。

import { describe, expect, it } from 'vitest'
// @ts-ignore 工單完成前還不存在
import { availablePanels } from '../../src/pipeline/panels'
import { moduleCtx, type Session } from '../../src/pipeline/session'
import { runTurn, type CommandInput, type TurnResult } from '../../src/pipeline/turn'
import { lustincity } from '../../src/worlds/lustincity'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from '../helpers'

const any = (x: unknown) => x as any
const DAY = 24 * 60
const LIFE = ['body', 'economy', 'inventory', 'wardrobe', 'relations']

function lifeSession() {
  const next: { intent: unknown[]; extraction: Record<string, unknown> } = { intent: [], extraction: {} }
  const { session: s, fake } = testSession(
    {
      intent: () => JSON.stringify({ commands: next.intent.splice(0) }),
      narration: '她照自己的步調過了這段時間。',
      extraction: () => {
        const out = JSON.stringify({ narrativeLine: '過了一段時間', facts: [], commands: [], ...next.extraction })
        next.extraction = {}
        return out
      },
    },
    lustincity.modules,
  )
  const play = (intent: unknown[] = [], extraction: Record<string, unknown> = {}, input = '繼續') => {
    next.intent = [...intent]
    next.extraction = extraction
    return runTurn(s, input)
  }
  const ui = (commands: CommandInput[], input = '按下按鈕') => runTurn(s, input, { commands })
  /** 等到第 n 天（9/n）的 01:00 */
  const waitUntilDay = (n: number) => ui([{ type: 'wait', params: { minutes: (n - 1) * DAY + 60 - s.state.time, activity: '過日子' } }], '過日子')
  return { s, fake, play, ui, waitUntilDay }
}

const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const facts = (r: TurnResult) => [...r.brief.facts, ...r.record.facts]
const statusGroup = (s: Session, id: string) => any(s.kernel.status(moduleCtx(s))).find((g: any) => g.id === id)

describe('M3 生活基盤（魔都迷途）', () => {
  it('魔都迷途載入五個題材模組；資料沒有問題', () => {
    const ids = lustincity.modules.map((m) => m.id)
    for (const id of LIFE) expect(ids).toContain(id)
    const { s } = lifeSession()
    for (const id of LIFE) expect(s.kernel.has(id), id).toBe(true)
    expect(any(s.kernel).dataProblems(s.world)).toEqual([])
    for (const id of ['body', 'economy', 'wardrobe']) expect(statusGroup(s, id), id).toBeTruthy()
  })

  it('附錄 C（一）：介面換上上班裝＋輸入「出門去面試」→ 同一輪正文的 prompt 有上班裝的衣物；狀態欄「形象」也是', async () => {
    const { s, ui } = lifeSession()
    const work = q(s, 'wardrobe.presets').find((p: any) => p.id === 'pre_work')
    const names: string[] = work.items.map((id: string) => q(s, 'inventory.item', id).name as string)
    const r = await ui([{ type: 'equip_outfit', params: { preset: 'pre_work' }, label: '換上上班裝' } as CommandInput], '出門去面試')
    const narration = JSON.stringify(r.prompts.narration)
    // 看得到的那幾件（內衣褲在「旁人看不到」那一行）
    const visible = names.filter((n) => q(s, 'wardrobe.appearance').outfit.includes(n))
    expect(visible.length).toBeGreaterThanOrEqual(3)
    for (const n of visible) expect(narration).toContain(n)
    expect(statusGroup(s, 'wardrobe').items[0].text).toContain(visible[0])
    expect(facts(r).some((f) => f.startsWith('換上了上班裝'))).toBe(true)
  })

  it('附錄 C（二）：9/24 行事曆有房租扣款；9/30 房租逾期（事實、帳單、壓力上升）；帳務面板的「付清」灰掉', async () => {
    const { s, waitUntilDay } = lifeSession()
    await waitUntilDay(24)
    const entries = q(s, 'core.calendar.entries') as any[]
    expect(entries.some((e) => e.owner === 'economy' && String(e.ref).startsWith('bill:rent:'))).toBe(true)
    const stress0 = any(s.state.modules.body).stress as number
    const r = await waitUntilDay(30)
    expect(facts(r).some((f) => f.startsWith('房租逾期'))).toBe(true)
    expect(q(s, 'economy.bills').map((b: any) => b.name)).toContain('房租')
    expect(any(s.state.modules.body).stress).toBeGreaterThan(stress0)
    expect(statusGroup(s, 'economy').items.some((i: any) => i.label === '逾期')).toBe(true)
    const finance = availablePanels(s).find((p: any) => p.id === 'economy.finance')
    const pay = finance.sections.find((x: any) => x.title === '逾期帳單').rows[0].buttons[0]
    expect(pay.label).toBe('付清')
    expect(pay.disabled).toContain('錢不夠')
  })

  it('向周以寧借錢 → 債務、關係的籌碼、在場人物檔案的關係行', async () => {
    const { s, play } = lifeSession()
    await play([{ type: 'borrow', params: { from: 'roommate_zhou', amount: 500, note: '先周轉房租' } }], {}, '跟以寧借五百塊')
    expect(q(s, 'economy.debts')).toEqual([expect.objectContaining({ creditor: 'roommate_zhou', amount: 500 })])
    expect(q(s, 'relations.get', 'roommate_zhou').leverage).toBe(5)
    const r = await play([], {}, '和以寧聊天')
    const narration = JSON.stringify(r.prompts.narration)
    expect(narration).toContain('關係：好感 20、信任 15、籌碼 5')
    expect(narration).toContain('¥500')
  })

  it('一般的一輪：正文的 prompt 有精力、錢、模樣、隨身物品', async () => {
    const { play } = lifeSession()
    const r = await play()
    const narration = JSON.stringify(r.prompts.narration)
    expect(narration).toContain('精力 75/100')
    expect(narration).toContain('現金 ¥300')
    expect(narration).toContain('主角的模樣：穿著：')
    expect(narration).toContain('隨身：')
  })

  it('存讀檔、每個分支都能重播', async () => {
    const { s, play, ui, waitUntilDay } = lifeSession()
    await ui([{ type: 'equip_outfit', params: { preset: 'pre_work' } }], '換上上班裝')
    await play([{ type: 'move', params: { to: 'riverside_office' } }], { commands: [{ type: 'spend', params: { amount: 30, what: '地鐵和咖啡' } }, { type: 'modify_stamina', params: { delta: -10 } }] }, '去面試')
    await play([{ type: 'borrow', params: { from: 'roommate_zhou', amount: 500 } }], { commands: [{ type: 'adjust_relation', params: { npc: 'roommate_zhou', trust: 3 } }] }, '回家跟以寧借錢')
    await waitUntilDay(30)
    eachBranchReplays(s)
    const loaded = saveAndLoad(s)
    expect(coreOf(loaded.state)).toEqual(coreOf(s.state))
    expect(any(loaded.kernel.status(moduleCtx(loaded)))).toEqual(any(s.kernel.status(moduleCtx(s))))
  })
})
