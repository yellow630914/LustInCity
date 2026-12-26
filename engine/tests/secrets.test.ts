// 主角不知道的事與雙視角（ADR 0080、INV-142）
import { describe, expect, it } from 'vitest'
import { inSequence } from '../src/ai/fake'
import { runInstant, turnChanges, undoChange } from '../src/pipeline/changes'
import { mergePrompt } from '../src/pipeline/maintain'
import { narrationPrompt } from '../src/pipeline/narrate'
import { emit, moduleCtx, type Session } from '../src/pipeline/session'
import { runTurn } from '../src/pipeline/turn'
import { lustincity } from '../src/worlds/lustincity'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const ZHOU = 'roommate_zhou'
const PLAN = '其實是房東的姪女，一直沒說'
const TAG = '（主角不知道）'
const note = (o: Record<string, unknown>) => JSON.stringify({ narrativeLine: '聊天', characters: [{ id: ZHOU, role: 'present' }], npcNotes: [{ id: ZHOU, importance: 4, ...o }] })
const game = (...extraction: string[]) =>
  testSession({ intent: '{"commands":[]}', narration: '她笑了笑，沒有接話。'.repeat(6), extraction: inSequence(...extraction, '{"narrativeLine":"閒晃"}') }, lustincity.modules).session
const live = (s: Session) => s.state.npcs[ZHOU]!.facts.filter((f) => !f.supersededBy)
const prose = (s: Session) => narrationPrompt(s, '繼續', { facts: [] } as never, '周以寧').user
const edit = (s: Session, params: Record<string, unknown>) => runInstant(s, { type: 'edit_note', params: { npcId: ZHOU, ...params } })

describe('主角不知道的筆記', () => {
  it('萃取標了就記著；正文看得到標記與說明；變化清單寫明；存讀檔與重播一致', async () => {
    const s = game(note({ note: PLAN, secret: true }))
    expect(prose(s)).not.toContain('主角不知道')
    const r = await runTurn(s, '聊天')
    expect(r.warnings).toEqual([])
    expect(live(s)).toMatchObject([{ text: PLAN, secret: true }])
    expect(prose(s)).toContain(TAG + PLAN)
    expect(prose(s)).toContain('主角不會想到、也不會說出來')
    expect(turnChanges(s).map((c) => c.text)).toContain(`周以寧：${TAG}${PLAN}`)
    expect(live(saveAndLoad(s))[0]!.secret).toBe(true)
    eachBranchReplays(s)
  })

  it('主角知道了：同一句話、取代原本那條，標記拿掉；撤銷就回到不知道', async () => {
    const s = game(note({ note: PLAN, secret: true }))
    await runTurn(s, '聊天')
    const id = live(s)[0]!.id
    const t = game(note({ note: PLAN, secret: true }), note({ note: PLAN, replaces: id }))
    await runTurn(t, '聊天')
    await runTurn(t, '問她')
    expect(live(t)).toHaveLength(1)
    expect(live(t)[0]!.secret).toBeUndefined()
    expect(prose(t)).not.toContain('主角不知道')
    const c = turnChanges(t).find((x) => x.text.includes('主角知道了'))!
    expect(undoChange(t, c.eventId).ok).toBe(true)
    expect(live(t)).toMatchObject([{ text: PLAN, secret: true }])
    eachBranchReplays(t)
  })

  it('同一句話沒有指出取代哪一條：不重複記，標記不變', async () => {
    const s = game(note({ note: PLAN, secret: true }), note({ note: PLAN }))
    await runTurn(s, '聊天')
    await runTurn(s, '聊天')
    expect(live(s)).toMatchObject([{ secret: true }])
  })

  it('玩家可以勾、取消、只改字；沒有變就說沒有要改的', async () => {
    const s = game(note({ note: PLAN, secret: true }))
    await runTurn(s, '聊天')
    const factId = live(s)[0]!.id
    expect(edit(s, { factId, text: PLAN, secret: true }).ok).toBe(false)
    expect(edit(s, { factId, text: PLAN, secret: false }).ok).toBe(true)
    expect(live(s)[0]!.secret).toBeUndefined()
    expect(edit(s, { factId, text: PLAN, secret: true }).ok).toBe(true)
    expect(edit(s, { factId, text: '是房東的姪女' }).ok).toBe(true)
    expect(live(s)).toMatchObject([{ text: '是房東的姪女', secret: true }])
    expect(edit(s, { text: '偷偷記帳', secret: true }).ok).toBe(true)
    expect(live(s).at(-1)).toMatchObject({ text: '偷偷記帳', secret: true })
    eachBranchReplays(s)
  })

  it('整理筆記：標記給 AI 看；合併後還是不知道；分開的照原本的', async () => {
    const s = game(note({ note: PLAN, secret: true }), note({ note: '怕貓' }))
    await runTurn(s, '聊天')
    await runTurn(s, '聊天')
    const [a, b] = live(s)
    expect(mergePrompt(s, { npcId: ZHOU, facts: [a!, b!] } as never).user).toContain(`${TAG}${PLAN}`)
    emit(s, 'npc_facts_merged', { npcId: ZHOU, merged: [a!.id, b!.id], facts: [{ text: '姪女', importance: 4, from: [a!.id] }, { text: '怕貓咪', importance: 2, from: [b!.id] }, { text: '混在一起', importance: 2, from: [a!.id, b!.id] }] })
    expect(live(s).map((f) => !!f.secret)).toEqual([true, false, true])
  })
})

describe('雙視角', () => {
  const set = (s: Session, dual: unknown) => runInstant(s, { type: 'set_story_pref', params: { dual } })
  it('預設關、提示詞沒有這一段；開了才有，關掉就拿掉；存讀檔還在', () => {
    const s = game()
    const off = prose(s)
    expect(off).not.toContain('雙視角')
    expect(set(s, 'yes').ok).toBe(false)
    expect(set(s, true).ok).toBe(true)
    expect(prose(s)).toContain('玩家開著雙視角')
    expect(moduleCtx(saveAndLoad(s)).query<{ dual: boolean }>('director.prefs')!.dual).toBe(true)
    set(s, false)
    expect(prose(s)).toBe(off)
  })
})
