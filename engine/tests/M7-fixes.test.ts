// M7 修正批（審查 dev/reviews/review-2026-12-22-M7.md 必修 1–4、白箱 M7-WB-01～04；ADR 0046 補記）：
// 移除的人用稱呼也不重建、同名者照常、倒回到和他進行中的場景、兩個版本各自建檔的同一個人、
// 故事推翻玩家改過的那一句、until 的說明、年齡的寫法。

import { describe, expect, it } from 'vitest'
import type { ChatRequest } from '../src/ai/types'
import { checkAge, typedAge } from '../src/core/validate'
import type { GameModule } from '../src/kernel/types'
import { relationsModule } from '../src/modules/common/relations'
import { activeFactRecords, factsStateOf } from '../src/modules/core'
import { runInstant, turnChanges } from '../src/pipeline/changes'
import { CORRECTIONS_IDS_NOTE, CORRECTIONS_MAX, CORRECTIONS_NOTE, CORRECTIONS_TITLE, CORRECTION_TEXT_MAX, correctionLines, GONE_NOTE } from '../src/pipeline/corrections'
import { tidyPrompt } from '../src/pipeline/maintain'
import { moduleCtx, type Session } from '../src/pipeline/session'
import { switchBranch } from '../src/pipeline/timeline'
import { regenerateTurn, rewindTurn, runTurn, switchVersion } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { eachBranchReplays, saveAndLoad, testSession } from './helpers'

const any = (x: unknown) => x as any
const ZHOU = 'roommate_zhou'
const KEN = 'bartender_ken'
const NAR = '你在樓下站了一會兒，雨慢慢停了。'.repeat(4)
type Ex = Record<string, unknown>
const zhou = { id: ZHOU, role: 'present' }

/** 萃取依序回應；函式可以看當時的狀態（取 id） */
function game(extraction: (Ex | ((s: Session) => Ex))[], modules: GameModule[] = [], world?: (w: World) => World) {
  let i = 0
  let s!: Session
  const g = testSession(
    {
      intent: '{"commands":[]}',
      narration: NAR,
      extraction: () => {
        const x = extraction[i++]
        return JSON.stringify({ narrativeLine: '閒晃', ...(typeof x === 'function' ? x(s) : x) })
      },
    },
    modules,
    world ? { world } : {},
  )
  s = g.session
  const last = (task: string) => g.fake.calls.filter((c) => c.task === task).at(-1) as ChatRequest
  return { s, last }
}
const ok = (s: Session, type: string, params: Ex) => expect(runInstant(s, { type, params }), type).toEqual({ ok: true })
const remove = (s: Session, npcId: string) => ok(s, 'remove_person', { npcId })
const named = (s: Session, name: string) => Object.values(s.state.npcs).filter((n) => n.name === name)
const idOf = (s: Session, name: string) => named(s, name)[0]!.id
const notes = (s: Session, id: string) => (s.state.npcs[id]?.facts ?? []).filter((f) => !f.supersededBy)
const factId = (s: Session, text: string) => activeFactRecords(factsStateOf(s.state)).find((f) => f.text === text)!.id
const names = (s: Session) => moduleCtx(s).entities.list('npc').map((e) => e.name)
const section = (req: ChatRequest, title = CORRECTIONS_TITLE) => req.user.split(/\n*【/).find((x) => x.startsWith(`${title}】`)) ?? ''
const goneWarnings = (r: { warnings: string[] }) => r.warnings.filter((w) => w.includes('移除過的'))
const newPerson = (name: string, o: Ex = {}) => ({ new: true, name, age: 26, description: '穿灰外套的女人', role: 'present', ...o })

describe('移除的人用稱呼、舊名也不重新建檔（必修 1、M7-WB-02、INV-80）', () => {
  it('世界角色的稱呼：角色與筆記都不記，警告寫出本名與正文的叫法', async () => {
    const { s } = game([{ characters: [zhou] }, { characters: [newPerson('以寧')], npcNotes: [{ name: '小周', note: '又來了' }] }, { npcNotes: [{ name: '小周', note: '又來了' }] }])
    await runTurn(s, '看看')
    remove(s, ZHOU)
    const known = Object.keys(s.state.npcs)
    const want = (called: string) => [`正文又提到你移除過的周以寧（正文叫「${called}」），沒有記錄；要讓這個人回來，可以在人物畫面恢復`]
    expect(goneWarnings(await runTurn(s, '繼續'))).toEqual(want('以寧'))
    expect(goneWarnings(await runTurn(s, '繼續'))).toEqual(want('小周'))
    expect(Object.keys(s.state.npcs)).toEqual(known)
    expect(s.state.records.at(-2)!.characters).toEqual([])
    eachBranchReplays(s)
  })

  it('正文建檔的人改過名字：用舊的名字也不重建', async () => {
    const { s } = game([{ characters: [newPerson('前台小姐', { aliases: ['小可'] })] }, { characters: [newPerson('前台小姐')] }, { characters: [{ name: '小可', role: 'present' }] }])
    await runTurn(s, '看看')
    const id = idOf(s, '前台小姐')
    ok(s, 'edit_person', { npcId: id, name: '沈曼' })
    remove(s, id)
    for (const called of ['前台小姐', '小可']) {
      expect(goneWarnings(await runTurn(s, '繼續'))[0], called).toContain(`沈曼（正文叫「${called}」）`)
      expect(Object.values(s.state.npcs).filter((n) => n.origin === 'narrative').map((n) => n.id), called).toEqual([id])
    }
  })

  it('萃取的指令直接送 create_npc：本名與稱呼都擋下，本輪變化寫出理由；別的名字照常', async () => {
    const make = (name: string) => ({ type: 'create_npc', params: { name, age: 24, description: '' } })
    const { s } = game([{ characters: [zhou] }, { commands: [make('周以寧'), make('以寧'), make('喬安')] }])
    await runTurn(s, '看看')
    remove(s, ZHOU)
    await runTurn(s, '繼續')
    expect(names(s)).not.toContain('周以寧')
    expect(names(s)).not.toContain('以寧')
    expect(names(s)).toContain('喬安')
    expect(turnChanges(s).filter((c) => c.kind === 'rejected').map((c) => c.text)).toEqual(['沒有記錄：新人物：周以寧是你移除過的人，可以在人物畫面恢復', '沒有記錄：新人物：「以寧」（周以寧）是你移除過的人，可以在人物畫面恢復'])
    // 恢復之後就認得，不再是新的人
    ok(s, 'restore_person', { npcId: ZHOU })
    expect(moduleCtx(s).entities.find('npc', '以寧').map((e) => e.id)).toEqual([ZHOU])
  })

  it('提示詞的更正段列出他的稱呼，並說明行程與提醒裡還有他的名字時怎麼寫', async () => {
    const { s, last } = game([{ characters: [zhou] }])
    await runTurn(s, '看看')
    ok(s, 'edit_person', { npcId: ZHOU, description: '合租的室友' })
    remove(s, ZHOU)
    expect(correctionLines(s)).toEqual(['- 周以寧（又叫以寧、小周、周小姐；24 歲，合租的室友）已經離開故事：不再出現、不再記成人物，也不要安排同名的人'])
    await runTurn(s, '繼續')
    for (const task of ['narration', 'extraction']) expect(section(last(task)).trimEnd().endsWith(GONE_NOTE), task).toBe(true)
  })
})

describe('還有人叫同一個名字時，照常寫那個人（必修 2）', () => {
  /** 萃取把在場的周以寧又建檔一次，玩家移除多的那一位 */
  const duplicated = async (...rest: (Ex | ((s: Session) => Ex))[]) => {
    const g = game([{ characters: [zhou] }, { characters: [newPerson('周以寧')] }, ...rest])
    await runTurn(g.s, '看看')
    await runTurn(g.s, '繼續')
    const extra = named(g.s, '周以寧').find((n) => n.id !== ZHOU)!
    remove(g.s, extra.id)
    return { ...g, extra: extra.id }
  }

  it('移除重複建檔的那一位：提示詞沒有叫 AI 不要寫她；萃取用名字、又標成新的人，都記在還在的那一位', async () => {
    const { s, last, extra } = await duplicated({ characters: [{ name: '周以寧', role: 'present' }] }, { characters: [newPerson('周以寧')], npcNotes: [{ name: '周以寧', note: '煮了湯' }] })
    expect(correctionLines(s)).toEqual([])
    for (let i = 0; i < 2; i++) {
      const r = await runTurn(s, '和周以寧聊天')
      expect(last('narration').user).not.toContain('已經離開故事')
      expect(last('narration').user).toContain('周以寧（24 歲）')
      expect(goneWarnings(r)).toEqual([])
      expect(s.state.records.at(-1)!.characters.map((c) => c.id)).toEqual([ZHOU])
      expect(named(s, '周以寧').map((n) => n.id).sort()).toEqual([extra, ZHOU].sort())
    }
    expect(notes(s, ZHOU).map((f) => f.text)).toEqual(['煮了湯'])
    // 還在的那一位也移除：這時才列
    remove(s, ZHOU)
    expect(correctionLines(s)).toHaveLength(2)
  })

  it('只有稱呼和還在的人重複：照樣列他離開了，但是不列那個稱呼；用那個稱呼時記在還在的人身上', async () => {
    const { s } = game([
      { characters: [newPerson('林可欣', { aliases: ['前台小姐', '小可'] }), newPerson('陳怡', { aliases: ['前台小姐'] })] },
      { characters: [{ name: '前台小姐', role: 'present' }, { name: '小可', role: 'present' }] },
    ])
    await runTurn(s, '看看')
    remove(s, idOf(s, '林可欣'))
    expect(correctionLines(s)[0]).toContain('- 林可欣（又叫小可；26 歲')
    const r = await runTurn(s, '繼續')
    expect(s.state.records.at(-1)!.characters.map((c) => c.id)).toEqual([idOf(s, '陳怡')])
    expect(goneWarnings(r)).toHaveLength(1)
    expect(goneWarnings(r)[0]).toContain('林可欣（正文叫「小可」）')
  })

  it('移除的是和主角同名的人（主角被誤建成人物）：主角照常，不說主角離開了', async () => {
    const { s } = game([{ characters: [newPerson('林夏')] }, { characters: [{ name: '林夏', aliases: ['小夏'] }, newPerson('林夏')] }])
    any(s.state.protagonist).name = '林夏'
    await runTurn(s, '看看')
    const twin = idOf(s, '林夏')
    remove(s, twin)
    expect(correctionLines(s)).toEqual([])
    const r = await runTurn(s, '繼續')
    expect(goneWarnings(r)).toEqual([])
    expect(s.state.protagonist.aliases).toEqual(['小夏'])
    expect(named(s, '林夏').map((n) => n.id)).toEqual([twin])
  })
})

describe('倒回、切換版本回到和他進行中的場景（必修 3、INV-80）', () => {
  /** 一個和某人進行中的場景 */
  const meet: GameModule = any({
    id: 'x.meet',
    name: '見面（測試）',
    tier: 'common',
    scenes: [{ id: 'x_meet', label: '約會' }],
    commands: [
      {
        type: 'x_meet_start',
        tier: 1,
        label: '見面',
        description: '見面',
        sources: ['ui'],
        params: { with: '誰' },
        resolve(ctx: any, c: any, out: any) {
          ctx.scene.enter('x_meet', { participants: [c.params.with] })
          out.facts.push(`和${ctx.query('core.people.label', c.params.with)}見面`)
        },
      },
    ],
  })
  const stage = () => game([], [meet], (w) => any({ ...w, start: { ...w.start, locationId: 'university', time: 10 * 60 } }))
  const start = (s: Session, to = ZHOU) => runTurn(s, '', { commands: [{ type: 'x_meet_start', params: { with: to } }] })
  const end = (s: Session) => runTurn(s, '', { commands: [{ type: 'end_scene' }] })

  it('結束、移除、倒回到場景中：場景已經結束，打字是一般的一輪；恢復後可以再見；重播一致', async () => {
    const { s, last } = stage()
    await start(s)
    await end(s)
    remove(s, ZHOU)
    rewindTurn(s)
    expect(s.state.turn).toBe(1)
    expect(s.state.scene).toBeUndefined()
    eachBranchReplays(s)
    expect(saveAndLoad(s).state.scene).toBeUndefined()
    const r = await runTurn(s, '你到了嗎')
    expect(r.brief.sceneMode).toBe('narrative')
    expect(r.rejected).toEqual([])
    expect(last('narration').user).toContain('周以寧（又叫')
    ok(s, 'restore_person', { npcId: ZHOU })
    await start(s)
    expect(s.state.scene?.participants).toEqual([ZHOU])
    eachBranchReplays(s)
  })

  it('另一條路：進場那一輪倒回 → 移除 → 切回原本的分支', async () => {
    const { s } = stage()
    await start(s)
    const origin = s.state.branchId
    rewindTurn(s)
    remove(s, ZHOU)
    switchBranch(s, origin)
    expect(s.state.turn).toBe(1)
    expect(s.state.scene).toBeUndefined()
    eachBranchReplays(s)
  })

  it('倒回到進場那一輪再重生成：判定照舊，場景與在場的人不再有他', async () => {
    const { s } = stage()
    await start(s)
    await end(s)
    remove(s, ZHOU)
    rewindTurn(s)
    const r = await regenerateTurn(s)
    expect(r.brief).toMatchObject({ sceneMode: 'narrative', facts: ['和周以寧見面', '開始：約會'] })
    expect(r.brief.participants).not.toContain(ZHOU)
    expect(s.state.records.at(-1)!.characters).toEqual([])
    eachBranchReplays(s)
  })

  it('場景裡是別人時不受影響', async () => {
    const { s } = stage()
    await start(s, KEN)
    remove(s, ZHOU)
    expect(s.state.scene?.participants).toEqual([KEN])
    eachBranchReplays(s)
  })
})

describe('兩個版本各自把同一個人建檔（必修 4、INV-79）', () => {
  const min = (o: Ex = {}) => ({ characters: [newPerson('小敏')], npcNotes: [{ name: '小敏', note: '在便利店上班' }], ...o })
  /** 第 1 輪建了小敏 → 重生成又建一次；現在在新的版本 */
  const twoVersions = async (second: Ex = min(), ...rest: (Ex | ((s: Session) => Ex))[]) => {
    const g = game([min(), second, ...rest], [relationsModule as GameModule])
    await runTurn(g.s, '看看')
    await regenerateTurn(g.s)
    return g
  }

  it('移除、改名、改筆記、改關係：切到另一個版本也套在同一個人身上，不會多一個人', async () => {
    const { s } = await twoVersions()
    const id = idOf(s, '小敏')
    ok(s, 'edit_person', { npcId: id, name: '蘇敏', age: 30 })
    ok(s, 'edit_note', { npcId: id, factId: notes(s, id)[0]!.id, text: '在咖啡店上班' })
    ok(s, 'set_relation', { npc: id, affinity: 40 })
    const check = (removed: boolean) => {
      const people = Object.values(s.state.npcs).filter((n) => n.origin === 'narrative')
      expect(people).toHaveLength(1)
      expect(people[0]).toMatchObject({ name: '蘇敏', age: 30, aliases: ['小敏'] })
      expect(!!people[0]!.removed).toBe(removed)
      expect(notes(s, people[0]!.id).map((f) => f.text)).toEqual(['在咖啡店上班'])
      expect(any(s.state.modules.relations)[people[0]!.id]).toMatchObject({ affinity: 40 })
    }
    check(false)
    switchVersion(s, 't1v1')
    check(false)
    ok(s, 'remove_person', { npcId: idOf(s, '蘇敏') })
    check(true)
    switchVersion(s, 't1v2')
    check(true)
    eachBranchReplays(s)
    const loaded = saveAndLoad(s)
    switchVersion(loaded, 't1v1')
    expect(loaded.state.npcs[id]!.removed).toBe(true)
  })

  it('只在新版本重複建檔的那一位被移除：另一個版本裡原本的那個人不受影響', async () => {
    const { s } = game([min(), {}, { characters: [newPerson('小敏')] }])
    await runTurn(s, '看看')
    await runTurn(s, '繼續')
    const real = idOf(s, '小敏')
    await regenerateTurn(s)
    const extra = named(s, '小敏').find((n) => n.id !== real)!.id
    remove(s, extra)
    expect(names(s).filter((n) => n === '小敏')).toHaveLength(1)
    switchVersion(s, 't2v1')
    expect(s.state.npcs[real]!.removed).toBeUndefined()
    expect(moduleCtx(s).entities.find('npc', '小敏').map((e) => e.id)).toEqual([real])
    expect(correctionLines(s)).toEqual([])
    eachBranchReplays(s)
  })

  it('同一個版本裡同名的兩個人 id 不同', async () => {
    const { s } = game([{ characters: [newPerson('小敏')] }, { characters: [newPerson('小敏', { age: 40, description: '另一個人' })] }])
    await runTurn(s, '看看')
    await runTurn(s, '繼續')
    const ids = Object.values(s.state.npcs).filter((n) => n.origin === 'narrative').map((n) => n.id)
    expect(ids).toHaveLength(2)
    expect(ids[1]).toBe(`${ids[0]}_2`)
    for (const id of ids) expect(id).toMatch(/^npc_[0-9a-z]{5}(_\d+)?$/)
  })
})

describe('故事推翻玩家改過的那一句（M7-WB-01、ADR 0046 §5）', () => {
  const start = { characters: [zhou], facts: ['以寧知道主角在直播'], npcNotes: [{ id: ZHOU, note: '答應讓貓住下' }] }
  const edited = async (...rest: (Ex | ((s: Session) => Ex))[]) => {
    const g = game([start, ...rest])
    await runTurn(g.s, '看看')
    ok(g.s, 'edit_fact', { factId: factId(g.s, '以寧知道主角在直播'), text: '以寧以為主角在做行政' })
    ok(g.s, 'edit_note', { npcId: ZHOU, factId: notes(g.s, ZHOU)[0]!.id, text: '不答應讓貓住下' })
    return g
  }

  it('下一輪（含重生成）寫「舊」改成「新」；再之後只說舊的不對，新的在已知事實裡', async () => {
    const { s, last } = await edited()
    const full = ['- 「以寧知道主角在直播」改成「以寧以為主角在做行政」', '- 周以寧的筆記「答應讓貓住下」改成「不答應讓貓住下」']
    const brief = ['- 拿掉了：「以寧知道主角在直播」', '- 拿掉了：周以寧的筆記「答應讓貓住下」']
    const lines = () => section(last('narration')).trim().split('\n').slice(2)
    await regenerateTurn(s)
    expect(lines(), '重生成').toEqual(full)
    await runTurn(s, '二')
    expect(lines(), '下一輪').toEqual(full)
    await regenerateTurn(s)
    expect(lines(), '下一輪的重生成').toEqual(full)
    await runTurn(s, '三')
    expect(lines(), '再下一輪').toEqual(brief)
    expect(section(last('narration'), '已知事實')).toContain('以寧以為主角在做行政')
    // 事實整理也不再說以新的那一句為準，才判得出它過期
    const due = any({ records: [...s.state.records], facts: activeFactRecords(factsStateOf(s.state)), from: 1, to: 3 })
    expect(tidyPrompt(s, due).user).toContain('拿掉了：「以寧知道主角在直播」')
    expect(tidyPrompt(s, due).user).not.toContain('改成「以寧以為主角在做行政」')
    // 又改一次：重新算起
    ok(s, 'edit_fact', { factId: factId(s, '以寧以為主角在做行政'), text: '以寧覺得主角怪怪的' })
    expect(correctionLines(s)[0]).toBe('- 「以寧知道主角在直播」改成「以寧覺得主角怪怪的」')
  })

  it('萃取：改寫過的筆記帶 id（她不在場時也有），寫了 replaces 就換掉舊的，之後不再說以那一句為準', async () => {
    const { s, last } = await edited({}, {}, (x) => ({ npcNotes: [{ id: ZHOU, note: '知道貓已經送走了', replaces: notes(x, ZHOU)[0]!.id }] }))
    const id = notes(s, ZHOU)[0]!.id
    await runTurn(s, '離開', { commands: [{ type: 'move', params: { to: 'university' } }] })
    await runTurn(s, '繼續')
    await runTurn(s, '貓送走了')
    expect(section(last('extraction'), '在場人物')).not.toContain('周以寧')
    expect(section(last('extraction'))).toContain(CORRECTIONS_IDS_NOTE)
    expect(section(last('extraction'))).toContain(`周以寧的筆記「答應讓貓住下」改成 [${id}]「不答應讓貓住下」`)
    expect(section(last('extraction'))).toContain('- 拿掉了：「以寧知道主角在直播」')
    expect(notes(s, ZHOU).map((f) => f.text)).toEqual(['知道貓已經送走了'])
    await runTurn(s, '再繼續')
    expect(section(last('extraction'))).toContain('- 拿掉了：周以寧的筆記「答應讓貓住下」')
    expect(section(last('extraction'))).not.toContain('不答應讓貓住下')
    // 沒有帶 id 的筆記時，第一行和正文的一樣
    expect(section(last('extraction'))).toContain(CORRECTIONS_NOTE)
    eachBranchReplays(s)
  })

  it('每一句截短；移除的人留最近移除的（不是最後建檔的）', async () => {
    const long = '很'.repeat(150)
    const people = Array.from({ length: CORRECTIONS_MAX + 2 }, (_, i) => `路人${String.fromCharCode(0x7532 + i * 7)}`)
    const { s } = game([{ characters: people.map((n) => newPerson(n)), facts: [long] }])
    await runTurn(s, '看看')
    ok(s, 'edit_fact', { factId: factId(s, long), text: `${long}短` })
    expect([...correctionLines(s)[0]!].length).toBeLessThan(CORRECTION_TEXT_MAX * 2 + 12)
    const gone = () => correctionLines(s).filter((l) => l.includes('已經離開故事')).map((l) => l.slice(2, l.indexOf('（')))
    // 先登場的最後移除
    for (const n of [...people].reverse()) remove(s, idOf(s, n))
    expect(gone()).toEqual([...people].reverse().slice(-CORRECTIONS_MAX))
    ok(s, 'restore_person', { npcId: idOf(s, people.at(-1)!) })
    remove(s, idOf(s, people.at(-1)!))
    expect(gone().at(-1)).toBe(people.at(-1))
  })
})

describe('其他', () => {
  it('wait 的 until 說明：只寫日期與時刻；等某件事發生就估分鐘數（M7-WB-04）', () => {
    const { s } = game([])
    expect(s.kernel.describe('intent')).toMatch(/until[^\n]*until 只寫日期與時刻：玩家說等到某件事發生（例：等她洗完澡、等雨停）時不寫 until，估計要多久，寫 minutes/)
  })

  it('INV-1：玩家填的年齡整段要是一個數字，看不懂就整筆不改，不挑其中一個數字', async () => {
    for (const [v, want] of [[25, 25], ['25', 25], [' 25 歲 ', 25], ['40.7', 40.7], ['-20', undefined], ['25 或 16', undefined], ['約 25', undefined], ['1e3', undefined], ['', undefined], [null, undefined], [NaN, undefined], [Infinity, undefined]] as const)
      expect(typedAge(v), String(v)).toBe(want)
    const { s } = game([{ characters: [zhou] }])
    await runTurn(s, '看看')
    for (const age of ['-20', '25 或 16', '二十']) {
      const before = structuredClone(s.state)
      expect(runInstant(s, { type: 'edit_person', params: { npcId: ZHOU, name: '別的', age } }), age).toEqual({ ok: false, reason: '年齡要寫數字' })
      expect(s.state, age).toEqual(before)
    }
    expect(runInstant(s, { type: 'edit_person', params: { npcId: ZHOU, age: '17 歲' } })).toEqual({ ok: false, reason: checkAge(17).reason })
    ok(s, 'edit_person', { npcId: ZHOU, age: '26 歲' })
    expect(s.state.npcs[ZHOU]!.age).toBe(26)
  })

  it('立刻生效的指令不能排進一輪：丟錯，狀態不變（ADR 0046 §1）', async () => {
    const { s } = game([])
    const before = structuredClone(s.state)
    await expect(runTurn(s, '看看', { commands: [{ type: 'edit_fact', params: { text: '甲' } }] })).rejects.toThrow('立刻生效')
    expect(s.state).toEqual(before)
  })
})
