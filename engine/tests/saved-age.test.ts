// 存檔裡的人年齡都要合格（16 章 §1；INV-1；ADR 0074）：讀檔、匯入時有一個人不合格就整份不開，寫出是誰；
// 不改數字、不略過。狀態、時間線的根、每個分支的事件都看，倒回與切換版本也不會冒出不合格的人。

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { runInstant } from '../src/pipeline/changes'
import { createSession, type Session } from '../src/pipeline/session'
import { saveGame, switchBranch, type SavedGame } from '../src/pipeline/timeline'
import { regenerateTurn, rewindTurn, runTurn } from '../src/pipeline/turn'
import type { GameEvent } from '../src/core/types'
import { eachBranchReplays, testSession } from './helpers'

const any = (v: unknown) => v as any
const json = <T>(v: T): T => JSON.parse(JSON.stringify(v))
const NAR = '你在樓下站了一會兒，雨慢慢停了。'.repeat(4)

/** 玩過三輪：第一輪認識蘇曼（AI 寫 16 歲，照規則以 18 歲建檔），第二輪重生成過一次（有不在目前分支的事件），玩家改過她的年齡 */
async function played() {
  let turn = 0
  const { session: s } = testSession({
    intent: '{"commands":[]}',
    narration: NAR,
    extraction: () => JSON.stringify({ narrativeLine: '閒晃', characters: turn === 1 ? [{ new: true, name: '蘇曼', age: 16, description: '穿套裝的女人', role: 'present' }] : [] }),
  })
  turn = 1
  await runTurn(s, '看看四周')
  turn = 2
  await runTurn(s, '去樓下')
  await regenerateTurn(s)
  const su = Object.values(s.state.npcs).find((n) => n.name === '蘇曼')!
  expect(su.age).toBe(18)
  expect(runInstant(s, { type: 'edit_person', params: { npcId: su.id, age: 31 } })).toEqual({ ok: true })
  await runTurn(s, '回房間')
  return { s, su: su.id }
}
const open = (s: Session, data: Partial<SavedGame>) => createSession({ world: s.world, prompts: s.prompts, ai: s.ai, ...data })
const everyEvent = (d: SavedGame): GameEvent[] => [...d.state.events, ...d.timeline.offline]
const find = (d: SavedGame, type: string) => everyEvent(d).find((e) => e.type === type)!

describe('讀檔時檢查每個人的年齡', () => {
  it('正常玩出來的存檔照開：AI 寫過不合格的年齡（只留在萃取的原文）、有好幾個分支、改過年齡都一樣', async () => {
    const { s } = await played()
    const d = json(saveGame(s))
    expect(JSON.stringify(everyEvent(d).filter((e) => e.type === 'extraction_parsed'))).toContain('"age":16')
    expect(d.timeline.offline.length).toBeGreaterThan(0)
    const back = open(s, d)
    expect(saveGame(back)).toEqual(saveGame(s))
    eachBranchReplays(back)
    // 沒有時間線、沒有名單的舊存檔也照開
    expect(() => open(s, { state: json(s.state) })).not.toThrow()
  })

  it('M8 版本存的存檔照開', () => {
    const d = JSON.parse(readFileSync(new URL('./fixtures/m8-save.json', import.meta.url), 'utf8'))
    const { session: s } = testSession({})
    expect(() => open(s, { state: d.state, timeline: d.timeline })).not.toThrow()
  })

  it.each<[string, string, (d: SavedGame, su: string) => void]>([
    ['目前的人物', '「蘇曼」年齡要 18 歲以上（寫的是 16）', (d, su) => (d.state.npcs[su]!.age = 16)],
    ['主角', '「林夏」年齡要 18 歲以上（寫的是 17.5）', (d) => (d.state.protagonist.age = 17.5)],
    ['沒有年齡', '「蘇曼」缺少年齡', (d, su) => void delete any(d.state.npcs[su]).age],
    ['年齡寫成文字', '「蘇曼」缺少年齡', (d, su) => (any(d.state.npcs[su]).age = '25')],
    ['時間線的根的人物', '「周以寧」年齡要 18 歲以上（寫的是 15）', (d) => (Object.values(d.timeline.root.state.npcs)[0]!.age = 15)],
    ['時間線的根的主角', '「林夏」年齡要 18 歲以上（寫的是 0）', (d) => (d.timeline.root.state.protagonist.age = 0)],
    ['建檔的事件', '「蘇曼」年齡要 18 歲以上（寫的是 16）', (d) => (any(find(d, 'npc_created').payload).npc.age = 16)],
    ['玩家改年齡的事件：改成的數字', '「蘇曼」年齡要 18 歲以上（寫的是 14）', (d) => (any(find(d, 'npc_edited').payload).set.age = 14)],
    ['玩家改年齡的事件：帶著的整個人', '「蘇曼」年齡要 18 歲以上（寫的是 14）', (d) => (any(find(d, 'npc_edited').payload).npc.age = 14)],
    [
      '別的分支的事件',
      '「路人」年齡要 18 歲以上（寫的是 12）',
      (d) => void d.timeline.offline.push({ ...json(d.timeline.offline.at(-1)!), id: 'evx', type: 'npc_created', payload: { npc: { id: 'x', name: '路人', aliases: [], age: 12, description: '', facts: [], origin: 'narrative' } } }),
    ],
  ])('%s不合格：整份不開，寫出是誰；資料一個字都沒動', async (_, reason, edit) => {
    const { s, su } = await played()
    const d = json(saveGame(s))
    edit(d, su)
    const people = json([d.state.protagonist, d.state.npcs, d.timeline.root.state.npcs])
    expect(() => open(s, d)).toThrow(new Error(reason))
    expect(json([d.state.protagonist, d.state.npcs, d.timeline.root.state.npcs])).toEqual(people)
    // 理由只用正面的寫法（INV-9）
    expect(reason).not.toMatch(/未成年|未滿|兒童|幼/)
  })

  it('撤銷的事件要改回去的內容被動過：重建到那裡時停下，不會出現不合格的人，遊戲留在原本的地方', async () => {
    const { s, su } = await played()
    const d = json(saveGame(s))
    // 玩家改年齡的那一筆換成「把 18 改回 9」
    const events = d.state.events
    const i = events.findIndex((e) => e.type === 'npc_edited')
    events[i] = { ...events[i]!, type: 'undone', payload: { eventId: 'x', restore: [{ path: ['npcs', su, 'age'], was: 9, now: 18 }] } }
    const back = open(s, d)
    const was = json(saveGame(back))
    expect(() => rewindTurn(back)).toThrow('「蘇曼」年齡要 18 歲以上（寫的是 9）')
    const other = back.timeline.branches.find((b) => b.id !== back.state.branchId)!.id
    expect(() => switchBranch(back, other)).toThrow('「蘇曼」年齡要 18 歲以上（寫的是 9）')
    expect(json(saveGame(back))).toEqual(was)
  })
})
