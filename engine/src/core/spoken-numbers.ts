// 口語數字的省略：「一千四百五」是 1450、「一萬六千八」是 16800，AI 常讀成 1405、16008；提示詞舉例救不回來（AI-93）。
// 送萃取與意圖解析前由程式把數字標在旁邊。只標確定是省略尾位的寫法，拿不準的不標：不標時 AI 自己讀，標錯時 AI 會照錯的記。

const DIGITS: Record<string, number> = { 一: 1, 二: 2, 兩: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
const digit = (c: string | undefined) => (c ? DIGITS[c]! : 0)

/** 一整串中文數字。前面是「第」（第幾個）、「之」（百分之）、「點」或阿拉伯數字的不看 */
const RUN = /(?<![零〇一二兩两三四五六七八九十百千萬万億亿第之點\d.])[零〇一二兩两三四五六七八九十百千萬万億亿]+/g

/** 單位一個接一個（中間沒有跳過、沒有「零」），最後剩一個沒有單位的數字；「兩」不會是尾位 */
const OMITTED = /^(?![萬万])(?:(?:([一二三四五六七八九])?(十))?([一二兩两三四五六七八九])?[萬万](?=.千|.$))?(?:([一二兩两三四五六七八九])千)?(?:([一二兩两三四五六七八九])百)?([一二三四五六七八九])$/

/** 尾位的數字和後面的字可能是一組（兩千八百、五個人）：不標。玩家可能打簡體，兩種都列（「只」除外：繁體是「只有」）。分期、分兩次、人民幣、包水電、本月這些不是量詞 */
const UNIT =
  /^(?:[個个位天日晚夜年月週周歲岁點点秒號号樓楼層层棟栋間间室路家星張张件份堂節节場场回次趟杯瓶碗盒袋條条台輛辆隻雙双套組组折成倍期顆颗頓顿句步毛角]|小時|小时|禮拜|礼拜|人(?!民)|本(?!月)|包(?![含水網网吃住月])|分(?![期成攤摊開开幾几一二兩两三四五六七八九十\d]))/
/** 尾位是「一」：多半是下一個詞的開頭（一起、一直），後面是這些才算 */
const ENDS = /^(?:$|[\s\p{P}元塊块的])/u
/** 正文自己已經寫了數字：一千四百五（¥1,450） */
const WRITTEN = /^\s*[（(][^（()）\d]{0,4}\d/

/** 省略尾位的一串當成數字讀；不是這種寫法時 undefined */
function valueOf(run: string): number | undefined {
  const m = OMITTED.exec(run)
  if (!m || run.length < 3) return undefined
  const [, tens, ten, ones, thousand, hundred, last] = m
  const wan = (ten ? (tens ? digit(tens) : 1) * 10 : 0) + digit(ones)
  return wan * 10000 + digit(thousand) * 1000 + digit(hundred) * 100 + digit(last) * (hundred ? 10 : thousand ? 100 : 1000)
}

/** 這一串數字省略了尾位時的數字；不是、或看後面的字不確定時 undefined */
function omitted(run: string, after: string): number | undefined {
  if (UNIT.test(after) || WRITTEN.test(after)) return undefined
  if (run.endsWith('一') && !ENDS.test(after)) return undefined
  // 「二百五」也是罵人的話
  if (run === '二百五' && !/^[元塊块]/.test(after)) return undefined
  return valueOf(run)
}

/** 在省略尾位的數字後面標出數字：「一千四百五」→「一千四百五（1450）」。其他的字不動 */
export function markSpokenNumbers(text: string): string {
  return text.replace(RUN, (run: string, at: number) => {
    const after = text.slice(at + run.length, at + run.length + 12)
    const n = omitted(run, after)
    if (n !== undefined) return `${run}（${n}）`
    // 「一千四百五一個月」：最後的「一」屬於後面的「一個月」
    const head = run.slice(0, -1)
    const m = run.endsWith('一') && UNIT.test(after) ? omitted(head, '一') : undefined
    return m === undefined ? run : `${head}（${m}）一`
  })
}

const MARKED = new RegExp(`(${RUN.source})[（(](\\d+)[）)]`, 'g')

/** 拿掉 markSpokenNumbers 加的數字：AI 把「一千四百五（1450）」抄回來時還原成「一千四百五」。original（沒標過的原文）自己就這樣寫的不動 */
export function unmarkSpokenNumbers(text: string, original = ''): string {
  return text.replace(MARKED, (all: string, run: string, n: string) => (valueOf(run) === Number(n) && !original.includes(all) ? run : all))
}
