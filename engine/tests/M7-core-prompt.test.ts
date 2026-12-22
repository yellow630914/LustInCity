// M7-core：AI 怎麼尊重玩家改過的資料（ADR 0046 §5、INV-81）。
// 改過的資料照一般的方式送進提示詞；另外一段「玩家更正過的資料」列出改了什麼、刪了什麼、移除了誰。
// 移除過的人又被萃取寫出來時不記、警告一次。

import { describe, expect, it } from 'vitest'
import { inSequence } from '../src/ai/fake'
import type { ChatRequest } from '../src/ai/types'
import { activeFactRecords, factsStateOf } from '../src/modules/core'
import { runInstant } from '../src/pipeline/changes'
import { CORRECTIONS_IDS_NOTE, CORRECTIONS_MAX, CORRECTIONS_NOTE, CORRECTIONS_TITLE, correctionLines } from '../src/pipeline/corrections'
import { chapterPrompt, tidyPrompt } from '../src/pipeline/maintain'
import type { Session } from '../src/pipeline/session'
import { rewindTurn, runTurn } from '../src/pipeline/turn'
import { eachBranchReplays, testSession } from './helpers'

const any = (x: unknown) => x as any
const NAR = '你在樓下站了一會兒，雨慢慢停了。'.repeat(4)
const ex = (o: Record<string, unknown> = {}) => JSON.stringify({ narrativeLine: '閒晃', ...o })
const SUMAN = { name: '蘇曼', age: 31, description: '穿套裝的女人' }
const withSuman = (o: Record<string, unknown> = {}) => ex({ characters: [{ name: '蘇曼', role: 'present' }], newNpcs: [SUMAN], npcNotes: [{ name: '蘇曼', note: '在九樓上班' }], ...o })

const game = (...extraction: (string | ((s: Session) => string))[]) => {
  let i = 0
  let s!: Session
  const g = testSession({
    intent: '{"commands":[]}',
    narration: NAR,
    extraction: () => {
      const x = extraction[i++]
      return typeof x === 'function' ? x(s) : (x ?? ex())
    },
  })
  s = g.session
  const last = (task: string) => g.fake.calls.filter((c) => c.task === task).at(-1) as ChatRequest
  return { s, last }
}
const ok = (s: Session, type: string, params: Record<string, unknown>) => expect(runInstant(s, { type, params }), type).toEqual({ ok: true })
const factId = (s: Session, text: string) => activeFactRecords(factsStateOf(s.state)).find((f) => f.text === text)!.id
const idOf = (s: Session, name: string) => Object.values(s.state.npcs).find((n) => n.name === name)!.id
const notes = (s: Session, id: string) => s.state.npcs[id]!.facts.filter((f) => !f.supersededBy)
const section = (req: ChatRequest, title: string) => req.user.split(/\n*【/).find((x) => x.startsWith(`${title}】`))

describe('提示詞：玩家改過的資料', () => {
  it('沒有改過任何資料時沒有這一段；只補新的一條也沒有（前面沒有舊的說法）', async () => {
    const { s, last } = game(withSuman({ facts: ['甲'] }))
    await runTurn(s, '看看')
    ok(s, 'edit_fact', { text: '玩家補的一條' })
    ok(s, 'edit_note', { npcId: idOf(s, '蘇曼'), text: '玩家補的筆記' })
    await runTurn(s, '繼續')
    for (const task of ['narration', 'extraction']) expect(last(task).user, task).not.toContain(CORRECTIONS_TITLE)
    // 自己補的和 AI 記的一樣送進去
    for (const task of ['narration', 'extraction']) {
      expect(section(last(task), '已知事實'), task).toContain('玩家補的一條')
      expect(section(last(task), '在場人物'), task).toContain('玩家補的筆記')
    }
  })

  it('改寫、刪除、改名：正文與萃取都看到新的值，加上「以這裡為準」的一段；意圖解析沒有', async () => {
    const { s, last } = game(withSuman({ facts: ['酒吧八點開', '電梯壞了'] }))
    await runTurn(s, '看看')
    const id = idOf(s, '蘇曼')
    ok(s, 'edit_fact', { factId: factId(s, '酒吧八點開'), text: '酒吧九點開' })
    ok(s, 'edit_fact', { factId: factId(s, '酒吧九點開'), text: '酒吧十點開' })
    ok(s, 'delete_fact', { factId: factId(s, '電梯壞了') })
    ok(s, 'edit_note', { npcId: id, factId: notes(s, id)[0]!.id, text: '在十樓上班' })
    ok(s, 'edit_person', { npcId: id, name: '蘇小曼' })
    expect(correctionLines(s)).toEqual(['- 「酒吧八點開」改成「酒吧十點開」', '- 拿掉了：「電梯壞了」', '- 蘇小曼的筆記「在九樓上班」改成「在十樓上班」', '- 「蘇曼」現在叫「蘇小曼」，是同一個人'])
    await runTurn(s, '繼續')
    for (const task of ['narration', 'extraction']) {
      const text = section(last(task), CORRECTIONS_TITLE)
      // 萃取看得到筆記的 id：第一行說明新的發展怎麼取代那一句（M7-WB-01）
      expect(text, task).toContain(task === 'extraction' ? CORRECTIONS_IDS_NOTE : CORRECTIONS_NOTE)
      expect(text, task).toContain('「酒吧八點開」改成「酒吧十點開」')
      expect(section(last(task), '已知事實'), task).not.toContain('八點開')
    }
    expect(last('intent').user).not.toContain(CORRECTIONS_TITLE)
  })

  it('自己補的又自己刪、改回原樣、後來的正文又寫回來的、被新的發展取代的：不把 AI 拉回舊的說法', async () => {
    const { s } = game(ex({ facts: ['甲', '乙', '丙'] }), ex({ facts: ['乙'] }))
    await runTurn(s, '看看')
    ok(s, 'edit_fact', { text: '丁' })
    ok(s, 'delete_fact', { factId: factId(s, '丁') })
    ok(s, 'edit_fact', { factId: factId(s, '甲'), text: '甲改' })
    ok(s, 'edit_fact', { factId: factId(s, '甲改'), text: '甲' })
    ok(s, 'delete_fact', { factId: factId(s, '乙') })
    ok(s, 'edit_fact', { factId: factId(s, '丙'), text: '丙改' })
    expect(correctionLines(s)).toEqual(['- 拿掉了：「乙」', '- 「丙」改成「丙改」'])
    await runTurn(s, '繼續') // 新的正文又成立了「乙」：照新的發展
    expect(s.state.facts).toContain('乙')
    // 改成的那一句後來過期了（事實整理）：只說舊的不對，不說「改成」
    s.kernel.withCause({ source: 'system' }, () => s.kernel.emit(any(s), 'facts_tidied', { expired: [factId(s, '丙改')], merged: [] }))
    expect(correctionLines(s)).toEqual(['- 拿掉了：「丙」'])
  })

  it('最多列最近的幾條；倒回之後照樣列；舊的說法已經不在最近的正文裡時不列', async () => {
    const many = Array.from({ length: CORRECTIONS_MAX + 3 }, (_, i) => `事實${i + 1}號`)
    const { s } = game(ex({ facts: many }))
    await runTurn(s, '看看')
    for (const t of many) ok(s, 'delete_fact', { factId: factId(s, t) })
    expect(correctionLines(s)).toHaveLength(CORRECTIONS_MAX)
    expect(correctionLines(s).at(-1)).toContain(many.at(-1)!)
    expect(correctionLines(s, 2)).toEqual([])
    rewindTurn(s)
    expect(correctionLines(s)).toHaveLength(CORRECTIONS_MAX)
    eachBranchReplays(s)
  })

  it('章節摘要與事實整理也帶更正：錯的說法不會壓進前情摘要', async () => {
    const { s } = game(ex({ facts: ['酒吧八點開'] }))
    await runTurn(s, '看看')
    const due = any({ records: [...s.state.records], facts: activeFactRecords(factsStateOf(s.state)), from: 1, to: 1 })
    expect(chapterPrompt(s, due).user).not.toContain(CORRECTIONS_TITLE)
    ok(s, 'edit_fact', { factId: factId(s, '酒吧八點開'), text: '酒吧九點開' })
    expect(chapterPrompt(s, due).user).toContain('「酒吧八點開」改成「酒吧九點開」')
    expect(tidyPrompt(s, due).user).toContain('「酒吧八點開」改成「酒吧九點開」')
  })

  it('這一段的文字沒有反面年齡字眼（16 章 §1.2）', async () => {
    const { s } = game(withSuman())
    await runTurn(s, '看看')
    ok(s, 'remove_person', { npcId: idOf(s, '蘇曼') })
    expect([CORRECTIONS_NOTE, ...correctionLines(s)].join('\n')).not.toMatch(/未成年|幼態|兒童|蘿莉|未滿/)
  })
})

describe('移除過的人（INV-80）', () => {
  it('提示詞：不在在場人物裡，另有一行說明他離開了故事', async () => {
    const { s, last } = game(withSuman())
    await runTurn(s, '看看')
    ok(s, 'remove_person', { npcId: idOf(s, '蘇曼') })
    expect(correctionLines(s)).toEqual(['- 蘇曼（31 歲，穿套裝的女人）已經離開故事：不再出現、不再記成人物，也不要安排同名的人'])
    await runTurn(s, '和蘇曼聊天')
    for (const task of ['narration', 'extraction']) {
      expect(section(last(task), '在場人物') ?? '', task).not.toContain('蘇曼')
      expect(section(last(task), CORRECTIONS_TITLE), task).toContain('蘇曼（31 歲')
    }
  })

  it('萃取又寫到他（id、名字、標成新的人、筆記）：都不記、不重新建檔，警告一次', async () => {
    const { s } = game(
      withSuman(),
      (x) => ex({ characters: [{ id: idOf(x, '蘇曼'), name: '蘇曼', role: 'present' }], npcNotes: [{ id: idOf(x, '蘇曼'), note: '又來了' }] }),
      ex({ characters: [{ name: '蘇曼', role: 'present', isNew: true, new: true }], newNpcs: [SUMAN], npcNotes: [{ name: '蘇曼', note: '又來了' }] }),
    )
    await runTurn(s, '看看')
    const id = idOf(s, '蘇曼')
    ok(s, 'remove_person', { npcId: id })
    const known = Object.keys(s.state.npcs)
    for (let i = 0; i < 2; i++) {
      const r = await runTurn(s, '繼續')
      expect(Object.keys(s.state.npcs)).toEqual(known)
      expect(notes(s, id).map((f) => f.text)).toEqual(['在九樓上班'])
      expect(s.state.records.at(-1)!.characters).toEqual([])
      expect(r.warnings.filter((w) => w.includes('移除過的'))).toEqual(['正文又提到你移除過的蘇曼，沒有記錄；要讓這個人回來，可以在人物畫面恢復'])
    }
  })

  it('有另一個同名的人在名單上時，照常記在那個人身上', async () => {
    const { s } = game(withSuman(), ex({ characters: [{ name: '蘇曼', role: 'present' }] }))
    await runTurn(s, '看看')
    const old = idOf(s, '蘇曼')
    s.kernel.emit(any(s), 'npc_created', { npc: { id: 'npc_twin', name: '蘇曼', aliases: [], age: 40, description: '另一個人', facts: [], origin: 'narrative' } })
    ok(s, 'remove_person', { npcId: old })
    const r = await runTurn(s, '繼續')
    expect(s.state.records.at(-1)!.characters.map((c) => c.id)).toEqual(['npc_twin'])
    expect(r.warnings.some((w) => w.includes('移除過的'))).toBe(false)
  })

  it('恢復之後照常出現、照常記', async () => {
    const { s, last } = game(withSuman(), ex({ characters: [{ name: '蘇曼', role: 'present' }] }))
    await runTurn(s, '看看')
    const id = idOf(s, '蘇曼')
    ok(s, 'remove_person', { npcId: id })
    ok(s, 'restore_person', { npcId: id })
    await runTurn(s, '繼續')
    expect(last('narration').user).not.toContain(CORRECTIONS_TITLE)
    expect(s.state.records.at(-1)!.characters.map((c) => c.id)).toEqual([id])
  })
})
