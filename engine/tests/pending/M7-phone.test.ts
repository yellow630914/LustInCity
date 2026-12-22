// M7-phone 的驗收測試（dev/work/M7-phone.md；11 章；ADR 0046 §4）：玩家移除過的人不再出現在手機裡。做完移到 engine/tests/。
// 資料（聯絡人、往來、未讀）都留著，只是不列、不挑；恢復後照樣在。
// 跑法（engine/）：npx vitest run tests/pending/M7-phone.test.ts

import { describe, expect, it } from 'vitest'
import type { GameModule } from '../../src/kernel/types'
import { phoneModule } from '../../src/modules/common/phone'
import { runInstant } from '../../src/pipeline/changes'
import { availablePanels, runStaged, statusTabs } from '../../src/pipeline/panels'
import { resolveCommands } from '../../src/pipeline/resolve'
import { moduleCtx, type Session } from '../../src/pipeline/session'
import { runTurn } from '../../src/pipeline/turn'
import type { World } from '../../src/world/types'
import { eachBranchReplays, testSession } from '../helpers'

const any = (x: unknown) => x as any
const ZHOU = 'roommate_zhou'
const KEN = 'bartender_ken'

function stage(proactive?: Record<string, unknown>) {
  const world = (w: World): World =>
    any({
      ...w,
      modules: { phone: proactive ? { proactive } : {} },
      start: { ...w.start, locationId: 'university', time: 10 * 60, modules: { phone: { contacts: [ZHOU, KEN] } } },
    })
  const { session: s, fake } = testSession({ intent: '{"commands":[]}', narration: '周以寧：好啊。', extraction: '{}' }, [phoneModule as GameModule], { world })
  return { s, fake }
}
let n = 0
const run = (s: Session, source: string, type: string, params: Record<string, unknown>) => resolveCommands(s, [any({ id: `t${++n}`, type, params, source, tier: 1 })], { ambient: false })
const q = (s: Session, name: string, ...args: unknown[]) => any(moduleCtx(s)).query(name, ...args)
const remove = (s: Session, npcId = ZHOU) => expect(runInstant(s, { type: 'remove_person', params: { npcId } })).toEqual({ ok: true })
const restore = (s: Session, npcId = ZHOU) => expect(runInstant(s, { type: 'restore_person', params: { npcId } })).toEqual({ ok: true })
const messages = (s: Session) => any(availablePanels(s).find((p) => p.id === 'phone.messages'))

describe('手機：移除過的人', () => {
  it('不在聯絡人清單、訊息面板、給意圖解析的通訊錄裡；資料留著，恢復後照樣在', async () => {
    const { s, fake } = stage()
    remove(s)
    expect(q(s, 'phone.contacts')).toEqual([KEN])
    expect(q(s, 'phone.isContact', ZHOU)).toBe(false)
    expect(messages(s).sections.map((x: any) => x.id)).toEqual([KEN])
    await runTurn(s, '看看手機')
    const intent = fake.calls.filter((c) => c.task === 'intent').at(-1)!.user
    expect(intent).toContain('手機的聯絡人：阿Ken')
    expect(any(s.state.modules.phone).contacts).toEqual([ZHOU, KEN])
    restore(s)
    expect(q(s, 'phone.contacts')).toEqual([ZHOU, KEN])
    eachBranchReplays(s)
  })

  it('他的未讀不算、不提：角標、狀態欄、正文與萃取的提示詞都沒有；恢復後回來', async () => {
    const { s, fake } = stage()
    run(s, 'system', 'npc_message', { from: ZHOU, reason: '問你吃飯沒' })
    run(s, 'system', 'npc_message', { from: KEN, reason: '酒吧有活動' })
    expect(q(s, 'phone.unread')).toBe(2)
    remove(s)
    expect(q(s, 'phone.unread')).toBe(1)
    expect(q(s, 'phone.unread', ZHOU)).toBe(0)
    expect(messages(s).badge).toBe(1)
    expect(JSON.stringify(statusTabs(s))).not.toContain('周以寧')
    await runTurn(s, '繼續')
    for (const task of ['narration', 'extraction']) {
      const user = fake.calls.filter((c) => c.task === task).at(-1)!.user
      expect(user, task).toContain('阿Ken傳來 1 則訊息還沒看')
      expect(user, task).not.toContain('周以寧傳來')
    }
    restore(s)
    expect(q(s, 'phone.unread')).toBe(2)
  })

  it('不能傳訊息給他、看他的訊息；省略對象的「看訊息」略過他；他也不再傳來', () => {
    const { s } = stage()
    run(s, 'system', 'npc_message', { from: ZHOU, reason: '問你吃飯沒' })
    run(s, 'system', 'npc_message', { from: KEN, reason: '酒吧有活動' })
    remove(s)
    for (const [source, type, params] of [
      ['ui', 'send_message', { with: ZHOU, text: '在嗎' }],
      ['ui', 'read_messages', { with: ZHOU }],
      ['extraction', 'npc_message', { from: ZHOU, reason: '又來了' }],
    ] as const) {
      const r = run(s, source, type, params)
      expect(r.rejected, type).toHaveLength(1)
      expect(r.rejected[0], type).not.toContain(ZHOU)
    }
    const r = run(s, 'intent', 'read_messages', {})
    expect(r.rejected).toEqual([])
    expect(r.facts.join()).toContain('阿Ken')
  })

  it('主動傳訊息不會挑到他', () => {
    const { s } = stage({ perDay: 24, minAffinity: -100, hours: [0, 24], reasons: ['問你吃飯沒'] })
    remove(s)
    // 每小時一定有人傳；阿Ken 有未讀之後就輪到別人，所以等三次都只有阿Ken 的一則
    for (let i = 0; i < 3; i++) run(s, 'system', 'wait', { minutes: 60 })
    expect(any(s.state.modules.phone).inbox.map((m: any) => m.from)).toEqual([KEN])
  })

  it('排進下一輪的傳訊息，按下之後才移除他：那一輪照常跑，只是沒有傳成', async () => {
    const { s } = stage()
    remove(s)
    const r = await runStaged(s, '', [{ label: '傳訊息', command: { type: 'send_message', params: { with: ZHOU, text: '在嗎' } } }])
    expect(r.rejected).toHaveLength(1)
    expect(s.state.scene).toBeUndefined()
    expect(any(s.state.modules.phone).log).toEqual([])
  })
})
