// dev/work/story-decides.md §11 的驗收測試（ADR 0069）：題材模組的指令與說明放對組。
// 真的題材模組與世界資料（假 AI）。單跑：npx vitest run tests/pending/extraction-groups.test.ts

import { describe, expect, it } from 'vitest'
import type { ChatRequest } from '../../src/ai/types'
import type { ExtractionGroupId, GameModule } from '../../src/kernel/types'
import { EXTRACTION_GROUPS, extractionPrompt } from '../../src/pipeline/extract'
import { runTurn } from '../../src/pipeline/turn'
import { lustincity } from '../../src/worlds'
import { loadWorld } from '../../src/world/load'
import { testSession } from '../helpers'

const loaded = loadWorld(lustincity.packs as any)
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
