// M8-core：主角的十四個身體部位（dev/work/M8-core.md；ADR 0048 §1、§2）——玩家直接改、萃取記依據、
// 一輪最後的整理工作照依據改寫、提示詞、開局與舊存檔，以及查詢 core.turn.said。

import { describe, expect, it } from 'vitest'
import { inSequence, type FakeReply } from '../src/ai/fake'
import type { ChatRequest } from '../src/ai/types'
import { BODY_PARTS, type BodyNote, type Protagonist } from '../src/core/state'
import type { GameModule } from '../src/kernel/types'
import { bodyChanges, descriptionOf, NOTE_BODY_CHANGE_HINT, PARTS_FIRST_NOTE, partsOf, type BodyChange } from '../src/modules/core'
import { runInstant, turnChanges, undoChange } from '../src/pipeline/changes'
import { stateSections } from '../src/pipeline/context'
import { LOOKS_LINE } from '../src/pipeline/corrections'
import { eventsSegment } from '../src/pipeline/extract'
import { parseParts, PARTS_NOTE_GAP, PARTS_NOTE_MAX, PARTS_SPEC, partsDue } from '../src/pipeline/maintain'
import { emit, moduleCtx, newGameFromWorld, type Session } from '../src/pipeline/session'
import { regenerateTurn, runTurn, switchVersion, turnVersions } from '../src/pipeline/turn'
import { sanitizeWorldPack } from '../src/world/pack'
import { coreOf, eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const NAR = '你在樓下站了一會兒，雨慢慢停了。'.repeat(4)
const ex = (commands: { type: string; params: Record<string, unknown> }[] = []) => JSON.stringify({ narrativeLine: '閒晃', ...(commands.length ? { commands } : {}) })
const body = (part: string, text: string) => ({ type: 'note_body_change', params: { part, text } })
const cut = body('hair', '剪成齊耳短髮')
const out = (...parts: { part: string; text: string; from: string[] }[]) => JSON.stringify({ parts })
const HAIR = out({ part: 'hair', text: '黑色齊耳短髮', from: ['N1'] })

interface Setup {
  extraction?: string[]
  parts?: FakeReply
  modules?: GameModule[]
  pc?: Partial<Protagonist>
  unsorted?: boolean
}
/** 一局：主角預設已經分欄（黑色長直髮），整理工作照 parts 回答 */
function game(o: Setup = {}) {
  const t = testSession(
    { intent: '{"commands":[]}', narration: NAR, extraction: inSequence(...(o.extraction ?? []), ex()), summarization: o.parts ?? out() },
    o.modules ?? [],
    { unsorted: o.unsorted ?? false },
  )
  for (const pc of [t.session.state.protagonist, t.session.timeline.root.state.protagonist])
    Object.assign(pc, structuredClone({ description: '在外商公司做行政。', ...(o.unsorted ? {} : { parts: { hair: '黑色長直髮', build: '偏瘦' } }), ...o.pc }))
  return { ...t, s: t.session }
}
const pcOf = (s: Session) => s.state.protagonist
const work = (s: Session) => pcOf(s).partWork
const jobs = (fake: { calls: ChatRequest[] }) => fake.calls.filter((c) => c.task === 'summarization')
const turns = async (s: Session, n: number) => {
  for (let i = 0; i < n; i++) await runTurn(s, '繼續走')
}
const note = (s: Session, part: string, text: string) => void emit(s, 'body_change_noted', { part, text })
const edit = (s: Session, params: Record<string, unknown>) => runInstant(s, { type: 'edit_protagonist', params })
const status = (s: Session, scanText = '', task: 'narration' | 'intent' | 'extraction' = 'narration') => stateSections(s, task, undefined, scanText).find((x) => x.id === 'status')!.text
const failures = (s: Session) => s.state.events.filter((e) => e.type === 'upkeep_failed' && e.payload.job === 'parts')

/** 有正在進行的改變的模組（測試用）；list 直接改就好 */
const changing = (list: unknown[], extra: GameModule['contributes'] = {}): GameModule => ({ id: 'test.changes', name: '改變（測試）', tier: 'common', contributes: { bodyChanges: () => list, ...extra } })
const chest = (step: number, line: string, turn = 0): BodyChange => ({ key: 't1', parts: ['chest'], text: '胸部豐滿，C 罩杯', step, line, turn })

describe('部位的資料', () => {
  it('十四個部位：每輪送的五個、預設摺疊的四個、其他九個都有關鍵詞', () => {
    expect(BODY_PARTS).toHaveLength(14)
    const ids = (f: (p: (typeof BODY_PARTS)[number]) => unknown) => BODY_PARTS.filter(f).map((p) => p.id)
    expect(ids((p) => p.always)).toEqual(['height', 'build', 'skin', 'marks', 'hair'])
    expect(ids((p) => p.group === 'overall')).toEqual(['height', 'build', 'skin', 'marks'])
    expect(ids((p) => p.intimate)).toEqual(['chest', 'hips', 'genitals', 'anus'])
    expect(ids((p) => !p.always && !p.keys?.length)).toEqual([])
  })

  it('舊存檔：描述裡有標籤的行讀出來就是部位，描述是剩下的行；純函式、不轉檔', () => {
    const old = { description: '身高：162\n體型：偏瘦\n膚色: 偏白\n- 特徵：左眼角有痣\n老家在南方小鎮，喜歡：散步。\n表情：眉眼細長' }
    const before = structuredClone(old)
    expect(partsOf(old)).toEqual({ height: '162', build: '偏瘦', skin: '偏白', marks: '左眼角有痣', expression: '眉眼細長' })
    expect(descriptionOf(old)).toBe('老家在南方小鎮，喜歡：散步。')
    expect(old).toEqual(before)
    // 沒有標籤：原樣
    expect(partsOf({ description: '  黑長直髮，臉小。\n' })).toEqual({})
    expect(descriptionOf({ description: '  黑長直髮，臉小。\n' })).toBe('  黑長直髮，臉小。\n')
    // 已經分欄的：描述裡寫什麼都不再拆
    expect(partsOf({ description: '身高：162', parts: { hair: '短髮' } })).toEqual({ hair: '短髮' })
    expect(descriptionOf({ description: '身高：162', parts: {} })).toBe('身高：162')
  })

  it('開局的部位：世界包與開新遊戲都只留認得的、有字的；沒有給就不寫', () => {
    const start = (protagonist: Record<string, unknown>) => ({ format: 'lic-world', kind: 'base', meta: { id: 'w', name: '測試' }, start: { locationId: 'a', time: 480, protagonist: { name: '林夏', age: 22, pronouns: '她', description: '行政', ...protagonist } } })
    const r = sanitizeWorldPack(any(start({ parts: { hair: ' 短髮 ', nose: '挺', chest: 5, lips: '' } })))
    expect(r.pack.start!.protagonist.parts).toEqual({ hair: '短髮' })
    expect(r.problems.map((p) => p.where)).toContain('start.protagonist.parts')
    expect(sanitizeWorldPack(any(start({}))).pack.start!.protagonist).not.toHaveProperty('parts')
    const { session } = testSession({})
    const world = { ...session.world, start: { ...session.world.start!, protagonist: { ...session.world.start!.protagonist, parts: any({ hair: '短髮', nose: '挺' }) } } }
    const state = newGameFromWorld(world)
    expect(state.protagonist.parts).toEqual({ hair: '短髮' })
    expect(newGameFromWorld(session.world).protagonist.parts).toBeUndefined()
  })
})

describe('玩家直接改（edit_protagonist）', () => {
  it('只寫有改的欄位；空字串＝清空；沒有改到、不認得的部位、不是文字的不能執行', () => {
    const { s } = game()
    expect(edit(s, { description: '在外商公司做行政。', parts: { hair: '紅色短髮', build: '偏瘦', lips: '' } })).toEqual({ ok: true })
    expect(s.state.events.at(-1)).toMatchObject({ type: 'protagonist_edited', payload: { parts: { hair: '紅色短髮' } }, manual: true })
    expect(s.state.events.at(-1)!.payload).not.toHaveProperty('description')
    expect(edit(s, { parts: { hair: '' } })).toEqual({ ok: true })
    expect(partsOf(pcOf(s))).toEqual({ build: '偏瘦' })
    const before = structuredClone(s.state)
    expect(edit(s, { parts: { build: '偏瘦' } })).toEqual({ ok: false, reason: '沒有要改的' })
    expect(edit(s, {})).toEqual({ ok: false, reason: '沒有要改的' })
    expect(edit(s, { parts: { nose: '挺' } })).toEqual({ ok: false, reason: '沒有這個部位' })
    expect(edit(s, { parts: { hair: 3 } }).ok).toBe(false)
    expect(edit(s, { parts: '短髮' }).ok).toBe(false)
    // 年齡不開放（名字、稱呼可以改：tg-picture.test.ts）
    expect(edit(s, { age: 30 })).toEqual({ ok: false, reason: '沒有要改的' })
    expect(s.state).toEqual(before)
    // 只有介面能用
    expect(s.kernel.sourcesOf(s.kernel.command('edit_protagonist')!)).toEqual(['ui'])
  })

  it('舊存檔第一次改：有標籤的行存成部位，沒有標籤的描述原樣留著', () => {
    const { s } = game({ unsorted: true, pc: { description: '身高：162\n體型：偏瘦\n老家在南方小鎮。' } })
    expect(edit(s, { parts: { hair: '短髮' } })).toEqual({ ok: true })
    expect(pcOf(s)).toMatchObject({ description: '老家在南方小鎮。', parts: { height: '162', build: '偏瘦', hair: '短髮' } })
    eachBranchReplays(s)
  })

  it('改到的部位，還沒處理的依據一起丟掉（不會被改回去）；其他部位的依據照舊', async () => {
    const { s, fake } = game({ extraction: [ex([cut, body('hands', '虎口多了一道疤')])], parts: (r) => (r.user.includes('[N1]') ? out({ part: 'hands', text: '手指細長，虎口有一道疤', from: ['N1'] }) : out()) })
    await turns(s, 1)
    expect(edit(s, { parts: { hair: '紅色短髮' } })).toEqual({ ok: true })
    expect(work(s)!.notes.map((n) => n.part)).toEqual(['hands'])
    await turns(s, 1)
    expect(jobs(fake)).toHaveLength(1)
    expect(jobs(fake)[0]!.user).not.toContain('頭髮')
    expect(partsOf(pcOf(s))).toMatchObject({ hair: '紅色短髮', hands: '手指細長，虎口有一道疤' })
  })

  it('每個分支都在：重生成、切換版本之後照樣是玩家寫的；重播與存讀檔一致', async () => {
    const { s } = game({ extraction: [ex([cut]), ex()], parts: HAIR })
    await turns(s, 1)
    await regenerateTurn(s)
    expect(edit(s, { description: '改行當了攝影助理。', parts: { hair: '紅色短髮' } })).toEqual({ ok: true })
    for (const v of turnVersions(s)) {
      switchVersion(s, v.versionId)
      expect(pcOf(s).description).toBe('改行當了攝影助理。')
      expect(partsOf(pcOf(s)).hair).toBe('紅色短髮')
      expect(work(s)?.notes ?? []).toEqual([])
    }
    eachBranchReplays(s)
    expect(coreOf(saveAndLoad(s).state)).toEqual(coreOf(s.state))
  })

  it('玩家改過之後，下一格以玩家寫的為底稿送出', async () => {
    const list = [chest(1, '大約四分之一（第 15 天／約 60 天）')]
    const { s, fake } = game({ modules: [changing(list)], pc: { parts: { chest: '小巧' } }, parts: () => out() })
    await turns(s, 1)
    expect(jobs(fake)).toHaveLength(1)
    expect(edit(s, { parts: { chest: '小巧，左側有一顆痣' } })).toEqual({ ok: true })
    await turns(s, 1)
    expect(jobs(fake)).toHaveLength(1) // 玩家直接改不跑
    list[0] = chest(2, '大約一半（第 30 天／約 60 天）')
    await turns(s, 1)
    expect(jobs(fake)).toHaveLength(2)
    expect(jobs(fake)[1]!.user).toContain('[chest] 胸部：小巧，左側有一顆痣')
  })

  it('「玩家更正過的資料」多一行', async () => {
    const { s, fake } = game()
    await turns(s, 1)
    expect(fake.calls.some((c) => c.user.includes(LOOKS_LINE))).toBe(false)
    edit(s, { parts: { hair: '紅色短髮' } })
    await turns(s, 1)
    const last = (task: string) => fake.calls.filter((c) => c.task === task).at(-1)!.user
    expect(last('narration')).toContain(LOOKS_LINE)
    expect(last('extraction')).toContain(LOOKS_LINE)
  })
})

describe('提示詞', () => {
  it('每輪送有內容的五欄；其他的被提到或正在變化才送；只給正文', () => {
    const list: unknown[] = []
    const { s } = game({ modules: [changing(list)], pc: { parts: { hair: '短髮', build: '偏瘦', hands: '手指細長', waist: '腰細', chest: '小巧' } } })
    const head = `主角：${pcOf(s).name}（${pcOf(s).age} 歲，${pcOf(s).pronouns}）\n在外商公司做行政。`
    const at = (scan = '') => status(s, scan).split(`${head}\n`)[1]
    expect(at()).toBe(`${PARTS_FIRST_NOTE}\n體型：偏瘦\n頭髮：短髮`)
    expect(at('她搓了搓指尖')).toBe(`${PARTS_FIRST_NOTE}\n體型：偏瘦\n頭髮：短髮\n手部：手指細長`)
    list.push(chest(1, '大約四分之一'), { key: 't2', parts: ['waist'], text: '腰更細', step: 4, line: '完成', turn: 0 })
    expect(at()).toBe(`${PARTS_FIRST_NOTE}\n體型：偏瘦\n頭髮：短髮\n胸部：小巧`)
    for (const task of ['intent', 'extraction'] as const) expect(status(s, '指尖', task).endsWith(head)).toBe(true)
    // 沒有描述：不加那一句
    pcOf(s).description = ''
    expect(status(s)).toContain(`${pcOf(s).pronouns}）\n體型：偏瘦`)
  })

  it('剪了頭髮、還沒改寫之前：下一輪起接在後面；空著的部位直接寫依據；不用提到也送；改寫後消失', async () => {
    const { s, fake } = game({ extraction: [ex(), ex([cut, body('waist', '腰側有一道淺疤。')])], pc: { partWork: { notes: [], steps: {}, last: 1, seeded: true } }, parts: out({ part: 'hair', text: '黑色齊耳短髮', from: ['N1'] }) })
    const hair = () => fake.calls.filter((c) => c.task === 'narration').at(-1)!.user.split('\n').filter((l) => /^(頭髮|腰肢)：/.test(l))
    await turns(s, 2)
    expect(hair()).toEqual(['頭髮：黑色長直髮'])
    for (let i = 0; i < PARTS_NOTE_GAP - 1; i++) {
      await turns(s, 1)
      expect(hair(), `第 ${s.state.turn} 輪`).toEqual(['頭髮：黑色長直髮（剛改變：剪成齊耳短髮）', '腰肢：腰側有一道淺疤'])
    }
    expect(jobs(fake)).toHaveLength(1)
    await turns(s, 1)
    expect(hair()).toEqual(['頭髮：黑色齊耳短髮'])
    // 好幾筆接在一起；只給正文
    note(s, 'hair', '染成深棕')
    note(s, 'hair', '髮尾燙捲')
    expect(status(s)).toContain('頭髮：黑色齊耳短髮（剛改變：染成深棕；髮尾燙捲）')
    for (const task of ['intent', 'extraction'] as const) expect(status(s, '', task)).not.toContain('剛改變')
  })

  it('掃描的是這一輪的話與最近的正文', async () => {
    const { s, fake } = game({ pc: { parts: { lips: '唇形飽滿' } } })
    await runTurn(s, '走去便利商店')
    await runTurn(s, '補了一下口紅')
    const n = fake.calls.filter((c) => c.task === 'narration').map((c) => c.user.includes('口唇：唇形飽滿'))
    expect(n).toEqual([false, true])
  })

  it('沒有部位、沒有依據：主角那一段和以前一字不差', () => {
    const { s } = game({ modules: [changing([chest(1, '大約四分之一')])], pc: { parts: undefined, description: '黑長直髮，臉小。\n在外商公司做行政。' } })
    const pc = pcOf(s)
    for (const task of ['narration', 'intent', 'extraction'] as const)
      expect(status(s, '頭髮 指尖 胸口', task).endsWith(`主角：${pc.name}（${pc.age} 歲，${pc.pronouns}）\n黑長直髮，臉小。\n在外商公司做行政。`)).toBe(true)
  })

  it('萃取：一行寫過的與空著的部位（沒有內容），接著用法；其他任務沒有', async () => {
    const { s, fake } = game()
    const line = '- 主角的部位：寫過的：體型、頭髮；空著的：身高、膚色、特徵、五官、口唇、胸部、腰肢、臀部、性器、後庭、手部、足部。'
    expect(eventsSegment.spec(s)).toContain(`${line}${NOTE_BODY_CHANGE_HINT}\n"majorDecisions"`)
    await turns(s, 1)
    expect(fake.calls.filter((c) => c.user.includes('主角的部位：')).map((c) => c.task)).toEqual(['extraction'])
    expect(eventsSegment.spec(s)).not.toContain('黑色長直髮')
  })
})

describe('依據（note_body_change、bodyChanges）', () => {
  it('只有萃取能用；只做結構檢查；可以撤銷，撤銷之後不再是依據', async () => {
    const { s, fake } = game({ extraction: [ex([cut, body('頭髮', '剪成齊耳短髮'), body('nose', '挺'), body('hands', ' ')])], parts: HAIR })
    expect(s.kernel.sourcesOf(s.kernel.command('note_body_change')!)).toEqual(['extraction'])
    await turns(s, 1)
    expect(work(s)!.notes).toMatchObject([{ part: 'hair', text: '剪成齊耳短髮', turn: 1 }])
    const line = turnChanges(s, 1).find((c) => c.text === '頭髮：剪成齊耳短髮')!
    expect(line.undoable).toBe(true)
    expect(undoChange(s, line.eventId)).toMatchObject({ ok: true })
    expect(work(s)!.notes).toEqual([])
    await turns(s, 2)
    expect(jobs(fake)).toHaveLength(0)
    eachBranchReplays(s)
  })

  it('這一輪剛記的不處理，下一輪才處理；處理過的不能再撤銷', async () => {
    const { s, fake } = game({ extraction: [ex([cut])], parts: HAIR })
    await turns(s, 1)
    expect(jobs(fake)).toHaveLength(0)
    const id = turnChanges(s, 1).find((c) => c.text.includes('齊耳短髮'))!.eventId
    await turns(s, 1)
    expect(jobs(fake)).toHaveLength(1)
    expect(partsOf(pcOf(s)).hair).toBe('黑色齊耳短髮')
    expect(turnChanges(s, 2).map((c) => [c.text, c.undoable])).toContainEqual(['外貌更新：頭髮', false])
    expect(undoChange(s, id).ok).toBe(false)
  })

  it('bodyChanges 形狀不對的略過；部位只留認得的', () => {
    const good = chest(9, '完成')
    const list = [good, null, 'x', { ...good, key: '' }, { ...good, key: 'a', parts: ['nose'] }, { ...good, key: 'b', step: NaN }, { ...good, key: 'c', text: ' ' }, { ...good, key: 'd', parts: ['nose', 'lips', '頭髮'], step: 1.7 }]
    const { s } = game({ modules: [changing(list)] })
    expect(bodyChanges(moduleCtx(s))).toEqual([{ ...good, step: 4 }, { ...good, key: 'd', parts: ['hair', 'lips'], step: 1 }])
  })
})

describe('整理工作：什麼時候跑', () => {
  it('三個理由都沒有：不呼叫 AI', async () => {
    const { s, fake } = game({ modules: [changing([chest(0, '剛開始')])] })
    await turns(s, 4)
    expect(jobs(fake)).toHaveLength(0)
  })

  it('改變往前走一格跑一次，跳過幾格也只跑一次；這一輪才成立的下一輪才跑', async () => {
    const list = [chest(1, '大約四分之一（第 15 天／約 60 天）', 1)]
    const text = ['略有起伏', '豐滿，C 罩杯']
    let n = 0
    const { s, fake } = game({ modules: [changing(list)], parts: () => out({ part: 'chest', text: text[n++]!, from: ['T1'] }) })
    await turns(s, 1)
    expect(jobs(fake)).toHaveLength(0)
    await turns(s, 2)
    expect(jobs(fake)).toHaveLength(1)
    expect(partsOf(pcOf(s)).chest).toBe('略有起伏')
    expect(work(s)!.steps).toEqual({ t1: 1 })
    list[0] = chest(4, '完成', 1)
    await turns(s, 2)
    expect(jobs(fake)).toHaveLength(2)
    expect(jobs(fake)[1]!.user).toContain('[T1] 完成之後的樣子：胸部豐滿，C 罩杯。完成')
    expect(partsOf(pcOf(s)).chest).toBe('豐滿，C 罩杯')
    expect(work(s)!.steps).toEqual({ t1: 4 })
  })

  it(`正文寫到的改變：第一筆下一輪就處理；${PARTS_NOTE_GAP} 輪內的第二筆等到滿 ${PARTS_NOTE_GAP} 輪`, async () => {
    const { s, fake } = game({ extraction: [ex([cut]), ex([body('hands', '虎口多了一道疤')])], parts: (r) => (r.user.includes('[hair]') ? HAIR : out({ part: 'hands', text: '虎口有一道疤', from: ['N1'] })) })
    await turns(s, 2)
    expect(jobs(fake)).toHaveLength(1) // 第 2 輪
    await turns(s, PARTS_NOTE_GAP - 1)
    expect(jobs(fake)).toHaveLength(1)
    await turns(s, 1) // 第 7 輪
    expect(jobs(fake)).toHaveLength(2)
    expect(partsOf(pcOf(s))).toMatchObject({ hair: '黑色齊耳短髮', hands: '虎口有一道疤' })
  })

  it(`累積 ${PARTS_NOTE_MAX} 筆就不等；有別的理由要跑時，等著的一起處理`, () => {
    const note = (i: number, turn = 9): BodyNote => ({ id: `b${i}`, part: 'hair', text: `改變 ${i}`, turn, time: 0 })
    const state = (notes: BodyNote[]) => any({ turn: 10, protagonist: { description: '', parts: {}, partWork: { notes, steps: {}, last: 8 } } })
    expect(partsDue(state([1, 2, 3].map((i) => note(i))), [])).toBeNull()
    expect(partsDue(state([1, 2, 3, 4].map((i) => note(i))), [])!.notes).toHaveLength(4)
    expect(partsDue(state([note(1), note(2), note(3), note(4, 10)]), [])).toBeNull()
    expect(partsDue(state([note(1)]), [chest(1, '')])).toMatchObject({ parts: ['hair', 'chest'], notes: [{ id: 'b1' }] })
  })

  it('描述還沒分欄：抄進空著的部位一次，描述一個字不動；寫過的部位不送；之後的依據不用多等', async () => {
    const d = '黑長直髮，左眼角有一顆痣。\n在外商公司做行政。'
    const reply = (r: ChatRequest) => (r.user.includes('[D]') ? out({ part: 'hair', text: '黑色長直髮', from: ['D'] }, { part: 'marks', text: '左眼角有一顆痣', from: ['D'] }, { part: 'height', text: '180', from: ['D'] }) : HAIR)
    const { s, fake } = game({ unsorted: true, pc: { description: `身高：162\n${d}` }, extraction: [ex([cut])], parts: reply })
    await turns(s, 1)
    expect(jobs(fake)).toHaveLength(1)
    const p = jobs(fake)[0]!.user
    expect(p).toContain(d)
    expect(p).toContain('[hair] 頭髮：（還沒寫過）')
    expect(p).not.toContain('[height]')
    expect(pcOf(s)).toMatchObject({ description: d, parts: { height: '162', hair: '黑色長直髮', marks: '左眼角有一顆痣' }, partWork: { seeded: true } })
    await turns(s, 1)
    expect(jobs(fake)).toHaveLength(2)
    expect(partsOf(pcOf(s)).hair).toBe('黑色齊耳短髮')
    await turns(s, 2)
    expect(jobs(fake)).toHaveLength(2)
    // 玩家改了描述：再抄一次
    edit(s, { description: '手很小。' })
    await turns(s, 2)
    expect(jobs(fake)).toHaveLength(3)
    eachBranchReplays(s)
  })

  it('一輪最多三個整理工作：排在章節、已知事實之後、人物筆記之前', async () => {
    const { s, fake } = game({
      extraction: [ex([cut])],
      parts: (r) => (r.user.includes('要更新的部位') ? HAIR : r.user.includes('要整理的已知事實') ? '{"expired":[],"merged":[]}' : r.user.includes('要整理的人物筆記') ? '{"facts":[{"text":"整理過","importance":3}]}' : '{"text":"摘要","keyFacts":[]}'),
    })
    await turns(s, 1)
    const id = Object.keys(s.state.npcs)[0] ?? 'n1'
    if (!s.state.npcs[id]) emit(s, 'npc_created', { npc: { id, name: '阿蓮', aliases: [], age: 30, description: '', facts: [], origin: 'narrative' } })
    for (let i = 0; i < 13; i++) emit(s, 'npc_noted', { npcId: id, note: `筆記 ${i}`, importance: 3 })
    for (let i = 0; i < 21; i++) emit(s, 'fact_added', { text: `事實 ${i}` })
    await turns(s, 1)
    const kinds = jobs(fake).map((c) => ['要整理的已知事實', '要更新的部位', '要整理的人物筆記'].find((k) => c.user.includes(k)))
    expect(kinds).toEqual(['要整理的已知事實', '要更新的部位', '要整理的人物筆記'])
    const types = ['facts_tidied', 'protagonist_parts_updated', 'npc_facts_merged']
    expect(s.state.events.filter((e) => types.includes(e.type)).map((e) => e.type)).toEqual(types)
  })
})

describe('整理工作：輸入、輸出、失敗', () => {
  it('輸入只有相關的部位、依據、暫時的狀態；不放正文、別的部位', async () => {
    const list = [chest(1, '大約四分之一（第 15 天／約 60 天）')]
    const { s, fake } = game({ extraction: [ex([cut])], modules: [changing(list, { appearance: () => ({ text: '術後恢復：胸口還有一點腫' }) })], pc: { parts: { hair: '黑色長直髮', build: '偏瘦', chest: '小巧' }, partWork: { notes: [], steps: { t1: 1 }, seeded: true } } })
    await turns(s, 1)
    list[0] = chest(2, '大約一半（第 30 天／約 60 天）')
    await turns(s, 1)
    const u = jobs(fake)[0]!.user
    for (const t of ['【現在】\n第 1 天', '【要更新的部位（主角）】\n[hair] 頭髮：黑色長直髮\n[chest] 胸部：小巧\n', '【依據】\n[T1] 完成之後的樣子：胸部豐滿，C 罩杯。現在大約一半（第 30 天／約 60 天）\n[N1] 正文（第 1 天）：剪成齊耳短髮', '【暫時的狀態（會自己消失）】\n術後恢復：胸口還有一點腫', `【要寫的】\n${PARTS_SPEC}`]) expect(u.includes(t), t).toBe(true)
    for (const t of ['偏瘦', '雨慢慢停了', '【狀態】', '外商公司']) expect(u.includes(t), t).toBe(false)
  })

  it('parseParts：部位在清單上、from 至少一個對得上、文字不是空的；其他略過並計數', () => {
    const p = (parts: unknown) => parseParts(JSON.stringify({ parts }), ['hair', 'lips'], ['N1', 'T1'])
    expect(p([])).toEqual({ ok: true, parts: {}, bad: 0 })
    expect(p([{ part: '頭髮', text: '頭髮：短髮\n微捲', from: ['X', 'N1'] }])).toEqual({ ok: true, parts: { hair: '短髮 微捲' }, bad: 0 })
    expect(
      p([{ part: 'chest', text: 'a', from: ['N1'] }, { part: 'lips', text: 'a', from: ['N9'] }, { part: 'lips', text: 'a' }, { part: 'lips', text: ' ', from: ['N1'] }, 'x', { part: 'hair', text: '短髮', from: 'T1' }, { part: 'hair', text: '長髮', from: ['T1'] }]),
    ).toEqual({ ok: true, parts: { hair: '短髮' }, bad: 6 })
    expect(parseParts('對不起，我不能', ['hair'], ['N1'])).toEqual({ ok: false, reason: '輸出不是 JSON' })
    expect(parseParts('{"hair":"短髮"}', ['hair'], ['N1']).ok).toBe(false)
  })

  it('AI 多寫一個部位、from 亂寫：部位不變、有警告、不退避；沒有要改的也算成功', async () => {
    for (const reply of [out({ part: 'build', text: '壯碩', from: ['N1'] }), out({ part: 'hair', text: '短髮', from: ['N7'] }), out(), out({ part: 'hair', text: '黑色長直髮', from: ['N1'] })]) {
      const { s, fake } = game({ extraction: [ex([cut])], parts: reply })
      await turns(s, 1)
      const r = await runTurn(s, '繼續走')
      expect(partsOf(pcOf(s))).toEqual({ hair: '黑色長直髮', build: '偏瘦' })
      expect(r.warnings.filter((w) => w.includes('外貌'))).toHaveLength(reply === out() || reply.includes('長直髮') ? 0 : 1)
      expect(turnChanges(s, 2).some((c) => c.text.includes('外貌更新'))).toBe(false)
      await turns(s, 3)
      expect(jobs(fake)).toHaveLength(1)
      expect(failures(s)).toHaveLength(0)
    }
  })

  it('不是 JSON、丟例外：部位與依據不變、這一輪照常完成、隔 2 輪再試', async () => {
    for (const bad of ['我不能', () => { throw new Error('boom') }] as FakeReply[]) {
      let n = 0
      const { s, fake } = game({ extraction: [ex([cut])], parts: (r) => (n++ ? HAIR : typeof bad === 'string' ? bad : bad(r)) })
      await turns(s, 1)
      const r = await runTurn(s, '繼續走')
      expect(r.warnings.some((w) => w.startsWith('更新主角的外貌失敗：') && w.includes('2 輪後再試'))).toBe(true)
      expect(partsOf(pcOf(s)).hair).toBe('黑色長直髮')
      expect(work(s)!.notes).toHaveLength(1)
      await turns(s, 1)
      expect(jobs(fake)).toHaveLength(1)
      await turns(s, 1)
      expect(jobs(fake)).toHaveLength(2)
      expect(partsOf(pcOf(s)).hair).toBe('黑色齊耳短髮')
    }
  })

  it('重播、切換版本、存讀檔後部位相同，而且沒有呼叫 AI', async () => {
    const { s, fake } = game({ extraction: [ex([cut])], parts: HAIR })
    await turns(s, 2)
    const want = structuredClone(pcOf(s))
    await regenerateTurn(s)
    expect(partsOf(pcOf(s))).toEqual(want.parts)
    const calls = fake.calls.length
    switchVersion(s, turnVersions(s)[0]!.versionId)
    expect(pcOf(s)).toEqual(want)
    eachBranchReplays(s)
    expect(saveAndLoad(s).state.protagonist).toEqual(want)
    expect(fake.calls).toHaveLength(calls)
  })
})

describe('查詢 core.turn.said', () => {
  it('去掉空白與標點之後，出現在這一輪的輸入裡才算；空的話、沒有輸入都是否', async () => {
    const seen: boolean[][] = []
    const words = ['就做這個', '就做這個，今天就做！', '就 做 這 個', '就做这个', '不做', '', '……', undefined, 3]
    const probe: GameModule = { id: 'test.said', name: '話（測試）', tier: 'common', prompt: [{ id: 'said', title: '話', placement: 'state', tasks: ['extraction'], render: (ctx) => (seen.push(words.map((w) => ctx.query<boolean>('core.turn.said', w)!)), null) }] }
    const { s } = game({ modules: [probe] })
    expect(any(moduleCtx(s)).query('core.turn.said', '就做這個')).toBe(false)
    await runTurn(s, '「就做這個，今天就做。」我說')
    await runTurn(s, '回家')
    expect(seen[0]).toEqual([true, true, true, true, false, false, false, false, false])
    expect(seen.at(-1)).toEqual(words.map(() => false))
  })

  it('一兩個字的要等於整句輸入：「這個好貴，我再想想」不算說過「好」', async () => {
    const seen: boolean[][] = []
    const probe: GameModule = { id: 'test.said', name: '話（測試）', tier: 'common', prompt: [{ id: 'said', title: '話', placement: 'state', tasks: ['extraction'], render: (ctx) => (seen.push(['好', '可以', '好貴，我'].map((w) => ctx.query<boolean>('core.turn.said', w)!)), null) }] }
    const { s } = game({ modules: [probe] })
    for (const input of ['這個好貴，我再想想', '好。', '可以！']) await runTurn(s, input)
    expect(seen).toEqual([[false, false, true], [true, false, false], [false, true, false]])
  })
})
