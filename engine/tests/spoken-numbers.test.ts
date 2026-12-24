// 口語數字的省略（AI-93）：「一千四百五」是 1450，萃取多半讀成 1405。送萃取前由程式把數字標在旁邊，只改給萃取看的那份。
// 不確定就不標：標錯比不標糟（不標時 AI 自己讀，標錯時 AI 會照錯的記）。

import { describe, expect, it } from 'vitest'
import { markSpokenNumbers } from '../src/kernel'
import { saveGame } from '../src/pipeline/timeline'
import { reextractTurn, runTurn } from '../src/pipeline/turn'
import { testSession } from './helpers'

/** 省略尾位的寫法 → 數字 */
const OMITTED: [string, number][] = [
  // 千百（最常讀錯的）
  ['一千四百五', 1450],
  ['一千九百五', 1950],
  ['兩千八百六', 2860],
  ['二千八百六', 2860],
  ['一千一百八', 1180],
  ['三千二百五', 3250],
  ['兩千兩百五', 2250],
  ['九千九百九', 9990],
  // 萬千、萬千百
  ['一萬六千八', 16800],
  ['七萬九千五', 79500],
  ['兩萬兩千五', 22500],
  ['十二萬三千五', 123500],
  ['一萬三千六百五', 13650],
  ['二十三萬四千五百六', 234560],
  // 只有一個單位
  ['三千五', 3500],
  ['兩千三', 2300],
  ['一百八', 180],
  ['三百六', 360],
  ['兩百五', 250],
  ['一萬二', 12000],
  ['三萬五', 35000],
  ['十萬五', 105000],
  ['二十萬八', 208000],
  // 簡體的寫法
  ['两千八百六', 2860],
  ['一万六千八', 16800],
]

/** [原文, 標好的]：後面接的字不改變意思 */
const MARKED: [string, string][] = [
  ['她說：「一千四百五。」', '她說：「一千四百五（1450）。」'],
  ['一千四百五塊', '一千四百五（1450）塊'],
  ['付了一千四百五的服務費', '付了一千四百五（1450）的服務費'],
  ['一共兩千八百六，你掃了碼', '一共兩千八百六（2860），你掃了碼'],
  ['月租三千五、押金三千五', '月租三千五（3500）、押金三千五（3500）'],
  ['一千四百五到一千九百五之間', '一千四百五（1450）到一千九百五（1950）之間'],
  ['¥1,450，也就是一千四百五', '¥1,450，也就是一千四百五（1450）'],
  // 「一」是下一個詞的開頭：一個月、一晚
  ['一千四百五一個月', '一千四百五（1450）一個月'],
  ['兩千八百六一晚', '兩千八百六（2860）一晚'],
  ['三百六一次', '三百六（360）一次'],
  // 「分」是分期、分幾次
  ['尾款一萬五千八分十二期', '尾款一萬五千八（15800）分十二期'],
  ['一萬六千八分期付', '一萬六千八（16800）分期付'],
  ['一千四百五分兩次給', '一千四百五（1450）分兩次給'],
  // 看起來像量詞、其實是別的詞
  ['說好一千四百五包水電', '說好一千四百五（1450）包水電'],
  ['一千四百五人民幣', '一千四百五（1450）人民幣'],
  ['一千四百五本月內付', '一千四百五（1450）本月內付'],
  // 尾位是一：後面是標點、塊、元、的才算
  ['存到三千一，每天收工', '存到三千一（3100），每天收工'],
  ['一共兩百一', '一共兩百一（210）'],
  ['兩千八百一塊', '兩千八百一（2810）塊'],
  ['二百五塊', '二百五（250）塊'],
]

/** 不能標的 */
const KEPT: [string, string[]][] = [
  ['寫完整的', ['一百五十', '三百五十塊', '兩百五十', '一千四百五十', '一千四百五十塊', '兩千八百六十', '一萬兩千', '一萬二千', '一萬六千八百', '一千一百八十五', '六千', '八百', '一百一十五', '二十五', '十五']],
  ['有「零」的', ['一千零五', '一千零五十', '兩千零七十', '一百零五', '一萬零五', '一萬零五百', '一萬零三百五', '一千〇五', '二〇二五']],
  ['不是錢的數字', ['一百五十五公分', '三百六十度', '一百六十八公分、五十二公斤', '二十三樓', '第十五天']],
  ['約略的說法', ['一千多塊', '三四千', '七八百', '三百六七', '一千五六', '三四百五', '幾百塊', '十幾萬', '好幾千', '三五千', '兩三百五']],
  ['第幾個', ['第一百二', '第三千五', '第一百二十']],
  ['後面的字和尾位是一組', ['一百二號', '三百五號房', '一千二樓', '兩千八百五個人', '三千六個月', '一千四百五天', '一百五次', '一千八五折', '一千八百五折', '三百八點', '三千五月底付', '兩百三位', '一百二十分鐘', '三百五包菸', '三千五本書', '一千八分鐘', '三百六歲', '一百五點三']],
  ['「一」是下一個詞的開頭', ['一千八百一晚', '兩千八百一個月', '三百一次', '這三百一起結掉', '五千一口價', '三千一直沒還']],
  ['「兩」不是尾位', ['一千八百兩個人', '三千兩', '兩百兩']],
  ['少了前面的數字，或不是數字', ['萬一', '日息萬三', '每萬三千五', '百二', '千五', '千百', '百分之三百五', '一五一十', '十之八九', '他是個二百五。', '一百二十萬五', '一億二', '兩千五百萬', '一萬三百五']],
  ['阿拉伯數字混著寫', ['3千5', '1萬2', '3千五', '1450', '1.5萬', '3一百五']],
  ['正文自己寫了數字', ['一千四百五（1450）', '一千四百五（¥1,450）', '一千四百五(1,450 元)', '一千四百五（約 1450）']],
]

describe('口語數字：標出省略的尾位', () => {
  it.each(OMITTED)('%s＝%i', (w, n) => {
    expect(markSpokenNumbers(`一共${w}。`)).toBe(`一共${w}（${n}）。`)
    expect(markSpokenNumbers(w)).toBe(`${w}（${n}）`)
  })

  it.each(MARKED)('%s', (from, to) => {
    expect(markSpokenNumbers(from)).toBe(to)
  })

  describe.each(KEPT)('不標：%s', (_, list) => {
    it.each(list.map((x) => [x]))('%s', (w) => {
      for (const t of [w, `一共${w}`, `${w}，她點頭。`]) expect(markSpokenNumbers(t)).toBe(t)
    })
  })

  it('簡體的寫法（玩家可能這樣打）：照樣標，量詞照樣擋', () => {
    expect(markSpokenNumbers('我转一千四百五块给她')).toBe('我转一千四百五（1450）块给她')
    expect(markSpokenNumbers('两千八百一块')).toBe('两千八百一（2810）块')
    expect(markSpokenNumbers('一共二百五块')).toBe('一共二百五（250）块')
    for (const t of ['三百五个人', '一千五岁', '一百二楼', '一千五小时', '三百六张', '两百五条', '一百八点']) expect(markSpokenNumbers(t)).toBe(t)
    expect(markSpokenNumbers('三千五只付了一半')).toBe('三千五（3500）只付了一半')
    expect(markSpokenNumbers('一千四百五包网费')).toBe('一千四百五（1450）包网费')
  })

  it('標過的再標一次不變；沒有數字的原樣回傳', () => {
    const once = markSpokenNumbers('房租三千五，押金一千四百五。')
    expect(markSpokenNumbers(once)).toBe(once)
    expect(markSpokenNumbers('你把杯子放回桌上。')).toBe('你把杯子放回桌上。')
  })

  it('每一個「千百」省略尾位的數字都標對（1110–9990）', () => {
    const d = '一二三四五六七八九'
    for (let a = 1; a <= 9; a++)
      for (let b = 1; b <= 9; b++)
        for (let c = 1; c <= 9; c++) {
          const w = `${d[a - 1]}千${d[b - 1]}百${d[c - 1]}`
          expect(markSpokenNumbers(`${w}。`)).toBe(`${w}（${a * 1000 + b * 100 + c * 10}）。`)
        }
  })
})

describe('接上萃取：只改給萃取看的正文', () => {
  const BODY = '你把一千四百五的房租轉過去，櫃台那邊又收了兩千八百六。'
  const SEEN = '你把一千四百五（1450）的房租轉過去，櫃台那邊又收了兩千八百六（2860）。'
  const SAY = '我付一千四百五'
  const stage = () =>
    testSession({ intent: '{"commands":[]}', narration: BODY, extraction: '{"narrativeLine":"付了房租","facts":[]}' })
  const seen = (fake: ReturnType<typeof stage>['fake'], task = 'extraction') => fake.calls.filter((c) => c.task === task)

  it('萃取看到標好的；存檔的正文、玩家的話、交給正文的都是原文', async () => {
    const { session: s, fake } = stage()
    const r = await runTurn(s, SAY)
    const [x] = seen(fake)
    expect(x!.user).toContain(SEEN)
    expect(x!.user).not.toContain(BODY)
    // 玩家的話照抄：有的指令要把玩家的原話抄回來比對
    expect(x!.user).toContain(`【玩家這一輪的輸入】\n${SAY}\n`)
    expect(r.body).toBe(BODY)
    expect(JSON.stringify(saveGame(s))).toContain(BODY)
    expect(JSON.stringify(saveGame(s))).not.toContain('（1450）')
    await runTurn(s, '看一下手機')
    expect(seen(fake, 'narration').at(-1)!.user).not.toContain('（1450）')
  })

  it('再記一次也標', async () => {
    const { session: s, fake } = stage()
    await runTurn(s, SAY)
    await reextractTurn(s)
    expect(seen(fake)).toHaveLength(2)
    expect(seen(fake)[1]!.user).toContain(SEEN)
  })

  it('拆成三個請求時每一個都標', async () => {
    const { session: s, fake } = stage()
    s.ai.config.extractionSplit = true
    await runTurn(s, SAY)
    expect(seen(fake)).toHaveLength(3)
    for (const c of seen(fake)) expect(c.user).toContain(SEEN)
  })
})
