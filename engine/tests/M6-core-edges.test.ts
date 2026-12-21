// M6-core 的邊界（ADR 0044 的「實作」：和工單不同或工單沒寫到的地方）：
// - 遠端場景進行中，參與者就算在自己的常駐地點也不算在場（不會同時在「在場人物」與「遠端的人物」）；結束後照 D15 回到在場；
// - 萃取失敗也補 remote 的人物標籤；
// - 介面指令帶了話的一輪，重新判定照 turn_started 的輸入再做一次意圖解析；
// - 場景的輸入指到模式不允許的指令 → 建立 kernel 丟錯；
// - 世界包的版面：清理拿掉不是 apps 的值；沒清理的 World 字面值也不會蓋掉模組宣告的 apps；
// - 內建的「場景」狀態欄在遠端的模式寫「遠端」；最近正文沒有玩家輸入時，標記之後直接是正文。

import { describe, expect, it } from 'vitest'
import { Kernel, KernelError } from '../src/kernel/kernel'
import type { GameModule } from '../src/kernel/types'
import { CORE_MODULES } from '../src/modules/core'
import { presentNpcIds, recentUnits, remoteNpcIds } from '../src/pipeline/context'
import { runStaged } from '../src/pipeline/panels'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { rejudgeTurn, runTurn } from '../src/pipeline/turn'
import { sanitizeWorldPack } from '../src/world/pack'
import { eachBranchReplays, testSession } from './helpers'

const any = (x: unknown) => x as any
const X = 'x.chat'
const ZHOU = 'roommate_zhou'
const ZHOU_NAME = '周以寧'
const NONE = '{"commands":[]}'
const BODY = '那頭安靜了一下。'.repeat(4)

const chat: GameModule = any({
  id: X,
  name: '聯絡（測試）',
  tier: 'common',
  initState: () => ({ said: [] }),
  events: { x_said: (st: any, e: any) => void st.modules[X].said.push(String(e.payload.text)) },
  scenes: [{ id: 'x_call', label: '通話', remote: true, input: 'x_say' }],
  tabs: [{ id: 'x_tab', title: '聯絡', layout: 'apps' }],
  commands: [
    {
      type: 'x_call_start',
      tier: 1,
      label: '打電話',
      description: '打電話給某人',
      sources: ['ui'],
      params: { with: '對象' },
      resolve(ctx: any, cmd: any, out: any) {
        ctx.scene.enter('x_call', { participants: [String(cmd.params.with)] })
        out.facts.push('打了電話')
      },
    },
    {
      type: 'x_say',
      tier: 1,
      label: '說',
      description: '在通話裡說一句',
      sources: ['ui'],
      input: 'text',
      params: { text: '說的話', with: '對象' },
      resolve(ctx: any, cmd: any, out: any) {
        if (ctx.scene.current?.mode !== 'x_call') ctx.scene.enter('x_call', { participants: [String(cmd.params.with)] })
        ctx.emit('x_said', { text: cmd.params.text })
        out.facts.push('說了一句')
      },
    },
  ],
})

function stage(replies: Record<string, unknown> = {}, at = 'university') {
  const t = testSession(any({ intent: NONE, narration: BODY, extraction: '{}', ...replies }), [chat])
  t.session.state.locationId = at
  return t
}

const call = (s: Session) => runTurn(s, '打給她', { commands: [{ type: 'x_call_start', params: { with: ZHOU } }] })
const started = (s: Session) => s.state.events.filter((e) => e.type === 'turn_started').at(-1)!.payload as any
const intents = (fake: { calls: { task: string }[] }) => fake.calls.filter((c) => c.task === 'intent').length

describe('遠端場景的邊界（INV-74）', () => {
  it('在她的常駐地點打給她：通話中她只在遠端；掛掉之後同一個時段她在（D15）', async () => {
    const { session: s } = stage({}, 'old_compound')
    expect(presentNpcIds(s)).toContain(ZHOU)
    await call(s)
    expect(presentNpcIds(s)).not.toContain(ZHOU)
    expect(remoteNpcIds(s)).toEqual([ZHOU])
    await runTurn(s, '掛電話', { commands: [{ type: 'end_scene', params: {} }] })
    expect(presentNpcIds(s)).toContain(ZHOU)
    expect(remoteNpcIds(s)).toEqual([])
  })

  it('萃取失敗也補 remote 的人物標籤', async () => {
    const { session: s } = stage({
      extraction: () => {
        throw new Error('壞掉了')
      },
    })
    const r = await call(s)
    expect(r.warnings.some((w) => w.startsWith('萃取失敗'))).toBe(true)
    expect(r.record.characters).toEqual([{ id: ZHOU, name: ZHOU_NAME, role: 'remote' }])
  })

  it('內建的「場景」狀態欄：遠端的模式寫「遠端」', async () => {
    const { session: s } = stage()
    await call(s)
    const g = s.kernel.status(moduleCtx(s)).find((x) => x.id === 'scene')!
    expect(JSON.stringify(g)).toContain('遠端')
    expect(JSON.stringify(g)).not.toContain('參與')
  })

  it('最近正文：場景那一輪沒有玩家輸入時，標記之後直接是正文', async () => {
    const { session: s } = stage()
    await runTurn(s, '', { commands: [{ type: 'x_call_start', params: { with: ZHOU } }] })
    expect(recentUnits(s)[0]!.text).toBe(`〔通話：${ZHOU_NAME}〕\n${BODY}`)
  })
})

describe('玩家的話與場景的輸入：重新判定與建立時的檢查', () => {
  it('介面指令帶了話的一輪：重新判定照 turn_started 的輸入再做一次意圖解析，不再包一次', async () => {
    const { session: s, fake } = stage()
    await call(s)
    // 通話中按了帶話的按鈕（沒有打字）：不包裝（排程裡已經有同一個指令），輸入是那句話
    await runStaged(s, '', [{ label: '說：週六見', command: { type: 'x_say', params: { text: '週六見', with: ZHOU } } }])
    expect(started(s).input).toBe('週六見')
    expect(started(s).commands.map((c: any) => c.type)).toEqual(['x_say'])
    const before = intents(fake)
    await rejudgeTurn(s)
    expect(intents(fake)).toBe(before + 1)
    expect(started(s).input).toBe('週六見')
    expect(started(s).commands.map((c: any) => c.type)).toEqual(['x_say'])
    expect(any(s.state.modules[X]).said).toEqual(['週六見'])
    eachBranchReplays(s)
  })

  it('場景的輸入指到模式不允許的指令 → 建立 kernel 丟錯', () => {
    const mod = (scene: Record<string, unknown>, cmd: Record<string, unknown> = {}) =>
      any({
        id: 'x.scene',
        name: '場景',
        tier: 'common',
        scenes: [{ id: 'x_s', label: '場景', input: 'x_talk', ...scene }],
        commands: [{ type: 'x_talk', tier: 1, description: '說', sources: ['ui'], input: 'text', params: { text: '話' }, resolve() {}, ...cmd }],
      })
    expect(() => new Kernel([...CORE_MODULES, mod({})])).not.toThrow()
    expect(() => new Kernel([...CORE_MODULES, mod({ commands: ['end_scene'] })])).toThrow(KernelError)
    expect(() => new Kernel([...CORE_MODULES, mod({}, { scenes: ['x_other'] })])).toThrow(KernelError)
    expect(() => new Kernel([...CORE_MODULES, mod({ commands: ['x_talk'] }, { scenes: ['x_s'] })])).not.toThrow()
  })
})

describe('分頁的版面（TabDef.layout）', () => {
  it('世界包的清理只留 apps', () => {
    const { pack } = sanitizeWorldPack({
      meta: { name: '測試', kind: 'addon' },
      tabs: { defs: [{ id: 'a', title: 'A', layout: 'apps' }, { id: 'b', title: 'B', layout: 'grid' }, { id: 'c', title: 'C', layout: 1 }] },
    })
    expect(pack.tabs?.defs).toEqual([{ id: 'a', title: 'A', layout: 'apps' }, { id: 'b', title: 'B' }, { id: 'c', title: 'C' }])
  })

  it('沒清理的世界包寫了不合格的版面：不蓋掉模組宣告的 apps', () => {
    const t = testSession(any({ intent: NONE, narration: BODY, extraction: '{}' }), [chat], {
      world: (w) => ({ ...w, tabs: { defs: [any({ id: 'x_tab', title: '聯絡人', layout: 'grid' })] } }),
    })
    const tab = t.session.kernel.tabs(t.session.world).find((x) => x.id === 'x_tab')!
    expect(tab).toMatchObject({ title: '聯絡人', layout: 'apps' })
  })
})
