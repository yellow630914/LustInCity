// 玩家自己打「我轉一千四百五」，意圖解析也讀成 1405（白箱 30 次 0 次對；AI-93 的同一個原因）：
// 送意圖解析前把玩家的話與手機往來裡的口語數字標上數字；萃取的手機往來也標。存檔、畫面、正文看到的都是原文；AI 抄回來的標註拿掉。

import { describe, expect, it } from 'vitest'
import { markSpokenNumbers, unmarkSpokenNumbers, type GameModule } from '../src/kernel'
import { phoneModule } from '../src/modules/common/phone'
import { runInstant } from '../src/pipeline/changes'
import { appView } from '../src/pipeline/device'
import { saveGame } from '../src/pipeline/timeline'
import { rejudgeTurn, runTurn } from '../src/pipeline/turn'
import type { World } from '../src/world/types'
import { testSession } from './helpers'

const any = (x: unknown) => x as any
const ZHOU = 'roommate_zhou'

describe('拿掉標註', () => {
  it('標過再拿掉就是原文', () => {
    const d = '一二三四五六七八九'
    for (const a of d) for (const b of d) for (const x of d) for (const after of ['', '元', '，好嗎', '的房租', '一個月']) {
      const t = `我轉${a}千${b}百${x}${after}`
      expect(unmarkSpokenNumbers(markSpokenNumbers(t))).toBe(t)
    }
    for (const t of ['二百五塊', '兩萬兩千五', '十二萬三千五', '房租三千五，押金一千四百五。']) {
      expect(markSpokenNumbers(t)).not.toBe(t)
      expect(unmarkSpokenNumbers(markSpokenNumbers(t))).toBe(t)
    }
  })

  it('半形括號也拿掉；數字不同的、不是標註的括號不動', () => {
    expect(unmarkSpokenNumbers('一千四百五(1450)給你')).toBe('一千四百五給你')
    for (const t of ['一千四百五（1405）', '一千四百五（含稅）', '編號（1450）', '五（5）', '一千零五十（1050）']) expect(unmarkSpokenNumbers(t)).toBe(t)
  })

  it('原文自己就寫了數字的不動', () => {
    const said = '我轉一千四百五（1450）'
    expect(markSpokenNumbers(said)).toBe(said)
    expect(unmarkSpokenNumbers(said, said)).toBe(said)
  })
})

const SAY = '我轉一千四百五給周以寧'
const SEEN = '我轉一千四百五（1450）給周以寧'

function stage(intent: unknown = { commands: [] }, narration = '你把手機放下。', extraction = '{"narrativeLine":"聊了幾句","facts":[]}') {
  const world = (w: World): World => any({ ...w, modules: { phone: {} }, start: { ...w.start, modules: { phone: { contacts: [ZHOU] } } } })
  const { session: s, fake } = testSession(
    { intent: () => JSON.stringify(intent), narration, extraction },
    [phoneModule as GameModule],
    { world },
  )
  const sent = (task: string) => fake.calls.filter((c) => c.task === task).map((c) => c.user)
  return { s, fake, sent }
}

describe('意圖解析看到標好的玩家的話', () => {
  it('只有意圖解析那份標；存檔、正文、萃取看到的都是原文', async () => {
    const { s, sent } = stage()
    await runTurn(s, SAY)
    expect(sent('intent')[0]).toContain(`【玩家輸入】\n${SEEN}`)
    for (const task of ['narration', 'extraction']) expect(sent(task)[0], task).toContain(SAY)
    for (const task of ['narration', 'extraction']) expect(sent(task)[0], task).not.toContain('（1450）')
    expect(s.state.narrative.at(-1)!.playerInput).toBe(SAY)
    expect(JSON.stringify(saveGame(s))).not.toContain('（1450）')
  })

  it('重新判定也標', async () => {
    const { s, sent } = stage()
    await runTurn(s, SAY)
    await rejudgeTurn(s)
    expect(sent('intent')).toHaveLength(2)
    expect(sent('intent')[1]).toContain(SEEN)
  })
})

describe('意圖解析看到標好的最近正文', () => {
  it('上一輪別人開的價：意圖解析那份標（玩家只說「好，轉給他」）；正文看到的上一輪照原文，掃描與存檔不變', async () => {
    const { s, sent } = stage({ commands: [] }, '仲介把單子推過來：「服務費一千四百五。」')
    await runTurn(s, '問服務費多少')
    await runTurn(s, '好，我現在轉給他')
    expect(sent('intent')[1]).toContain('服務費一千四百五（1450）。')
    expect(sent('intent')[1]).not.toContain('服務費一千四百五。')
    expect(sent('narration')[1]).toContain('服務費一千四百五。')
    expect(sent('narration')[1]).not.toContain('（1450）')
    expect(JSON.stringify(saveGame(s))).not.toContain('（1450）')
  })
})

describe('意圖解析看到標好的手機往來', () => {
  it('主角與對方傳的都標，萃取的手機訊息也標；手機畫面、正文、存檔照原文；萃取抄回來的標註拿掉', async () => {
    const { s, sent } = stage(undefined, undefined, '{"narrativeLine":"答應轉一千四百五（1450）給周以寧","facts":[]}')
    expect(runInstant(s, { type: 'send_message', params: { with: ZHOU, text: '我轉你一千四百五' } })).toEqual({ ok: true })
    const chat = () => any(appView(s, 'phone.messages', { page: 'chat', id: ZHOU })).blocks[0]
    expect(runInstant(s, { type: 'save_reply', params: { ...chat().more.params, items: [{ text: '還有兩千八百六呢' }] } })).toEqual({ ok: true })
    await runTurn(s, '繼續走')
    const intent = sent('intent')[0]!
    // 這一輪的輸入也帶著主角傳的話
    expect(intent).toContain('（傳給周以寧）我轉你一千四百五（1450）')
    expect(intent).toContain('主角→周以寧：我轉你一千四百五（1450）')
    expect(intent).toContain('周以寧→主角：還有兩千八百六（2860）呢')
    expect(intent.replaceAll('一千四百五（1450）', '')).not.toContain('一千四百五')
    expect(sent('narration')[0]).toContain('主角→周以寧：我轉你一千四百五')
    expect(sent('narration')[0]).toContain('周以寧→主角：還有兩千八百六呢')
    expect(sent('narration')[0]).not.toMatch(/（(1450|2860)）/)
    expect(sent('extraction')[0]).toContain('主角→周以寧：我轉你一千四百五（1450）')
    expect(sent('extraction')[0]).toContain('周以寧→主角：還有兩千八百六（2860）呢')
    expect(JSON.stringify(saveGame(s))).toContain('答應轉一千四百五給周以寧')
    for (const kept of [JSON.stringify(saveGame(s)), JSON.stringify(chat())]) {
      expect(kept).toContain('我轉你一千四百五')
      expect(kept).not.toMatch(/（(1450|2860)）/)
    }
  })
})

describe('標註不混進指令', () => {
  it('AI 把標好的字抄進參數、摘要、回想線索：拿掉；數字參數不動', async () => {
    const { s } = stage({
      commands: [
        { type: 'send_message', params: { with: ZHOU, text: '我轉你一千四百五（1450），晚點再給兩千八百六(2860)' } },
        { type: 'no_such', params: { amount: 1450, items: [{ name: '一千四百五（1450）的包' }] } },
      ],
      summary: '轉一千四百五（1450）給周以寧',
      recall: ['周以寧墊的一千四百五（1450）'],
    })
    await runTurn(s, '傳給周以寧：我轉你一千四百五，晚點再給兩千八百六')
    expect(JSON.stringify(s.state.modules.phone)).toContain('我轉你一千四百五，晚點再給兩千八百六')
    const parsed = s.state.events.find((e) => e.type === 'intent_parsed')!.payload as any
    expect(parsed.commands[1].params).toEqual({ amount: 1450, items: [{ name: '一千四百五的包' }] })
    expect(parsed.summary).toBe('轉一千四百五給周以寧')
    expect(parsed.recall).toEqual(['周以寧墊的一千四百五'])
    expect(JSON.stringify(saveGame(s))).not.toMatch(/[（(](1450|2860)[）)]/)
  })

  it('玩家自己打了括號的照玩家的', async () => {
    const { s } = stage({ commands: [{ type: 'send_message', params: { with: ZHOU, text: '我轉你一千四百五（1450）' } }] })
    await runTurn(s, '傳給周以寧：我轉你一千四百五（1450）')
    expect(JSON.stringify(s.state.modules.phone)).toContain('我轉你一千四百五（1450）')
  })
})
