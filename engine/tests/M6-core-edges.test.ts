// M6-core 的邊界（ADR 0044 的「實作」：和工單不同或工單沒寫到的地方）：
// - 遠端場景進行中，參與者就算在自己的常駐地點也不算在場（不會同時在「在場人物」與「遠端的人物」）；結束後照 D15 回到在場；
// - 萃取失敗也補 remote 的人物標籤；
// - 介面指令帶了話的一輪，重新判定照 turn_started 的輸入再做一次意圖解析；
// - 場景的輸入指到模式不允許的指令 → 建立 kernel 丟錯；
// - 世界包的版面：清理拿掉不是 apps 的值；沒清理的 World 字面值也不會蓋掉模組宣告的 apps；
// - 內建的「場景」狀態欄在遠端的模式寫「遠端」；最近正文沒有玩家輸入時，標記之後直接是正文。
// M6 修正批（審查 review-2026-12-21-M6、白箱 M6-WB-02／03）：
// - 遠端場景那一輪：判定摘要的在場人物萃取沒有標時補 present（必修-1）；遠端參與者的 role 一律是 remote（建議-2）；
// - 排了帶話的指令又打字：帶的話與打的字接起來當輸入（建議-1）；帶話時「已經排好」的說明多一句（M6-WB-02）；
// - 萃取的人物標籤說明：跨過時段的一輪照最後的情況寫（M6-WB-03）。

import { describe, expect, it } from 'vitest'
import { inSequence } from '../src/ai/fake'
import { Kernel, KernelError } from '../src/kernel/kernel'
import type { GameModule } from '../src/kernel/types'
import { CORE_MODULES } from '../src/modules/core'
import { presentNpcIds, recentUnits, remoteNpcIds } from '../src/pipeline/context'
import { STAGED_NOTE, STAGED_WORDS_NOTE } from '../src/pipeline/intent'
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
const lastUser = (fake: { calls: { task: string; user: string }[] }, task: string) => fake.calls.filter((c) => c.task === task).at(-1)!.user
const KEN_NAME = '阿Ken'
/** 萃取照正文建檔的人物（不在世界包、沒有常駐地點）：在身邊 */
const KEN_PRESENT = JSON.stringify({ characters: [{ new: true, name: KEN_NAME, age: 22, description: '同系的同學', role: 'present' }] })
const kenOf = (s: Session) => Object.values(s.state.npcs).find((n) => n.name === KEN_NAME)!.id
const say = (text: string) => ({ label: `說：${text}`, command: { type: 'x_say', params: { text, with: ZHOU } } })
const endScene = (s: Session) => runTurn(s, '掛電話', { commands: [{ type: 'end_scene', params: {} }] })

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

describe('遠端場景那一輪的人物標籤（INV-74；M6 審查必修-1、建議-2）', () => {
  it('身邊的人萃取沒有標（正文只寫隔空的往來）：補 present；通話中與掛掉的那一輪他都還在身邊', async () => {
    const { session: s } = stage({ extraction: inSequence(KEN_PRESENT, '{}') })
    await runTurn(s, '和阿Ken聊天')
    const ken = kenOf(s)
    expect(presentNpcIds(s)).toEqual([ken])
    // 打給周以寧（遠端場景那一輪，萃取回 {}）
    const r1 = await call(s)
    expect(r1.brief.participants).toEqual([ken])
    expect(r1.record.characters).toEqual([
      { id: ZHOU, name: ZHOU_NAME, role: 'remote' },
      { id: ken, name: KEN_NAME, role: 'present' },
    ])
    expect(presentNpcIds(s)).toEqual([ken])
    // 通話中打字（包成 x_say 的一輪）
    const r2 = await runTurn(s, '週六見')
    expect(r2.brief.participants).toEqual([ken])
    expect(r2.record.characters).toContainEqual({ id: ken, name: KEN_NAME, role: 'present' })
    expect(presentNpcIds(s)).toEqual([ken])
    // 掛掉的那一輪：判定摘要的在場人物還有他（這一輪是一般正文，之後照常由萃取標）
    const end = await endScene(s)
    expect(s.state.scene).toBeUndefined()
    expect(end.brief.participants).toEqual([ken])
    // 最近正文的標記只寫遠端的人
    expect(recentUnits(s)[1]!.text.startsWith(`〔通話：${ZHOU_NAME}〕`)).toBe(true)
    eachBranchReplays(s)
  })

  it('萃取失敗也補：遠端的人 remote、身邊的人 present', async () => {
    let n = 0
    const { session: s } = stage({
      extraction: () => {
        if (n++ === 0) return KEN_PRESENT
        throw new Error('壞掉了')
      },
    })
    await runTurn(s, '和阿Ken聊天')
    const r = await call(s)
    expect(r.warnings.some((w) => w.startsWith('萃取失敗'))).toBe(true)
    expect(r.record.characters).toEqual([
      { id: ZHOU, name: ZHOU_NAME, role: 'remote' },
      { id: kenOf(s), name: KEN_NAME, role: 'present' },
    ])
  })

  it('萃取標了身邊的人（例：正文寫他走了）照萃取；萃取照正文把主角移到別處時不補', async () => {
    const left = JSON.stringify({ characters: [{ name: KEN_NAME, role: 'mentioned' }] })
    const { session: s } = stage({ extraction: inSequence(KEN_PRESENT, left) })
    await runTurn(s, '和阿Ken聊天')
    const r = await call(s)
    expect(r.record.characters).toEqual([
      { id: kenOf(s), name: KEN_NAME, role: 'mentioned' },
      { id: ZHOU, name: ZHOU_NAME, role: 'remote' },
    ])
    expect(presentNpcIds(s)).toEqual([])

    const moved = JSON.stringify({ scene: { location: 'old_compound' } })
    const { session: s2 } = stage({ extraction: inSequence(KEN_PRESENT, moved) })
    await runTurn(s2, '和阿Ken聊天')
    const r2 = await call(s2)
    expect(r2.brief.participants).toEqual([kenOf(s2)])
    expect(r2.record.location).toBe('old_compound')
    expect(r2.record.characters).toEqual([{ id: ZHOU, name: ZHOU_NAME, role: 'remote' }])
  })

  it('萃取把遠端的人標成在場：照萃取的稱呼，role 記成 remote、不算出場；掛掉的那一輪她不在主角身邊', async () => {
    const wrong = JSON.stringify({ characters: [{ id: ZHOU, role: 'present', aliases: ['寧寧'] }] })
    const { session: s } = stage({ extraction: inSequence(wrong, '{}') })
    const r = await call(s)
    expect(r.record.characters).toEqual([{ id: ZHOU, name: ZHOU_NAME, role: 'remote' }])
    expect(s.state.npcs[ZHOU]!.aliases).toContain('寧寧')
    expect(s.state.npcs[ZHOU]!.lastSeenTurn).toBeUndefined()
    expect(recentUnits(s)[0]!.text.startsWith(`〔通話：${ZHOU_NAME}〕`)).toBe(true)
    // 修正前：最後一筆紀要在這裡標她 present，掛掉之後第 2 條規則把她算成在主角身邊
    const end = await endScene(s)
    expect(end.brief.participants).not.toContain(ZHOU)
    expect(presentNpcIds(s)).not.toContain(ZHOU)
  })

  it('一般正文的一輪照舊：萃取的 role 照萃取，不補在場人物', async () => {
    const { session: s } = stage({ extraction: inSequence(KEN_PRESENT, '{}', JSON.stringify({ characters: [{ id: ZHOU, role: 'present' }] })) })
    await runTurn(s, '和阿Ken聊天')
    const r = await runTurn(s, '發呆')
    expect(r.brief.participants).toEqual([kenOf(s)])
    expect(r.record.characters).toEqual([])
    const r2 = await runTurn(s, '周以寧來了')
    expect(r2.record.characters).toEqual([{ id: ZHOU, name: ZHOU_NAME, role: 'present' }])
  })
})

describe('排了帶話的指令又打字（INV-73；M6 審查建議-1、M6-WB-02）', () => {
  it('帶的話在前、打的字在後接起來當輸入；意圖解析看得到兩者與「話裡的約定照常產生指令」；重新判定照 turn_started', async () => {
    const { session: s, fake } = stage()
    await runStaged(s, '順便問一下', [say('禮拜天見')])
    expect(started(s).input).toBe('禮拜天見\n順便問一下')
    expect(started(s).commands.map((c: any) => c.type)).toEqual(['x_say'])
    expect(started(s).intent).toBeUndefined()
    const user = lastUser(fake, 'intent')
    expect(user).toContain('禮拜天見\n順便問一下')
    expect(user).toContain(`- 說：禮拜天見\n${STAGED_NOTE}${STAGED_WORDS_NOTE}`)
    // 打的字不另外當成一句（審查：維持現狀）
    expect(any(s.state.modules[X]).said).toEqual(['禮拜天見'])
    // 正文與萃取看到的玩家輸入也是接起來的那一句
    expect(lastUser(fake, 'narration')).toContain('禮拜天見\n順便問一下')
    const before = intents(fake)
    await rejudgeTurn(s)
    expect(intents(fake)).toBe(before + 1)
    expect(started(s).input).toBe('禮拜天見\n順便問一下')
    expect(lastUser(fake, 'intent')).toContain(`${STAGED_NOTE}${STAGED_WORDS_NOTE}`)
    expect(lastUser(fake, 'intent')).not.toContain('禮拜天見\n禮拜天見')
    expect(any(s.state.modules[X]).said).toEqual(['禮拜天見'])
    eachBranchReplays(s)
  })

  it('模式中：排了帶話的指令又打字不再包；只打字時輸入就是打的字（包好的那一個帶的話不重複），說明一樣多那一句', async () => {
    const { session: s, fake } = stage()
    await call(s)
    await runStaged(s, '順便問一下', [say('禮拜天見')])
    expect(started(s).input).toBe('禮拜天見\n順便問一下')
    expect(started(s).commands.filter((c: any) => c.type === 'x_say')).toHaveLength(1)
    await runTurn(s, '還有一件事')
    expect(started(s).input).toBe('還有一件事')
    expect(started(s).commands.map((c: any) => c.type)).toEqual(['x_say'])
    expect(lastUser(fake, 'intent')).toContain(`- 說\n${STAGED_NOTE}${STAGED_WORDS_NOTE}`)
    await rejudgeTurn(s)
    expect(started(s).input).toBe('還有一件事')
    expect(lastUser(fake, 'intent')).toContain(STAGED_WORDS_NOTE)
    expect(any(s.state.modules[X]).said).toEqual(['禮拜天見', '還有一件事'])
    eachBranchReplays(s)
  })

  it('沒有帶話的介面指令：「已經排好」照舊、沒有那一句；不做意圖解析的一輪，輸入照舊是按鈕上的字', async () => {
    const { session: s, fake } = stage()
    await runStaged(s, '打給她吧', [{ label: '打電話', command: { type: 'x_call_start', params: { with: ZHOU } } }])
    expect(started(s).input).toBe('打給她吧')
    const user = lastUser(fake, 'intent')
    expect(user).toContain(`- 打電話\n${STAGED_NOTE}提示裡列的狀態`)
    expect(user).not.toContain(STAGED_WORDS_NOTE)
    await runTurn(s, '按鈕上的字', { commands: [{ type: 'x_say', params: { text: '帶的話', with: ZHOU } }], intent: false })
    expect(started(s).input).toBe('按鈕上的字')
    expect(started(s).intent).toBe(false)
  })

  it('框架的說明是通用的措辭（不寫特定模組的名詞）', () => {
    for (const w of ['手機', '訊息', '行事曆']) expect(STAGED_WORDS_NOTE).not.toContain(w)
  })
})

describe('萃取的人物標籤說明（M6-WB-03）', () => {
  it('一輪跨過不同時段時照最後的情況寫；常駐在這裡、最後仍在的人標 present', async () => {
    const { session: s, fake } = stage()
    await runTurn(s, '睡到明天早上')
    const u = lastUser(fake, 'extraction')
    expect(u).toContain('一輪跨過不同時段（例：睡到隔天、一等好幾個小時）時，人物標籤照這一輪最後的情況寫')
    expect(u).toContain('常駐在這裡的人（住在這裡、在這裡工作）到最後仍在這裡、正文沒有寫他離開，就標 present，不要標 mentioned。')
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
