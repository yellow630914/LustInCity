// dev/work/story-decides.md §11 的驗收測試（ADR 0069）：題材模組的指令與說明放對組。
// 真的題材模組與世界資料（假 AI）。單跑：npx vitest run tests/extraction-groups-modules.test.ts

import { describe, expect, it } from 'vitest'
import type { ChatRequest } from '../src/ai/types'
import type { ExtractionGroupId, GameModule } from '../src/kernel/types'
import { EXTRACTION_GROUPS, extractionPrompt } from '../src/pipeline/extract'
import { runInstant } from '../src/pipeline/changes'
import { CORRECTIONS_IDS_NOTE, CORRECTIONS_NOTE, LOOKS_LINE, LOOKS_RECORD_NOTE } from '../src/pipeline/corrections'
import { runTurn } from '../src/pipeline/turn'
import { lustincity } from '../src/worlds'
import { loadWorld } from '../src/world/load'
import { testSession, fullPacks } from './helpers'

const loaded = loadWorld(fullPacks() as any)
/** 提到每一個系統的字：平常沒提到就不送的說明都會出現 */
const NAR = '她在店裡上班，日薪兩百，順便報名了進修課，付了學費。房東說押金照舊。上週的療程做完，回診時又刺了一個刺青，拍了照片發文到群裡，直播了一會兒，收到每月的贊助。遙控器的電量剩一半。'
const GROUPS: Record<ExtractionGroupId, string[]> = {
  deals: [
    ...['spend', 'earn', 'transfer', 'owe', 'repay', 'pay_bill', 'add_expense', 'remove_expense', 'add_income', 'set_income', 'end_income', 'advance_wage'],
    ...['create_item', 'use_item', 'discard_item', 'give_item', 'stock_goods'],
    ...['sign_contract', 'terminate_contract', 'end_contract', 'note_breach', 'note_lease', 'note_job', 'change_position', 'leave_job'],
    ...['record_treatment', 'record_course', 'note_school'],
  ],
  look: [
    ...['wear', 'take_off', 'add_extra_wear', 'remove_extra_wear', 'set_disarray', 'move_item', 'mark_item', 'clear_item_mark'],
    ...['record_sleep', 'modify_stamina', 'modify_stress', 'add_status_tag', 'remove_status_tag', 'note_body_change'],
    ...['record_tattoo', 'record_photo', 'toy_power', 'toy_remote'],
  ],
  story: [
    ...['add_calendar_entry', 'cancel_calendar_entry', 'tag_location', 'adjust_relation', 'set_attitude', 'note_access', 'add_contact', 'npc_message'],
    ...['note_impression', 'note_insight', 'set_heat', 'record_experience', 'record_skill', 'record_account', 'know_platform', 'sent_to_group', 'record_post', 'intimate_stopped', 'intimate_done'],
  ],
}

async function sent() {
  const { session: s, fake } = testSession({ intent: '{"commands":[]}', narration: NAR, extraction: '{"narrativeLine":"忙了一天"}', summarization: '{"parts":[]}' }, lustincity.modules as GameModule[], {
    world: () => structuredClone(loaded.world),
  })
  s.ai.config.extractionSplit = 'groups'
  await runTurn(s, '忙了一天')
  const reqs = fake.calls.filter((r) => r.task === 'extraction')
  const of = (id: ExtractionGroupId): ChatRequest => reqs.find((r) => (id === 'story' ? r.user.includes('"narrativeLine"') : r.user.includes(`這一次只記：${EXTRACTION_GROUPS.find((g) => g.id === id)!.title}`)))!
  return { s, reqs, of }
}

describe('每個指令放在哪一組', () => {
  for (const [id, types] of Object.entries(GROUPS) as [ExtractionGroupId, string[]][])
    it(id, async () => {
      const { s } = await sent()
      const wrong = types.filter((t) => s.kernel.command(t)).flatMap((t) => (s.kernel.extractionGroupOf(t) === id ? [] : [`${t} 在 ${s.kernel.extractionGroupOf(t)}`]))
      expect(wrong).toEqual([])
    })
})

describe('每一組的說明', () => {
  // 「wear:」是 create_item 的參數，不是指令
  const mention = (t: string) => new RegExp(`\\b${t}\\b(?!:)`)
  it('不出現別組的指令名稱：不然那一組會照著記，記了也會被丟掉', async () => {
    const { s, of } = await sent()
    const bad: string[] = []
    for (const g of EXTRACTION_GROUPS) {
      const text = `${of(g.id).system}\n${of(g.id).user}`
      for (const [other, types] of Object.entries(GROUPS)) {
        if (other === g.id) continue
        for (const t of types) {
          const at = s.kernel.command(t) ? text.search(mention(t)) : -1
          if (at >= 0) bad.push(`${g.id} 的說明提到 ${t}（${other}）：…${text.slice(Math.max(0, at - 30), at + 30)}…`)
        }
      }
    }
    expect(bad).toEqual([])
  })

  it('錢與約定、身體與外觀：不提紀要、事實、筆記這些欄位', async () => {
    const { of } = await sent()
    const bad = (['deals', 'look'] as const).flatMap((id) =>
      ['facts', 'npcNotes', 'narrativeLine', '"scene"', '"characters"'].flatMap((f) => {
        const text = `${of(id).system}\n${of(id).user}`
        const at = text.indexOf(f)
        return at < 0 ? [] : [`${id} 提到 ${f}：…${text.slice(Math.max(0, at - 40), at + 30)}…`]
      }),
    )
    expect(bad).toEqual([])
  })

  it('分組時改用的說法是從原文拿掉半句：原文改了字、拿不掉時這裡會紅', async () => {
    const { s } = await sent()
    const same = s.kernel.extractionHints().filter((h) => h.text && h.grouped !== undefined && h.grouped === h.text)
    expect(same.map((h) => h.id)).toEqual([])
  })

  it('拆開的提醒放到對的那一組；合成一次時照舊各出現一次', async () => {
    const { s, of } = await sent()
    const where: [string, ExtractionGroupId][] = [
      ['主角換了職位用 change_position', 'deals'],
      ['主角第一次做某類事時用 record_experience', 'story'],
      ['上課時間由遊戲排進行事曆', 'story'],
      ['上班花的精力由遊戲算', 'look'],
      ['恢復的精力與放鬆由遊戲算', 'look'],
      ['主角答應了才記戴上', 'look'],
    ]
    for (const [text, id] of where) expect(EXTRACTION_GROUPS.filter((g) => of(g.id).user.includes(text)).map((g) => g.id), text).toEqual([id])
    s.ai.config.extractionSplit = false
    const one = extractionPrompt(s, { brief: { facts: [], sceneMode: 'narrative', location: '家', time: 0, participants: [] } as any, body: NAR, input: '' }).user
    for (const text of ['主角換了職位用 change_position', '主角第一次做某類事時用 record_experience', '上課時間由遊戲排進行事曆', '主角答應了才記戴上']) expect(one.split(text), text).toHaveLength(2)
    for (const text of ['上班花的精力由遊戲算', '恢復的精力與放鬆由遊戲算', '這一次只記']) expect(one, text).not.toContain(text)
  })
})

// 上面那一局沒有觸發到的片段：診所、平台、手機傳過話
describe('要到某個處境才出現的說明', () => {
  const mention = (t: string) => new RegExp(`\\b${t}\\b(?!:)`)
  async function at(locationId: string, narration: string, first?: Record<string, unknown>) {
    const { session: s, fake } = testSession({ intent: '{"commands":[]}', narration, extraction: '{"narrativeLine":"看了看"}', summarization: '{"parts":[]}' }, lustincity.modules as GameModule[], {
      world: () => {
        const w = structuredClone(loaded.world) as any
        w.start = { ...w.start, locationId }
        return w
      },
    })
    s.ai.config.extractionSplit = 'groups'
    if (first) expect(runInstant(s, first as any)).toMatchObject({ ok: true })
    await runTurn(s, '看看手機')
    const of = Object.fromEntries(
      EXTRACTION_GROUPS.map((g) => {
        const r = fake.calls.filter((r) => r.task === 'extraction').find((r) => (g.id === 'story' ? r.user.includes('"narrativeLine"') : r.user.includes(`這一次只記：${g.title}`)))!
        return [g.id, `${r.system}\n${r.user}`]
      }),
    ) as Record<ExtractionGroupId, string>
    const leaks = EXTRACTION_GROUPS.flatMap((g) =>
      Object.entries(GROUPS).flatMap(([other, types]) => (other === g.id ? [] : types.filter((t) => s.kernel.command(t) && mention(t).test(of[g.id])).map((t) => `${g.id}:${t}`))),
    )
    return { s, of, leaks }
  }

  it('診所：行事曆那一句在人與事那組，錢那組不提', async () => {
    const { of, leaks } = await at('fsic_b3', '櫃台遞給你價目表。')
    expect(leaks).toEqual([])
    expect(of.deals).toContain('record_treatment')
    expect(of.story).toContain('回診由遊戲排進行事曆')
    expect(of.deals).not.toContain('add_calendar_entry')
  })

  it('平台：收入由遊戲算那一句在錢那組', async () => {
    const { of, leaks } = await at('old_compound', '你打開小紅書看了看。')
    expect(leaks).toEqual([])
    expect(of.deals).toContain('貼文與直播的收入由遊戲算，不要用 earn 再記一次。')
    expect(of.story).toContain('貼文與直播的粉絲、讚、收入都由遊戲算，不要寫進 facts。')
  })

  it('手機傳過的話三組都看得到；人物標籤那一句只給人與事', async () => {
    const { of, leaks } = await at('university', '你收起手機。', { type: 'send_message', params: { with: 'roommate_zhou', text: '晚點轉你兩百' } })
    expect(leaks).toEqual([])
    for (const id of ['deals', 'look', 'story'] as const) expect(of[id], id).toContain('晚點轉你兩百')
    expect(of.story).toContain('人物標籤寫 remote')
    for (const id of ['deals', 'look'] as const) expect(of[id], id).not.toContain('人物標籤寫 remote')
  })

  it('玩家改過外貌：三組都知道以改的為準，「不用 note_body_change 記」只給身體與外觀；合成一次時照舊接在一起', async () => {
    const { s, of, leaks } = await at('university', '你對著鏡子撥了撥頭髮。', { type: 'edit_protagonist', params: { parts: { hair: '淺金色短鮑伯' } } })
    expect(leaks).toEqual([])
    const full = `${LOOKS_LINE}${LOOKS_RECORD_NOTE}`
    for (const id of ['deals', 'look', 'story'] as const) expect(of[id].split(LOOKS_LINE), id).toHaveLength(2)
    expect(of.look).toContain(full)
    for (const id of ['deals', 'story'] as const) expect(of[id], id).not.toContain(LOOKS_RECORD_NOTE)
    s.ai.config.extractionSplit = false
    const one = extractionPrompt(s, { brief: { facts: [], sceneMode: 'narrative', location: '家', time: 0, participants: [] } as any, body: NAR, input: '' }).user
    expect(one.split(full)).toHaveLength(2)
  })

  it('玩家改過某人的筆記：三組都知道哪一句改掉了，id 與「怎麼取代」只給記筆記的人與事；合成一次時照舊', async () => {
    const ZHOU = 'roommate_zhou'
    const [WAS, NOW] = ['以為主角在公司做行政', '知道主角在工作室幫忙']
    const replies = [JSON.stringify({ narrativeLine: '聊了聊', npcNotes: [{ id: ZHOU, note: WAS }] })]
    const { session: s, fake } = testSession({ intent: '{"commands":[]}', narration: '你收起手機。', extraction: () => replies.shift() ?? '{"narrativeLine":"看了看"}', summarization: '{"parts":[]}' }, lustincity.modules as GameModule[], {
      world: () => structuredClone(loaded.world),
    })
    await runTurn(s, '和她聊聊')
    const { id } = s.state.npcs[ZHOU]!.facts.find((f) => f.text === WAS)!
    expect(runInstant(s, { type: 'edit_note', params: { npcId: ZHOU, factId: id, text: NOW } })).toEqual({ ok: true })
    s.ai.config.extractionSplit = 'groups'
    const from = fake.calls.length
    await runTurn(s, '看看手機')
    const reqs = fake.calls.slice(from).filter((r) => r.task === 'extraction')
    const story = reqs.find((r) => r.user.includes('"narrativeLine"'))!
    const others = reqs.filter((r) => r !== story)
    expect(others).toHaveLength(2)
    const line = (tag: string) => `的筆記「${WAS}」改成${tag}「${NOW}」`
    expect(story.user).toContain(line(` [${id}]`))
    expect(story.user).toContain(CORRECTIONS_IDS_NOTE)
    for (const r of others) {
      expect(r.user).toContain(line(''))
      expect(r.user).toContain(CORRECTIONS_NOTE)
      expect(r.user).not.toContain('"replaces"')
    }
    // 合成一次：和不分組以前一字不差
    s.ai.config.extractionSplit = false
    const one = extractionPrompt(s, { brief: { facts: [], sceneMode: 'narrative', location: '家', time: 0, participants: [] } as any, body: NAR, input: '' }).user
    expect(one).toContain(line(` [${id}]`))
    expect(one.split(CORRECTIONS_IDS_NOTE)).toHaveLength(2)
  })
})
